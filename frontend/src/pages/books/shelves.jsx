import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ShelfScroller from '../../components/ShelfScroller';
import { ShelfBook } from './BookCard';
import MissingBook from './shelf/MissingBook';

// Wood shelves for the Books side (2026-11-25 visual pass; claude/BOOKS_DESIGN.md "Shells"). The library,
// series, authors and home all show books standing on the same shelves.

// A single shelf that scrolls sideways (home rows, a series, a book's neighbours).
export function WoodShelf({ books, tags = false, currentId = null, label }) {
  const id = useId();
  return (
    <div className="bks-shelf-frame bks-woodcase">
      <ShelfScroller label={label} id={id} count={books.length} cardSelector=".bks-shelf-book"
        stylePrefix="bks" railClassName="bks-shelf-row" itemLabel="books" hideWhenFits renderHeader={controls => controls}>
        {books.map(b => (b.missing ? <MissingBook key={b.id} book={b} />
          : <ShelfBook key={b.id} book={b} tag={tags ? (b.position ?? b.series?.position ?? null) : null} current={b.id === currentId} />))}
      </ShelfScroller>
      <div className="bks-board" aria-hidden="true" />
    </div>
  );
}

// A bookcase: every book, shelf after shelf, as many per shelf as fit the width. The book width and gap come
// from the CSS (--bks-book-w, --bks-book-gap) so they can grow on wide screens.
// markers (2026-12-01, the Fiction Library): a letter tab on the first book of each author letter (book.letter).
export function Bookcase({ books, tags = false, showTitles = false, label, markers = false }) {
  const ref = useRef(null);
  const [perShelf, setPerShelf] = useState(8);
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
      setPerShelf(Math.max(1, Math.floor((inner + gap) / (w + gap))));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const shelves = [];
  for (let i = 0; i < books.length; i += perShelf) shelves.push(books.slice(i, i + perShelf));
  const firstOfLetter = new Set();
  if (markers) { let last = null; for (const b of books) { if (b.letter && b.letter !== last) firstOfLetter.add(b.id); last = b.letter; } }
  return (
    <div className={`bks-shelf-frame bks-bookcase${showTitles ? ' bks-bookcase-titled' : ''}`} ref={ref} style={{ '--bks-per-shelf': perShelf }} role="group" aria-label={label}>
      {shelves.map((row, i) => (
        <div className="bks-case-shelf" key={i}>
          <div className="bks-case-row">
            {row.map(b => <ShelfBook key={b.id} book={b} showTitle={showTitles} tag={tags ? (b.position ?? b.series?.position ?? null) : null}
              marker={markers && b.letter && firstOfLetter.has(b.id) ? b.letter : null} />)}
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
