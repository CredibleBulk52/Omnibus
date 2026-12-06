import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getJson } from '../booksApi';
import { BkLoading, BkError } from '../ui';
import { BookCard, useRequested } from '../discover/discoverParts';
import FindBook from './FindBook';
import { CLUB_CHANGED, clubSend } from './Nominate';
import { Banner, Ticket, Charter, Lectern, Shelf, Ledger, Plaques, Members, Memory } from './ClubRoom';
import Choose from './Choose';
import ClubSettings, { AddMember } from './ClubSettings';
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
      <Members members={members} plates={room.plates} progress={me.member ? data.progress : null} readTitle={current?.entry?.title} me={me} host={host}
        onRemove={m => act(() => getJson(`${API}/members/${encodeURIComponent(m.id)}`, { method: 'DELETE' }), `${m.name} is no longer in the club.`)}
        onShare={mode => act(() => clubSend(`${API}/sharing`, { mode }, 'PUT'))}>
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
