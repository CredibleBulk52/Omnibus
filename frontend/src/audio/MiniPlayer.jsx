import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAudioPlayer, SPEEDS, span } from './AudioPlayer';
import './miniPlayer.css';

// ─── The mini player (2026-12-06; mockup "Mini player bar", user: "a bar along the bottom", "keep playing everywhere",
// "also have a chapter forward and back on the mini and speed control") ───
// Shown on every page of both sides while a book is open in the player, except the full player itself. It keeps the
// Books look on the Comics side, so it reads as the book still playing. The assistants' buttons move up above it
// (body.has-mini-player, miniPlayer.css).
const Icon = ({ d, fill }) => <svg width="18" height="18" viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
export const icons = {
  prev: <Icon d={<path d="M6 5v14M19 6l-9 6 9 6V6z" />} />,
  next: <Icon d={<path d="M18 5v14M5 6l9 6-9 6V6z" />} />,
  play: <Icon fill d={<path d="M8 5.5v13l11-6.5z" />} />,
  pause: <Icon fill d={<><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></>} />,
  open: <Icon d={<path d="M6 15l6-6 6 6" />} />,
  close: <Icon d={<path d="M6 6l12 12M18 6L6 18" />} />,
  volume: <Icon d={<><path d="M4 9v6h4l5 4V5L8 9H4z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" /></>} />,
  mute: <Icon d={<><path d="M4 9v6h4l5 4V5L8 9H4z" /><path d="M17 9l5 6M22 9l-5 6" /></>} />,
};
export const speedLabel = v => `${Number(v)}×`;
// The sleep timer in a few words: "18 min left", "at chapter end", "Sleeping…", or (set, not playing) "when playing".
export function sleepNote(sleep, choice, playing) {
  if (sleep?.fading) return 'Sleeping…';
  if (sleep?.leftMs != null) return `${Math.max(1, Math.ceil(sleep.leftMs / 60000))} min left`;
  if (sleep) return 'at chapter end';
  return choice && !playing ? (choice === 'chapter' ? 'chapter end' : `${choice} min`) : '';
}

export default function MiniPlayer({ side = 'books' }) {
  const p = useAudioPlayer();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [noCover, setNoCover] = useState(false);
  useEffect(() => setNoCover(false), [p?.session?.book?.id]);
  const onPlayer = /^\/books\/listen\//.test(pathname);
  const shown = !!p?.session && !onPlayer;
  useEffect(() => {
    if (!shown) return undefined;
    document.body.classList.add('has-mini-player');
    return () => document.body.classList.remove('has-mini-player');
  }, [shown]);
  if (!shown) return null;
  const { session, position, duration, playing, chapter, chapterIndex, speed, sleep, sleepChoice, volume, loading } = p;
  const book = session.book;
  // The line is the chapter's (2026-12-06, user: "chapter progress bar instead of whole book").
  const chs = session.copy.chapters || [];
  const from = chapter ? chapter.start : 0, to = chapter ? (chapter.end ?? chs[chapterIndex + 1]?.start ?? duration) : duration;
  const pct = to > from ? Math.min(100, Math.max(0, ((position - from) / (to - from)) * 100)) : 0;
  const sleepText = sleepNote(sleep, sleepChoice, playing);
  // At the chosen speed (2026-12-07), as on the full player.
  const chapterLeft = (chapter ? Math.max(0, (chapter.end ?? duration) - position) : Math.max(0, duration - position)) / (Number(speed) > 0 ? Number(speed) : 1);
  const openPlayer = () => navigate(`/books/listen/${encodeURIComponent(book.id)}`);
  return (
    <div className={`mini-player mini-player--${side}`} role="region" aria-label={`Now playing: ${book.title}`}>
      <div className="mini-player-line" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
      <button type="button" className="mini-player-book" onClick={openPlayer} title="Open the player">
        {book.hasCover && !noCover ? <img src={`/api/bookshelf/covers/${encodeURIComponent(book.id)}`} alt="" onError={() => setNoCover(true)} /> : <span className="mini-player-nocover" aria-hidden="true" />}
        <span className="mini-player-text">
          <strong>{book.title}</strong>
          <span>{chapter ? `${chapter.title} · ` : ''}{span(chapterLeft)} left{side === 'comics' ? <> · <em>from Books</em></> : null}{sleep ? ` · sleep ${sleepText}` : ''}</span>
        </span>
      </button>
      <div className="mini-player-controls">
        <button type="button" className="mp-btn mp-chapter" onClick={p.prevChapter} aria-label="Previous chapter" title="Previous chapter">{icons.prev}</button>
        <button type="button" className="mp-btn mp-skip" onClick={p.back} aria-label="Back 15 seconds" title="Back 15 seconds">−15</button>
        <button type="button" className={`mp-play${loading && playing ? ' is-loading' : ''}`} onClick={p.toggle} aria-label={playing ? 'Pause' : 'Play'}>{playing ? icons.pause : icons.play}</button>
        <button type="button" className="mp-btn mp-skip" onClick={p.forward} aria-label="Forward 30 seconds" title="Forward 30 seconds">+30</button>
        <button type="button" className="mp-btn mp-chapter" onClick={p.nextChapter} aria-label="Next chapter" title="Next chapter">{icons.next}</button>
      </div>
      <div className="mini-player-end">
        <label className="mp-volume" title={`Volume ${Math.round(volume * 100)}%`}>
          <span aria-hidden="true">{volume === 0 ? icons.mute : icons.volume}</span>
          <input type="range" min={0} max={1} step={0.05} value={volume} aria-label="Volume" aria-valuetext={`${Math.round(volume * 100)}%`} onChange={e => p.setVolume(e.target.value)} />
        </label>
        <label className="mp-speed" title="Speed">
          <span className="bks-sr-only mp-sr">Speed</span>
          <select value={speed} onChange={e => p.setSpeed(e.target.value)}>
            {SPEEDS.map(v => <option key={v} value={v}>{speedLabel(v)}</option>)}
          </select>
        </label>
        <button type="button" className="mp-btn mp-round" onClick={openPlayer} aria-label="Open the player" title="Open the player">{icons.open}</button>
        <button type="button" className="mp-btn mp-round mp-close" onClick={p.close} aria-label="Stop and close the player" title="Stop and close">{icons.close}</button>
      </div>
    </div>
  );
}
