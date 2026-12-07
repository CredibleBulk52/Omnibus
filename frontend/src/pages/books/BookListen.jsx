import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAudioPlayer, SPEEDS, SLEEP_MINUTES, clock, span } from '../../audio/AudioPlayer';
import { icons, speedLabel, sleepNote } from '../../audio/MiniPlayer';
import { coverUrl, getJson } from './booksApi';
import { ebookToAudio } from './bookSync';
import './listen.css';

// ─── The full player, /books/listen/:id (2026-12-06; mockup "A · Listening room", chosen by the user) ───
// The cover, the book and the chapter, a whole-book line with the chapters marked, back 15 / forward 30 and the
// chapters either side of play, speed, the sleep timer (minutes or the end of the chapter), Mark finished, and the
// ebook when there is one. The chapters list runs down the right. Playing itself lives in AudioPlayer.jsx, so leaving
// this page leaves the book playing in the mini player.
// 2026-12-06 (user's list): the bar is the chapter's, with a small whole-book line under it; "Chapter 6 of 21" easier to
// see; volume; the sleep timer kept for every book (20 minutes too, fading out over a minute); Start over; a notepad.
export default function BookListen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const p = useAudioPlayer();
  const listRef = useRef(null);
  const [noCover, setNoCover] = useState(false);
  const here = p?.session?.book?.id === id;
  useEffect(() => { if (p && !here) p.open(id); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the chapter playing in view in the list. Only the list scrolls: on a phone the list is part of the page, and
  // scrollIntoView would move the whole page down to it (2026-12 clean-up).
  useEffect(() => {
    const list = listRef.current, now = list?.querySelector('.is-now');
    if (!now || list.scrollHeight <= list.clientHeight) return;
    const top = now.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop, bottom = top + now.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [p?.chapterIndex, here]);
  const ticks = useMemo(() => {
    const chs = here ? p.session.copy.chapters : [], d = here ? p.duration : 0;
    return d && chs.length > 1 ? chs.slice(1).map(c => (c.start / d) * 100) : [];
  }, [here, p?.session, p?.duration]); // eslint-disable-line react-hooks/exhaustive-deps
  const [asking, setAsking] = useState(false);
  // The reader's place, fresh (it may have moved since the player opened), and Listen from here / Continue listening from
  // the reading place (?from=read, 2026-12-07): the player starts at the matching time (bookSync.js).
  const [readingNow, setReadingNow] = useState(null);
  const [jumpNote, setJumpNote] = useState('');
  const fromRead = useRef(new URLSearchParams(window.location.search).get('from') === 'read');
  useEffect(() => {
    if (!here) return undefined;
    let live = true;
    getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/listening`).then(d => {
      if (!live) return;
      setReadingNow(d.reading || null);
      if (!fromRead.current) return;
      fromRead.current = false;
      window.history.replaceState(window.history.state, '', window.location.pathname);
      if (!d.reading) return;
      const c = p.session.copy, to = ebookToAudio(d.reading, { duration: c.duration, chapters: c.chapters || [] });
      p.seek(to.position, true);
      setJumpNote(to.how === 'chapter' ? `Started where you stopped reading: ${to.label}.`
        : `Started at about where you stopped reading (${Math.round((d.reading.fraction || 0) * 100)}% of the ebook).`);
    }, () => {});
    return () => { live = false; };
  }, [here, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!p) return null;
  if (!here) return <div className="bks-wrap"><p className="bks-muted" role="status">{p.error || 'Opening the audiobook…'}</p>
    {p.error && <p><Link to={`/books/book/${encodeURIComponent(id)}`}>Back to the book</Link></p>}</div>;

  const { session, position, duration, playing, chapter, chapterIndex, speed, sleep, sleepChoice, volume, error, loading } = p;
  const { book, copy } = session;
  const chapters = copy.chapters || [];
  // The bar is the chapter's (the whole book when there are no chapters).
  const chapterStart = chapter ? chapter.start : 0;
  const chapterEnd = chapter ? (chapter.end ?? chapters[chapterIndex + 1]?.start ?? duration) : duration;
  const inChapter = Math.max(0, position - chapterStart), chapterLen = Math.max(1, chapterEnd - chapterStart);
  const listened = duration ? position / duration : 0;
  const reading = (readingNow || session.reading)?.fraction;
  // Listening further than reading: Read opens the ebook at the listening place (2026-12-07, user).
  const readFromHere = (reading || 0) + 0.005 < listened;
  // Times at the chosen speed (2026-12-07, user): the chapter bar's two times, what is left of the chapter and of the book.
  const rate = Number(speed) > 0 ? Number(speed) : 1;
  const atSpeed = s => Math.max(0, s) / rate;
  const finished = !!session.place?.finished && position >= duration - 1;
  const sleepText = sleepNote(sleep, sleepChoice, playing);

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

            {chapter && <p className="bkl-chapter-kicker"><span>Chapter {chapterIndex + 1}</span> of {chapters.length}</p>}
            <p className="bkl-chapter">{chapter?.title || (copy.parts.length > 1 ? `Part ${1 + copy.parts.findIndex((x, k) => position < x.start + x.duration || k === copy.parts.length - 1)}` : book.title)}</p>

            <div className="bkl-timeline">
              <div className="bkl-track">
                <i className="bkl-fill" style={{ width: `${Math.min(100, (inChapter / chapterLen) * 100)}%` }} />
                <input type="range" min={0} max={Math.max(1, Math.round(chapterLen))} step={1} value={Math.min(Math.round(chapterLen), Math.round(inChapter))}
                  aria-label={chapter ? 'Place in the chapter' : 'Place in the book'} aria-valuetext={`${clock(inChapter)} of ${clock(chapterLen)}`}
                  onChange={e => p.seek(chapterStart + Number(e.target.value))} />
              </div>
              <div className="bkl-times">
                <span>{clock(atSpeed(inChapter))}</span>
                <span className="bkl-left">{chapter ? `${span(atSpeed(chapterEnd - position))} left in chapter` : ''}</span>
                <span>−{clock(atSpeed(chapterEnd - position))}</span>
              </div>
              {chapter && <div className="bkl-book" title="The whole book">
                <div className="bkl-book-line" aria-hidden="true">
                  <i style={{ width: `${listened * 100}%` }} />
                  {ticks.map((t, k) => <b key={k} style={{ left: `${t}%` }} />)}
                </div>
                <span>Book {Math.round(listened * 100)}% · {span(atSpeed(duration - position))} left{rate !== 1 ? ` at ${speedLabel(rate)}` : ''}</span>
              </div>}
            </div>

            <div className="bkl-transport">
              <button type="button" className="bkl-round" onClick={p.prevChapter} aria-label="Previous chapter" title="Previous chapter">{icons.prev}</button>
              <button type="button" className="bkl-round bkl-skip" onClick={p.back} aria-label="Back 15 seconds" title="Back 15 seconds"><SkipIcon back />15</button>
              <button type="button" className="bkl-play" onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}>{playing ? icons.pause : icons.play}</button>
              <button type="button" className="bkl-round bkl-skip" onClick={p.forward} aria-label="Forward 30 seconds" title="Forward 30 seconds"><SkipIcon />30</button>
              <button type="button" className="bkl-round" onClick={p.nextChapter} aria-label="Next chapter" title="Next chapter">{icons.next}</button>
            </div>
            {(error || (loading && playing)) && <p className="bkl-note" role="status">{error || 'Loading…'}</p>}
            {jumpNote && !error && <p className="bkl-note is-info" role="status">{jumpNote}</p>}

            {/* Two rows (2026-12-07, user): how it plays, then what to do with the book. */}
            <div className="bkl-options" role="group" aria-label="Playback">
              <label className="bkl-pill">Speed
                <select value={speed} onChange={e => p.setSpeed(e.target.value)}>{SPEEDS.map(v => <option key={v} value={v}>{speedLabel(v)}</option>)}</select>
              </label>
              <label className={`bkl-pill${sleepChoice ? ' is-on' : ''}${sleep?.fading ? ' is-fading' : ''}`}>Sleep
                <select value={sleepChoice} onChange={e => p.setSleep(e.target.value)}>
                  <option value="">Off</option>
                  {SLEEP_MINUTES.map(m => <option key={m} value={m}>{m} min</option>)}
                  {(chapters.length > 0 || sleepChoice === 'chapter') && <option value="chapter">End of chapter</option>}
                </select>
                {sleepText && <span className="bkl-pill-note" role={sleep?.fading ? 'status' : undefined}>{sleepText}</span>}
              </label>
              <label className="bkl-pill bkl-volume" title="Volume">
                <span aria-hidden="true">{volume === 0 ? icons.mute : icons.volume}</span>
                <input type="range" min={0} max={1} step={0.05} value={volume} aria-label="Volume" aria-valuetext={`${Math.round(volume * 100)}%`}
                  onChange={e => p.setVolume(e.target.value)} />
              </label>
            </div>
            <div className="bkl-options bkl-actions" role="group" aria-label="This book">
              {asking
                ? <span className="bkl-pill bkl-ask" role="group" aria-label="Start over">Start from the beginning?
                    <button type="button" onClick={() => { setAsking(false); p.startOver(); }}>Yes</button>
                    <button type="button" onClick={() => setAsking(false)}>No</button></span>
                : <button type="button" className="bkl-pill" onClick={() => setAsking(true)} disabled={position < 1 && !session.place}>Start over</button>}
              <button type="button" className="bkl-pill" onClick={p.finish} disabled={finished}>{finished ? 'Finished' : 'Mark finished'}</button>
              {session.readable && (readFromHere
                ? <button type="button" className="bkl-pill is-on" title="Opens the ebook at the place you have listened to"
                    onClick={() => navigate(`/books/read/${encodeURIComponent(book.id)}?from=listen&at=${Math.floor(position)}`)}>Read from here</button>
                : <button type="button" className="bkl-pill" onClick={() => navigate(`/books/read/${encodeURIComponent(book.id)}`)}>
                    Read the ebook{reading ? ` · ${Math.round(reading * 100)}%` : ''}</button>)}
              {/* On this device (2026-12-06; saved from Manage book on the book's page). */}
              {session.offline && <span className="bkl-pill" role="status">Playing from this device</span>}
            </div>
            <p className="bkl-hint">Your place is saved as you listen. The Nightstand and the club show whichever is further:
              listening {Math.round(listened * 100)}%{reading != null ? ` or reading ${Math.round(reading * 100)}%` : ''}.
              {session.readable ? ' Read from here and the reader\'s Listen from here carry your place across, matched by chapter where the two line up.' : ''}</p>
            <Notes key={book.id} text={session.notes?.text || ''} save={p.saveNotes} />
          </div>
        </section>

        {chapters.length > 0 && <aside className="bkl-chapters" aria-label="Chapters">
          <div className="bkl-chapters-head"><h2>Chapters</h2><span>{chapters.length}</span></div>
          <ol ref={listRef}>{chapters.map((c, k) => {
            const len = (c.end ?? chapters[k + 1]?.start ?? duration) - c.start;
            const now = k === chapterIndex, done = k < chapterIndex;
            return <li key={k} className={now ? 'is-now' : done ? 'is-done' : ''}>
              <button type="button" onClick={() => p.seek(c.start, true)} aria-current={now ? 'true' : undefined}>
                <span>{k + 1} · {c.title}</span><span>{now ? `${clock(atSpeed(chapterEnd - position))} left` : clock(len)}</span>
              </button>
            </li>;
          })}</ol>
        </aside>}
      </div>
    </div>
  );
}

// One notepad per book, for this listener; saved a moment after typing stops (and on leaving).
function Notes({ text, save }) {
  const [value, setValue] = useState(text);
  const [state, setState] = useState('');
  const pending = useRef(null);
  const flush = () => {
    if (pending.current == null) return;
    const v = pending.current; pending.current = null;
    setState('Saving…');
    save(v).then(() => setState('Saved'), e => setState(e.message));
  };
  useEffect(() => {
    if (pending.current == null) return undefined;
    const t = setTimeout(flush, 1000);
    return () => clearTimeout(t);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="bkl-notes" aria-labelledby="bkl-notes-h">
      <div className="bkl-notes-head"><h2 id="bkl-notes-h">Notes</h2><span role="status">{state}</span></div>
      <textarea value={value} rows={5} maxLength={20000} placeholder="Names, places, things to look up… Only you see these."
        onChange={e => { setValue(e.target.value); pending.current = e.target.value; setState(''); }} onBlur={flush} />
    </section>
  );
}

function SkipIcon({ back = false }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    {back ? <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /> : <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />}</svg>;
}
