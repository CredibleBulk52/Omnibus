import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';

// ─── The next book in the series, when the library does not have it (2026-12-02) ───
// On a book's page and the reader's end card, for a reader who may download. The server says what it knows without
// asking Hardcover (GET /api/bookshelf/books/:id/next): when the downloader follows the series, the next book as it
// lists it (Want it puts it on Wanted, at once or on its release date); otherwise "Look for it" asks the downloader's
// Find by series and author, and Want it adds what it finds. A series with no next book listed says nothing more.
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const day = iso => { const d = new Date(`${iso}T00:00:00`); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };

// The next book of a series in Find's results: its number, the series' author.
export function pickNext(books, number) {
  return (books || []).find(b => b.position != null && Number(b.position) === number && !b.owned) || null;
}

// info: the server's answer when the caller has it already (the reader's end card asks once for this and the Nightstand).
export default function WantNext({ bookId, info = undefined, className = 'bks-want-next', buttonClass = 'bks-btn' }) {
  const [fetched, setFetched] = useState(null);
  const next = info !== undefined ? info : fetched;
  const [found, setFound] = useState(undefined);   // undefined: not looked for; null: none; else Find's book
  const [busy, setBusy] = useState(false), [wanted, setWanted] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    if (info !== undefined) return undefined;
    let live = true;
    getJson(`/api/bookshelf/books/${encodeURIComponent(bookId)}/next`).then(d => { if (live) setFetched(d); }, () => {});
    return () => { live = false; };
  }, [bookId, info]);
  if (!next?.series || !next.number || next.inLibrary || !next.canDownload) return null;
  if (next.followed && (!next.member || next.member.owned)) return null;   // the downloader lists no next book (or the library has it)
  const label = `Book ${next.number} of ${next.series.name}`;
  async function act(fn) {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e.message); }
    setBusy(false);
  }
  const onWanted = <span>{label}{next.member ? `, “${next.member.title}”,` : found ? `, “${found.title}”,` : ''} is on Wanted. <Link to="/books/downloads?tab=wanted">Downloads</Link></span>;
  let body;
  if (wanted || next.member?.wanted || found?.wanted) body = onWanted;
  else if (next.member) {
    const m = next.member;
    body = <><span>{label}, “{m.title}”, {m.upcoming && m.released ? `comes out ${day(m.released)}` : 'is not in the library'}.</span>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => act(async () => { await post('/api/bookshelf/missing/get', { followId: m.followId, work: m.work }); setWanted(true); })}>
        {m.upcoming ? 'Want it on release' : 'Want it'}</button></>;
  } else if (found === undefined) {
    body = <><span>{label} is not in the library.</span>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => act(async () => {
        const q = new URLSearchParams({ series: next.series.name, ...(next.series.author ? { author: next.series.author } : {}) });
        const r = await getJson(`/api/book-downloads/find?${q}`);
        setFound(pickNext(Array.isArray(r) ? r : r.books, next.number));
      })}>{busy ? 'Looking…' : 'Look for it'}</button></>;
  } else if (found === null) body = <span>Hardcover lists no book {next.number} in {next.series.name}.</span>;
  else body = <><span>{label}: “{found.title}”{found.date && found.date > new Date().toISOString().slice(0, 10) ? `, out ${day(found.date)}` : ''}.</span>
    <button type="button" className={buttonClass} disabled={busy} onClick={() => act(async () => { await post(`/api/book-downloads/${encodeURIComponent(found.id)}/want`); setWanted(true); })}>Want it</button></>;
  return <p className={className} role="status">{body}{error && <span className="bks-want-next-error">{error}</span>}</p>;
}
