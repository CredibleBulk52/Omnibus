import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import ComicInkTitle from '../components/ComicInkTitle';
import Modal from '../components/Modal';
import { Loading } from '../components/StateMessage';
import { useReadingTheme } from '../components/ReadingTheme';
import { accountSide } from '../components/sideChoice';
import { API, CLUB_CHANGED, clubSend, METHOD, isLink, localInput, when, countdown, calendarFile, useClub, placeOf } from './books/club/clubCore';
import { getJson } from './books/booksApi';
import Choose from './books/club/Choose';
import ClubSettings, { AddMember } from './books/club/ClubSettings';
import { Stars, RateRead } from './books/club/Rating';
import ClubOffline from './books/club/ClubOffline';
import '../clubComic.css';

// ─── The book club, Comics side (2026-12-05; claude/CLUB_ACROSS_SIDES.md; the canvas "Book Club redesign", Comics page) ───
// One club across both sides: the same data and sections as the Books side's Club Room, told as a comic. The meeting
// is the next issue; the read is a splash page (coloured by its cover, Appearance's page colours allowing); the shelf is
// a long box; the wheel is the wheel of fate; past reads are back issues graded by the club; milestones are hero badges;
// members are trading cards. Every colour comes from the Comics tokens (--om-*), so themes and Appearance recolour it.
const RSVP = [['going', 'Going!'], ['maybe', 'Maybe'], ['no', 'Can’t make it']];
const HEADS = ['var(--om-highlight)', 'var(--td-blue)', 'var(--om-secondary)', '#8FB8A0', '#c79bd8', '#f0a35c', '#9cc1b9', '#ff8a80'];
const hash = s => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const headOf = name => HEADS[hash(name) % HEADS.length];
const KIND = { series: 'Series', event: 'Timeline event', run: 'Great run', list: 'Reading list' };
const kindOf = e => (e.type === 'comic' ? e.comic.label : e.type === 'wanted' ? 'Book · not in the library yet' : 'Book');
const byOf = e => (e.book ? (e.book.authors || []).map(a => a.name || a).join(', ') : e.comic ? e.comic.sub : (e.wanted?.authors || []).join(', '));
const coverOf = e => (e.type === 'comic' ? e.comic.cover : e.type === 'book' && e.book.hasCover ? `/api/bookshelf/covers/${encodeURIComponent(e.book.id)}` : e.wanted?.cover || null);
const linkOf = e => (e.unavailable ? null : e.type === 'comic' ? e.comic.link : e.type === 'book' ? `/books/book/${encodeURIComponent(e.book.id)}` : null);
const shortDate = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const GLYPH = { first: '1', ten: '10', everyone: '✓', aisle: '★', house: '⌂', pages: '∞', stars: '5★', year: '1Y' };
// The wheel's slices in the Comics colours.
const WHEEL = ['var(--om-secondary)', 'var(--om-highlight)', 'var(--td-blue)', 'color-mix(in srgb, var(--om-base) 75%, white)'];
const wheelColors = (t, i) => { const c = WHEEL[i % WHEEL.length]; return [c, c]; };

// A cover, or a lettered stand-in.
function Art({ entry, className = '' }) {
  const [failed, setFailed] = useState(false);
  const src = coverOf(entry);
  return src && !failed ? <img className={`ccl-art ${className}`} src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
    : <span className={`ccl-art is-none ${className}`} aria-hidden="true"><b>{entry.title}</b></span>;
}

export default function ClubPageComic() {
  const { data, error, note, load, act, spin, replay } = useClub();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'history' ? 'history' : 'room';
  const goTab = t => setParams(t === 'history' ? { tab: 'history' } : {}, { replace: true });
  const [settings, setSettings] = useState(false);
  const [finding, setFinding] = useState(false);
  useEffect(() => { document.title = 'Book Club · Omnibus'; }, []);
  if (error)
    return (
      <div className="ccl">
        <PageHeader title="The Omnibus Book Club" />
        <p className="ccl-note" role="alert">
          {error}{' '}
          <button type="button" onClick={() => load()}>
            Try again
          </button>
        </p>
      </div>
    );
  if (!data) return <div className="ccl"><PageHeader title="The Omnibus Book Club" /><Loading label="Opening the club…" /></div>;
  const { club, me, members, current, next, meeting, round, pool, past } = data;
  const room = data.room || { volume: 1, meetingNumber: 1, held: 0, reads: 0, stamps: {}, milestones: [], plates: [], charter: null, memory: null };
  const host = me.host;
  return (
    <div className="ccl">
      <PageHeader
        title="The Omnibus Book Club"
        note={room.held || room.reads ? `Vol. ${room.volume} · Issue #${room.meetingNumber}` : 'Issue #1'}
        borderSeed={3}
      />
      <div className="ccl-wrap">
        <section className="ccl-hero" aria-label={club.name}>
          <div className="ccl-cover">
            <span className="ccl-tag">
              {room.founded
                ? `Since ${new Date(room.founded).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`
                : 'A new club'}
              {room.reads ? ` · ${room.reads} read${room.reads === 1 ? '' : 's'} together` : ''}
            </span>
            <ComicInkTitle title={club.name} as="h1" />
            <p className="ccl-sub">
              Books and comics · {members.length} member{members.length === 1 ? '' : 's'}
              {club.place && isLink(club.place)
                ? /discord/i.test(club.place)
                  ? ' · meets on Discord'
                  : ' · meets online'
                : club.place
                  ? ` · meets at ${club.place}`
                  : ''}
            </p>
            <div className="ccl-heads">
              {members.slice(0, 14).map(m => (
                <span key={m.id} className="ccl-head" style={{ '--head': headOf(m.name) }} title={`${m.name}${m.host ? ' (host)' : ''}`}>
                  {m.name[0]?.toUpperCase()}
                </span>
              ))}
            </div>
            {host && (
              <button
                type="button"
                className="ccl-gear"
                onClick={() => setSettings(o => !o)}
                aria-expanded={settings}
                aria-label="Club settings"
                title="Club settings"
              >
                ⚙
              </button>
            )}
          </div>
          <Gathering meeting={meeting} club={club} host={host} member={me.member} hasBook={!!(current || next)} onAct={act} />
        </section>
        {host && settings && (
          <ClubSettings
            club={club}
            onClose={() => setSettings(false)}
            onSaved={() => {
              setSettings(false);
              load();
            }}
          />
        )}
        {!me.member && (
          <p className="ccl-note">
            You’re not in the club yet. Ask a host (
            {members
              .filter(m => m.host)
              .map(m => m.name)
              .join(', ') || 'an admin'}
            ) to add you; until then you can look around.
          </p>
        )}
        {note && (
          <p className="ccl-note" role="status">
            {note}
          </p>
        )}

        <div className="ccl-tabs" role="tablist" aria-label="The club">
          <button
            type="button"
            role="tab"
            id="ccl-tab-room"
            aria-selected={tab === 'room'}
            aria-controls="ccl-panel"
            className={tab === 'room' ? 'is-on' : ''}
            onClick={() => goTab('room')}
          >
            The room
          </button>
          <button
            type="button"
            role="tab"
            id="ccl-tab-history"
            aria-selected={tab === 'history'}
            aria-controls="ccl-panel"
            className={tab === 'history' ? 'is-on' : ''}
            onClick={() => goTab('history')}
          >
            Back issues &amp; roll call
          </button>
        </div>
        <div className="ccl-panel" id="ccl-panel" role="tabpanel" aria-labelledby={`ccl-tab-${tab}`}>
          {tab === 'room' ? (
            <>
              {room.charter && <Origin steps={room.charter} />}
              <Splash read={current} next={next} progress={me.member ? data.progress : null} me={me} host={host} onAct={act} />
              <LongBox pool={pool} club={club} me={me} host={host} members={members} onFind={() => setFinding(true)} onAct={act} />
              <div className="ccl-fate">
                <Choose
                  round={round}
                  pool={pool}
                  club={club}
                  host={host}
                  me={me}
                  spin={spin}
                  blocked={!!(current && next)}
                  onAct={act}
                  onSpin={replay}
                  colors={wheelColors}
                />
              </div>
              {room.memory && (
                <aside className="ccl-caption is-memory">
                  <b>{room.memory.years === 1 ? 'One year ago' : `${room.memory.years} years ago`} this week…</b>
                  <span>
                    The club met for <i>{room.memory.title}</i>
                    {room.memory.line ? (
                      <>
                        . {room.memory.line.name} gave it {room.memory.line.stars} star{room.memory.line.stars === 1 ? '' : 's'}: “
                        {room.memory.line.line}”
                      </>
                    ) : (
                      '.'
                    )}
                  </span>
                </aside>
              )}
            </>
          ) : (
            <>
              {host && <HostBar past={past} others={data.others || []} onAct={act} />}
              <BackIssues past={past} stamps={room.stamps} member={me.member} host={host} onAct={act} />
              {(room.held > 0 || room.reads > 0) && room.milestones.length > 0 && <Heroes milestones={room.milestones} />}
              <RollCall
                members={members}
                plates={room.plates}
                progress={me.member ? data.progress : null}
                readTitle={current?.entry?.title}
                me={me}
                host={host}
                onAct={act}
              />
            </>
          )}
        </div>
      </div>
      {finding && (
        <FindComic pool={pool} club={club} me={me} host={host} members={members} onClose={() => setFinding(false)} onDone={() => load()} />
      )}
    </div>
  );
}

// ── The next issue: a starburst countdown, RSVP, the Discord link; hosts set and change it. ──
function Gathering({ meeting, club, host, member, hasBook, onAct }) {
  const [form, setForm] = useState(null);
  const begin = () => {
    const d = meeting ? new Date(meeting.startsAt) : (() => { const x = new Date(Date.now() + 7 * 86400000); x.setHours(19, 0, 0, 0); return x; })();
    setForm({ startsAt: localInput(d), place: meeting?.place ?? club.place ?? '', notes: meeting?.notes || '' });
  };
  async function save(e) {
    e.preventDefault();
    const body = { startsAt: new Date(form.startsAt).toISOString(), place: form.place, notes: form.notes };
    if (await onAct(() => (meeting ? clubSend(`${API}/meetings/${meeting.id}`, body, 'PUT') : clubSend(`${API}/meetings`, body)), meeting ? 'Meeting changed.' : 'Meeting set.')) setForm(null);
  }
  if (form) return (
    <form className="ccl-next ccl-panel-ink ccl-form" onSubmit={save} aria-label="The next meeting">
      <label>
        <span>When</span>
        <input type="datetime-local" required value={form.startsAt} onChange={e => setForm(f => ({ ...f, startsAt: e.target.value }))} />
      </label>
      <label>
        <span>Where (a Discord link, or a place)</span>
        <input value={form.place} maxLength={500} onChange={e => setForm(f => ({ ...f, place: e.target.value }))} />
      </label>
      <label>
        <span>Notes (optional)</span>
        <textarea rows={2} maxLength={2000} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
      </label>
      <p className="ccl-row">
        <button type="submit" className="ccl-btn is-hot">
          {meeting ? 'Save' : 'Set the meeting'}
        </button>
        <button type="button" className="ccl-btn" onClick={() => setForm(null)}>
          Cancel
        </button>
      </p>
    </form>
  );
  const c = meeting ? countdown(meeting.startsAt) : null;
  return (
    <section className="ccl-next" aria-labelledby="ccl-next">
      <span className="ccl-next-cap" aria-hidden="true">
        Next issue…
      </span>
      <div className="ccl-burst-ink">
        <div className="ccl-burst">
          {meeting ? (
            <span>
              <b>{c.n === 'Now' ? 'Now!' : `${c.n} ${c.unit}!`}</b>
              <small id="ccl-next">{c.n === 'Now' ? 'the meeting is on' : 'till the next issue'}</small>
            </span>
          ) : (
            <span>
              <b>Soon!</b>
              <small id="ccl-next">no meeting set yet</small>
            </span>
          )}
        </div>
      </div>
      {meeting ? (
        <>
          <p className="ccl-caption">
            {when(meeting.startsAt)}
            {meeting.title ? (
              <>
                {' '}
                · on <i>{meeting.title}</i>
              </>
            ) : null}
          </p>
          {meeting.notes && <p className="ccl-small">{meeting.notes}</p>}
          <div className="ccl-row is-center">
            {meeting.place && isLink(meeting.place) && (
              <a className="ccl-btn is-hot" href={meeting.place} target="_blank" rel="noreferrer noopener">
                {/discord/i.test(meeting.place) ? 'Join on Discord' : 'Join'} ↗
              </a>
            )}
            {member &&
              RSVP.map(([a, label]) => (
                <button
                  key={a}
                  type="button"
                  className={`ccl-btn${meeting.mine === a ? ' is-on' : ''}`}
                  aria-pressed={meeting.mine === a}
                  onClick={() =>
                    onAct(() => clubSend(`${API}/meetings/${meeting.id}/rsvp`, { answer: meeting.mine === a ? null : a }, 'PUT'))
                  }
                >
                  {label}
                </button>
              ))}
          </div>
          {meeting.place && !isLink(meeting.place) && <p className="ccl-small">At {meeting.place}</p>}
          {meeting.rsvp.going.length > 0 && (
            <p className="ccl-small">
              Going: {meeting.rsvp.going.map(x => x.name).join(', ')}
              {meeting.rsvp.maybe.length ? ` · maybe: ${meeting.rsvp.maybe.map(x => x.name).join(', ')}` : ''}
            </p>
          )}
          <p className="ccl-row is-center ccl-links">
            <button type="button" onClick={() => calendarFile(meeting.id)}>
              Add to calendar
            </button>
            {host && (
              <>
                <button type="button" onClick={begin}>
                  Change
                </button>
                <button
                  type="button"
                  onClick={() => onAct(() => getJson(`${API}/meetings/${meeting.id}`, { method: 'DELETE' }), 'Meeting removed.')}
                >
                  Remove
                </button>
              </>
            )}
          </p>
        </>
      ) : (
        <>
          <p className="ccl-small">
            {hasBook ? (host ? 'Pick a date for the club’s read.' : 'The host will set a date.') : 'Choose a read first; then a date.'}
          </p>
          {host && (
            <button type="button" className="ccl-btn is-hot" onClick={begin} disabled={!hasBook}>
              Set the next meeting
            </button>
          )}
        </>
      )}
    </section>
  );
}

// ── A new club's origin story: four steps, until the first meeting. ──
function Origin({ steps }) {
  return (
    <section className="ccl-origin ccl-panel-ink" aria-labelledby="ccl-origin">
      <h2 id="ccl-origin" className="ccl-plank">
        Origin story
      </h2>
      <p>Every club starts somewhere. Four panels to the first meeting:</p>
      <ol>
        {steps.map((s, i) => (
          <li key={s.key} className={s.done ? 'is-done' : ''}>
            <b aria-hidden="true">{s.done ? '✓' : i + 1}</b>
            {s.label}
            <span className="ccl-sr">{s.done ? ' (done)' : ' (to do)'}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ── The splash page: the club's read, coloured by its cover. ──
const issueOfCover = c => (/^\/api\/books\/([^/]+)\/thumbnail$/.exec(c || '') || [])[1] || null;
function Splash({ read, next, progress, me, host, onAct }) {
  const e = read?.entry;
  const theme = useReadingTheme({ name: e?.title || '' }, e?.type === 'comic' ? issueOfCover(e.comic.cover) : null);
  if (!read) return (
    <section className="ccl-splash is-empty ccl-panel-ink" aria-labelledby="ccl-splash">
      <h2 id="ccl-splash" className="ccl-plank">This issue’s read</h2>
      <p>Nothing on the cover yet. {host ? 'Spin the wheel of fate below once there are a few picks in the long box.' : 'The host picks the read from the long box.'}</p>
      {next && <NextIssue read={next} host={host} onAct={onAct} />}
    </section>
  );
  const mine = progress?.people.find(p => p.mine), pct = mine?.fraction != null ? Math.round(mine.fraction * 100) : null, link = linkOf(e);
  const plan = progress?.plan;
  return (
    <section className="ccl-splash rl-themed" style={theme.style} aria-labelledby="ccl-splash">
      <div className="ccl-splash-art">
        {link ? (
          <Link to={link} aria-label={`Open ${e.title}`}>
            <Art entry={e} className="is-big" />
          </Link>
        ) : (
          <Art entry={e} className="is-big" />
        )}
      </div>
      <div className="ccl-splash-copy">
        <span className="ccl-tag">This issue’s read · chosen by {METHOD[read.chosenBy] || read.chosenBy}</span>
        {/* The title opens the entry too (2026-12-06, user). */}
        {link ? (
          <Link className="ccl-title-link" to={link}>
            <ComicInkTitle title={e.title} as="h2" />
          </Link>
        ) : (
          <ComicInkTitle title={e.title} as="h2" />
        )}
        <p className="ccl-by">
          {byOf(e)} · {kindOf(e)}
        </p>
        {e.pitch && (
          <Bubble
            name={e.nominatedBy.name}
            who={e.mine ? 'You' : e.nominatedBy.name}
            text={e.pitch}
            after={e.seconds?.count ? `seconded by ${e.seconds.names.join(' and ')}` : ''}
          />
        )}
        {!e.pitch && <p className="ccl-small">Nominated by {e.mine ? 'you' : e.nominatedBy.name}</p>}
        {e.unavailable && (
          <p className="ccl-small is-warn">{e.type === 'comic' ? 'Not in your libraries.' : 'A book: open it on the Books side.'}</p>
        )}
        <div className="ccl-row">
          {e.type === 'comic' && !e.unavailable && (
            <Link className="ccl-btn is-hot is-big" to={e.comic.link}>
              {pct && pct < 100 ? `Continue · ${mine.issues}` : 'Read it'}
            </Link>
          )}
          {e.type === 'book' && !e.unavailable && accountSide() !== 'comics' && (
            <Link className="ccl-btn is-hot is-big" to={`/books/read/${encodeURIComponent(e.book.id)}`}>
              {pct && pct < 100 ? `Continue · ${pct}%` : 'Read it'}
            </Link>
          )}
          {/* The club's read on this device (2026-12-06). */}
          <ClubOffline entry={e} className="ccl-btn" />
          {host && read.status === 'current' && (
            <button
              type="button"
              className="ccl-btn"
              onClick={() => onAct(() => clubSend(`${API}/reads/${read.id}/finish`), 'Marked as finished.')}
            >
              We’ve finished it
            </button>
          )}
          {host && <PutBack read={read} onAct={onAct} />}
        </div>
        {plan?.finished ? (
          <p className="ccl-small">You’ve finished it.</p>
        ) : plan?.minutesPerDay ? (
          <p className="ccl-small">
            To finish by the meeting: about{' '}
            <b>
              {plan.minutesPerDay} minute{plan.minutesPerDay === 1 ? '' : 's'} a day
            </b>
            .
          </p>
        ) : plan?.issuesPerDay ? (
          <p className="ccl-small">
            To finish by the meeting: about{' '}
            <b>
              {plan.issuesPerDay} issue{plan.issuesPerDay === 1 ? '' : 's'} a day
            </b>{' '}
            ({plan.issuesLeft} left).
          </p>
        ) : null}
        {me.member && (
          <div className="ccl-rate">
            <RateRead read={read} onAct={onAct} />
          </div>
        )}
        {(read.questions || host) && <QuestionsComic questions={read.questions} readId={read.id} host={host} onAct={onAct} />}
        {next && <NextIssue read={next} host={host} onAct={onAct} />}
      </div>
    </section>
  );
}
// Hosts put the current or next read back in the long box (as on the Books side), once its meeting is removed.
function PutBack({ read, onAct }) {
  if (read.meetings) return <span className="ccl-small" title="A meeting is set for it: remove the meeting first">To put it back in the long box, remove its meeting first.</span>;
  return <button type="button" className="ccl-link" onClick={() => onAct(() => clubSend(`${API}/reads/${read.id}/undo`), 'Back in the long box.')}>Put back in the long box</button>;
}
function NextIssue({ read, host, onAct }) {
  return <p className="ccl-caption ccl-next-up">Next issue: <b>{read.entry.title}</b> · {byOf(read.entry)}{host && <> <PutBack read={read} onAct={onAct} /></>}</p>;
}
function Share({ mode, onAct }) {
  return <div className="ccl-share" role="radiogroup" aria-label="Share my progress with the club">
    <span>My progress on my card:</span>
    {[['off', 'Hidden'], ['status', 'On track or behind'], ['full', 'How far I am']].map(([m, label]) => <label key={m} className={mode === m ? 'is-on' : ''}>
      <input type="radio" name="ccl-share" checked={mode === m} onChange={() => onAct(() => clubSend(`${API}/sharing`, { mode: m }, 'PUT'))} />{label}</label>)}
  </div>;
}
function Bubble({ name, who, text, after }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef(null);
  useLayoutEffect(() => { const el = ref.current; if (el && !open) setLong(el.scrollHeight > el.clientHeight + 2); }, [text, open]);
  return <div className="ccl-say">
    <span className="ccl-head" style={{ '--head': headOf(name) }} aria-hidden="true">{name[0]?.toUpperCase()}</span>
    <div className="ccl-bubble"><p ref={ref} className={open ? '' : 'is-folded'}>“{text}”</p>
      <small>— {who}{after ? `, ${after}` : ''}</small>
      {(long || open) && <button type="button" className="ccl-link" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Show less' : 'Read the whole pitch'}</button>}</div>
  </div>;
}
// Comic Book Guy's status (his name and face), once per page load.
let cbgStatus = null;
function useCbg() {
  const [s, setS] = useState(cbgStatus);
  useEffect(() => {
    if (cbgStatus) return undefined;
    let live = true;
    fetch('/api/assistant/status').then(r => (r.ok ? r.json() : { enabled: false })).catch(() => ({ enabled: false }))
      .then(d => { cbgStatus = d; if (live) setS(d); });
    return () => { live = false; };
  }, []);
  return s;
}
// The discussion questions (user 2026-12-05: Comic Book Guy does Mortimer's job here). Hidden behind a fold (they talk
// about the ending). A host asks him for them; one set per read, shared with the Books side and signed by its writer.
function questionsBy(q) {
  const cbg = q.by === 'cbg', name = q.byName || (cbg ? 'Comic Book Guy' : 'Mortimer Vellum');
  return `From ${name}${q.from === 'text' ? (cbg ? ', from the notes kept on its issues' : ', after reading the whole book') : (cbg ? ', from the issues’ summaries and what he knows of it' : ', from the book’s description and what he knows of it')}.`;
}
function QuestionsComic({ questions, readId, host, onAct }) {
  const cbg = useCbg();
  const [busy, setBusy] = useState(false);
  const name = cbg?.name || 'Comic Book Guy', first = name.split(' ')[0] === 'Comic' ? name : name.split(' ')[0];
  async function ask() {
    setBusy(true);
    await onAct(() => clubSend('/api/assistant/club-questions', { readId }), 'The discussion questions are ready.');
    setBusy(false);
  }
  return <div className="ccl-questions-wrap">
    {questions && <details className="ccl-questions"><summary>Discussion questions <small>(spoilers — for after reading)</small></summary>
      {questions.intro && <p className="ccl-q-intro">{questions.intro}</p>}
      <ol>{questions.questions.map((q, i) => <li key={i}>{q.about && <b>{q.about}: </b>}{q.question}</li>)}</ol>
      <p className="ccl-small">{questionsBy(questions)}</p></details>}
    {host && readId && cbg?.enabled && <button type="button" className="ccl-btn ccl-ask-q" disabled={busy} onClick={ask}
      title="He reads what is kept on the issues, then writes the questions in his own inimitable voice">
      <span className="ccl-cbg-face" aria-hidden="true">{cbg.avatar_url ? <img src={cbg.avatar_url} alt="" draggable={false} /> : name[0]}</span>
      {busy ? `${first} is reading…` : questions ? `Ask ${first} for new questions` : `Ask ${first} for discussion questions`}</button>}
  </div>;
}

// ── The long box: the nominations as cards; one pops out with its pitch. ──
function LongBox({ pool, club, me, host, members, onFind, onAct }) {
  const [picked, setPicked] = useState(null);
  const sel = pool.find(e => e.id === picked) || null;
  const seconding = club.weighting === 'seconds';
  return (
    <section className="ccl-box-wrap" aria-labelledby="ccl-box">
      <div className="ccl-head-row">
        <h2 id="ccl-box" className="ccl-plank">
          The long box · {pool.length} pick{pool.length === 1 ? '' : 's'}
        </h2>
        {me.member && (
          <button type="button" className="ccl-btn is-yellow" onClick={onFind}>
            + Find a book or comic
          </button>
        )}
      </div>
      <p className="ccl-small">
        {club.poolLimit == null ? `You have ${me.nominations} in the box.` : `You have ${me.nominations} of ${club.poolLimit}.`}
        {seconding ? ' Give a +1 to the ones you’d read: each one makes a slice of the wheel bigger.' : ''}
      </p>
      <div className="ccl-box">
        <div className="ccl-box-cards" role="group" aria-label="Nominations">
          {pool.map((e, i) => (
            <button
              key={e.id}
              type="button"
              className={`ccl-card${e.id === picked ? ' is-out' : ''}${e.type === 'comic' ? ' is-comic' : ' is-book'}${e.unavailable ? ' is-unavailable' : ''}`}
              style={{ '--h': `${150 + (hash(e.id) % 3) * 14}px`, '--tilt': `${((i % 3) - 1) * 0.8}deg` }}
              aria-pressed={e.id === picked}
              aria-label={`${e.title}, nominated by ${e.mine ? 'you' : e.nominatedBy.name}`}
              onClick={() => setPicked(e.id === picked ? null : e.id)}
            >
              <span className="ccl-card-tab">{e.title}</span>
              <Art entry={e} className="is-card" />
              {e.seconds?.count > 0 && (
                <span className="ccl-pow" aria-hidden="true">
                  +{e.seconds.count}
                </span>
              )}
            </button>
          ))}
          {pool.length < 4 &&
            Array.from({ length: 4 - pool.length }, (_, i) => <span key={`g${i}`} className="ccl-card is-ghost" aria-hidden="true" />)}
        </div>
        <div className="ccl-box-front shelf-plank-labeled">
          <span className="shelf-plank-label">Club picks · pull one out</span>
        </div>
      </div>
      {sel && (
        <div className="ccl-pick ccl-panel-ink" role="region" aria-label={`${sel.title}: its nomination`}>
          <span className="ccl-pick-art">
            <Art entry={sel} />
          </span>
          <div className="ccl-pick-copy">
            <span className={`ccl-kind${sel.type === 'comic' ? ' is-comic' : ''}`}>{kindOf(sel)}</span>
            <h3>{linkOf(sel) ? <Link to={linkOf(sel)}>{sel.title}</Link> : sel.title}</h3>
            <p className="ccl-small">{byOf(sel)}</p>
            {sel.pitch ? (
              <Bubble name={sel.nominatedBy.name} who={sel.mine ? 'You' : sel.nominatedBy.name} text={sel.pitch} />
            ) : (
              <p className="ccl-small">No pitch yet.</p>
            )}
            {host ? (
              <p className="ccl-small">
                <label>
                  Nominated by{' '}
                  <select
                    value={sel.nominatedBy.id}
                    onChange={ev =>
                      onAct(() => clubSend(`${API}/pool/${sel.id}`, { nominatedBy: ev.target.value }, 'PUT'), 'Nomination credited.')
                    }
                  >
                    {members.some(m => m.id === sel.nominatedBy.id) ? null : (
                      <option value={sel.nominatedBy.id}>{sel.nominatedBy.name}</option>
                    )}
                    {members.map(m => (
                      <option key={m.id} value={m.id}>
                        {m.id === me.id ? `${m.name} (you)` : m.name}
                      </option>
                    ))}
                  </select>
                </label>
              </p>
            ) : (
              <p className="ccl-small">Nominated by {sel.mine ? 'you' : sel.nominatedBy.name}</p>
            )}
            {sel.unavailable && (
              <p className="ccl-small is-warn">
                {sel.type === 'comic' ? 'Not in your libraries.' : 'A book: you can read it on the Books side.'}
              </p>
            )}
            {host && sel.blocked > 0 && (
              <p className="ccl-small is-warn">
                {sel.blocked} member{sel.blocked === 1 ? '' : 's'} can’t open this.
              </p>
            )}
            <div className="ccl-row">
              {sel.seconds?.names.map(n => (
                <span key={n} className="ccl-pow is-inline" title={n}>
                  {n[0]?.toUpperCase()}+1
                </span>
              ))}
              {seconding && me.member && !sel.mine && (
                <button
                  type="button"
                  className={`ccl-btn${sel.seconds?.mine ? ' is-on' : ''}`}
                  aria-pressed={!!sel.seconds?.mine}
                  onClick={() => onAct(() => clubSend(`${API}/pool/${sel.id}/second`, { on: !sel.seconds?.mine }))}
                >
                  {sel.seconds?.mine ? '✓ +1 given' : '+1 Second it'}
                </button>
              )}
              {(sel.mine || host) && (
                <button
                  type="button"
                  className="ccl-link"
                  onClick={() => onAct(() => getJson(`${API}/pool/${sel.id}`, { method: 'DELETE' })).then(ok => ok && setPicked(null))}
                >
                  {sel.mine ? 'Withdraw' : 'Take it out of the box'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// ── Hosts: clear the history, add a member. ──
function HostBar({ past, others, onAct }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="ccl-hostbar">
      <span className="ccl-hostbar-label">Host</span>
      <AddMember others={others} onAdd={uid => onAct(() => clubSend(`${API}/members`, { userId: uid }), 'Added to the club.')} />
      {past.length > 0 && !asking && (
        <button type="button" className="ccl-btn" onClick={() => setAsking(true)}>
          Clear the history…
        </button>
      )}
      {asking && (
        <div className="ccl-confirm" role="alertdialog" aria-label="Clear the club history">
          <p>
            Remove all {past.length} back issue{past.length === 1 ? '' : 's'}, with their ratings, questions and meetings? Members, the long
            box and the current read stay. This can’t be undone.
          </p>
          <p className="ccl-row">
            <button
              type="button"
              className="ccl-btn is-hot"
              onClick={() => onAct(() => clubSend(`${API}/history/clear`), 'The club’s history is cleared.').then(() => setAsking(false))}
            >
              Clear the history
            </button>
            <button type="button" className="ccl-btn" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </p>
        </div>
      )}
    </div>
  );
}

// ── Back issues: past reads, slabbed and graded by the club. ──
function BackIssues({ past, stamps, member, host, onAct }) {
  const [open, setOpen] = useState(null);
  const [asking, setAsking] = useState(false);
  const sel = past.find(p => p.id === open) || null;
  return (
    <section className="ccl-section" aria-labelledby="ccl-back">
      <h2 id="ccl-back" className="ccl-plank">
        Back issues · graded by the club
      </h2>
      {!past.length ? (
        <p className="ccl-small">No back issues yet. Each read lands here, slabbed and graded, when the host marks it finished.</p>
      ) : (
        <>
          <div className="ccl-slabs">
            {past.map(p => {
              const g = p.rating.average,
                st = stamps?.[p.id]?.stamps?.[0];
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`ccl-slab${open === p.id ? ' is-open' : ''}`}
                  aria-expanded={open === p.id}
                  onClick={() => {
                    setOpen(open === p.id ? null : p.id);
                    setAsking(false);
                  }}
                >
                  <span className={`ccl-slab-label${g >= 4.5 ? ' is-gold' : g >= 4 ? ' is-blue' : ''}`}>
                    <b>{g != null ? g.toFixed(1) : '—'}</b>
                    <span>
                      <small>Club grade</small>
                      {p.entry.title}
                    </span>
                  </span>
                  <span className="ccl-slab-art">
                    <Art entry={p.entry} />
                  </span>
                  <span className="ccl-small">
                    {p.metAt || p.finishedAt ? shortDate(p.metAt || p.finishedAt) : ''}
                    {p.entry.type === 'comic' ? ' · comics' : ''}
                  </span>
                  {st && <span className="ccl-sticker">{st}</span>}
                </button>
              );
            })}
          </div>
          {sel && (
            <div className="ccl-graded ccl-panel-ink">
              <h3>{sel.entry.title} · everyone’s grade</h3>
              <p className="ccl-small">
                Chosen by {METHOD[sel.chosenBy] || sel.chosenBy} · nominated by {sel.entry.mine ? 'you' : sel.entry.nominatedBy.name}
                {stamps?.[sel.id] ? ` · ${stamps[sel.id].finished} of ${stamps[sel.id].eligible} finished` : ''}
              </p>
              {stamps?.[sel.id]?.stamps?.length > 0 && (
                <p className="ccl-row">
                  {stamps[sel.id].stamps.map(s => (
                    <span key={s} className="ccl-sticker is-inline">
                      {s}
                    </span>
                  ))}
                </p>
              )}
              {sel.rating.marks?.length > 0 && (
                <ul className="ccl-marks">
                  {sel.rating.marks.map((m, i) => (
                    <li key={i}>
                      <span>{m.name}</span>
                      {m.dnr ? (
                        <i>Didn’t read it</i>
                      ) : (
                        <>
                          <Stars value={m.stars} /> <b>{m.stars}</b>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {sel.rating.lines.length > 0 && (
                <ul className="ccl-lines">
                  {sel.rating.lines.map((l, i) => (
                    <li key={i}>
                      “{l.line}” <small>— {l.name}</small>
                    </li>
                  ))}
                </ul>
              )}
              {member && (
                <div className="ccl-rate">
                  <RateRead read={sel} onAct={onAct} />
                </div>
              )}
              {sel.questions && <QuestionsComic questions={sel.questions} />}
              {host &&
                (asking ? (
                  <div className="ccl-confirm" role="alertdialog" aria-label="Remove this back issue">
                    <p>
                      Remove <i>{sel.entry.title}</i>, with its ratings, questions and meetings? This can’t be undone.
                    </p>
                    <p className="ccl-row">
                      <button
                        type="button"
                        className="ccl-btn is-hot"
                        onClick={() =>
                          onAct(() => getJson(`${API}/reads/${sel.id}`, { method: 'DELETE' }), 'Removed.').then(() => {
                            setOpen(null);
                            setAsking(false);
                          })
                        }
                      >
                        Remove it
                      </button>
                      <button type="button" className="ccl-btn" onClick={() => setAsking(false)}>
                        Cancel
                      </button>
                    </p>
                  </div>
                ) : (
                  <p>
                    <button type="button" className="ccl-link" onClick={() => setAsking(true)}>
                      Remove this back issue…
                    </button>
                  </p>
                ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ── Hall of heroes: the milestones as badges. ──
function Heroes({ milestones }) {
  const list = [...milestones.filter(m => m.earned), ...milestones.filter(m => !m.earned)];
  return (
    <section className="ccl-section" aria-labelledby="ccl-heroes">
      <h2 id="ccl-heroes" className="ccl-plank">
        Hall of heroes · {milestones.filter(m => m.earned).length} of {milestones.length}
      </h2>
      <ul className="ccl-heroes">
        {list.map(m => (
          <li key={m.key} className={m.earned ? 'is-earned' : ''}>
            <span className="ccl-badge" aria-hidden="true">
              {GLYPH[m.key] || '★'}
            </span>
            <span>
              <b>{m.name}</b>
              <span className="ccl-sr">{m.earned ? ' (earned)' : ' (not yet)'}</span>
              <small>{m.how}</small>
              {!m.earned && m.need > 1 && (
                <span className="ccl-meter" role="img" aria-label={`${Math.round((m.have / m.need) * 100)}%`}>
                  <i style={{ width: `${Math.round((m.have / m.need) * 100)}%` }} />
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Roll call: members as trading cards. ──
function RollCall({ members, plates, progress, readTitle, me, host, onAct }) {
  const byId = new Map((plates || []).map(p => [p.id, p]));
  return (
    <section className="ccl-section" aria-labelledby="ccl-roll">
      <h2 id="ccl-roll" className="ccl-plank">
        Roll call · {members.length}
      </h2>
      <ul className="ccl-roll">
        {members.map(m => {
          const p = byId.get(m.id),
            place = placeOf(progress, m.id);
          return (
            <li key={m.id} className={m.host ? 'is-host' : ''}>
              {m.host && <span className="ccl-sticker is-host">Host</span>}
              {host && !m.host && (
                <button
                  type="button"
                  className="ccl-x"
                  aria-label={`Remove ${m.name} from the club`}
                  title="Remove from the club"
                  onClick={() =>
                    onAct(
                      () => getJson(`${API}/members/${encodeURIComponent(m.id)}`, { method: 'DELETE' }),
                      `${m.name} is no longer in the club.`
                    )
                  }
                >
                  ×
                </button>
              )}
              <div className="ccl-tcard">
                <p className="ccl-tcard-name">
                  {m.name}
                  {m.id === me.id ? ' (you)' : ''}
                </p>
                <div className="ccl-tcard-art">
                  <span className="ccl-head is-big" style={{ '--head': headOf(m.name) }} aria-hidden="true">
                    {m.name[0]?.toUpperCase()}
                  </span>
                </div>
                {place && (
                  <div
                    className={`ccl-tcard-meter${place.pct == null ? ' is-status' : ''}`}
                    title={`${m.name}${readTitle ? ` in ${readTitle}` : ''}: ${place.label}`}
                  >
                    <span
                      className="ccl-tcard-bar"
                      {...(place.pct != null
                        ? {
                            role: 'progressbar',
                            'aria-valuenow': place.pct,
                            'aria-valuemin': 0,
                            'aria-valuemax': 100,
                            'aria-valuetext': place.label,
                          }
                        : { role: 'img' })}
                      aria-label={`${m.name}${readTitle ? ` in ${readTitle}` : ''}: ${place.label}`}
                    >
                      <i style={{ width: `${place.pct ?? 0}%` }} />
                    </span>
                    <small>{place.label}</small>
                  </div>
                )}
                <div className="ccl-tcard-stats">
                  <span>
                    <b>{p?.reads || 0}</b>
                    <small>Reads</small>
                  </span>
                  <span>
                    <b>{p?.finished || 0}</b>
                    <small>Finished</small>
                  </span>
                  <span>
                    <b>{p?.chosen || 0}</b>
                    <small>Picks</small>
                  </span>
                </div>
                <p className="ccl-tcard-power">
                  {p?.reads
                    ? `Power: ${p.badge}`
                    : p?.since
                      ? `Joined ${new Date(p.since).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`
                      : 'New to the club'}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {me.member && <Share mode={me.sharing} onAct={onAct} />}
      {me.member && !host && (
        <p>
          <button
            type="button"
            className="ccl-link"
            onClick={() => onAct(() => clubSend(`${API}/membership`, { member: false }), 'You left the club.')}
          >
            Leave the club
          </button>
        </p>
      )}
    </section>
  );
}

// ── Find a book or comic to nominate (the Comics dialog). ──
function FindComic({ pool, club, me, host, members, onClose, onDone }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [state, setState] = useState({ books: {}, comics: {} });
  const [pick, setPick] = useState(null);
  const [pitch, setPitch] = useState('');
  const [forWhom, setFor] = useState('');
  const [msg, setMsg] = useState('');
  const seq = useRef(0);
  const booksToo = accountSide() !== 'comics';
  const refresh = () => getJson(`${API}/summary`).then(s => setState({ books: s.books || {}, comics: s.comics || {} }), () => {});
  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound(null); return undefined; }
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const enc = encodeURIComponent(term);
      const [c, b] = await Promise.all([
        fetch(`/api/search/suggest?q=${enc}`).then(r => (r.ok ? r.json() : { results: [] })).catch(() => ({ results: [] })),
        booksToo ? getJson(`/api/bookshelf/suggest?q=${enc}&limit=8`).catch(() => ({ results: [] })) : { results: [] },
      ]);
      if (n !== seq.current) return;
      setFound({
        comics: (c.results || [])
          .filter(r => KIND[r.type])
          .slice(0, 10)
          .map(r => ({
            key: `${r.type}:${r.id}`,
            comic: { kind: r.type, id: String(r.id) },
            title: r.label,
            sub: r.type === 'list' ? r.sub : [KIND[r.type], r.sub].filter(Boolean).join(' · '),
            thumb: r.thumb,
          })),
        books: (b.results || [])
          .filter(r => r.type === 'book')
          .map(r => ({ key: r.id, bookId: r.id, title: r.label, sub: r.sub, thumb: r.thumb })),
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q, booksToo]);
  const left = club.poolLimit == null ? Infinity : club.poolLimit - me.nominations;
  const stateOf = r => (r.comic ? state.comics[r.key] : state.books[r.bookId]);
  async function nominate() {
    setMsg('');
    try {
      const by = forWhom ? { nominatedBy: forWhom } : {};
      await clubSend(`${API}/pool`, pick.comic ? { comic: pick.comic, pitch, ...by } : { bookId: pick.bookId, pitch, ...by });
      window.dispatchEvent(new Event(CLUB_CHANGED));
      setMsg(`${pick.title} is in the long box.`); setPick(null); setPitch(''); setFor(''); refresh(); onDone();
    } catch (e) { setMsg(e.message); }
  }
  const row = r => {
    const s = stateOf(r);
    return <li key={r.key}>
      {r.thumb ? <img src={r.thumb} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} /> : <span className="ccl-find-blank" aria-hidden="true" />}
      <span className="ccl-find-copy"><b>{r.title}</b>{r.sub && <small>{r.sub}</small>}</span>
      {s ? <em>★ {s === 'pool' ? 'In the box' : s === 'reading' ? 'The club’s read' : 'Read by the club'}</em>
        : <button type="button" className="ccl-btn" disabled={left <= 0} onClick={() => { setPick(r); setMsg(''); }}>Nominate</button>}
    </li>;
  };
  return (
    <Modal title="Find a book or comic" onClose={onClose} width={640} closeOnBackdrop={false} className="ccl-find">
      <div className="ccl-find-body">
        {pick ? (
          <div className="ccl-find-pick">
            <p>
              <b>{pick.title}</b>
              {pick.sub ? <small> · {pick.sub}</small> : null}
            </p>
            <label>
              <span>Why this one? (optional)</span>
              <textarea
                className="rl-input"
                rows={3}
                maxLength={400}
                value={pitch}
                onChange={e => setPitch(e.target.value)}
                placeholder="A line to make the case for it"
              />
            </label>
            {host && (
              <label>
                <span>Nominated by</span>
                <select value={forWhom} onChange={e => setFor(e.target.value)}>
                  <option value="">You</option>
                  {members
                    .filter(m => m.id !== me.id)
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <p className="ccl-row">
              <button type="button" className="ccl-btn is-hot" onClick={nominate}>
                Nominate
              </button>
              <button type="button" className="ccl-btn" onClick={() => setPick(null)}>
                Back
              </button>
            </p>
          </div>
        ) : (
          <>
            <input
              type="search"
              className="rl-input"
              autoFocus
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder={booksToo ? 'A series, event, run, list or book' : 'A series, event, run or list'}
              aria-label="Search"
            />
            <p className="ccl-small">
              {left <= 0
                ? 'Your share of the long box is full. Withdraw one to nominate another.'
                : left === Infinity
                  ? 'Nominate as many as you like.'
                  : `You can nominate ${left} more.`}
            </p>
          </>
        )}
        {msg && (
          <p className="ccl-small" role="status">
            {msg}
          </p>
        )}
        {!pick && found && (
          <>
            <h3>In Comics</h3>
            {found.comics.length ? (
              <ul className="ccl-find-list">{found.comics.map(row)}</ul>
            ) : (
              <p className="ccl-small">No series, event, run or list matches.</p>
            )}
            {booksToo && (
              <>
                <h3>Books in the library</h3>
                {found.books.length ? (
                  <ul className="ccl-find-list">{found.books.map(row)}</ul>
                ) : (
                  <p className="ccl-small">No book matches.</p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
