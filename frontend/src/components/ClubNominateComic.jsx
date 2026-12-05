import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Modal from './Modal';

// ─── Nominate for the book club, from the Comics side (2026-12-05; claude/CLUB_ACROSS_SIDES.md) ───
// User: one club across both sides; a series, a Timeline event, a Top Shelf run, a reading list or an Essential can go
// on the club's nomination shelf. Members only; an item the club has already says so and leads to the club's page.
// Self-contained (the Books side's styles are not loaded here): the Comics dialog and button classes.
const CHANGED = 'omnibus:books-club-changed';   // the same event the Books side sends (club/Nominate.jsx)
let summary = null, loading = null;
const listeners = new Set();
function load(force = false) {
  if (!force && (summary || loading)) return loading || Promise.resolve(summary);
  loading = fetch('/api/bookshelf/club/summary').then(r => (r.ok ? r.json() : { member: false })).catch(() => ({ member: false }))
    .then(d => { summary = d; }).finally(() => { loading = null; listeners.forEach(f => f(summary)); });
  return loading;
}
if (typeof window !== 'undefined') window.addEventListener(CHANGED, () => load(true));
const STATE = { pool: '★ On the club’s shelf', reading: '★ The club’s read', read: 'Read by the club' };

export default function ClubNominateComic({ kind, id, title, className = 'order-list-button' }) {
  const [club, setClub] = useState(summary);
  const [open, setOpen] = useState(false);
  useEffect(() => { listeners.add(setClub); load(); return () => listeners.delete(setClub); }, []);
  if (!club?.member || id == null) return null;
  const state = club.comics?.[`${kind}:${id}`];
  // The dialog stays open after a nomination (the summary then says the item is the club's).
  return <>
    {state ? <Link className={className} to="/books/club" title={`See it on ${club.name || 'the book club'}’s page`}>{STATE[state]}</Link>
      : <button type="button" className={className} onClick={() => setOpen(true)} title={`Put it on ${club.name || 'the book club'}’s nomination shelf`}>☆ Nominate for book club</button>}
    {open && <NominateDialog kind={kind} id={id} title={title} clubName={club.name} onClose={() => setOpen(false)} />}
  </>;
}

function NominateDialog({ kind, id, title, clubName, onClose }) {
  const [pitch, setPitch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  async function submit(e) {
    e?.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/bookshelf/club/pool', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comic: { kind, id }, pitch }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || 'It could not be nominated. Please try again.');
      setDone(true); window.dispatchEvent(new Event(CHANGED));
    } catch (e2) { setError(e2.message); }
    setBusy(false);
  }
  return (
    <Modal title="Nominate for book club" onClose={onClose} width={480} initialFocus="textarea"
      footer={done ? <><Link className="btn btn-primary" to="/books/club" onClick={onClose}>See the club</Link><button type="button" className="btn btn-secondary" onClick={onClose}>Done</button></>
        : <><button type="button" className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? 'Nominating…' : 'Nominate'}</button><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button></>}>
      <div style={{ padding: '4px 18px 12px', display: 'grid', gap: 10 }}>
        <p style={{ margin: 0 }}><strong>{title}</strong>{clubName ? <> · for {clubName}</> : null}</p>
        {done ? <p style={{ margin: 0 }}>It is on the club’s nomination shelf, beside the books. The host spins the wheel or calls a vote.</p> : <form onSubmit={submit} style={{ display: 'grid', gap: 6 }}>
          <label htmlFor="club-pitch">Why this one? <small>(optional)</small></label>
          <textarea id="club-pitch" className="rl-input" rows={3} maxLength={400} value={pitch} onChange={e => setPitch(e.target.value)} placeholder="A line to make the case for it" />
          {error && <p role="alert" style={{ margin: 0, color: '#ff8a80' }}>{error}</p>}
        </form>}
      </div>
    </Modal>
  );
}
