import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson, authorLine } from '../booksApi';
import { BookCover } from '../BookCard';
import { Jacket } from '../discover/discoverParts';
import { clubSend } from './Nominate';
import './club.css';

// ─── Books Home: the book club's card (2026-12-05; claude/BOOKS_CLUB_PLAN.md) ───
// The club's current book and the next meeting, with a countdown and RSVP; or an open vote. Shown only when there is
// something to show and the reader is a member.
const RSVP = [['going', 'Going'], ['maybe', 'Maybe'], ['no', 'Can’t']];
function countdown(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return 'happening now';
  const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return d >= 1 ? `in ${d} day${d === 1 ? '' : 's'}${d < 3 && h ? `, ${h} hour${h === 1 ? '' : 's'}` : ''}` : h >= 1 ? `in ${h} hour${h === 1 ? '' : 's'}` : `in ${m} minute${m === 1 ? '' : 's'}`;
}

export default function ClubCard() {
  const [club, setClub] = useState(null);
  const load = () => getJson('/api/bookshelf/club/summary').then(setClub, () => setClub(null));
  useEffect(() => { load(); }, []);
  if (!club?.member || (!club.current && !club.meeting && !club.round)) return null;
  const { current, meeting, round } = club;
  const by = current ? (current.book ? authorLine(current.book.authors) : current.comic ? `${current.comic.label} · comics` : (current.wanted?.authors || []).join(', ')) : '';
  return (
    <section className="bkc-home" aria-labelledby="bkc-home-title">
      {current && (current.book ? <Link className="bkc-home-cover" to={`/books/book/${encodeURIComponent(current.book.id)}`} aria-label={`Open ${current.book.title || current.title}`}><BookCover book={current.book} /></Link>
        : current.comic ? <Link className="bkc-home-cover" to={current.comic.link} aria-label={`Open ${current.title} in Comics`}>{current.comic.cover ? <img src={current.comic.cover} alt="" loading="lazy" /> : <Jacket item={{ title: current.title }} />}</Link>
        : current.wanted ? <span className="bkc-home-cover"><Jacket item={current.wanted} /></span> : null)}
      <div className="bkc-home-copy">
        <p className="bks-kicker" id="bkc-home-title"><Link to="/books/club">{club.name}</Link></p>
        {current && <p className="bkc-home-book"><span>Reading</span> <strong>{current.title}</strong>{by && <small> · {by}</small>}</p>}
        {meeting ? <>
          <p className="bkc-home-when"><strong>{new Date(meeting.startsAt).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</strong>
            <span className="bkc-countdown">{countdown(meeting.startsAt)}</span></p>
          <div className="bkc-rsvp is-small" role="group" aria-label="Are you coming?">
            {RSVP.map(([a, label]) => <button key={a} type="button" className={`bks-btn${meeting.mine === a ? ' is-on' : ''}`} aria-pressed={meeting.mine === a}
              onClick={() => clubSend(`/api/bookshelf/club/meetings/${meeting.id}/rsvp`, { answer: meeting.mine === a ? null : a }, 'PUT').then(load, () => {})}>{label}</button>)}
            {meeting.place && /^https?:\/\//i.test(meeting.place) && <a className="bks-btn bks-btn-primary" href={meeting.place} target="_blank" rel="noreferrer noopener">{/discord/i.test(meeting.place) ? 'Discord' : 'Join'} ↗</a>}
          </div>
        </> : round?.method === 'vote' ? <p className="bkc-home-when"><Link to="/books/club">A vote for the next book is open</Link>{round.closesAt && <span className="bkc-countdown">closes {countdown(round.closesAt)}</span>}</p>
          : <p className="bks-note"><Link to="/books/club">No meeting set yet</Link></p>}
      </div>
    </section>
  );
}
