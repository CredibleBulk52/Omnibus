import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useConfirm } from '../../components/Confirm';
import { BkTitle } from './ui';
import { clothFor } from './BookCard';
import { fileSize } from './booksApi';
import * as store from './reader/offlineBooks';
import * as api from './reader/readerApi';

// ─── On this device (2026-12-01; user: "build the saved for offline reading page"; like the comics' Offline page) ───
// The books saved in this browser (reader/offlineBooks.js): they open with no connection. Everything here comes from the
// device itself (the file, the cover and the reader's last place), so the page works offline too. Changes made
// offline wait here until the connection is back; "Send now" tries at once.
const bytes = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : fileSize(n));
const when = iso => (iso ? new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z')).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function Cover({ book }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true, made = null;
    if (book.hasCover) store.loadCover(book.id).then(b => { if (b && live) { made = URL.createObjectURL(b); setUrl(made); } }, () => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [book.id, book.hasCover]);
  const title = book.snapshot?.book?.title || 'Book';
  return <span className="bks-dev-cover" style={url ? undefined : { background: clothFor(title)[0] }} aria-hidden="true">
    {url ? <img src={url} alt="" /> : <span>{title}</span>}
  </span>;
}

export default function OfflineBooks() {
  const confirm = useConfirm();
  const [books, setBooks] = useState(null);
  const [pending, setPending] = useState(0);
  const [usage, setUsage] = useState(null);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [note, setNote] = useState('');
  const supported = store.offlineSupported();

  const load = useCallback(async () => {
    if (!supported) { setBooks([]); return; }
    setBooks(await store.listBooks());
    setPending(await store.pendingCount());
    try { const e = await navigator.storage.estimate?.(); if (e) setUsage(e); } catch { /* not offered */ }
  }, [supported]);
  useEffect(() => { document.title = 'On this device · Books · Omnibus'; load(); }, [load]);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  async function remove(book) {
    const title = book.snapshot?.book?.title || 'this book';
    if (!await confirm({ title: 'Remove from this device?', message: `“${title}” stays in the library; only the copy saved in this browser goes. Your place, bookmarks and highlights are kept on the server.`, confirmLabel: 'Remove', danger: true })) return;
    await store.removeBook(book.id);
    load();
  }
  async function removeAll() {
    if (!await confirm({ title: 'Remove every saved book?', message: `${books.length} book${books.length === 1 ? '' : 's'} will no longer open offline on this device. The library keeps them.`, confirmLabel: 'Remove all', danger: true })) return;
    for (const b of books) await store.removeBook(b.id);
    load();
  }
  async function sendNow() {
    const sent = await store.flush(api.sendPending);
    const left = await store.pendingCount();
    setPending(left);
    setNote(left ? 'Some changes could not be sent yet; they will go when the connection is back.' : sent ? 'Your changes are saved.' : '');
  }

  const total = (books || []).reduce((n, b) => n + (b.size || 0), 0);
  return (
    <div className="bks-wrap bks-dev">
      <BkTitle title="On this device" eyebrow="Offline reading" note="Books saved in this browser open with no connection." />
      {!supported && <div className="bks-dev-note" role="note"><strong>Saving books is not available here.</strong> {store.whyUnsupported()}</div>}
      {supported && !online && <div className="bks-dev-note" role="status">You are offline. The books below still open; your place and notes are sent when the connection is back.</div>}
      {pending > 0 && <div className="bks-dev-note" role="status">{pending} change{pending === 1 ? '' : 's'} made offline waiting to be sent.
        {online && <button type="button" className="bks-btn" onClick={sendNow}>Send now</button>}</div>}
      {note && <p className="bks-muted" role="status">{note}</p>}

      {supported && books && books.length === 0 && <div className="bks-dev-empty">
        <p>No books are saved on this device yet.</p>
        <p className="bks-muted">On a book’s page, open <strong>Manage book</strong> and choose <strong>Save for offline reading</strong>. In the reader, use the ⤓ button or <strong>Save on this device</strong> in Aa settings.</p>
        {online && <Link className="bks-btn" to="/books/library">Browse the library</Link>}
      </div>}

      {books && books.length > 0 && <>
        <div className="bks-dev-bar">
          <span>{books.length} book{books.length === 1 ? '' : 's'} · {fileSize(total)}{usage?.quota ? ` · this browser allows about ${bytes(usage.quota)}` : ''}</span>
          <button type="button" className="bks-linkbtn" onClick={removeAll}>Remove all</button>
        </div>
        <ul className="bks-dev-list">{books.map(b => {
          const info = b.snapshot?.book || {}, place = b.snapshot?.place;
          const f = place?.finished ? 1 : Math.max(0, Math.min(1, place?.fraction || 0));
          return <li key={b.id} className="bks-dev-item">
            <Link to={`/books/read/${encodeURIComponent(b.id)}`} className="bks-dev-open" aria-label={`Read ${info.title || 'this book'}`}><Cover book={b} /></Link>
            <div className="bks-dev-main">
              <Link to={`/books/read/${encodeURIComponent(b.id)}`} className="bks-dev-title">{info.title || 'Untitled'}</Link>
              {info.authors?.length > 0 && <span className="bks-muted">{info.authors.join(', ')}</span>}
              <span className="bks-dev-meta">{String(b.format).toUpperCase()} · {fileSize(b.size)} · saved {when(b.savedAt)}</span>
              <span className="bks-dev-progress">
                <span className="bks-dev-track" aria-hidden="true"><span style={{ width: `${Math.round(f * 100)}%` }} /></span>
                <span>{place?.finished ? 'Finished' : f > 0 ? `${Math.round(f * 100)}%${place?.chapter ? ` · ${place.chapter}` : ''}` : 'Not started'}</span>
              </span>
            </div>
            <div className="bks-dev-actions">
              <Link className="bks-btn bks-btn-primary" to={`/books/read/${encodeURIComponent(b.id)}`}>{place?.finished ? 'Read again' : f > 0 ? 'Continue' : 'Read'}</Link>
              {online && <Link className="bks-linkbtn" to={`/books/book/${encodeURIComponent(b.id)}`}>Book page</Link>}
              <button type="button" className="bks-linkbtn" onClick={() => remove(b)}>Remove</button>
            </div>
          </li>;
        })}</ul>
      </>}
    </div>
  );
}
