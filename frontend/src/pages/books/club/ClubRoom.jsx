import React, { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson, authorLine } from '../booksApi';
import { BookCover, clothFor } from '../BookCard';
import { BookTile } from '../discover/discoverParts';
import { Stars, RateRead, Questions } from './ClubReading';
import { clubSend } from './Nominate';

// ─── The Club Room (2026-12-05; user picked direction A of the redesign canvas, claude/CLUB_ACROSS_SIDES.md) ───
// The night reading room made literal: a cloth banner with a brass ticket for the next gathering; the club's read open
// on a lectern, members' progress hanging from it as bookmark ribbons; the nominations as spines on a wooden shelf that
// pull out to show their pitch; then, as the club matures, the ledger of past reads, brass plaques and bookplates.
// Comics stand beside the books (a series, a Timeline event, a Top Shelf run, a reading list, an Essential).
const API = '/api/bookshelf/club';
export const METHOD = { wheel: 'the wheel', vote: 'a vote', host: 'the host', 'vote, tie settled by the wheel': 'a vote (the wheel settled a tie)' };
const RSVP = [['going', 'Going'], ['maybe', 'Maybe'], ['no', 'Can’t make it']];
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
const hash = s => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const INK = ['#E0B46A', '#8FB8A0', '#D98E7C', '#A9A0D6', '#7FB0D8', '#C9A27A', '#9CC1B9', '#D6A0B8'];
export const inkOf = name => INK[hash(name) % INK.length];
const monthYear = iso => new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const shortDate = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
export const byLine = e => (e.book ? authorLine(e.book.authors) : e.comic ? e.comic.sub : (e.wanted?.authors || []).join(', '));

// ── A cover for any entry: a library book, a book the library lacks, a comic. ──
export function EntryCover({ entry, onOpen, link = true }) {
  const [failed, setFailed] = useState(false);
  if (entry.type === 'comic') {
    const [a, b] = clothFor(entry.title);
    const art = entry.comic.cover && !failed ? <img className="bks-cover" src={entry.comic.cover} alt="" loading="lazy" onError={() => setFailed(true)} />
      : <div className="bks-cover bks-cover-none" style={{ '--cloth-a': a, '--cloth-b': b }} aria-hidden="true"><span className="bks-cn-title">{entry.title}</span></div>;
    if (entry.unavailable || !link) return <span className={`bkc-cover is-comic${entry.unavailable ? ' is-unavailable' : ''}`}>{art}</span>;
    return <Link className="bkc-cover is-comic" to={entry.comic.link} aria-label={`Open ${entry.title} in Comics`}>{art}</Link>;
  }
  if (entry.type === 'book' && !entry.unavailable && link) return <Link className="bkc-cover" to={`/books/book/${encodeURIComponent(entry.book.id)}`}><BookCover book={entry.book} /></Link>;
  if (entry.type === 'book') return <span className={`bkc-cover${entry.unavailable ? ' is-unavailable' : ''}`} title={entry.unavailable ? 'Not in your libraries' : undefined}><BookCover book={entry.book} /></span>;
  if (entry.type === 'wanted') return <div className="bkc-cover bkc-cover-wanted"><BookTile item={entry.wanted} onOpen={onOpen} /></div>;
  return <span className="bkc-cover" />;
}

// ── The banner: the club's name, its volume and meeting number, the members. ──
export function Banner({ club, members, room, host, onSettings }) {
  const words = String(club.name || 'Book Club').trim().split(/\s+/), last = words.length > 1 ? words.pop() : null;
  const since = room.founded ? `Since ${monthYear(room.founded)}` : 'A new club';
  const tally = room.reads ? ` · ${room.reads} read${room.reads === 1 ? '' : 's'} together` : '';
  return (
    <div className="bkr-banner">
      <p className="bkr-kicker">The book club · {room.held || room.reads ? `Vol. ${roman(room.volume)} · Meeting ${room.meetingNumber}` : 'New'}</p>
      <h1 className="bkr-name">{words.join(' ')}{last && <> <i>{last}</i></>}</h1>
      <p className="bkr-since">{since}{tally}</p>
      <div className="bkr-members">
        <span className="bkr-faces">{members.slice(0, 12).map(m => <span key={m.id} className="bkr-face" style={{ '--ink': inkOf(m.name) }} title={`${m.name}${m.host ? ' (host)' : ''}`}>{m.name[0]?.toUpperCase()}</span>)}</span>
        <span>{members.length} member{members.length === 1 ? '' : 's'}{club.place ? ` · meets ${isLink(club.place) && /discord/i.test(club.place) ? 'on Discord' : isLink(club.place) ? 'online' : `at ${club.place}`}` : ''}</span>
      </div>
      {host && <button type="button" className="bkr-settings" onClick={onSettings} aria-label="Club settings" title="Club settings">⚙</button>}
    </div>
  );
}

// ── The brass ticket: the next gathering, its countdown, RSVP, the Discord link. ──
function bigCount(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return { n: 'Now', unit: 'happening' };
  const d = Math.floor(ms / 86400000), h = Math.floor(ms / 3600000);
  if (d >= 1) return { n: String(d), unit: `day${d === 1 ? '' : 's'} to go` };
  if (h >= 1) return { n: String(h), unit: `hour${h === 1 ? '' : 's'} to go` };
  return { n: String(Math.max(1, Math.round(ms / 60000))), unit: 'minutes to go' };
}
export function Ticket({ meeting, club, host, member, hasBook, onAct }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const begin = () => {
    const d = meeting ? new Date(meeting.startsAt) : (() => { const x = new Date(Date.now() + 7 * 86400000); x.setHours(19, 0, 0, 0); return x; })();
    setForm({ startsAt: localInput(d), place: meeting?.place ?? club.place ?? '', notes: meeting?.notes || '' });
    setEditing(true);
  };
  async function save(e) {
    e.preventDefault();
    const body = { startsAt: new Date(form.startsAt).toISOString(), place: form.place, notes: form.notes };
    const ok = await onAct(() => (meeting ? clubSend(`${API}/meetings/${meeting.id}`, body, 'PUT') : clubSend(`${API}/meetings`, body)), meeting ? 'Meeting changed.' : 'Meeting set.');
    if (ok) setEditing(false);
  }
  async function calendar() {
    const r = await fetch(`${API}/meetings/${meeting.id}/ics`);
    if (!r.ok) return;
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a'); a.href = url; a.download = 'book-club-meeting.ics'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const count = meeting ? bigCount(meeting.startsAt) : null;
  return (
    <section className={`bkr-ticket${meeting && !editing ? ' is-set' : ''}`} aria-labelledby="bkr-ticket">
      <p className="bkr-ticket-kicker" id="bkr-ticket">Next gathering</p>
      {editing ? <form className="bkc-form bkr-ticket-form" onSubmit={save}>
        <label className="bkc-field"><span>When</span><input type="datetime-local" required value={form.startsAt} onChange={e => setForm(f => ({ ...f, startsAt: e.target.value }))} /></label>
        <label className="bkc-field"><span>Where <small>(a Discord link, or a place)</small></span><input value={form.place} maxLength={500} onChange={e => setForm(f => ({ ...f, place: e.target.value }))} /></label>
        <label className="bkc-field"><span>Notes <small>(optional)</small></span><textarea rows={2} maxLength={2000} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} /></label>
        <p className="bkc-dialog-actions"><button type="submit" className="bkr-ink-btn is-solid">{meeting ? 'Save' : 'Set the meeting'}</button><button type="button" className="bkr-ink-btn" onClick={() => setEditing(false)}>Cancel</button></p>
      </form> : meeting ? <>
        <p className="bkr-ticket-when">{when(meeting.startsAt)}</p>
        <p className="bkr-ticket-count"><b>{count.n}</b><span>{count.unit}{meeting.title ? <> · on <i>{meeting.title}</i></> : null}</span></p>
        {meeting.notes && <p className="bkr-ticket-notes">{meeting.notes}</p>}
        <div className="bkr-ticket-row">
          {meeting.place && (isLink(meeting.place) ? <a className="bkr-ink-btn is-solid" href={meeting.place} target="_blank" rel="noreferrer noopener">{/discord/i.test(meeting.place) ? 'Join on Discord' : 'Join the meeting'} ↗</a>
            : <span className="bkr-ticket-place">{meeting.place}</span>)}
          {member && RSVP.map(([a, label]) => <button key={a} type="button" className={`bkr-ink-btn${meeting.mine === a ? ' is-on' : ''}`} aria-pressed={meeting.mine === a}
            onClick={() => onAct(() => clubSend(`${API}/meetings/${meeting.id}/rsvp`, { answer: meeting.mine === a ? null : a }, 'PUT'))}>{label}</button>)}
        </div>
        {meeting.rsvp.going.length > 0 && <p className="bkr-ticket-who">Going: {meeting.rsvp.going.map(x => x.name).join(', ')}{meeting.rsvp.maybe.length ? ` · maybe: ${meeting.rsvp.maybe.map(x => x.name).join(', ')}` : ''}</p>}
        <p className="bkr-ticket-links"><button type="button" onClick={calendar}>Add to calendar</button>
          {host && <><button type="button" onClick={begin}>Change</button>
            <button type="button" onClick={() => onAct(() => getJson(`${API}/meetings/${meeting.id}`, { method: 'DELETE' }), 'Meeting removed.')}>Remove</button></>}</p>
      </> : <>
        <p className="bkr-ticket-when">No gathering set yet</p>
        <p className="bkr-ticket-notes">{hasBook ? (host ? 'Pick a date for the club’s read.' : 'The host will set a date.') : 'Choose a book first; then a date.'}</p>
        {host && <button type="button" className="bkr-ink-btn is-solid" onClick={begin} disabled={!hasBook} title={hasBook ? undefined : 'Choose a book first'}>Set the next gathering</button>}
      </>}
    </section>
  );
}

// ── The founding charter: a new club's first steps, until its first meeting. ──
export function Charter({ steps }) {
  return (
    <section className="bkr-charter bkr-paper" aria-labelledby="bkr-charter">
      <div>
        <p className="bkr-paper-kicker">Founding charter</p>
        <h2 id="bkr-charter">A new club, an empty shelf</h2>
        <p>Four steps to the first meeting. Each one leaves its mark on this page: the shelf fills, the wheel turns, the ticket starts counting down.</p>
      </div>
      <ol>{steps.map((s, i) => <li key={s.key} className={s.done ? 'is-done' : ''}><span aria-hidden="true">{s.done ? '✓' : i + 1}</span>{s.label}<span className="bks-sr-only">{s.done ? ' (done)' : ' (to do)'}</span></li>)}</ol>
    </section>
  );
}

// ── The lectern: the club's read, open; ribbons for who's where; up next. ──
const SHARE = [['off', 'Not shared'], ['status', 'On track or behind'], ['full', 'How far I am']];
const STATE = { finished: 'finished', 'on track': 'on track', behind: 'behind', reading: 'reading', 'not started': 'not started' };
function ribbonOf(p, expected) {
  const f = p.fraction != null ? p.fraction : p.state === 'finished' ? 1 : p.state === 'on track' ? (expected ?? 0.5) : p.state === 'behind' ? (expected ?? 0.5) * 0.5 : p.state === 'reading' ? 0.3 : 0.04;
  return Math.max(0, Math.min(1, f));
}
export function Lectern({ read, next, progress, me, host, room, onOpen, onAct }) {
  if (!read) return (
    <section className="bkr-lectern is-empty" aria-labelledby="bkr-lectern">
      <div className="bkr-lectern-cloth"><span className="bkr-blank" aria-hidden="true" /></div>
      <div className="bkr-lectern-paper">
        <p className="bkr-paper-kicker" id="bkr-lectern">On the lectern</p>
        <h2 className="bkr-read-title">Nothing yet</h2>
        <p className="bkr-paper-note">{host ? 'Spin the wheel or hold a vote below, once there are a few nominations.' : 'The host chooses the club’s read from the nominations below.'}</p>
        {next && <UpNext read={next} host={host} onOpen={onOpen} onAct={onAct} />}
      </div>
    </section>
  );
  const e = read.entry, mine = progress?.people.find(p => p.mine);
  const ribbons = (progress?.people || []).slice(0, 9);
  const pct = mine?.fraction != null ? Math.round(mine.fraction * 100) : null;
  const plan = progress?.plan;
  return (
    <section className="bkr-lectern" aria-labelledby="bkr-lectern">
      <div className="bkr-lectern-cloth"><div className="bkr-lectern-cover"><EntryCover entry={e} onOpen={onOpen} /></div></div>
      <div className="bkr-lectern-paper">
        {ribbons.length > 0 && <div className="bkr-ribbons" role="img" aria-label={`Who's where: ${ribbons.map(p => `${p.name} ${p.fraction != null ? `${Math.round(p.fraction * 100)}%` : STATE[p.state]}`).join(', ')}`}>
          {ribbons.map(p => <span key={p.id} className={`bkr-ribbon is-${p.state.replace(' ', '-')}`} style={{ '--ink': inkOf(p.name), '--len': ribbonOf(p, progress.expected) }}
            title={`${p.name}: ${p.fraction != null ? `${Math.round(p.fraction * 100)}%` : ''} ${STATE[p.state]}${p.issues ? ` (${p.issues} issues)` : ''}`.replace(/\s+/g, ' ')}><b>{p.name[0]?.toUpperCase()}</b></span>)}
        </div>}
        <p className="bkr-paper-kicker" id="bkr-lectern">On the lectern{e.type === 'comic' ? ` · ${e.comic.label}` : ''}</p>
        {e.type === 'book' && !e.unavailable ? <Link className="bkr-read-title" to={`/books/book/${encodeURIComponent(e.book.id)}`}>{e.title}</Link>
          : e.type === 'comic' && !e.unavailable ? <Link className="bkr-read-title" to={e.comic.link}>{e.title}</Link> : <h2 className="bkr-read-title">{e.title}</h2>}
        <p className="bkr-read-by">{byLine(e)}</p>
        <p className="bkr-paper-note">Chosen by {METHOD[read.chosenBy] || read.chosenBy} · nominated by {e.mine ? 'you' : e.nominatedBy.name}{e.seconds?.count ? ` · seconded by ${e.seconds.names.join(' and ')}` : ''}</p>
        {e.pitch && <blockquote className="bkr-pitch">“{e.pitch}”</blockquote>}
        {e.type === 'wanted' && <p className="bkr-paper-note">Not in the library yet — <button type="button" className="bkr-link" onClick={() => onOpen(e.wanted)}>get or request it</button></p>}
        {e.unavailable && <p className="bkr-paper-note">{e.type === 'comic' ? 'Not in your Comics libraries.' : 'Not in your libraries.'} Ask a host.</p>}
        <div className="bkr-read-actions">
          {e.type === 'book' && !e.unavailable && e.book.formats?.length > 0 && <Link className="bkr-read-btn" to={`/books/read/${encodeURIComponent(e.book.id)}`}>{pct && pct < 100 ? `Continue · ${pct}%` : 'Read'}</Link>}
          {e.type === 'comic' && !e.unavailable && <Link className="bkr-read-btn" to={e.comic.link}>{pct && pct < 100 ? `Continue · ${mine.issues}` : 'Open in Comics'}</Link>}
          {host && <>
            {read.status === 'current' && <button type="button" className="bkr-ink-btn" onClick={() => onAct(() => clubSend(`${API}/reads/${read.id}/finish`), 'Marked as finished.')}>We’ve finished it</button>}
            {!read.meetings && <button type="button" className="bkr-link" onClick={() => onAct(() => clubSend(`${API}/reads/${read.id}/undo`), 'Put back on the shelf.')}>Put back on the shelf</button>}
          </>}
        </div>
        {plan?.finished ? <p className="bkr-plan">You’ve finished it.</p>
          : plan?.minutesPerDay ? <p className="bkr-plan">To finish by the gathering: about <b>{plan.minutesPerDay} minute{plan.minutesPerDay === 1 ? '' : 's'} a day</b> ({plan.daysLeft} day{plan.daysLeft === 1 ? '' : 's'} left).</p>
            : plan?.issuesPerDay ? <p className="bkr-plan">To finish by the gathering: about <b>{plan.issuesPerDay} issue{plan.issuesPerDay === 1 ? '' : 's'} a day</b> ({plan.issuesLeft} left).</p> : null}
        {me.member && progress && <div className="bkr-share" role="radiogroup" aria-label="Share my progress with the club">
          <span>My ribbon:</span>
          {SHARE.map(([m, label]) => <label key={m} className={me.sharing === m ? 'is-on' : ''}><input type="radio" name="bkr-share" checked={me.sharing === m}
            onChange={() => onAct(() => clubSend(`${API}/sharing`, { mode: m }, 'PUT'))} />{label}</label>)}
        </div>}
        {me.member && <RateRead read={read} onAct={onAct} />}
        {(read.questions || host) && <Questions questions={read.questions} readId={read.id} host={host} onAct={onAct} hasText={e.type === 'book'} />}
        {next && <UpNext read={next} host={host} onOpen={onOpen} onAct={onAct} />}
        <p className="bkr-folio" aria-hidden="true">Folio {roman(room.meetingNumber)}</p>
      </div>
    </section>
  );
}
function UpNext({ read, host, onOpen, onAct }) {
  const e = read.entry;
  return (
    <div className="bkr-upnext">
      <span className="bkr-upnext-cover"><EntryCover entry={e} onOpen={onOpen} /></span>
      <span><small>Up next</small><b>{e.title}</b> <span>· {byLine(e)}</span>
        {host && !read.meetings && <button type="button" className="bkr-link" onClick={() => onAct(() => clubSend(`${API}/reads/${read.id}/undo`), 'Put back on the shelf.')}>Put back</button>}</span>
    </div>
  );
}

// ── The nomination shelf: spines that pull out. ──
const spineOf = (e, i) => {
  const h = hash(e.id || e.title);
  return e.type === 'comic' ? { w: 62, h: 184 + (h % 3) * 8 } : { w: 38 + (h % 5) * 5, h: 206 + ((h >> 3) % 6) * 8 + (i % 2) * 6 };
};
export function Shelf({ pool, club, me, host, members = [], picked, onPick, onFind, onOpen, onAct }) {
  const sel = pool.find(e => e.id === picked) || null;
  const ghosts = Math.max(0, 4 - pool.length);
  const seconding = club.weighting === 'seconds';
  return (
    <section className="bkr-shelf-wrap" aria-labelledby="bkr-shelf">
      <header className="bkr-head-row">
        <div>
          <h2 className="bkr-h2" id="bkr-shelf">The nomination shelf</h2>
          <p className="bkr-sub">{pool.length ? `${pool.length} nomination${pool.length === 1 ? '' : 's'}${pool.some(e => e.type === 'comic') ? ', comics among them' : ''}. Pull a spine out to read its pitch.` : 'Empty for now.'} {club.poolLimit == null ? `You have ${me.nominations} on it.` : `You have ${me.nominations} of ${club.poolLimit}.`}</p>
        </div>
        {me.member && <button type="button" className="bks-btn bks-btn-primary" onClick={onFind}>＋ Find a book or comic</button>}
      </header>
      <div className="bkr-plank" aria-hidden="true" />
      <div className="bkr-shelf" role="group" aria-label="Nominations">
        {pool.map((e, i) => {
          const d = spineOf(e, i), [a, b] = clothFor(e.title), on = e.id === picked;
          return <button key={e.id} type="button" className={`bkr-spine${on ? ' is-out' : ''}${e.type === 'comic' ? ' is-comic' : ''}${e.unavailable ? ' is-unavailable' : ''}`}
            style={{ '--w': `${d.w}px`, '--h': `${d.h}px`, '--a': a, '--b': b }} aria-pressed={on} aria-label={`${e.title}, nominated by ${e.mine ? 'you' : e.nominatedBy.name}`}
            onClick={() => onPick(on ? null : e.id)}>
            <span className="bkr-spine-rule" aria-hidden="true" />
            <span className="bkr-spine-title">{e.title}</span>
            <span className="bkr-spine-foot" aria-hidden="true">{e.type === 'comic' && <em>{e.comic.kind === 'list' ? 'LIST' : e.comic.kind === 'run' ? 'RUN' : e.comic.kind === 'event' ? 'EVENT' : 'SERIES'}</em>}
              {e.seconds?.count > 0 && <i>{'●'.repeat(Math.min(4, e.seconds.count))}</i>}</span>
          </button>;
        })}
        {Array.from({ length: ghosts }, (_, i) => <span key={`g${i}`} className="bkr-ghost" style={{ '--h': `${200 + i * 14}px` }} aria-hidden="true" />)}
      </div>
      <div className="bkr-plank is-front" aria-hidden="true" />
      {sel && <div className="bkr-slip bkr-paper" role="region" aria-label={`${sel.title}: its nomination`}>
        <span className="bkr-slip-cover"><EntryCover entry={sel} onOpen={onOpen} /></span>
        <div className="bkr-slip-copy">
          <p className="bkr-paper-kicker">{sel.type === 'comic' ? `Comics · ${sel.comic.label}` : sel.type === 'wanted' ? 'Not in the library yet' : 'A book'}</p>
          <h3>{sel.type === 'book' && !sel.unavailable ? <Link to={`/books/book/${encodeURIComponent(sel.book.id)}`}>{sel.title}</Link> : sel.type === 'comic' && !sel.unavailable ? <Link to={sel.comic.link}>{sel.title}</Link> : sel.title}</h3>
          <p className="bkr-read-by">{byLine(sel)}</p>
          {sel.pitch ? <Pitch key={sel.id} text={sel.pitch} /> : <p className="bkr-paper-note">No pitch yet.</p>}
          {host ? <p className="bkr-paper-note bkr-credit"><label>Nominated by{' '}
            <select value={sel.nominatedBy.id} onChange={e => onAct(() => clubSend(`${API}/pool/${sel.id}`, { nominatedBy: e.target.value }, 'PUT'), 'Nomination credited.')}>
              {members.some(m => m.id === sel.nominatedBy.id) ? null : <option value={sel.nominatedBy.id}>{sel.nominatedBy.name}</option>}
              {members.map(m => <option key={m.id} value={m.id}>{m.id === me.id ? `${m.name} (you)` : m.name}</option>)}</select></label>
            {sel.seconds?.count ? ` · seconded by ${sel.seconds.names.join(', ')}` : ''}</p>
            : <p className="bkr-paper-note">Nominated by {sel.mine ? 'you' : sel.nominatedBy.name}{sel.seconds?.count ? ` · seconded by ${sel.seconds.names.join(', ')}` : ''}</p>}
          {sel.unavailable && <p className="bkr-paper-note is-warn">{sel.type === 'comic' ? 'Not in your Comics libraries.' : 'Not in your libraries.'}</p>}
          {host && sel.blocked > 0 && <p className="bkr-paper-note is-warn">{sel.blocked} member{sel.blocked === 1 ? '' : 's'} can’t open this.</p>}
          {sel.type === 'wanted' && <p className="bkr-paper-note"><button type="button" className="bkr-link" onClick={() => onOpen(sel.wanted)}>Get or request it</button></p>}
          <div className="bkr-slip-actions">
            {sel.seconds?.count > 0 && <span className="bkr-seals" aria-hidden="true">{sel.seconds.names.slice(0, 6).map(n => <span key={n} className="bkr-seal" title={n}>{n[0]?.toUpperCase()}</span>)}</span>}
            {seconding && me.member && !sel.mine && <button type="button" className={`bkr-ink-btn${sel.seconds?.mine ? ' is-on' : ''}`} aria-pressed={!!sel.seconds?.mine}
              onClick={() => onAct(() => clubSend(`${API}/pool/${sel.id}/second`, { on: !sel.seconds?.mine }))}>{sel.seconds?.mine ? '✓ Seconded' : 'Second it'}</button>}
            {(sel.mine || host) && <button type="button" className="bkr-link" onClick={() => onAct(() => getJson(`${API}/pool/${sel.id}`, { method: 'DELETE' })).then(ok => ok && onPick(null))}>{sel.mine ? 'Withdraw' : 'Take it off the shelf'}</button>}
          </div>
        </div>
      </div>}
      {seconding && <p className="bkr-sub">Second the ones you’d like to read: each second makes a slice of the wheel bigger.</p>}
    </section>
  );
}

// A pitch, folded to three lines when it is long; "Read the whole pitch" opens it (user, 2026-12-05).
function Pitch({ text }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef(null);
  // Folded only when it is longer than three lines at this width.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return undefined;
    const check = () => setLong(el.scrollHeight > el.clientHeight + 2);
    check();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [text, open]);
  return <>
    <p ref={ref} className={`bkr-slip-pitch${open ? '' : ' is-folded'}`}>“{text}”</p>
    {(long || open) && <p><button type="button" className="bkr-link" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Show less' : 'Read the whole pitch'}</button></p>}
  </>;
}

// ── The ledger of past reads. ──
export function Ledger({ past, stamps, member, host, onOpen, onAct }) {
  const [open, setOpen] = useState(null);
  const [asking, setAsking] = useState(null);   // 'clear' | a read id: the host confirms first
  const sel = past.find(p => p.id === open) || null;
  const clear = () => onAct(() => clubSend(`${API}/history/clear`), 'The club’s history is cleared.').then(() => { setAsking(null); setOpen(null); });
  const remove = id => onAct(() => getJson(`${API}/reads/${id}`, { method: 'DELETE' }), 'Removed from the ledger.').then(() => { setAsking(null); setOpen(null); });
  return (
    <section className="bkr-section" aria-labelledby="bkr-ledger">
      <header className="bkr-head-row"><div>
        <h2 className="bkr-h2" id="bkr-ledger">The club ledger</h2>
        <p className="bkr-sub">{past.length ? `${past.length} read${past.length === 1 ? '' : 's'} together. Open one for everyone’s ratings and its questions.` : 'No past reads yet. Each read lands here when the host marks it finished.'}</p>
      </div>
      {host && past.length > 0 && asking !== 'clear' && <button type="button" className="bks-linkbtn" onClick={() => setAsking('clear')}>Clear the history…</button>}</header>
      {asking === 'clear' && <div className="bkr-confirm" role="alertdialog" aria-label="Clear the club history">
        <p>Remove all {past.length} past read{past.length === 1 ? '' : 's'}, with their ratings, questions and meetings? Members, the shelf and the current read stay. This can’t be undone.</p>
        <p className="bkc-dialog-actions"><button type="button" className="bks-btn bkr-danger" onClick={clear}>Clear the history</button><button type="button" className="bks-btn" onClick={() => setAsking(null)}>Cancel</button></p>
      </div>}
      <ol className="bkr-ledger">{past.map(p => {
        const st = stamps?.[p.id];
        return <li key={p.id}><button type="button" className={`bkr-ledger-card${open === p.id ? ' is-open' : ''}`} aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
          <span className="bkr-ledger-cover"><EntryCover entry={p.entry} onOpen={onOpen} link={false} /></span>
          <span className="bkr-ledger-title">{p.entry.title}</span>
          <span className="bkr-ledger-when">{(p.metAt || p.finishedAt) ? shortDate(p.metAt || p.finishedAt) : ''}{p.entry.type === 'comic' ? ' · comics' : ''}</span>
          <span className="bkr-ledger-stars">{p.rating.count > 0 ? <><Stars value={p.rating.average} /> <b>{p.rating.average}</b></> : <small>No ratings</small>}</span>
          {st?.stamps?.[0] && <span className="bkr-stamp">{st.stamps[0]}</span>}
        </button></li>;
      })}</ol>
      {sel && <div className="bkr-ledger-open bkc-panel">
        <p className="bkr-kicker">{sel.entry.title}</p>
        <p className="bkc-who">Chosen by {METHOD[sel.chosenBy] || sel.chosenBy} · nominated by {sel.entry.mine ? 'you' : sel.entry.nominatedBy.name}{stamps?.[sel.id] ? ` · ${stamps[sel.id].finished} of ${stamps[sel.id].eligible} finished` : ''}</p>
        {stamps?.[sel.id]?.stamps?.length > 1 && <p className="bkr-stamps">{stamps[sel.id].stamps.map(s => <span key={s} className="bkr-stamp is-inline">{s}</span>)}</p>}
        {sel.rating.marks?.length > 0 && <ul className="bkr-marks" aria-label="Everyone’s ratings">{sel.rating.marks.map((x, i) => <li key={i}>
          <span>{x.name}</span>{x.dnr ? <small>Didn’t read it</small> : <><Stars value={x.stars} /> <b>{x.stars}</b></>}</li>)}</ul>}
        {sel.rating.lines.length > 0 && <ul className="bkr-lines">{sel.rating.lines.map((l, i) => <li key={i}><Stars value={l.stars} /> <q>{l.line}</q> <small>— {l.name}</small></li>)}</ul>}
        {member && <RateRead read={sel} onAct={onAct} />}
        {sel.questions && <Questions questions={sel.questions} />}
        {host && (asking === sel.id ? <div className="bkr-confirm" role="alertdialog" aria-label="Remove this read">
          <p>Remove <i>{sel.entry.title}</i> from the ledger, with its ratings, questions and meetings? This can’t be undone.</p>
          <p className="bkc-dialog-actions"><button type="button" className="bks-btn bkr-danger" onClick={() => remove(sel.id)}>Remove it</button><button type="button" className="bks-btn" onClick={() => setAsking(null)}>Cancel</button></p>
        </div> : <p><button type="button" className="bks-linkbtn" onClick={() => setAsking(sel.id)}>Remove from the ledger…</button></p>)}
      </div>}
    </section>
  );
}

// ── Brass on the wall: milestones earned are engraved brass plates screwed to the panelling; those ahead are the
// pale marks where a plate will hang, with how far along (user, 2026-12-05: "should look like brass on the wall"). ──
export function Plaques({ milestones }) {
  const list = [...milestones.filter(m => m.earned), ...milestones.filter(m => !m.earned)];
  return (
    <section className="bkr-section" aria-labelledby="bkr-plaques">
      <header className="bkr-head-row"><div><h2 className="bkr-h2" id="bkr-plaques">Brass on the wall</h2>
        <p className="bkr-sub">{milestones.filter(m => m.earned).length} of {milestones.length} earned. The bare marks are plates still to come.</p></div></header>
      <div className="bkr-wall">
        <span className="bkr-wall-rail" aria-hidden="true" />
        <ul className="bkr-plaques">{list.map(m => <li key={m.key} className={m.earned ? 'is-earned' : 'is-ahead'}>
          {m.earned && <span className="bkr-screws" aria-hidden="true"><i /><i /><i /><i /></span>}
          <span className="bks-sr-only">{m.earned ? 'Earned: ' : 'Not yet: '}</span>
          <b>{m.name}</b>
          <span className="bkr-plaque-how">{m.how}</span>
          {!m.earned && m.need > 1 && <span className="bkr-plaque-bar" role="img" aria-label={`${Math.round(m.have / m.need * 100)}%`}><i style={{ width: `${Math.round(m.have / m.need * 100)}%` }} /></span>}
        </li>)}</ul>
        <span className="bkr-wall-skirting" aria-hidden="true" />
      </div>
    </section>
  );
}

// ── The members, as bookplates (user, 2026-12-05: the bookplates and the roll in one section). ──
// Every member has a plate from the day they join; its lines grow with every read. Hosts remove members from here.
export function Members({ members, plates, me, host, onRemove, children }) {
  const byId = new Map((plates || []).map(p => [p.id, p]));
  return (
    <section className="bkr-section bkr-members-plates" aria-labelledby="bkr-plates">
      <header className="bkr-head-row"><div><h2 className="bkr-h2" id="bkr-plates">The members</h2>
        <p className="bkr-sub">{members.length} member{members.length === 1 ? '' : 's'}. Each ex libris grows with every read. Hosts: admins, and members marked Club host in Settings › People.</p></div></header>
      <ul className="bkr-plates">{members.map(m => {
        const p = byId.get(m.id), you = m.id === me.id;
        return <li key={m.id} className="bkr-paper">
          {host && !m.host && <button type="button" className="bkr-plate-remove" aria-label={`Remove ${m.name} from the club`} title="Remove from the club" onClick={() => onRemove(m)}>×</button>}
          <small>Ex libris</small>
          <b>{m.name}{you ? ' (you)' : ''}</b>
          {m.host && <em className="bkr-plate-host">Host</em>}
          {p?.reads ? <>
            <span>{p.reads} read{p.reads === 1 ? '' : 's'} · {p.finished} finished</span>
            <span>{p.chosen ? `${p.chosen} pick${p.chosen === 1 ? '' : 's'} chosen` : 'No picks chosen yet'}{p.seconds ? ` · ${p.seconds} second${p.seconds === 1 ? '' : 's'}` : ''}</span>
          </> : <span>{p?.since ? `Joined ${monthYear(p.since)}` : 'New to the club'}</span>}
          {p?.reads > 0 && <i>{p.badge}</i>}
        </li>;
      })}</ul>
      {children}
    </section>
  );
}

// ── A year ago this week. ──
export function Memory({ memory }) {
  return (
    <aside className="bkr-memory">
      <span className="bkr-memory-n" aria-hidden="true">{memory.years}</span>
      <p><b>{memory.years === 1 ? 'A year ago' : `${memory.years} years ago`} this week</b> the club met for <i>{memory.title}</i>{memory.line ? <>. {memory.line.name} gave it {memory.line.stars} star{memory.line.stars === 1 ? '' : 's'}: “{memory.line.line}”</> : '.'}</p>
    </aside>
  );
}
