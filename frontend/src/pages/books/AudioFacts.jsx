import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getJson, fileSize } from './booksApi';

// ─── A book's audiobooks on its Metadata tab (2026-12-05; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 1) ───
// Length, narrators, chapters and files; for an admin, how it found this book, and the two fixes (user: "attach audio
// book records to existing ebook records"): Detach (it becomes a book of its own) and Attach to another book.
export const hours = s => { if (!s) return null; const m = Math.round(s / 60), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : `${m} min`; };
const HOW = { matched: 'Matched by the scan', attached: 'Attached by an admin', new: 'A book of its own', detached: 'Detached by an admin' };
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

export default function AudioFacts({ book, admin, Group }) {
  if (!book.audio?.length) return null;
  return <>{book.audio.map((a, i) => <Group key={a.copyId} title={book.audio.length > 1 ? `Audiobook ${i + 1}` : 'Audiobook'} rows={[
    ['Length', hours(a.duration)],
    ['Narrated by', a.narrators?.length ? a.narrators.join(', ') : null],
    ['Chapters', a.chapters?.length ? String(a.chapters.length) : null],
    ['Files', `${a.parts} ${a.format?.toUpperCase()} file${a.parts === 1 ? '' : 's'}${a.size ? ` · ${fileSize(a.size)}` : ''}`],
    ['Edition', a.abridged === true ? 'Abridged' : a.abridged === false ? 'Unabridged' : null],
    ['Found by', admin && (HOW[a.how] || null)],
    ['Wrong book?', admin && <AudioFix key={a.copyId} copyId={a.copyId} bookId={book.id} />],
  ]} />)}</>;
}

// Detach, or attach to another book found by title.
function AudioFix({ copyId, bookId }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [hits, setHits] = useState([]), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const seq = useRef(0);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return undefined; }
    const n = ++seq.current;
    const t = setTimeout(() => getJson(`/api/bookshelf/suggest?q=${encodeURIComponent(q.trim())}&limit=8`)
      .then(d => { if (n === seq.current) setHits((d.results || []).filter(r => r.type === 'book' && r.id !== bookId)); }, () => {}), 200);
    return () => clearTimeout(t);
  }, [q, bookId]);
  const run = async (fn, go) => { setBusy(true); setErr(''); try { const r = await fn(); navigate(`/books/book/${encodeURIComponent(go(r))}?tab=details`); } catch (e) { setErr(e.message); } setBusy(false); };
  return <span className="bks-audio-fix">
    {!open && <>
      <button type="button" className="bks-linkbtn" disabled={busy} onClick={() => setOpen(true)}>Attach to another book…</button>
      <button type="button" className="bks-linkbtn" disabled={busy} onClick={() => run(() => post(`/api/admin/bookshelf/audio/${encodeURIComponent(copyId)}/detach`), r => r.bookId)}
        title="Make it a book of its own; the scan keeps it so">Detach</button>
    </>}
    {open && <span className="bks-audio-find">
      <label className="bks-sr-only" htmlFor={`af-${copyId}`}>Find the book this audiobook belongs to</label>
      <input id={`af-${copyId}`} type="search" autoFocus value={q} placeholder="Title or author" onChange={e => setQ(e.target.value)} />
      {hits.length > 0 && <ul>{hits.map(h => <li key={h.id}><button type="button" className="bks-linkbtn" disabled={busy}
        onClick={() => run(() => post(`/api/admin/bookshelf/audio/${encodeURIComponent(copyId)}/attach`, { bookId: h.id }), r => r.bookId)}>{h.label}</button>{h.sub ? <small> · {h.sub}</small> : null}</li>)}</ul>}
      <button type="button" className="bks-linkbtn" onClick={() => { setOpen(false); setQ(''); }}>Cancel</button>
    </span>}
    {err && <span role="alert" className="bks-audio-err">{err}</span>}
  </span>;
}
