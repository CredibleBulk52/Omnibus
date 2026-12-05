import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getJson } from '../booksApi';
import { BkLoading, BkError } from '../ui';
import { BookCard, useRequested } from '../discover/discoverParts';
import Wheel from './Wheel';
import FindBook from './FindBook';
import { CLUB_CHANGED, clubSend } from './Nominate';
import { Banner, Ticket, Charter, Lectern, Shelf, Ledger, Plaques, Members, Memory, when, fromNow, localInput } from './ClubRoom';
import './club.css';
import './clubRoom.css';

// ─── The book club (2026-12-05; claude/BOOKS_CLUB_PLAN.md; redesigned as the Club Room, claude/CLUB_ACROSS_SIDES.md) ───
// One club, books and comics. The banner and the brass ticket for the next gathering; the founding charter for a new
// club; the read on the lectern; the nomination shelf; the wheel on its felt (or the vote); then what the club gathers
// over time: a memory, the ledger, brass plaques, bookplates; the roll of members. The host (an admin, or a member with
// the Club host mark in Settings › People) runs the wheel and the vote and sets meetings. Meetings happen on Discord.
const API = '/api/bookshelf/club';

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
  const [settings, setSettings] = useState(false);
  const [picked, setPicked] = useState(null);
  // Two tabs (user, 2026-12-05: less on one page): the room, and the club's history and members (?tab=history).
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'history' ? 'history' : 'room';
  const goTab = t => setParams(t === 'history' ? { tab: 'history' } : {}, { replace: true });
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
  if (!data) return <div className="bks-wrap"><BkLoading label="Opening the club room…" /></div>;
  const { club, me, members, current, next, meeting, round, pool, past } = data;
  const room = data.room || { volume: 1, meetingNumber: 1, held: 0, reads: 0, stamps: {}, milestones: [], plates: [], charter: null, memory: null };
  const host = me.host;
  const grown = room.held > 0 || room.reads > 0;
  return (
    <div className="bks-wrap bkc-page bkr-room">
      <header className="bkr-top">
        <Banner club={club} members={members} room={room} host={host} onSettings={() => setSettings(o => !o)} />
        <Ticket meeting={meeting} club={club} host={host} member={me.member} hasBook={!!(current || next)} onAct={act} />
      </header>
      {host && settings && <ClubSettings club={club} onClose={() => setSettings(false)} onSaved={() => { setSettings(false); load(); }} />}
      {/* Stage 2 (user, 2026-12-05): members are added by a host. */}
      {!me.member && <p className="bkc-banner">You’re not in the club yet. Ask a host ({members.filter(m => m.host).map(m => m.name).join(', ') || 'an admin'}) to add you; until then you can look around.</p>}
      {note && <p className="bkc-note" role="status">{note}</p>}
      <div className="bkr-tabs" role="tablist" aria-label="The club">
        <button type="button" role="tab" id="bkr-tab-room" aria-selected={tab === 'room'} aria-controls="bkr-panel" className={tab === 'room' ? 'is-on' : ''} onClick={() => goTab('room')}>The room</button>
        <button type="button" role="tab" id="bkr-tab-history" aria-selected={tab === 'history'} aria-controls="bkr-panel" className={tab === 'history' ? 'is-on' : ''} onClick={() => goTab('history')}>
          History &amp; members <small>{room.reads} read{room.reads === 1 ? '' : 's'} · {members.length} member{members.length === 1 ? '' : 's'}</small></button>
      </div>
      <div className="bkr-panel" id="bkr-panel" role="tabpanel" aria-labelledby={`bkr-tab-${tab}`}>
      {tab === 'room' ? <>
      {room.charter && <Charter steps={room.charter} />}

      <Lectern read={current} next={next} progress={me.member ? data.progress : null} me={me} host={host} room={room} onOpen={setOpenCard} onAct={act} />

      <Shelf pool={pool} club={club} me={me} host={host} members={members} picked={picked} onPick={setPicked} onFind={() => setFinding(true)} onOpen={setOpenCard} onAct={act} />
      {finding && <FindBook pool={pool} left={club.poolLimit == null ? Infinity : club.poolLimit - me.nominations} onClose={() => setFinding(false)} />}

      <Choose round={round} pool={pool} club={club} host={host} me={me} spin={spin} blocked={!!(current && next)} onAct={act} onSpin={id => setSpin(s => ({ n: s.n + 1, round: id }))} />

      {room.memory && <Memory memory={room.memory} />}
      </> : <>
      <Ledger past={past} stamps={room.stamps} member={me.member} host={host} onOpen={setOpenCard} onAct={act} />
      {grown && room.milestones.length > 0 && <Plaques milestones={room.milestones} />}
      <Members members={members} plates={room.plates} me={me} host={host}
        onRemove={m => act(() => getJson(`${API}/members/${encodeURIComponent(m.id)}`, { method: 'DELETE' }), `${m.name} is no longer in the club.`)}>
        <div className="bkr-members-foot">
          {host && <AddMember others={data.others || []} onAdd={uid => act(() => clubSend(`${API}/members`, { userId: uid }), 'Added to the club.')} />}
          {me.member && !host && <button type="button" className="bks-linkbtn" onClick={() => act(() => clubSend(`${API}/membership`, { member: false }), 'You left the club.')}>Leave the club</button>}
          {host && <p className="bks-note">Removing someone withdraws their nominations and their RSVPs to coming meetings.</p>}
        </div>
      </Members>
      </>}
      </div>

      {openCard && <BookCard item={openCard} canDownload={!!(data.canDownload || allowed)} onClose={() => setOpenCard(null)}
        requested={requested.has(String(openCard.title).toLowerCase())} onRequested={addRequested} />}
    </div>
  );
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
    <section className="bkc-section bkc-choose bkr-felt" aria-labelledby="bkc-choose">
      <header className="bkc-section-head">
        <p className="bkr-kicker">{open ? 'A vote is open' : 'Choose the next read'}</p>
        <h2 className="bkr-h2" id="bkc-choose">{open ? 'Vote for the next read' : 'Spin for it'}</h2>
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

function ClubSettings({ club, onSaved, onClose }) {
  const [form, setForm] = useState(club);
  const [error, setError] = useState('');
  async function save(e) {
    e.preventDefault(); setError('');
    try { await clubSend('/api/bookshelf/club/settings', { name: form.name, place: form.place, poolLimit: form.poolLimit == null ? null : Number(form.poolLimit), method: form.method, plan: !!form.plan, weighting: form.weighting || 'equal', voteSettle: form.voteSettle || 'top' }, 'PUT'); onSaved(); }
    catch (e2) { setError(e2.message); }
  }
  return <div className="bkc-settings-wrap">
    <form className="bkc-panel bkc-settings bkc-form" onSubmit={save} aria-label="Club settings">
      <p className="bkr-kicker">Club settings</p>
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
      <p className="bkc-dialog-actions"><button type="submit" className="bks-btn bks-btn-primary">Save</button><button type="button" className="bks-btn" onClick={onClose}>Cancel</button></p>
    </form>
  </div>;
}
