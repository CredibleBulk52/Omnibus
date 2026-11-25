import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { coverUrl, seriesLabel, authorLine } from './booksApi';

// A book's cover, or a plain lettered stand-in when it has none (or the image fails).
export function BookCover({ book, className = '' }) {
  const [failed, setFailed] = useState(false);
  if (book.hasCover && !failed) return <img className={`bks-cover ${className}`} src={coverUrl(book.id)} alt="" loading="lazy" onError={() => setFailed(true)} />;
  return <div className={`bks-cover bks-cover-none ${className}`} aria-hidden="true"><span>{book.title}</span></div>;
}

// One book on a grid: cover, title, author, series position. position: show "#n" as a badge (series pages).
export default function BookCard({ book, showSeries = true, position = null }) {
  return (
    <Link className="bks-card" to={`/books/book/${book.id}`} title={`${book.title}${book.authors?.length ? ' — ' + authorLine(book.authors) : ''}`}>
      <div className="bks-card-art">
        <BookCover book={book} />
        {position != null && position !== '' && <span className="bks-pos">#{position}</span>}
      </div>
      <strong className="bks-card-title">{book.title}</strong>
      {book.authors?.length > 0 && <span className="bks-card-sub">{authorLine(book.authors)}</span>}
      {showSeries && book.series && <span className="bks-card-sub bks-card-series">{seriesLabel(book.series)}</span>}
    </Link>
  );
}
