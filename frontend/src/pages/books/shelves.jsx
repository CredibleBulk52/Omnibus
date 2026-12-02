import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ShelfScroller from '../../components/ShelfScroller';
import { ShelfBook } from './BookCard';
import MissingBook from './shelf/MissingBook';
import { Motif, motifsFor } from './shelfMotifs';

// Wood shelves for the Books side (2026-11-25 visual pass; claude/BOOKS_DESIGN.md "Shells"). The library,
// series, authors and home all show books standing on the same shelves.

// A single shelf that scrolls sideways (home rows, a series, a book's neighbours).
// showTitles (2026-12-02, the Libraries' display shelves): each book stands over its name plate, as on the bookcase.
// tags: books in reading order; the number is spoken, not shown (user, 2026-12-02: no numbers on the covers).
export function WoodShelf({ books, tags = false, currentId = null, label, showTitles = false }) {
  const id = useId();
  return (
    <div className={`bks-shelf-frame bks-woodcase${showTitles ? ' bks-woodcase-titled' : ''}`}>
      <ShelfScroller label={label} id={id} count={books.length} cardSelector=".bks-shelf-book"
        stylePrefix="bks" railClassName="bks-shelf-row" itemLabel="books" hideWhenFits renderHeader={controls => controls}>
        {books.map(b => (b.missing ? <MissingBook key={b.id} book={b} />
          : <ShelfBook key={b.id} book={b} showTitle={showTitles} tag={tags ? (b.position ?? b.series?.position ?? null) : null} current={b.id === currentId} />))}
      </ShelfScroller>
      <div className="bks-board" aria-hidden="true" />
    </div>
  );
}

// A display shelf (2026-12-02; user: "a display banner one might find in a book store above a shelf"): a wooden
// sign with the section's name on a brass-framed plate, mounted on a scrolling shelf of its books. The whole sign
// opens the section.
// motif (the Fiction Library, 2026-12-02): the plate stands in the middle of the sign, between brass inlays that say
// the genre (shelfMotifs.jsx: a planet and a rocket, a sword and a tower…). The Non-fiction Library's signs keep the
// plate at the left with the subject's shelf names beside it.
export function DisplayShelf({ name, count, byline = null, books, onOpen, label, motif = null }) {
  const counted = <span className="bks-banner-count">{count.toLocaleString()} book{count === 1 ? '' : 's'}<span className="bks-banner-arrow" aria-hidden="true">›</span></span>;
  const [near, far] = motif ? motifsFor(motif) : [];
  return (
    <section className="bks-display-shelf" aria-label={name}>
      <h3 className="bks-banner-wrap">
        {motif ? <button type="button" className="bks-banner is-centered" onClick={onOpen} aria-label={`${name}: ${count} book${count === 1 ? '' : 's'}. Open the shelf`}>
          <span className="bks-banner-side is-left" aria-hidden="true"><span className="bks-banner-rule" /><Motif name={far} /><Motif name={near} /></span>
          <span className="bks-banner-plaque">{name}</span>
          <span className="bks-banner-side is-right"><span className="bks-banner-deco" aria-hidden="true"><Motif name={near} /><Motif name={far} /><span className="bks-banner-rule" /></span>{counted}</span>
        </button>
        : <button type="button" className="bks-banner" onClick={onOpen} aria-label={`${name}: ${count} book${count === 1 ? '' : 's'}. Open the shelf`}>
          <span className="bks-banner-plaque">{name}</span>
          <span className="bks-banner-sub">{byline || ''}</span>
          {counted}
        </button>}
      </h3>
      <WoodShelf books={books} label={label || name} showTitles />
    </section>
  );
}

// A bookcase: every book, shelf after shelf, as many per shelf as fit the width. The book width and gap come
// from the CSS (--bks-book-w, --bks-book-gap) so they can grow on wide screens.
// markers (the Libraries, author order): where a new author letter starts (book.letter), a bookend with the letter
// stands between the books (user, 2026-12-02), on bookcases of BOOKENDS_FROM books or more. A bookend takes a narrow
// place of its own, so shelves are packed by width; where a shelf holds fewer than 4 books (a phone) the letter is a
// small brass tab on the book instead, so no book is pushed to the next shelf.
export const BOOKENDS_FROM = 24;
export function Bookcase({ books, tags = false, showTitles = false, label, markers = false }) {
  const ref = useRef(null);
  const [fit, setFit] = useState({ per: 8, cell: 0, inner: 0, gap: 20, bookend: 46 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const cs = getComputedStyle(el);
      const w = parseFloat(cs.getPropertyValue('--bks-book-w')) || 130;
      const gap = parseFloat(cs.getPropertyValue('--bks-book-gap')) || 20;
      const row = getComputedStyle(el.querySelector('.bks-case-row') || el);
      const inner = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
        - parseFloat(row.paddingLeft) - parseFloat(row.paddingRight);
      const per = Math.max(1, Math.floor((inner + gap) / (w + gap)));
      const next = { per, cell: (inner - (per - 1) * gap) / per, inner, gap, bookend: parseFloat(cs.getPropertyValue('--bks-bookend-w')) || 46 };
      setFit(f => (f.per === next.per && Math.abs(f.cell - next.cell) < 0.5 && f.bookend === next.bookend ? f : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const letters = markers && books.length >= BOOKENDS_FROM;
  const bookends = letters && fit.per >= 4 && fit.cell > 0;
  const shelves = [];
  const firstOfLetter = new Set();
  if (letters) { let last = null; for (const b of books) { if (b.letter && b.letter !== last) firstOfLetter.add(b.id); last = b.letter || last; } }
  if (bookends) {
    // Packed by width: a book takes a cell, a bookend its own narrow place; a bookend never ends a shelf.
    let row = [], used = 0;
    const put = (item, w) => { used += (row.length ? fit.gap : 0) + w; row.push(item); };
    for (const b of books) {
      const end = firstOfLetter.has(b.id);
      const need = (row.length ? fit.gap : 0) + (end ? fit.bookend + fit.gap : 0) + fit.cell;
      if (row.length && used + need > fit.inner + 0.5) { shelves.push(row); row = []; used = 0; }
      if (end) put({ bookend: b.letter }, fit.bookend);
      put(b, fit.cell);
    }
    if (row.length) shelves.push(row);
  } else for (let i = 0; i < books.length; i += fit.per) shelves.push(books.slice(i, i + fit.per));
  return (
    <div className={`bks-shelf-frame bks-bookcase${showTitles ? ' bks-bookcase-titled' : ''}${bookends ? ' has-bookends' : ''}`} ref={ref}
      style={{ '--bks-per-shelf': fit.per, ...(bookends ? { '--bks-cell': `${fit.cell}px` } : {}) }} role="group" aria-label={label}>
      {shelves.map((row, i) => (
        <div className="bks-case-shelf" key={i}>
          <div className="bks-case-row">
            {row.map(b => (b.bookend
              ? <div key={`bookend-${b.bookend}`} className="bks-bookend" id={`bks-letter-${b.bookend}`} role="separator" aria-label={`Authors: ${b.bookend}`}>
                <span className="bks-bookend-body" aria-hidden="true"><span className="bks-bookend-letter">{b.bookend}</span></span></div>
              : <ShelfBook key={b.id} book={b} showTitle={showTitles} tag={tags ? (b.position ?? b.series?.position ?? null) : null}
                marker={letters && !bookends && firstOfLetter.has(b.id) ? b.letter : null} />))}
          </div>
          <div className="bks-board" aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}

// A series on its own shelf: the name plate, who wrote it, and its books in reading order.
export function SeriesShelf({ series, compact = false }) {
  const n = series.books ?? series.entries?.length ?? 0;
  const who = (series.authors || []).map(a => a.name).join(', ');
  return (
    <section className={`bks-series-shelf${compact ? ' is-compact' : ''}`} aria-label={series.name}>
      <header className="bks-series-head">
        <h3><Link to={`/books/series/${series.id}`} className="bks-plate">{series.name}</Link></h3>
        <span className="bks-volume-count">{n} book{n === 1 ? '' : 's'}</span>
        {who && <span className="bks-series-byline">{who}</span>}
      </header>
      <WoodShelf books={series.entries || []} tags label={`${series.name}, in reading order`} />
    </section>
  );
}
