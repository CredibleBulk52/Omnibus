import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { coverUrl, authorLine } from './booksApi';
import BookMenu from './shelf/BookMenu';
import { useFinished } from './shelf/readState';
import { useSelect } from './shelf/selectContext';
import { useBookPeek } from './shelf/BookPeek';

// Cloth bindings for books with no cover art (2026-11-25 visual pass): one colour per title, so the same
// book always looks the same, with a gilt frame, the title and the author. Used everywhere a cover is shown.
const CLOTH = [['#7A3030', '#3A1515'], ['#29476A', '#101E30'], ['#2F5A44', '#12281C'], ['#80602A', '#3A2A0E'], ['#54397A', '#221532'],
  ['#2C5C60', '#11292B'], ['#4A4F57', '#1C1E22'], ['#6B3A52', '#2C1421']];
export function clothFor(title) {
  let h = 0;
  for (const ch of String(title || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CLOTH[h % CLOTH.length];
}

// Identifier-author-year filenames make poor display titles on a small cover or shelf.
function displayTitle(title) {
  const catalogName = /^\d{8,13}-(?:[^\d\s-]+-){1,6}(?:19|20)\d{2}-(\S+)$/.exec(title);
  return catalogName ? catalogName[1].replace(/[-_]+/g, ' ') : title;
}

// A book's cover, or the cloth stand-in when it has none (or the image fails).
export function BookCover({ book, className = '' }) {
  const [failed, setFailed] = useState(false);
  if (book.hasCover && !failed) return <img className={`bks-cover ${className}`} src={coverUrl(book.id)} alt="" loading="lazy" onError={() => setFailed(true)} />;
  const [a, b] = clothFor(book.title);
  const author = book.author || book.authors?.[0]?.name;
  return (
    <div className={`bks-cover bks-cover-none ${className}`} style={{ '--cloth-a': a, '--cloth-b': b }} aria-hidden="true">
      <span className="bks-cn-title">{displayTitle(book.title)}</span>
      {author && <span className="bks-cn-author">{author}</span>}
    </div>
  );
}

// One book standing on a shelf: the cover, a brass tag for its place in a series, and its title and author
// on hover or keyboard focus (the cover art usually shows them already). 2026-12-01 (user: like comics): a ✓ when the
// reader has finished it, and ⋮ for Mark as read / unread, Add to a shelf and Remove from this shelf.
export function ShelfBook({ book, tag = null, current = false, showTitle = false, marker = null }) {
  const known = useFinished(book.id);
  const finished = known ?? !!book.finished;
  const select = useSelect();
  const picked = !!select?.selected.has(book.id);
  const location = useLocation();
  // Back from a book goes to the library page it came from (the Library, or the Fiction Library: 2026-12-01).
  const fromLibrary = /^\/books\/(?:library|fiction|nonfiction)$/.test(location.pathname);
  const librarySearch = fromLibrary ? location.search : location.state?.librarySearch;
  const libraryPath = fromLibrary ? location.pathname : location.state?.libraryPath;
  const by = book.author || authorLine(book.authors);
  const title = showTitle ? displayTitle(book.title) : book.title;
  const labels = book.matchLabels || [];
  const reason = [book.matchReason, ...labels].filter(Boolean).join(', ');
  const caption = [book.matchReason === 'Same author' && book.matchReason, ...labels].filter(Boolean);
  // The hover card (2026-12-04): not while picking books for a shelf.
  const peek = useBookPeek(book, { disabled: !!select });
  const jacket = (
    <>
      <BookCover book={book} />
      {/* The series number is spoken (aria-label), not shown: user, 2026-12-02, no numbers on the covers. */}
      {/* A second copy (2026-12-02): the book's home is another genre or subject. */}
      {book.also && <span className="bks-also" title={`Also here · home: ${book.also}`} aria-hidden="true"><span className="bks-also-long">Also here</span><span className="bks-also-short">Also</span></span>}
      <span className="bks-shelf-cap" aria-hidden="true"><strong>{title}</strong>{by && <span>{by}</span>}{book.matchReason && <span>{caption.join(' · ') || book.matchReason}</span>}</span>
    </>
  );
  // A book outside the reader's libraries, on a shelf someone shared (2026-12-05; claude/USER_ACCESS.md): shown, greyed,
  // and not opened.
  if (book.unavailable) return (
    <div className="bks-shelf-slot is-unavailable" title="Not in your libraries">
      <span className="bks-shelf-book" role="img" aria-label={`${title}${by ? ` by ${by}` : ''}, not in your libraries`}>
        {showTitle ? <div className="bks-shelf-jacket">{jacket}</div> : jacket}
        {showTitle && <span className="bks-board-title" title={title} aria-hidden="true"><span>{title}</span></span>}
      </span>
      <span className="bks-unavailable" aria-hidden="true">Not in your libraries</span>
    </div>
  );
  return (
    <div className={`bks-shelf-slot${current ? ' is-current' : ''}${select ? ' is-selecting' : ''}${picked ? ' is-picked' : ''}`} {...peek.slot}>
      <Link to={`/books/book/${book.id}`} state={{ librarySearch, libraryPath }} className={`bks-shelf-book${current ? ' is-current' : ''}`} title={reason || undefined}
        aria-label={[`${title}${by ? ` by ${by}` : ''}`, tag != null && tag !== '' && `book ${tag}`, finished && 'finished', book.also && `also here; its home is ${book.also}`, reason].filter(Boolean).join(', ')}
        aria-current={current ? 'page' : undefined} aria-pressed={select ? picked : undefined}
        onClick={select ? e => { e.preventDefault(); select.toggle(book.id); } : e => { if (peek.wasPress()) e.preventDefault(); }}>
        {showTitle ? <div className="bks-shelf-jacket">{jacket}</div> : jacket}
        {showTitle && <span className="bks-board-title" title={title} aria-hidden="true"><span>{title}</span></span>}
        {book.matchReason && <span className="bks-match-label" aria-hidden="true">{caption.slice(0, 2).join(' · ') || book.matchReason}{caption.length > 2 && ` +${caption.length - 2}`}</span>}
      </Link>
      {marker && <span className="bks-letter-tab" id={`bks-letter-${marker}`} aria-hidden="true">{marker}</span>}
      {finished && <span className="bks-finished" title="Finished" aria-hidden="true">✓</span>}
      {select ? <span className="bks-pick" aria-hidden="true">{picked ? '✓' : ''}</span> : <BookMenu book={book} finished={finished} />}
      {peek.card}
    </div>
  );
}
