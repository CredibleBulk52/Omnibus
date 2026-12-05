import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { getJson } from '../booksApi';
import { booksLayer } from './BookMenu';
import AddToShelf, { SHELVES_CHANGED } from './AddToShelf';
import NightstandButton from './NightstandButton';
import NominateButton from '../club/NominateButton';
import ListenButton from '../reader/ListenButton';
import { peekCard, knownCard, forgetCards, duration } from './peekData';
import './bookPeek.css';

// ─── A book's hover card (2026-12-04; user: synopsis, awards and adaptations, length and reading time, actions) ───
// Over a book on a shelf (the libraries, Home, author and series pages, My Shelves): after a short rest of the
// pointer, or a press held on a phone, or keyboard focus held on the cover. It stays open while the pointer is on it,
// and closes on leaving, Escape or scrolling. Data: peekData.js (one request for the books a pointer passes over).
const OPEN_AFTER = 450, CLOSE_AFTER = 160, PRESS = 450;
const RESULT = { won: 'Winner', shortlisted: 'Shortlisted', longlisted: 'Longlisted' };

function Card({ id, title, anchor, onEnter, onLeave, onClose, onHold }) {
  const navigate = useNavigate();
  const [card, setCard] = useState(() => knownCard(id));
  const [error, setError] = useState('');
  const [shelves, setShelves] = useState(null);
  const [adding, setAdding] = useState(false);
  const [pos, setPos] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    let live = true;
    if (card === undefined) peekCard(id).then(c => { if (live) setCard(c); }, e => { if (live) setError(e.message || 'Could not load this book.'); });
    const loadShelves = () => getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/shelves`).then(d => { if (live) setShelves(d); }, () => {});
    loadShelves();
    return () => { live = false; };
  }, [id]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Beside the cover: to its right when there is room, else its left; kept on screen.
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect(), w = box.current?.offsetWidth || 340, h = box.current?.offsetHeight || 300;
    const right = r.right + 12 + w <= window.innerWidth - 8;
    const left = right ? r.right + 12 : Math.max(8, r.left - 12 - w);
    const top = Math.max(8, Math.min(r.top - 8, window.innerHeight - h - 8));
    setPos({ left, top, side: right ? 'right' : 'left' });
  }, [anchor, card, shelves]);
  useEffect(() => {
    const key = e => { if (e.key === 'Escape') onClose(true); };
    // A tap elsewhere closes it (on a phone there is no pointer leaving).
    const outside = e => { if (!box.current?.contains(e.target) && !anchor.contains(e.target)) onClose(); };
    document.addEventListener('pointerdown', outside);
    const scroll = e => { if (!box.current?.contains(e.target)) onClose(); };
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', outside); window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', onClose); };
  }, [onClose, anchor]);
  const changed = useCallback(async () => {
    forgetCards();
    try { setShelves(await getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/shelves`)); } catch { /* keep */ }
  }, [id]);

  const c = card;
  const p = c?.progress;
  const facts = c ? [
    c.pages ? `${c.pages} pages` : null,
    c.minutes ? `${c.estimate === 'pages' ? 'about ' : ''}${duration(c.minutes)} to read` : null,
  ].filter(Boolean) : [];
  const readLabel = p?.finished ? 'Read again' : p?.fraction > 0 ? `Continue · ${Math.round(p.fraction * 100)}%` : 'Read';
  return createPortal(
    <div ref={box} className={`bks-peek is-${pos?.side || 'right'}`} role="dialog" aria-label={`About ${title}`}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}
      onMouseEnter={onEnter} onMouseLeave={onLeave} onClick={e => e.stopPropagation()}>
      <div className="bks-peek-head">
        <Link className="bks-peek-title" to={`/books/book/${encodeURIComponent(id)}`} onClick={() => onClose()}>{c?.title || title}</Link>
        {c?.authors?.length > 0 && <div className="bks-peek-by">{c.authors.join(', ')}</div>}
        {c?.series && <Link className="bks-peek-series" to={`/books/series/${encodeURIComponent(c.series.id)}`} onClick={() => onClose()}>
          {c.series.position != null && c.series.position !== '' ? `Book ${c.series.position} of ` : ''}{c.series.name}</Link>}
      </div>
      {!c && !error && <p className="bks-peek-wait" role="status">Opening…</p>}
      {error && <p className="bks-peek-wait" role="alert">{error}</p>}
      {c && <>
        {(c.awards.total > 0 || c.adaptations.total > 0) && <div className="bks-peek-honours">
          {c.awards.list.map((a, i) => <span key={i} className={`bks-peek-seal is-${a.result}`} title={`${RESULT[a.result] || a.result}: ${a.name}, ${a.year}${a.series ? ` (the ${a.series} series)` : ''}`}>
            {a.short} {a.year}<small>{RESULT[a.result] || a.result}</small></span>)}
          {c.awards.total > c.awards.list.length && <span className="bks-peek-more">+{c.awards.total - c.awards.list.length} more</span>}
          {c.adaptations.list.map((a, i) => <span key={`a${i}`} className="bks-peek-screen" title={`${a.kind === 'tv' ? 'Television' : 'Film'}: ${a.title}${a.year ? `, ${a.year}` : ''}`}>
            {a.kind === 'tv' ? 'TV' : 'Film'} · {a.title}{a.year ? ` (${a.year})` : ''}</span>)}
          {c.adaptations.total > c.adaptations.list.length && <span className="bks-peek-more">+{c.adaptations.total - c.adaptations.list.length} on screen</span>}
        </div>}
        {c.synopsis ? <p className="bks-peek-synopsis">{c.synopsis}</p> : <p className="bks-peek-synopsis is-empty">No synopsis yet.</p>}
        {(facts.length > 0 || p) && <p className="bks-peek-facts">
          {facts.join(' · ')}
          {p && <span className="bks-peek-progress">{p.finished ? '✓ Finished' : `${Math.round(p.fraction * 100)}% read${p.minutesLeft ? ` · ${duration(p.minutesLeft)} left` : ''}`}</span>}
        </p>}
        {p && !p.finished && p.fraction > 0 && <div className="bks-peek-bar" aria-hidden="true"><i style={{ width: `${Math.round(p.fraction * 100)}%` }} /></div>}
        <div className="bks-peek-actions">
          {c.readable && <button type="button" className="bks-btn bks-btn-primary" onClick={() => { onClose(); navigate(`/books/read/${encodeURIComponent(id)}`); }}>{readLabel}</button>}
          <ListenButton book={{ id, listenable: !!c.listenable }} className="bks-btn bks-btn-primary" onGo={onClose} />
          {shelves && <NightstandButton bookId={id} info={shelves} onChanged={changed} />}
          <NominateButton bookId={id} title={c?.title || title} className="bks-btn" onOpen={() => onHold(true)} onClose={() => onHold(false)} />
          <button type="button" className="bks-btn" onClick={() => { onHold(true); setAdding(true); }}>＋ Shelf…</button>
        </div>
      </>}
      {/* While the shelf picker is open the card stays (the pointer is over the picker, not the card). */}
      {adding && <AddToShelf bookId={id} title={c?.title || title} onClose={() => { setAdding(false); onHold(false); window.dispatchEvent(new Event(SHELVES_CHANGED)); }} />}
    </div>, booksLayer());
}

// The behaviour on a book's slot: hover, a held press, held focus. → { handlers for the slot, the card or null, wasPress }
export function useBookPeek(book, { disabled = false } = {}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const timers = useRef({});
  const pressed = useRef(false), held = useRef(false);
  const clear = () => { clearTimeout(timers.current.open); clearTimeout(timers.current.close); clearTimeout(timers.current.press); };
  useEffect(() => clear, []);
  const show = el => { clear(); setAnchor(el); setOpen(true); };
  const later = el => { clearTimeout(timers.current.close); clearTimeout(timers.current.open); timers.current.open = setTimeout(() => show(el), OPEN_AFTER); peekCard(book.id).catch(() => {}); };
  const close = useCallback((refocus = false) => { if (held.current) return; clear(); setOpen(false); if (refocus) anchor?.querySelector('a')?.focus(); }, [anchor]);
  const soon = () => { clearTimeout(timers.current.open); clearTimeout(timers.current.close); timers.current.close = setTimeout(() => { if (!held.current) setOpen(false); }, CLOSE_AFTER); };
  if (disabled) return { slot: {}, card: null, wasPress: () => false };
  const slot = {
    onMouseEnter: e => later(e.currentTarget),
    onMouseLeave: soon,
    onFocus: e => { if (e.target.matches?.(':focus-visible')) later(e.currentTarget); },
    onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget) && !document.querySelector('.bks-peek')?.contains(e.relatedTarget)) soon(); },
    onTouchStart: e => { const el = e.currentTarget; pressed.current = false; clearTimeout(timers.current.press); timers.current.press = setTimeout(() => { pressed.current = true; show(el); }, PRESS); },
    onTouchEnd: () => clearTimeout(timers.current.press),
    onTouchMove: () => clearTimeout(timers.current.press),
    onContextMenu: e => { if (pressed.current) e.preventDefault(); },
  };
  const card = open && anchor ? <Card id={book.id} title={book.title} anchor={anchor} onClose={close}
    onEnter={() => clearTimeout(timers.current.close)} onLeave={soon} onHold={h => { held.current = h; if (!h) soon(); }} /> : null;
  // A held press opened the card: the tap that ends it must not also open the book.
  const wasPress = () => { const p = pressed.current; pressed.current = false; return p; };
  return { slot, card, wasPress };
}
