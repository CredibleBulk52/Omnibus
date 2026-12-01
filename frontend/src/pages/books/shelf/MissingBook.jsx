import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import { useShelf } from './shelfContext';

// ─── A book a series on a shelf does not have (2026-12-01; user: placeholders with Get or Request, like comics) ───
// From the downloader's list when the series is followed (title, date; upcoming ones say when), else a gap in its
// numbers ("Book 3"). Readers who may download: Get (it goes to Wanted; only for a followed series' books). Others:
// Request (the admin sees it under Downloads › Requests). book: { missing, title, position, released, upcoming,
// followId, work, wanted, requested, series }
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

export default function MissingBook({ book }) {
  const shelf = useShelf();
  const [state, setState] = useState(book.wanted ? 'wanted' : book.requested ? 'requested' : '');
  const [error, setError] = useState('');
  const title = book.title || `${book.series || 'Book'}${book.position ? ` #${book.position}` : ''}`;
  const date = book.released ? new Date(`${book.released}T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null;
  const canGet = shelf?.canDownload && book.followId && book.work && !book.upcoming;
  async function act(fn, next) {
    setError('');
    try { await fn(); setState(next); } catch (e) { setError(e.message); }
  }
  const get = () => act(() => post('/api/bookshelf/missing/get', { followId: book.followId, work: book.work }), 'wanted');
  const request = () => act(() => post('/api/bookshelf/requests', { title, author: book.authors?.[0]?.name || null, series: book.series || null, position: book.position || null,
    followId: book.followId || null, work: book.work || null }), 'requested');
  return (
    <div className="bks-shelf-slot bks-missing" aria-label={`${title}: not in the library${book.upcoming && date ? `, coming ${date}` : ''}`} role="group">
      <div className="bks-missing-card">
        {book.position != null && book.position !== '' && <span className="bks-tag" aria-hidden="true">{book.position}</span>}
        <strong>{book.title || (book.position ? `Book ${book.position}` : 'Missing book')}</strong>
        <small>{book.upcoming ? `Coming ${date || 'soon'}` : book.title ? 'Not in the library' : 'Not in the library · title unknown'}</small>
        {state === 'wanted' ? <span className="bks-missing-state">In Wanted</span>
          : state === 'requested' ? <span className="bks-missing-state">Requested ✓</span>
          : book.upcoming ? null
          : canGet ? <button type="button" className="bks-btn" onClick={get}>⬇ Get</button>
          : !shelf?.canDownload ? <button type="button" className="bks-btn" onClick={request}>✉ Request</button>
          : <Link className="bks-btn" to={`/books/downloads?tab=series&follow=${encodeURIComponent(book.series || '')}`} title="Follow the series to see its books">Find…</Link>}
        {error && <small className="bks-missing-error" role="alert">{error}</small>}
      </div>
    </div>
  );
}
