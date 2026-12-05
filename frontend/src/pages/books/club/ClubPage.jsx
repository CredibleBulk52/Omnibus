import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson, authorLine } from '../booksApi';
import { BookCover } from '../BookCard';
import { BkTitle, BkLoading, BkError } from '../ui';
import { BookTile, BookCard, useRequested } from '../discover/discoverParts';
import Wheel from './Wheel';
import FindBook from './FindBook';
import { ClubProgress, Stars, RateRead, Questions } from './ClubReading';
import { CLUB_CHANGED, clubSend } from './Nominate';
import './club.css';

// ─── The book club (2026-12-05; claude/BOOKS_CLUB_PLAN.md, stage 1) ───
// One club. The current book and the next meeting at the top; then choosing the next book (the wheel by default, or a
// vote); then the pool of nominations; then the members. The host (an admin, or a member with the Club host mark in
// Settings › People) runs the wheel and the vote and sets meetings. Meetings happen on Discord (the club's link).
const API = '/api/bookshelf/club';
const METHOD = { wheel: 'the wheel', vote: 'a vote', host: 'the host', 'vote, tie settled by the wheel': 'a vote (the wheel settled a tie)' };
const RSVP = [['going', 'Going'], ['maybe', 'Maybe'], ['no', 'Can’t make it']];
const when = iso => new Date(iso).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function fromNow(iso, now = Date.now()) {
  const ms = Date.parse(iso) - now, rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const abs = Math.abs(ms);
  if (abs < 3600000) return ms > -3 * 3600000 && ms <= 0 ? 'now' : rtf.format(Math.round(ms / 60000), 'minute');
  if (abs < 86400000 * 2) return rtf.format(Math.round(ms / 3600000), 'hour');
  return rtf.format(Math.round(ms / 86400000), 'day');
}
// <input type="datetime-local"> values, in the reader's own time zone.
const localInput = d => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const isLink = p => /^https?:\/\//i.test(p || '');

export default function ClubPage({ canDownload: allowed = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [openCard, setCard] = useState(null);
  const setOpenCard = w => setCard(w ? { ...w, noClub: true } : null);   // already the club's: no Nominate on its card
  const [requested, addRequested] = useRequested(null);
  const seen = useRef(null);
  const [spin, setSpin] = useState({ n: 0, round: null });
  const [finding, setFinding] = useState(false);
  const load = useCallback(async (quiet = false) => {
    try {
      const d = await getJson(API);
      // A wheel spun by the host while this page is open spins here too.
      const r = d.round;
      // (Also this member's own spin, and a tied vote settled by the wheel.)
      if (seen.current && (r?.method === 'wheel' || r?.tied || r?.weighting === 'votes') && r.status === 'done' && r.id !== seen.current && Date.now() - Date.parse(r.closedAt) < 120000) setSpin(s => ({ n: s.n + 1, round: r.id }));
      seen.current = r?.id || '-';
      setData(d); setError('');
    } catch (e) { if (!quiet) setError(e.message); }
  }, []);
  useEffect(() => { load(); document.title = 'Book Club · Omnibus'; }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(true); }, 20000);
    const again = () => load(true);
    window.addEventListener(CLUB_CHANGED, again);
    return () => { clearInterval(t); window.removeEventListener(CLUB_CHANGED, again); };
  }, [load]);
  async function act(fn, done = '') {
    setNote('');
    try { await fn(); if (done) setNote(done); await load(); return true; } catch (e) { setNote(e.message); return false; }
  }
  if (error) return <div className="bks-wrap"><BkError onRetry={() => load()}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap"><BkLoading label="Opening the book club…" /></div>;
  const { club, me, members, current, next, meeting, round, pool, past } = data;
  const host = me.host;
  return (
    <div className="bks-wrap bkc-page">
      <BkTitle eyebrow="Book Club" title={club.name} icon="club"
        note={`${members.length} member${members.length === 1 ? '' : 's'}${club.place ? ' · meets on ' + (isLink(club.place) && /discord/i.test(club.place) ? 'Discord' : 'the link below') : ''}`} />
      {host && <ClubSettings club={club} onSaved={() => load()} />}
      {/* Stage 2 (user, 2026-12-05): members are added by a host. */}
      {!me.member && <p className="bkc-banner">You’re not in the club yet. Ask a host ({members.filter(m => m.host).map(m => m.name).join(', ') || 'an admin'}) to add you; until then you can look around.</p>}
      {note && <p className="bkc-note" role="status">{note}</p>}

      <div className="bkc-top">
        <section className="bkc-panel bkc-now" aria-labelledby="bkc-now">
          <p className="bks-kicker" id="bkc-now">Now reading</p>
          {current ? <ReadCard read={current} host={host} member={me.member} onOpen={setOpenCard} onAct={act} /> : (
            <p className="bkc-empty">No book yet. {pool.length >= 2 ? (host ? 'Spin the wheel below.' : 'The host will spin the wheel.') : 'Nominate a few books first.'}</p>)}
          {next && <div className="bkc-next"><p className="bks-kicker">Up next</p><ReadCard read={next} host={host} small onOpen={setOpenCard} onAct={act} /></div>}
        </section>
        <MeetingPanel meeting={meeting} club={club} host={host} member={me.member} hasBook={!!(current || next)} onAct={act} />
        {me.member && current?.entry.type === 'book' && data.progress && <ClubProgress progress={data.progress} sharing={me.sharing} onAct={act} />}
      </div>

      <Choose round={round} pool={pool} club={club} host={host} me={me} spin={spin} blocked={!!(current && next)} onAct={act} onSpin={id => setSpin(s => ({ n: s.n + 1, round: id }))} />

      <section className="bkc-section" aria-labelledby="bkc-pool">
        <header className="bkc-section-head">
          <h2 className="bks-h2" id="bkc-pool">The pool <small>{pool.length} book{pool.length === 1 ? '' : 's'}</small></h2>
          <p className="bks-note">Nominate from a book’s ⋮ menu or its page, or from <Link to="/books/discover">Discover</Link>. {club.poolLimit == null ? `You have ${me.nominations} in the pool.` : `You have ${me.nominations} of ${club.poolLimit}.`}{club.weighting === 'seconds' ? ' Second the books you would like to read: each second makes a book’s slice of the wheel bigger.' : ''}</p>
          {me.member && <p><button type="button" className="bks-btn bks-btn-primary bkc-find-btn" onClick={() => setFinding(true)}>Find a book to nominate</button></p>}
        </header>
        {finding && <FindBook pool={pool} left={club.poolLimit == null ? Infinity : club.poolLimit - me.nominations} onClose={() => setFinding(false)} />}
        {pool.length === 0 ? <p className="bkc-empty">The pool is empty. Nominate a book you would like the club to read.</p> : (
          <ol className="bkc-pool">{pool.map(e => <li key={e.id} className={e.unavailable ? 'is-unavailable' : ''}>
            <EntryCover entry={e} onOpen={setOpenCard} />
            <div className="bkc-pool-copy">
              <strong>{e.title}</strong>
              <span className="bkc-by">{e.book ? authorLine(e.book.authors) : (e.wanted?.authors || []).join(', ')}</span>
              {e.type === 'wanted' && <span className="bkc-tag">Not in the library yet</span>}
              {e.unavailable && <span className="bkc-tag">Not in your libraries</span>}
              {e.pitch && <q className="bkc-pitch">{e.pitch}</q>}
              <span className="bkc-who">Nominated by {e.mine ? 'you' : e.nominatedBy.name}{club.weighting === 'seconds' && e.seconds?.count > 0 ? ` · seconded by ${e.seconds.names.join(', ')}` : ''}</span>
              {club.weighting === 'seconds' && me.member && !e.mine && <button type="button" className={`bks-linkbtn bkc-second${e.seconds?.mine ? ' is-on' : ''}`} aria-pressed={!!e.seconds?.mine}
                onClick={() => act(() => clubSend(`${API}/pool/${e.id}/second`, { on: !e.seconds?.mine }))}>{e.seconds?.mine ? '✓ Seconded · take it back' : 'Second it'}</button>}
              {host && e.blocked > 0 && <span className="bkc-warn">{e.blocked} member{e.blocked === 1 ? '' : 's'} can’t open this book</span>}
              {(e.mine || host) && <button type="button" className="bks-linkbtn" onClick={() => act(() => getJson(`${API}/pool/${e.id}`, { method: 'DELETE' }))}>{e.mine ? 'Withdraw' : 'Remove'}</button>}
            </div>
          </li>)}</ol>
        )}
      </section>

      <section className="bkc-section bkc-members" aria-labelledby="bkc-members">
        <h2 className="bks-h2" id="bkc-members">Members</h2>
        <ul>{members.map(m => <li key={m.id}><span className="bkc-avatar" aria-hidden="true">{m.name[0]?.toUpperCase()}</span>{m.name}{m.host && <small>host</small>}
          {host && !m.host && <button type="button" className="bkc-remove" aria-label={`Remove ${m.name} from the club`} title="Remove from the club"
            onClick={() => act(() => getJson(`${API}/members/${encodeURIComponent(m.id)}`, { method: 'DELETE' }), `${m.name} is no longer in the club.`)}>×</button>}</li>)}</ul>
        {host && <AddMember others={data.others || []} onAdd={uid => act(() => clubSend(`${API}/members`, { userId: uid }), 'Added to the club.')} />}
        {me.member && !host && <button type="button" className="bks-linkbtn" onClick={() => act(() => clubSend(`${API}/membership`, { member: false }), 'You left the club.')}>Leave the club</button>}
        {host && <p className="bks-note">Hosts: admins, and members marked Club host in Settings › People. Removing someone withdraws their nominations and their RSVPs to coming meetings.</p>}
      </section>

      {past.length > 0 && <section className="bkc-section" aria-labelledby="bkc-past">
        <h2 className="bks-h2" id="bkc-past">Past reads</h2>
        <ol className="bkc-past">{past.map(p => <li key={p.id}><EntryCover entry={p.entry} onOpen={setOpenCard} /><span className="bkc-past-copy"><strong>{p.entry.title}</strong>
          <small>{(p.metAt || p.finishedAt) ? new Date(p.metAt || p.finishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''} · chosen by {METHOD[p.chosenBy] || p.chosenBy} · nominated by {p.entry.mine ? 'you' : p.entry.nominatedBy.name}</small>
          {p.rating.count > 0 && <span className="bkc-avg"><Stars value={p.rating.average} /> {p.rating.average} <small>({p.rating.count} rating{p.rating.count === 1 ? '' : 's'})</small></span>}
          {me.member && <RateRead read={p} onAct={act} compact />}
          {p.rating.lines.length > 0 && <details className="bkc-lines"><summary>What members said ({p.rating.lines.length})</summary>
            <ul>{p.rating.lines.map((l, i) => <li key={i}><Stars value={l.stars} /> <q>{l.line}</q> <small>— {l.name}</small></li>)}</ul></details>}
          {p.questions && <Questions questions={p.questions} />}</span></li>)}</ol>
      </section>}

      {openCard && <BookCard item={openCard} canDownload={!!(data.canDownload || allowed)} onClose={() => setOpenCard(null)}
        requested={requested.has(String(openCard.title).toLowerCase())} onRequested={addRequested} />}
    </div>
  );
}

function EntryCover({ entry, onOpen }) {
  if (entry.type === 'book' && !entry.unavailable) return <Link className="bkc-cover" to={`/books/book/${encodeURIComponent(entry.book.id)}`}><BookCover book={entry.book} /></Link>;
  if (entry.type === 'book') return <span className="bkc-cover is-unavailable" title="Not in your libraries"><BookCover book={entry.book} /></span>;
  if (entry.type === 'wanted') return <div className="bkc-cover bkc-cover-wanted"><BookTile item={entry.wanted} onOpen={onOpen} /></div>;
  return <span className="bkc-cover" />;
}

function AddMember({ others, onAdd }) {
  const [pick, setPick] = useState('');
  if (!others.length) return <p className="bks-note">Everyone who uses the Books side is in the club.</p>;
  return <form className="bkc-add" onSubmit={e => { e.preventDefault(); if (pick) { onAdd(pick); setPick(''); } }}>
    <label className="bkc-field"><span>Add a member</span><select value={pick} onChange={e => setPick(e.target.value)}>
      <option value="">Choose someone…</option>{others.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
    <button type="submit" className="bks-btn" disabled={!pick}>Add</button>
  </form>;
}

function ReadCard({ read, host, member = false, small = false, onOpen, onAct }) {
  const e = read.entry;
  return (
    <div className={`bkc-read${small ? ' is-small' : ''}`}>
      <EntryCover entry={e} onOpen={onOpen} />
      <div className="bkc-read-copy">
        {e.type === 'book' && !e.unavailable ? <Link className="bkc-read-title" to={`/books/book/${encodeURIComponent(e.book.id)}`}>{e.title}</Link> : <strong className="bkc-read-title">{e.title}</strong>}
        <span className="bkc-by">{e.book ? authorLine(e.book.authors) : (e.wanted?.authors || []).join(', ')}</span>
        {!small && <span className="bkc-who">Chosen by {METHOD[read.chosenBy] || read.chosenBy} · nominated by {e.mine ? 'you' : e.nominatedBy.name}</span>}
        {!small && e.pitch && <q className="bkc-pitch">{e.pitch}</q>}
        {e.type === 'wanted' && <span className="bkc-tag">Not in the library yet — <button type="button" className="bks-linkbtn" onClick={() => onOpen(e.wanted)}>get or request it</button></span>}
        {e.unavailable && <span className="bkc-tag">Not in your libraries</span>}
        {!small && e.type === 'book' && !e.unavailable && e.book.formats?.length > 0 && <Link className="bks-btn bks-btn-primary bkc-read-btn" to={`/books/read/${encodeURIComponent(e.book.id)}`}>Read</Link>}
        {host && <span className="bkc-host-actions">
          {read.status === 'current' && <button type="button" className="bks-linkbtn" onClick={() => onAct(() => clubSend(`/api/bookshelf/club/reads/${read.id}/finish`), 'Marked as finished.')}>We’ve finished it</button>}
          {!read.meetings && <button type="button" className="bks-linkbtn" onClick={() => onAct(() => clubSend(`/api/bookshelf/club/reads/${read.id}/undo`), 'Put back in the pool.')}>Put back in the pool</button>}
        </span>}
        {/* Stage 2: ratings (members), Mortimer's discussion questions (hosts ask; everyone sees). */}
        {!small && read.status === 'current' && member && <RateRead read={read} onAct={onAct} />}
        {!small && read.status === 'current' && (read.questions || host) && <Questions questions={read.questions} readId={read.id} host={host} onAct={onAct} hasText={e.type === 'book'} />}
      </div>
    </div>
  );
}

function MeetingPanel({ meeting, club, host, member, hasBook, onAct }) {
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
    const ok = await onAct(() => (meeting ? clubSend(`/api/bookshelf/club/meetings/${meeting.id}`, body, 'PUT') : clubSend('/api/bookshelf/club/meetings', body)), meeting ? 'Meeting changed.' : 'Meeting set.');
    if (ok) setEditing(false);
  }
  async function calendar() {
    const r = await fetch(`/api/bookshelf/club/meetings/${meeting.id}/ics`);
    if (!r.ok) return;
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a'); a.href = url; a.download = 'book-club-meeting.ics'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="bkc-panel bkc-meeting" aria-labelledby="bkc-meeting">
      <p className="bks-kicker" id="bkc-meeting">Next meeting</p>
      {editing ? <form className="bkc-form" onSubmit={save}>
        <label className="bkc-field"><span>When</span><input type="datetime-local" required value={form.startsAt} onChange={e => setForm(f => ({ ...f, startsAt: e.target.value }))} /></label>
        <label className="bkc-field"><span>Where <small>(a Discord link, or a place)</small></span><input value={form.place} maxLength={500} onChange={e => setForm(f => ({ ...f, place: e.target.value }))} /></label>
        <label className="bkc-field"><span>Notes <small>(optional)</small></span><textarea rows={2} maxLength={2000} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} /></label>
        <p className="bkc-dialog-actions"><button type="submit" className="bks-btn bks-btn-primary">{meeting ? 'Save' : 'Set the meeting'}</button><button type="button" className="bks-btn" onClick={() => setEditing(false)}>Cancel</button></p>
      </form> : meeting ? <>
        <p className="bkc-when"><strong>{when(meeting.startsAt)}</strong><span className="bkc-countdown">{fromNow(meeting.startsAt)}</span></p>
        {meeting.title && <p className="bkc-about">On <em>{meeting.title}</em></p>}
        {meeting.place && (isLink(meeting.place) ? <a className="bks-btn bks-btn-primary bkc-join" href={meeting.place} target="_blank" rel="noreferrer noopener">{/discord/i.test(meeting.place) ? 'Join on Discord' : 'Join the meeting'} ↗</a>
          : <p className="bkc-place">{meeting.place}</p>)}
        {meeting.notes && <p className="bkc-notes">{meeting.notes}</p>}
        {member && <div className="bkc-rsvp" role="group" aria-label="Are you coming?">
          {RSVP.map(([a, label]) => <button key={a} type="button" className={`bks-btn${meeting.mine === a ? ' is-on' : ''}`} aria-pressed={meeting.mine === a}
            onClick={() => onAct(() => clubSend(`/api/bookshelf/club/meetings/${meeting.id}/rsvp`, { answer: meeting.mine === a ? null : a }, 'PUT'))}>{label}</button>)}
        </div>}
        {meeting.rsvp.going.length > 0 && <p className="bkc-who">Going: {meeting.rsvp.going.map(x => x.name).join(', ')}{meeting.rsvp.maybe.length ? ` · maybe: ${meeting.rsvp.maybe.map(x => x.name).join(', ')}` : ''}</p>}
        <p className="bkc-links"><button type="button" className="bks-linkbtn" onClick={calendar}>Add to calendar</button>
          {host && <><button type="button" className="bks-linkbtn" onClick={begin}>Change</button>
            <button type="button" className="bks-linkbtn" onClick={() => onAct(() => getJson(`/api/bookshelf/club/meetings/${meeting.id}`, { method: 'DELETE' }), 'Meeting removed.')}>Remove</button></>}</p>
      </> : <>
        <p className="bkc-empty">No meeting set yet.</p>
        {host && <button type="button" className="bks-btn" onClick={begin} disabled={!hasBook} title={hasBook ? undefined : 'Choose a book first'}>Set the next meeting</button>}
      </>}
    </section>
  );
}

// How the wheel's slices are sized (optional; equal by default). The server draws with the same weights.
const WEIGHTINGS = [['equal', 'Equal'], ['fair', 'A fair share per member'], ['seconds', 'Bigger with each second']];
const HOW = { fair: 'Each member’s books share one member’s part of the wheel.', seconds: 'Each second adds a book’s worth to its slice.', votes: 'Each vote adds a book’s worth to its slice.' };
function weightsOf(list, how) {
  if (how === 'fair') { const n = {}; for (const e of list) n[e.nominatedBy?.id] = (n[e.nominatedBy?.id] || 0) + 1; return list.map(e => 1 / n[e.nominatedBy?.id]); }
  if (how === 'seconds') return list.map(e => 1 + (e.seconds?.count || 0));
  return list.map(() => 1);
}
function Shares({ entries, how }) {
  const total = entries.reduce((a, e) => a + (e.weight ?? 1), 0) || 1;
  return <div className="bkc-shares">
    {HOW[how] && <p className="bks-note">{HOW[how]}</p>}
    <ul>{entries.map(e => <li key={e.id}><span>{e.title}</span><b>{Math.round(((e.weight ?? 1) / total) * 100)}%</b></li>)}</ul>
  </div>;
}

function Choose({ round, pool, club, host, me, spin, blocked, onAct, onSpin }) {
  const open = round?.status === 'open' ? round : null;
  const [method, setMethod] = useState(club.method);
  const [left, setLeft] = useState(new Set());
  const [closes, setCloses] = useState(() => { const d = new Date(Date.now() + 3 * 86400000); d.setHours(20, 0, 0, 0); return localInput(d); });
  const [ballot, setBallot] = useState(null);
  const [showResult, setShowResult] = useState(true);
  const [weighting, setWeighting] = useState(club.weighting || 'equal');
  const [settle, setSettle] = useState(club.voteSettle || 'top');
  // Previewing the next wheel, against the round shown when the host asked (a new round ends it).
  const [previewOf, setPreviewOf] = useState(null);
  const preview = previewOf !== null && previewOf === (round?.id || '-');
  const setPreview = on => setPreviewOf(on ? (round?.id || '-') : null);
  useEffect(() => { setBallot(open ? new Set(open.myVotes || []) : null); }, [open?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (spin.n) { setShowResult(false); setPreviewOf(null); } }, [spin.n]);
  useEffect(() => { setWeighting(club.weighting || 'equal'); setSettle(club.voteSettle || 'top'); }, [club.weighting, club.voteSettle]);
  const onWheel = pool.filter(e => !left.has(e.id));
  const weights = weightsOf(onWheel, weighting);
  // The wheel shows the last spin (to replay it), else the books that would go on it (sized as the host has chosen).
  const last = !preview && round?.status === 'done' && (round.method === 'wheel' || round.tied || round.weighting === 'votes') ? round : null;
  const wheelEntries = last ? (round.tied ? round.entries.filter(e => round.tied.includes(e.id)) : round.entries.map((e, i) => ({ ...e, weight: round.weights?.[i] ?? 1 })))
    : onWheel.map((e, i) => ({ id: e.id, title: e.title, weight: weights[i] }));
  const sized = wheelEntries.some(e => (e.weight ?? 1) !== (wheelEntries[0].weight ?? 1));
  const canSecond = club.weighting === 'seconds' || pool.some(e => e.seconds?.count);
  const pickWeighting = w => { setWeighting(w); setPreview(true); };
  const chosenIndex = last ? wheelEntries.findIndex(e => e.id === last.chosen) : null;
  const chosenTitle = last ? round.entries.find(e => e.id === last.chosen)?.title : null;
  async function start() {
    if (method === 'wheel') {
      const ok = await onAct(() => clubSend('/api/bookshelf/club/rounds', { method: 'wheel', exclude: [...left], weighting }));
      if (ok) setLeft(new Set());
    } else {
      await onAct(() => clubSend('/api/bookshelf/club/rounds', { method: 'vote', exclude: [...left], closesAt: new Date(closes).toISOString(), settle }), 'The vote is open.');
    }
  }
  return (
    <section className="bkc-section bkc-choose" aria-labelledby="bkc-choose">
      <header className="bkc-section-head">
        <h2 className="bks-h2" id="bkc-choose">{open ? 'Vote for the next book' : 'Choose the next book'}</h2>
        {open && <p className="bks-note">Tick every book you would be happy to read. The vote closes {when(open.closesAt)} ({fromNow(open.closesAt)}); {open.voters} member{open.voters === 1 ? ' has' : 's have'} voted. {open.weighting === 'votes' ? 'When it closes, a wheel sized by the votes chooses (a book with no votes is left off).' : 'The most votes wins; a tie goes to the wheel.'}</p>}
      </header>
      {open ? <>
        <ul className="bkc-ballot">{open.entries.map(e => <li key={e.id}><label>
          <input type="checkbox" disabled={!me.member} checked={!!ballot?.has(e.id)} onChange={() => setBallot(b => { const s = new Set(b); if (s.has(e.id)) s.delete(e.id); else s.add(e.id); return s; })} />
          <span><strong>{e.title}</strong>{e.author && <small> · {e.author}</small>}</span></label></li>)}</ul>
        <p className="bkc-dialog-actions">
          {me.member && <button type="button" className="bks-btn bks-btn-primary" onClick={() => onAct(() => clubSend(`/api/bookshelf/club/rounds/${open.id}/votes`, { poolIds: [...(ballot || [])] }, 'PUT'), 'Your vote is in.')}>
            {open.myVotes?.length ? 'Change my vote' : 'Vote'}</button>}
          {host && <><button type="button" className="bks-btn" onClick={() => onAct(() => clubSend(`/api/bookshelf/club/rounds/${open.id}/close`))}>Close the vote now</button>
            <button type="button" className="bks-linkbtn" onClick={() => onAct(() => clubSend(`/api/bookshelf/club/rounds/${open.id}/close`, { cancel: true }), 'The vote is cancelled.')}>Cancel the vote</button></>}
        </p>
      </> : <div className="bkc-choose-body">
        {wheelEntries.length >= 2 ? <Wheel entries={wheelEntries} chosen={spin.n || showResult ? chosenIndex : null} roundId={last?.id} spin={spin.n} onSpun={() => setShowResult(true)} /> : <div className="bkc-wheel-empty">The wheel needs at least two books in the pool.</div>}
        <div className="bkc-choose-copy">
          {sized && <Shares entries={wheelEntries} how={last ? (round.weighting || 'equal') : weighting} />}
          {last && showResult && <p className="bkc-result" role="status">{round.tied ? 'The vote was tied, so the wheel chose' : round.weighting === 'votes' ? 'The wheel, sized by the votes, chose' : 'The wheel chose'} <strong>{chosenTitle}</strong>.
            <button type="button" className="bks-linkbtn" onClick={() => onSpin(last.id)}>Replay the spin</button>
            {host && !blocked && onWheel.length >= 2 && <button type="button" className="bks-linkbtn" onClick={() => setPreview(true)}>Show the next wheel</button>}</p>}
          {round?.status === 'done' && round.method === 'vote' && round.counts && <p className="bks-note">Last vote: {round.entries.map(e => `${e.title} ${round.counts[e.id] || 0}`).join(' · ')}</p>}
          {host ? (blocked ? <p className="bks-note">The current and next books are both chosen. Mark the current one finished to choose another.</p> : <>
            <div className="bkc-method" role="radiogroup" aria-label="How to choose">
              {[['wheel', 'Spin the wheel'], ['vote', 'Hold a vote']].map(([m, label]) => <label key={m} className={method === m ? 'is-on' : ''}>
                <input type="radio" name="bkc-method" checked={method === m} onChange={() => setMethod(m)} />{label}</label>)}
            </div>
            {method === 'wheel' ? <label className="bkc-field"><span>Slices</span><select value={weighting} onChange={e => pickWeighting(e.target.value)}>
              {WEIGHTINGS.filter(([w]) => w !== 'seconds' || canSecond || weighting === 'seconds').map(([w, label]) => <option key={w} value={w}>{label}</option>)}</select></label>
              : <label className="bkc-field"><span>When the vote closes</span><select value={settle} onChange={e => setSettle(e.target.value)}>
                <option value="top">The most votes wins</option><option value="wheel">A wheel sized by the votes chooses</option></select></label>}
            {pool.length > 2 && <details className="bkc-leave"><summary>Leave books out ({left.size})</summary>
              <ul>{pool.map(e => <li key={e.id}><label><input type="checkbox" checked={!left.has(e.id)} onChange={() => setLeft(s => { const x = new Set(s); if (x.has(e.id)) x.delete(e.id); else x.add(e.id); return x; })} /> {e.title}</label></li>)}</ul>
            </details>}
            {method === 'vote' && <label className="bkc-field"><span>The vote closes</span><input type="datetime-local" value={closes} onChange={e => setCloses(e.target.value)} /></label>}
            <button type="button" className="bks-btn bks-btn-primary bkc-go" disabled={onWheel.length < 2} onClick={start}>{method === 'wheel' ? 'Spin the wheel' : 'Open the vote'}</button>
            <p className="bks-note">{onWheel.length} book{onWheel.length === 1 ? '' : 's'} {method === 'wheel' ? 'on the wheel' : 'on the ballot'}. The server draws the book, so it is fair; everyone sees the result.</p>
          </>) : <p className="bks-note">The host spins the wheel or opens a vote. {pool.length} book{pool.length === 1 ? '' : 's'} in the pool.</p>}
        </div>
      </div>}
    </section>
  );
}

function ClubSettings({ club, onSaved }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(club);
  const [error, setError] = useState('');
  useEffect(() => { if (open) setForm(club); }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps
  async function save(e) {
    e.preventDefault(); setError('');
    try { await clubSend('/api/bookshelf/club/settings', { name: form.name, place: form.place, poolLimit: form.poolLimit == null ? null : Number(form.poolLimit), method: form.method, plan: !!form.plan, weighting: form.weighting || 'equal', voteSettle: form.voteSettle || 'top' }, 'PUT'); setOpen(false); onSaved(); }
    catch (e2) { setError(e2.message); }
  }
  return <div className="bkc-settings-wrap">
    <button type="button" className="bks-linkbtn bkc-settings-btn" onClick={() => setOpen(o => !o)} aria-expanded={open}>⚙ Club settings</button>
    {open && <form className="bkc-panel bkc-settings bkc-form" onSubmit={save}>
      <label className="bkc-field"><span>Club name</span><input value={form.name} maxLength={80} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></label>
      <label className="bkc-field"><span>Where you meet <small>(your Discord link)</small></span><input value={form.place} maxLength={500} placeholder="https://discord.gg/…" onChange={e => setForm(f => ({ ...f, place: e.target.value }))} /></label>
      <div className="bkc-field"><span>Books each member may have in the pool</span>
        <span className="bkc-limit">{form.poolLimit != null && <input type="number" min={1} max={20} value={form.poolLimit} aria-label="Books each member may have in the pool" onChange={e => setForm(f => ({ ...f, poolLimit: e.target.value }))} />}
          <label className="bkc-check-inline"><input type="checkbox" checked={form.poolLimit == null} onChange={e => setForm(f => ({ ...f, poolLimit: e.target.checked ? null : 3 }))} /> No limit</label></span></div>
      <label className="bkc-field"><span>Choose books with</span><select value={form.method} onChange={e => setForm(f => ({ ...f, method: e.target.value }))}><option value="wheel">The wheel</option><option value="vote">A vote</option></select></label>
      <label className="bkc-field"><span>The wheel’s slices <small>(the host can change it for each spin)</small></span><select value={form.weighting || 'equal'} onChange={e => setForm(f => ({ ...f, weighting: e.target.value }))}>
        <option value="equal">Equal</option><option value="fair">A fair share per member</option><option value="seconds">Bigger with each second (members can second books)</option></select></label>
      <label className="bkc-field"><span>When a vote closes</span><select value={form.voteSettle || 'top'} onChange={e => setForm(f => ({ ...f, voteSettle: e.target.value }))}>
        <option value="top">The most votes wins</option><option value="wheel">A wheel sized by the votes chooses</option></select></label>
      <label className="bkc-check"><input type="checkbox" checked={!!form.plan} onChange={e => setForm(f => ({ ...f, plan: e.target.checked }))} />
        <span>Reading plan <small>Each member sees how many minutes a day finish the book by the meeting.</small></span></label>
      <p className="bks-note">Hosts: admins, and members marked Club host in Settings › People.</p>
      {error && <p className="bks-dialog-error" role="alert">{error}</p>}
      <p className="bkc-dialog-actions"><button type="submit" className="bks-btn bks-btn-primary">Save</button><button type="button" className="bks-btn" onClick={() => setOpen(false)}>Cancel</button></p>
    </form>}
  </div>;
}
