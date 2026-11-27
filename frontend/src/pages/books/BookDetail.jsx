import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BkBack, BkLoading, BkError } from './ui';
import { isAdmin } from '../../App';
import { BookCover, clothFor } from './BookCard';
import { WoodShelf } from './shelves';
import { getJson, fileSize, coverUrl } from './booksApi';

// A book (2026-11-25 visual pass): a lamp-lit band tinted by its cover, the formats on hand, its series on
// a shelf with this book lit, and (admins) where the files are and what the scan noticed.
export default function BookDetail() {
  const { id } = useParams();
  const [book, setBook] = useState(null);
  const [error, setError] = useState(null);
  const [shelf, setShelf] = useState(null);
  useEffect(() => { setBook(null); setError(null); getJson(`/api/bookshelf/books/${encodeURIComponent(id)}`).then(setBook, e => setError(e.message)); }, [id]);
  useEffect(() => { if (book) document.title = `${book.title} · Books · Omnibus`; }, [book]);
  // The first series' books, for the shelf under the book (only when there is more than this one).
  const firstSeries = book?.series?.[0];
  useEffect(() => {
    setShelf(null);
    if (!firstSeries || firstSeries.count < 2) return;
    getJson(`/api/bookshelf/series/${encodeURIComponent(firstSeries.id)}`).then(s => setShelf(s.books), () => {});
  }, [firstSeries?.id, firstSeries?.count]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <div className="bks-wrap"><BkBack to="/books/library" label="Library" /><BkError>{error}</BkError></div>;
  if (!book) return <div className="bks-wrap"><BkLoading /></div>;
  const facts = [['Published', [book.year, book.publisher].filter(Boolean).join(' · ')], ['ISBN', book.isbn], ['Language', book.language]].filter(([, v]) => v);
  const tint = book.hasCover ? { '--bks-hero-img': `url("${coverUrl(book.id)}")` } : { '--bks-hero-tint': clothFor(book.title)[0] };
  return (
    <>
      <section className={`bks-book-hero${book.hasCover ? ' has-art' : ''}`} style={tint}>
        <div className="bks-wrap bks-book-hero-inner">
          <BkBack to="/books/library" label="Library" />
          <div className="bks-detail">
            <div className="bks-detail-art"><BookCover book={book} className="bks-cover-large" /></div>
            <div className="bks-detail-main">
              {firstSeries && <p className="bks-eyebrow">{firstSeries.name}{firstSeries.position != null && firstSeries.position !== '' ? ` · Book ${firstSeries.position}` : ''}</p>}
              <h1 className="bks-detail-title">{book.title}</h1>
              {book.subtitle && <p className="bks-detail-subtitle">{book.subtitle}</p>}
              {book.authors.length > 0 && (
                <p className="bks-detail-authors">by {book.authors.map((a, i) => <React.Fragment key={a.id}>{i > 0 && ', '}<Link to={`/books/author/${a.id}`}>{a.name}</Link></React.Fragment>)}</p>
              )}
            </div>
            <div className="bks-detail-meta">
              {(book.genres.length > 0 || book.tags?.length > 0) && (
                <div className="bks-chips">
                  {book.genres.map(g => <Link key={g} className="bks-chip" to={`/books/genre/${encodeURIComponent(g)}`}>{g}</Link>)}
                  {(book.tags || []).map(t => <Link key={t} className="bks-chip bks-chip-tag" to={`/books/tag/${encodeURIComponent(t)}`}>{t}</Link>)}
                </div>
              )}
              <div className="bks-formats" aria-label="Formats on hand">
                {book.copies.map(c => <span key={c.id} className="bks-format"><strong>{c.format.toUpperCase()}</strong>{fileSize(c.size)}</span>)}
                <span className="bks-muted">Reading in Omnibus comes in the next step.</span>
              </div>
            </div>
          </div>
        </div>
      </section>
      <div className="bks-wrap bks-book-body">
        <div className="bks-book-cols">
          <div>
            {book.description ? <p className="bks-description">{book.description}</p> : <p className="bks-muted">No description yet. Online lookups will fill this in.</p>}
          </div>
          {facts.length > 0 && <dl className="bks-facts">{facts.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl>}
        </div>
        {book.series.map(s => (
          <section className="bks-book-series" key={s.id} aria-label={`${s.name} series`}>
            <div className="bks-row-head">
              <h2 className="bks-h2"><Link to={`/books/series/${s.id}`}>{s.name}</Link></h2>
              <span className="bks-series-nav">
                {s.previous && <Link to={`/books/book/${s.previous.id}`} title={s.previous.title}>‹ {s.previous.title}</Link>}
                {s.next && <Link to={`/books/book/${s.next.id}`} title={s.next.title}>{s.next.title} ›</Link>}
              </span>
            </div>
            {s.id === firstSeries.id && shelf && <WoodShelf books={shelf} tags currentId={book.id} label={`${s.name}, in reading order`} />}
          </section>
        ))}
        {isAdmin() && (
          <p className="bks-admin-links"><Link className="bks-btn" to={`/books/book/${book.id}/metadata`}>Metadata: look up, edit, write</Link></p>
        )}
        {isAdmin() && (
          <details className="bks-notes">
            <summary>Library details <span className="bks-muted">(admins)</span></summary>
            <p className="bks-muted">Identified from {book.identifiedBy}.</p>
            {book.notes?.length > 0 && <ul className="bks-plain-list">{book.notes.map(n => <li key={n}>{n}</li>)}</ul>}
            <table className="bks-table">
              <thead><tr><th>Format</th><th>Size</th><th>File</th><th>Folder</th></tr></thead>
              <tbody>{book.copies.map(c => <tr key={c.id}><td>{c.format.toUpperCase()}</td><td>{fileSize(c.size)}</td><td className="bks-file">{c.file}</td><td className="bks-file">{c.folder}</td></tr>)}</tbody>
            </table>
          </details>
        )}
      </div>
    </>
  );
}
