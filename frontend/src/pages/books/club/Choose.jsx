import React, { useEffect, useState } from 'react';
import Wheel from './Wheel';
import { clubSend, when, fromNow, localInput } from './clubCore';

// ─── Choosing the next read: the wheel, or a vote (2026-12-05; moved out of ClubPage.jsx so the Comics side's club page
// uses the same controls; its look comes from each page's styles). colors: the wheel's slice colours. ───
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

export default function Choose({ round, pool, club, host, me, spin, blocked, onAct, onSpin, colors, label = 'read' }) {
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
        {wheelEntries.length >= 2 ? <Wheel entries={wheelEntries} chosen={spin.n || showResult ? chosenIndex : null} roundId={last?.id} spin={spin.n} onSpun={() => setShowResult(true)} {...(colors ? { colors } : {})} /> : <div className="bkc-wheel-empty">The wheel needs at least two books in the pool.</div>}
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

