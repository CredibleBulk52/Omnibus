import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAudioPlayer, SPEEDS, SLEEP_MINUTES, clock, span } from '../../audio/AudioPlayer';
import { icons, speedLabel } from '../../audio/MiniPlayer';
import { coverUrl } from './booksApi';
import './listen.css';

// ─── The full player, /books/listen/:id (2026-12-06; mockup "A · Listening room", chosen by the user) ───
// The cover, the book and the chapter, a whole-book line with the chapters marked, back 15 / forward 30 and the
// chapters either side of play, speed, the sleep timer (minutes or the end of the chapter), Mark finished, and the
// ebook when there is one. The chapters list runs down the right. Playing itself lives in AudioPlayer.jsx, so leaving
// this page leaves the book playing in the mini player.
export default function BookListen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const p = useAudioPlayer();
  const listRef = useRef(null);
  const [noCover, setNoCover] = useState(false);
  const here = p?.session?.book?.id === id;
  useEffect(() => { if (p && !here) p.open(id); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the chapter playing in view in the list.
  useEffect(() => { listRef.current?.querySelector('.is-now')?.scrollIntoView({ block: 'nearest' }); }, [p?.chapterIndex, here]);
  const ticks = useMemo(() => {
    const chs = here ? p.session.copy.chapters : [], d = here ? p.duration : 0;
    return d && chs.length > 1 ? chs.slice(1).map(c => (c.start / d) * 100) : [];
  }, [here, p?.session, p?.duration]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!p) return null;
  if (!here) return <div className="bks-wrap"><p className="bks-muted" role="status">{p.error || 'Opening the audiobook…'}</p>
    {p.error && <p><Link to={`/books/book/${encodeURIComponent(id)}`}>Back to the book</Link></p>}</div>;

  const { session, position, duration, playing, chapter, chapterIndex, speed, sleep, error, loading } = p;
  const { book, copy } = session;
  const chapters = copy.chapters || [];
  const chapterEnd = chapter ? (chapter.end ?? duration) : duration;
  const listened = duration ? position / duration : 0;
  const reading = session.reading?.fraction;
  const finished = !!session.place?.finished && position >= duration - 1;
  const sleepValue = sleep ? (sleep.chapter != null ? 'chapter' : String(sleep.minutes)) : '';
  const sleepLeft = sleep?.endsAt ? Math.max(0, Math.round((sleep.endsAt - Date.now()) / 60000)) : null;

  return (
    <div className="bkl">
      <div className="bkl-top">
        <Link to={`/books/book/${encodeURIComponent(book.id)}`} className="bkl-back">← {book.title}</Link>
        <span className="bkl-kicker">{playing ? 'Now listening' : 'Paused'}</span>
      </div>
      <div className="bkl-room">
        <section className="bkl-player" aria-label="Player">
          <div className="bkl-cover-col">
            {book.hasCover && !noCover ? <img className="bkl-cover" src={coverUrl(book.id)} alt={`Cover of ${book.title}`} onError={() => setNoCover(true)} />
              : <div className="bkl-cover bkl-cover-blank" role="img" aria-label={`No cover for ${book.title}`}><span>{book.title}</span></div>}
            <p className="bkl-facts"><span>Audiobook · {copy.format.toUpperCase()}</span><span>{span(duration)}</span></p>
          </div>
          <div className="bkl-main">
            <h1 className="bkl-title">{book.title}</h1>
            <p className="bkl-by">{book.authors?.length ? <>by <span>{book.authors.join(', ')}</span></> : null}
              {copy.narrators?.length ? <> · read by {copy.narrators.join(', ')}</> : null}</p>

            {chapter && <p className="bkl-chapter-kicker">Chapter {chapterIndex + 1} of {chapters.length}</p>}
            <p className="bkl-chapter">{chapter?.title || (copy.parts.length > 1 ? `Part ${1 + copy.parts.findIndex((x, k) => position < x.start + x.duration || k === copy.parts.length - 1)}` : book.title)}</p>

            <div className="bkl-timeline">
              <div className="bkl-track">
                <i className="bkl-fill" style={{ width: `${listened * 100}%` }} />
                {ticks.map((t, k) => <b key={k} className="bkl-tick" style={{ left: `${t}%` }} />)}
                <input type="range" min={0} max={Math.max(1, Math.round(duration))} step={1} value={Math.round(position)} aria-label="Place in the book"
                  aria-valuetext={`${clock(position)} of ${clock(duration)}`} onChange={e => p.seek(Number(e.target.value))} />
              </div>
              <div className="bkl-times">
                <span>{clock(position)}</span>
                <span className="bkl-left">{chapter ? `${span(chapterEnd - position)} left in chapter` : ''}</span>
                <span>−{clock(duration - position)}</span>
              </div>
            </div>

            <div className="bkl-transport">
              <button type="button" className="bkl-round" onClick={p.prevChapter} aria-label="Previous chapter" title="Previous chapter">{icons.prev}</button>
              <button type="button" className="bkl-round bkl-skip" onClick={p.back} aria-label="Back 15 seconds" title="Back 15 seconds"><SkipIcon back />15</button>
              <button type="button" className="bkl-play" onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}>{playing ? icons.pause : icons.play}</button>
              <button type="button" className="bkl-round bkl-skip" onClick={p.forward} aria-label="Forward 30 seconds" title="Forward 30 seconds"><SkipIcon />30</button>
              <button type="button" className="bkl-round" onClick={p.nextChapter} aria-label="Next chapter" title="Next chapter">{icons.next}</button>
            </div>
            {(error || (loading && playing)) && <p className="bkl-note" role="status">{error || 'Loading…'}</p>}

            <div className="bkl-options">
              <label className="bkl-pill">Speed
                <select value={speed} onChange={e => p.setSpeed(e.target.value)}>{SPEEDS.map(v => <option key={v} value={v}>{speedLabel(v)}</option>)}</select>
              </label>
              <label className={`bkl-pill${sleep ? ' is-on' : ''}`}>Sleep
                <select value={sleepValue} onChange={e => p.setSleep(e.target.value || null)}>
                  <option value="">Off</option>
                  {SLEEP_MINUTES.map(m => <option key={m} value={m}>{m} min</option>)}
                  {chapters.length > 0 && <option value="chapter">End of chapter</option>}
                </select>
                {sleepLeft != null && <span className="bkl-pill-note">{sleepLeft} min left</span>}
              </label>
              <button type="button" className="bkl-pill" onClick={p.finish} disabled={finished}>{finished ? 'Finished' : 'Mark finished'}</button>
              {session.readable && <button type="button" className="bkl-pill" onClick={() => navigate(`/books/read/${encodeURIComponent(book.id)}`)}>
                Read the ebook{reading ? ` · ${Math.round(reading * 100)}%` : ''}</button>}
            </div>
            <p className="bkl-hint">Your place is saved as you listen. Continue, the Nightstand and the club show whichever is further:
              listening {Math.round(listened * 100)}%{reading != null ? ` or reading ${Math.round(reading * 100)}%` : ''}.</p>
          </div>
        </section>

        {chapters.length > 0 && <aside className="bkl-chapters" aria-label="Chapters">
          <div className="bkl-chapters-head"><h2>Chapters</h2><span>{chapters.length}</span></div>
          <ol ref={listRef}>{chapters.map((c, k) => {
            const len = (c.end ?? chapters[k + 1]?.start ?? duration) - c.start;
            const now = k === chapterIndex, done = k < chapterIndex;
            return <li key={k} className={now ? 'is-now' : done ? 'is-done' : ''}>
              <button type="button" onClick={() => p.seek(c.start, true)} aria-current={now ? 'true' : undefined}>
                <span>{k + 1} · {c.title}</span><span>{now ? `${clock(chapterEnd - position)} left` : clock(len)}</span>
              </button>
            </li>;
          })}</ol>
        </aside>}
      </div>
    </div>
  );
}

function SkipIcon({ back = false }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    {back ? <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /> : <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />}</svg>;
}
