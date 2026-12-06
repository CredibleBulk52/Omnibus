import React, { useEffect, useState } from 'react';
import { getJson } from '../booksApi';

// ─── Download or Request, where Read or Listen would be (2026-12-06) ───
// User: on a book page, "if one is missing … replace the read or listen button with download or request"; also the
// hover cards, Top Shelf and the book club. A reader who may download: Download ebook / Download audiobook (Wanted at
// once; Downloads searches and picks a release). Anyone else: Request ebook / Request audiobook (an admin sees it under
// Downloads › Requests). Once asked for, the button says where it stands. Backend: downloadRoutes.js wantLibrary,
// GET /api/bookshelf/books/:id/getting; bookRequests.js (bookId, format).
const NAME = { ebook: 'ebook', audio: 'audiobook' };
const STATE = { wanted: 'wanted', review: 'waiting for a pick', setup: 'waiting for setup', 'pick-release': 'waiting for a pick', tracking: 'downloading',
  unconfirmed: 'downloading', importing: 'importing', 'import-review': 'needs a look', 'transfer-review': 'needs a look' };
export function stateLabel(format, s) {
  if (!s) return null;
  const what = NAME[format][0].toUpperCase() + NAME[format].slice(1);
  if (s.requested) return `${what} requested`;
  if (s.status === 'tracking' && s.progress > 0 && s.progress < 100) return `${what} downloading · ${s.progress}%`;
  return `${what} ${STATE[s.status] || 'wanted'}`;
}

// The states of a book's formats, loaded once per book (several buttons on one card share it).
const cache = new Map();
function useGetting(bookId, revision) {
  const [state, setState] = useState(null);
  useEffect(() => {
    let live = true;
    const key = bookId + '|' + revision;
    const p = cache.get(key) || getJson(`/api/bookshelf/books/${encodeURIComponent(bookId)}/getting`).catch(() => ({ ebook: null, audio: null }));
    cache.set(key, p);
    if (cache.size > 50) cache.delete(cache.keys().next().value);
    p.then(d => { if (live) setState(d); });
    return () => { live = false; };
  }, [bookId, revision]);
  return [state, setState];
}

export default function GetFormat({ book, format, className = 'bks-btn bks-read-btn bks-get-btn' }) {
  const [rev, setRev] = useState(0);
  const [state, setState] = useGetting(book.id, rev);
  const canDownload = !!state?.canDownload;   // the server says (Settings › People, download_manager_admin_only)
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mine = state?.[format];
  if (!state) return null;
  if (mine) return <span className="bks-get-state" role="status">{stateLabel(format, mine)}</span>;
  async function go() {
    setBusy(true); setError('');
    try {
      if (canDownload) await getJson(`/api/book-downloads/library/${encodeURIComponent(book.id)}/want`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format }) });
      else await getJson('/api/bookshelf/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookId: book.id, format }) });
      cache.clear();
      setState(s => ({ ...s, [format]: canDownload ? { status: 'wanted' } : { requested: true } }));
      setRev(n => n + 1);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }
  return <>
    <button type="button" className={className} disabled={busy} onClick={go}
      title={canDownload ? `Add the ${NAME[format]} to Wanted: Downloads finds and fetches it` : `Ask an admin for the ${NAME[format]}`}>
      {busy ? 'One moment…' : `${canDownload ? 'Download' : 'Request'} ${NAME[format]}`}</button>
    {error && <span className="bks-get-error" role="alert">{error}</span>}
  </>;
}
