import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ShelfScroller from '../../components/ShelfScroller';
import { ShelfBook } from './BookCard';
import MissingBook from './shelf/MissingBook';
import { Motif, motifsFor } from './shelfMotifs';

// Wood shelves for the Books side (2026-11-25 visual pass; claude/BOOKS_DESIGN.md "Shells"). The library,
// series, authors and home all show books standing on the same shelves.

// A single shelf that scrolls sideways (home rows, a series, a book's neighbours).
// showTitles: each book stands over its name plate, as on the bookcase (2026-12-02: first the Libraries' display
// shelves, then every shelf: user, "everywhere we use shelves").
// tags: books in reading order; the number is spoken, not shown (user, 2026-12-02: no numbers on the covers).
export function WoodShelf({ books, tags = false, currentId = null, label, showTitles = true }) {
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
  const countLabel = `${count.toLocaleString()} book${count === 1 ? '' : 's'}`;
  const illustrated = motif === 'Science Fiction';
  const symbols = motif && !illustrated ? motifsFor(motif) : [];
  return (
    <section className="bks-display-shelf bks-enamel-case" aria-label={name}>
      <h3 className="bks-banner-wrap">
        <button type="button" className={`bks-banner${motif ? ' is-centered' : ''}`}
          onClick={onOpen} aria-label={`${name}: ${countLabel}. Open the shelf`}>
          <span className={`bks-banner-plaque${illustrated ? ' is-illustrated' : ''}`}>
            {symbols.length > 0 && <span className="bks-sign-symbols" aria-hidden="true">{[...symbols].reverse().map(icon => <Motif key={icon} name={icon} />)}</span>}
            <span>{name}</span>
            {symbols.length > 0 && <span className="bks-sign-symbols" aria-hidden="true">{symbols.map(icon => <Motif key={icon} name={icon} />)}</span>}
          </span>
          {byline && <span className="bks-banner-sub">{byline}</span>}
          <span className="bks-banner-count">{countLabel}<span className="bks-banner-arrow" aria-hidden="true">›</span></span>
        </button>
      </h3>
      <WoodShelf books={books} label={label || name} showTitles />
    </section>
  );
}

// The same sign over any shelf, on every page (2026-12-02; user: carry the Libraries' shelf design to the home page,
// book pages, series and author pages and My Shelves, sized to fit). The name stands on the enamel plate (a link when
// the shelf has a page of its own); byline is a quiet line beside it; aside holds what the page offers there (a
// count, a link, small buttons). small: for shelves that stand two across or inside a book's page. Without books, the
// children are the shelf (the home page's Continue reading).
export function SignShelf({ name, to = null, byline = null, aside = null, small = false, as: Heading = 'h3', id, className = '', label, children = null, ...shelf }) {
  return (
    <section className={`bks-display-shelf bks-enamel-case${small ? ' is-small' : ''}${className ? ` ${className}` : ''}`} aria-label={id ? undefined : name} aria-labelledby={id}>
      <div className="bks-banner bks-sign">
        <Heading className="bks-banner-wrap" id={id}>
          {to ? <Link to={to} className="bks-banner-plaque"><span>{name}</span></Link> : <span className="bks-banner-plaque"><span>{name}</span></span>}
        </Heading>
        {byline && <span className="bks-banner-sub">{byline}</span>}
        {aside && <span className="bks-banner-aside">{aside}</span>}
      </div>
      {children || <WoodShelf label={label || name} {...shelf} />}
    </section>
  );
}

// A bookcase: every book, shelf after shelf, as many per shelf as fit the width. The book width and gap come
// from the CSS (--bks-book-w, --bks-book-gap) so they can grow on wide screens.
// markers (the Libraries, author order): where a new author letter starts (book.letter), a bookend with the letter
// stands between the books (user, 2026-12-02), on bookcases of BOOKENDS_FROM books or more. A bookend is as wide as a
// book and takes a book's place, so the shelves keep their spacing (user, later that day: the narrow ones broke it);
// it never ends a shelf. Where a shelf holds fewer than 4 books (a phone) the letter is a small brass tab on the book
// instead, so a letter does not cost half a shelf.
export const BOOKENDS_FROM = 24;
export function Bookcase({ books, tags = false, showTitles = true, label, markers = false }) {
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
  const letters = markers && books.length >= BOOKENDS_FROM;
  const bookends = letters && perShelf >= 4;
  const firstOfLetter = new Set();
  if (letters) { let last = null; for (const b of books) { if (b.letter && b.letter !== last) firstOfLetter.add(b.id); last = b.letter || last; } }
  const shelves = [];
  if (bookends) {
    let row = [];
    for (const b of books) {
      const end = firstOfLetter.has(b.id);
      if (row.length + (end ? 2 : 1) > perShelf) { shelves.push(row); row = []; }
      if (end) row.push({ bookend: b.letter });
      row.push(b);
    }
    if (row.length) shelves.push(row);
  } else for (let i = 0; i < books.length; i += perShelf) shelves.push(books.slice(i, i + perShelf));
  return (
    <div className={`bks-shelf-frame bks-bookcase${showTitles ? ' bks-bookcase-titled' : ''}`} ref={ref} style={{ '--bks-per-shelf': perShelf }} role="group" aria-label={label}>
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

// A series on its own shelf: its name on the sign, who wrote it, and its books in reading order.
export function SeriesShelf({ series, compact = false }) {
  const n = series.books ?? series.entries?.length ?? 0;
  const who = (series.authors || []).map(a => a.name).join(', ');
  return <SignShelf name={series.name} to={`/books/series/${series.id}`} byline={who || null} small={compact} className="bks-series-shelf"
    aside={<span className="bks-volume-count">{n} book{n === 1 ? '' : 's'}</span>}
    books={series.entries || []} tags label={`${series.name}, in reading order`} />;
}
