import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import { SHELVES_CHANGED } from './AddToShelf';

// ─── Put on Nightstand, on a book's page (2026-12-02; user: more prominent than Manage book) ───
// The button puts this book on the reader's Nightstand, or takes it off. A book in a series offers its whole series
// beside it once the book is on (a series on the Nightstand is followed by the downloader, new books only). A book that
// is on the Nightstand only with its series links to the Nightstand. info: GET /api/bookshelf/books/:id/shelves.
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const changed = () => window.dispatchEvent(new Event(SHELVES_CHANGED));
const FOLLOW = { followed: n => `The downloader now follows ${n} for its new books.`, following: n => `The downloader already follows ${n} for its new books.` };

export default function NightstandButton({ bookId, info, onChanged, canDownload = false }) {
  const [busy, setBusy] = useState(false), [note, setNote] = useState('');
  const ns = info?.shelves?.find(s => s.kind === 'nightstand');
  if (!ns) return null;
  const main = info.series?.[0] || null;
  const asBook = !!ns.hasBook, withSeries = !!(main && ns.series?.includes(main.id));
  async function act(fn) {
    setBusy(true); setNote('');
    try { await fn(); changed(); await onChanged?.(); } catch (e) { setNote(e.message); }
    setBusy(false);
  }
  const put = () => act(() => post('/api/bookshelf/shelves/nightstand/items', { type: 'book', id: bookId }));
  const take = () => act(() => getJson(`/api/bookshelf/shelves/nightstand/items/book/${encodeURIComponent(bookId)}`, { method: 'DELETE' }));
  const series = () => act(async () => {
    const r = await post('/api/bookshelf/shelves/nightstand/items', { type: 'series', id: main.id });
    const f = r.follow;
    if (f && FOLLOW[f.status]) setNote(FOLLOW[f.status](f.name || main.name));
    else if (f?.status === 'choose') setNote(<>More than one series on Hardcover could be {main.name}. <Link to={`/books/downloads?tab=series&follow=${encodeURIComponent(main.name)}`}>Choose one to follow</Link>.</>);
  });
  return <>
    {!asBook && withSeries
      ? <Link className="bks-btn bks-nightstand-btn is-on" to="/books/shelves/nightstand" title="This book is on your Nightstand with its series">✓ On your Nightstand</Link>
      : <button type="button" className={`bks-btn bks-nightstand-btn${asBook ? ' is-on' : ''}`} aria-pressed={asBook} disabled={busy} onClick={asBook ? take : put}
        title={asBook ? 'Take it off your Nightstand' : 'Keep it close: on your Nightstand, under My Shelves'}>
        {asBook ? '✓ On your Nightstand' : '＋ Put on Nightstand'}</button>}
    {asBook && main && !withSeries && <button type="button" className="bks-linkbtn bks-nightstand-series" disabled={busy} onClick={series}
      title={canDownload ? 'Its new books are followed by the downloader' : undefined}>Add the whole series</button>}
    {note && <span className="bks-nightstand-note" role="status">{note}</span>}
  </>;
}
