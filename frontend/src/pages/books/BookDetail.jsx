import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Loading, ErrorNote } from '../../components/StateMessage';
import BackLink from '../../components/BackLink';
import { isAdmin } from '../../App';
import { BookCover } from './BookCard';
import { getJson, fileSize } from './booksApi';
import './books.css';

// A book (phase 1a, 2026-11-25): what the scan found, its series neighbours and its copies (formats).
// Reading comes with the reader step; admins also see where each file is and what the scan noticed.
export default function BookDetail() {
  const { id } = useParams();
  const [book, setBook] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { setBook(null); setError(null); getJson(`/api/bookshelf/books/${encodeURIComponent(id)}`).then(setBook, e => setError(e.message)); }, [id]);
  if (error) return <div className="bks-page curated-page"><ErrorNote>{error}</ErrorNote></div>;
  if (!book) return <div className="bks-page curated-page"><Loading /></div>;
  const facts = [['Published', [book.year, book.publisher].filter(Boolean).join(' · ')], ['ISBN', book.isbn], ['Language', book.language]].filter(([, v]) => v);
  return (
    <div className="bks-page curated-page">
      <BackLink to="/books" label="Books" follow />
      <div className="bks-detail">
        <div className="bks-detail-art"><BookCover book={book} className="bks-cover-large" /></div>
        <div className="bks-detail-main">
          <h1 className="bks-detail-title">{book.title}</h1>
          {book.subtitle && <p className="bks-detail-subtitle">{book.subtitle}</p>}
          {book.authors.length > 0 && (
            <p className="bks-detail-authors">by {book.authors.map((a, i) => <React.Fragment key={a.id}>{i > 0 && ', '}<Link to={`/books/author/${a.id}`}>{a.name}</Link></React.Fragment>)}</p>
          )}
          {book.series.map(s => (
            <div className="bks-series-line" key={s.id}>
              <Link to={`/books/series/${s.id}`}><strong>{s.name}</strong>{s.position != null && s.position !== '' ? ` · book ${s.position}` : ''}{s.count > 1 ? ` of ${s.count} here` : ''}</Link>
              <span className="bks-series-nav">
                {s.previous && <Link to={`/books/book/${s.previous.id}`} title={s.previous.title}>‹ {s.previous.title}</Link>}
                {s.next && <Link to={`/books/book/${s.next.id}`} title={s.next.title}>{s.next.title} ›</Link>}
              </span>
            </div>
          ))}
          {book.genres.length > 0 && <div className="bks-chips">{book.genres.map(g => <span key={g} className="bks-chip">{g}</span>)}</div>}
          {book.description && <p className="bks-description">{book.description}</p>}
          {facts.length > 0 && <dl className="bks-facts">{facts.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl>}
          <h2 className="bks-h2">Formats</h2>
          <table className="bks-table">
            <thead><tr><th>Format</th><th>Size</th><th>File</th>{isAdmin() && <th>Folder</th>}</tr></thead>
            <tbody>{book.copies.map(c => <tr key={c.id}><td>{c.format.toUpperCase()}</td><td>{fileSize(c.size)}</td><td className="bks-file">{c.file}</td>{isAdmin() && <td className="bks-file">{c.folder}</td>}</tr>)}</tbody>
          </table>
          <p className="bks-muted">Reading in Omnibus comes in the next step.</p>
          {isAdmin() && (
            <div className="bks-admin-note">
              <span>Identified from <strong>{book.identifiedBy}</strong></span>
              {book.notes?.length > 0 && <ul>{book.notes.map(n => <li key={n}>{n}</li>)}</ul>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
