import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson } from '../booksApi';

// ─── The book club's shared core (2026-12-05; claude/CLUB_ACROSS_SIDES.md) ───
// One club, two pages: the Books side's Club Room and the Comics side's club page. What both need, with no styles and
// nothing from either shell: the API, sending, dates, and the page's data with its refresh and spin replay.
export const API = '/api/bookshelf/club';
export const CLUB_CHANGED = 'omnibus:books-club-changed';
export const clubSend = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
export const METHOD = { wheel: 'the wheel', vote: 'a vote', host: 'the host', 'vote, tie settled by the wheel': 'a vote (the wheel settled a tie)' };
export const isLink = p => /^https?:\/\//i.test(p || '');
export const localInput = d => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
export const when = iso => new Date(iso).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export function fromNow(iso, now = Date.now()) {
  const ms = Date.parse(iso) - now, rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const abs = Math.abs(ms);
  if (abs < 3600000) return ms > -3 * 3600000 && ms <= 0 ? 'now' : rtf.format(Math.round(ms / 60000), 'minute');
  if (abs < 86400000 * 2) return rtf.format(Math.round(ms / 3600000), 'hour');
  return rtf.format(Math.round(ms / 86400000), 'day');
}
const ROMAN = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
export const roman = n => { let out = '', x = Math.max(1, Math.min(39, n | 0)); for (const [v, s] of ROMAN) while (x >= v) { out += s; x -= v; } return out; };
// Days, hours or minutes to a meeting, for a countdown.
export function countdown(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return { n: 'Now', unit: 'happening' };
  const d = Math.floor(ms / 86400000), h = Math.floor(ms / 3600000);
  if (d >= 1) return { n: String(d), unit: `day${d === 1 ? '' : 's'}` };
  if (h >= 1) return { n: String(h), unit: `hour${h === 1 ? '' : 's'}` };
  return { n: String(Math.max(1, Math.round(ms / 60000))), unit: 'minutes' };
}
// A member's place in the current read, for the roll call's progress bars (user 2026-12-05). The member's own
// sharing choice holds: a percentage when shared in full (or for yourself), the state alone when shared as status,
// null when hidden or when the club has no current read. → { pct (null for status only), label, state }
const PLACE = { finished: 'Finished', 'on track': 'On track', behind: 'Behind', reading: 'Reading', 'not started': 'Not started' };
export function placeOf(progress, id) {
  const p = progress?.people?.find(x => x.id === id);
  if (!p) return null;
  if (p.fraction == null) return { pct: p.state === 'finished' ? 100 : null, label: PLACE[p.state] || p.state, state: p.state };
  const pct = Math.max(0, Math.min(100, Math.round(p.fraction * 100)));
  return { pct, label: pct >= 100 || p.state === 'finished' ? 'Finished' : p.issues ? `${p.issues} issues · ${pct}%` : `${pct}%`, state: p.state };
}
export async function calendarFile(meetingId) {
  const r = await fetch(`${API}/meetings/${meetingId}/ics`);
  if (!r.ok) return;
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a'); a.href = url; a.download = 'book-club-meeting.ics'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The club page's data: loaded, refreshed every 20 s and on CLUB_CHANGED; a wheel spun elsewhere spins here too.
// act(fn, done) runs a change, shows its note or error, and reloads. → { data, error, note, load, act, spin, replay }
export function useClub() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [spin, setSpin] = useState({ n: 0, round: null });
  const seen = useRef(null);
  const load = useCallback(async (quiet = false) => {
    try {
      const d = await getJson(API);
      const r = d.round;
      if (seen.current && (r?.method === 'wheel' || r?.tied || r?.weighting === 'votes') && r.status === 'done' && r.id !== seen.current && Date.now() - Date.parse(r.closedAt) < 120000) setSpin(s => ({ n: s.n + 1, round: r.id }));
      seen.current = r?.id || '-';
      setData(d); setError('');
    } catch (e) { if (!quiet) setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(true); }, 20000);
    const again = () => load(true);
    window.addEventListener(CLUB_CHANGED, again);
    return () => { clearInterval(t); window.removeEventListener(CLUB_CHANGED, again); };
  }, [load]);
  const act = useCallback(async (fn, done = '') => {
    setNote('');
    try { await fn(); if (done) setNote(done); await load(); return true; } catch (e) { setNote(e.message); return false; }
  }, [load]);
  const replay = useCallback(id => setSpin(s => ({ n: s.n + 1, round: id })), []);
  return { data, error, note, load, act, spin, replay };
}
