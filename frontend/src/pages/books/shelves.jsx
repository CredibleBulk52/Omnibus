import React, { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShelfBook } from './BookCard';

// Wood shelves for the Books side (2026-11-25 visual pass; claude/BOOKS_DESIGN.md "Shells"). The library,
// series, authors and home all show books standing on the same shelves.

// A single shelf that scrolls sideways (home rows, a series, a book's neighbours).
export function WoodShelf({ books, tags = false, currentId = null, label }) {
  return (
    <div className="bks-woodcase" role="group" aria-label={label}>
      <div className="bks-shelf-row">
        {books.map(b => <ShelfBook key={b.id} book={b} tag={tags ? (b.position ?? b.series?.position ?? null) : null} current={b.id === currentId} />)}
      </div>
      <div className="bks-board" aria-hidden="true" />
    </div>
  );
}

// A bookcase: every book, shelf after shelf, as many per shelf as fit the width. The book width and gap come
// from the CSS (--bks-book-w, --bks-book-gap) so they can grow on wide screens.
export function Bookcase({ books, tags = false, label }) {
  const ref = useRef(null);
  const [perShelf, setPerShelf] = useState(8);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const cs = getComputedStyle(el);
      const w = parseFloat(cs.getPropertyValue('--bks-book-w')) || 130;
      const gap = parseFloat(cs.getPropertyValue('--bks-book-gap')) || 20;
      const inner = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      setPerShelf(Math.max(2, Math.floor((inner + gap) / (w + gap))));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const shelves = [];
  for (let i = 0; i < books.length; i += perShelf) shelves.push(books.slice(i, i + perShelf));
  return (
    <div className="bks-bookcase" ref={ref} role="group" aria-label={label}>
      {shelves.map((row, i) => (
        <div className="bks-case-shelf" key={i}>
          <div className="bks-case-row">
            {row.map(b => <ShelfBook key={b.id} book={b} tag={tags ? (b.position ?? b.series?.position ?? null) : null} />)}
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
        <Link to={`/books/series/${series.id}`} className="bks-plate">{series.name}</Link>
        <span className="bks-muted">{who}{who ? ' · ' : ''}{n} book{n === 1 ? '' : 's'} here</span>
      </header>
      <WoodShelf books={series.entries || []} tags label={`${series.name}, in reading order`} />
    </section>
  );
}

// A shelf still to come: outlines where books will stand, and a brass plate saying what goes here.
export function PlannedShelf({ plate = 'Coming next', count = 7 }) {
  return (
    <div className="bks-woodcase bks-planned" aria-hidden="true">
      <div className="bks-shelf-row">
        {Array.from({ length: count }, (_, i) => <span key={i} className="bks-ghost" />)}
      </div>
      <span className="bks-planned-plate">{plate}</span>
      <div className="bks-board" />
    </div>
  );
}
