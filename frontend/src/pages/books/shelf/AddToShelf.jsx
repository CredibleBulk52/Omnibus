import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getJson } from '../booksApi';
import { booksLayer } from './BookMenu';

// ─── Add to a shelf (2026-12-01; user: "Add book to shelf, and when a book is part of a series, add series to shelf") ───
// From a book: what to add (this book, the whole series — each series when it is in several, the main one first —
// or its publisher's line), then each shelf with Add or Remove. From a series page: the series. + New shelf makes
// one and adds to it. Shelves pages listen for SHELVES_CHANGED to reload.
export const SHELVES_CHANGED = 'omnibus:books-shelves-changed';
const changed = () => window.dispatchEvent(new Event(SHELVES_CHANGED));
const post = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

export default function AddToShelf({ bookId = null, seriesId = null, title, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [what, setWhat] = useState(null);       // { type, id, name }
  const [busy, setBusy] = useState('');
  const [name, setName] = useState('');
  const [follow, setFollow] = useState(null);   // the downloader and a series put on the Nightstand: { status, name, choices }
  const box = useRef(null);
  const load = () => (bookId ? getJson(`/api/bookshelf/books/${encodeURIComponent(bookId)}/shelves`) : getJson(`/api/bookshelf/series/${encodeURIComponent(seriesId)}/shelves`))
    .then(d => { setData(d); setError(''); return d; }, e => setError(e.message));
  useEffect(() => {
    load().then(d => { if (d && !what) setWhat(bookId ? { type: 'book', id: bookId, name: 'This book' } : { type: 'series', id: seriesId, name: d.series?.name || title }); });
    const esc = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { box.current?.querySelector('input, button')?.focus(); }, [data]);

  const choices = !data ? [] : bookId
    ? [{ type: 'book', id: bookId, name: 'This book' },
      ...data.series.map(s => ({ type: 'series', id: s.id, name: `The whole series: ${s.name}`, note: `${s.books} book${s.books === 1 ? '' : 's'}${s.position ? ` · this is book ${s.position}` : ''}` })),
      ...(data.line ? [{ type: 'line', id: data.line.name, key: data.line.id, name: `The whole line: ${data.line.name}` }] : [])]
    : [];
  const holds = s => (!what ? false : what.type === 'book' ? (s.hasBook ?? false) : what.type === 'series' ? (s.series ? s.series.includes(what.id) : s.hasSeries) : s.hasLine);
  async function toggle(s) {
    setBusy(s.id); setError('');
    try {
      if (holds(s)) await getJson(`/api/bookshelf/shelves/${encodeURIComponent(s.id)}/items/${what.type}/${encodeURIComponent(what.type === 'line' ? what.key : what.id)}`, { method: 'DELETE' });
      else {
        const r = await post(`/api/bookshelf/shelves/${encodeURIComponent(s.id)}/items`, { type: what.type, id: what.id });
        if (r.follow) setFollow({ ...r.follow, seriesId: what.id });
      }
      await load(); changed();
    } catch (e) { setError(e.message); }
    setBusy('');
  }
  async function pick(external) {
    setBusy('follow'); setError('');
    try { const r = await post(`/api/bookshelf/series/${encodeURIComponent(follow.seriesId)}/follow`, { external }); setFollow({ ...r, seriesId: follow.seriesId }); }
    catch (e) { setError(e.message); }
    setBusy('');
  }
  async function create(e) {
    e.preventDefault();
    const n = name.trim();
    if (!n || !what) return;
    setBusy('new'); setError('');
    try {
      const { shelf } = await post('/api/bookshelf/shelves', { name: n });
      await post(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}/items`, { type: what.type, id: what.id });
      setName(''); await load(); changed();
    } catch (e2) { setError(e2.message); }
    setBusy('');
  }
  return createPortal(
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bks-dialog" role="dialog" aria-modal="true" aria-labelledby="bks-add-shelf-title" ref={box}>
        <header className="bks-dialog-head">
          <div><p className="bks-eyebrow">Add to a shelf</p><h2 id="bks-add-shelf-title">{title}</h2></div>
          <button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        {error && <p className="bks-dialog-error" role="alert">{error}</p>}
        {!data && !error && <p className="bks-muted">Loading your shelves…</p>}
        {data && choices.length > 1 && <fieldset className="bks-add-what">
          <legend>What to add</legend>
          {choices.map(c => <label key={`${c.type}:${c.id}`} className={what?.type === c.type && what?.id === c.id ? 'is-on' : ''}>
            <input type="radio" name="bks-add-what" checked={what?.type === c.type && what?.id === c.id} onChange={() => setWhat(c)} />
            <span><b>{c.name}</b>{c.note && <small>{c.note}</small>}</span>
          </label>)}
        </fieldset>}
        {data && what && <>
          <ul className="bks-add-list">
            {data.shelves.map(s => {
              const on = holds(s);
              return <li key={s.id}>
                <span className="bks-add-name">{s.name}{s.visibility === 'library' && <small> · Library shelf</small>}{s.visibility === 'shared' && <small> · Shared</small>}</span>
                <button type="button" className={`bks-btn${on ? ' is-on' : ''}`} disabled={!!busy} aria-pressed={on}
                  aria-label={`${on ? 'Remove from' : 'Add to'} ${s.name}`} onClick={() => toggle(s)}>{busy === s.id ? '…' : on ? '✓ On this shelf' : '＋ Add'}</button>
              </li>;
            })}
          </ul>
          <form className="bks-add-new" onSubmit={create}>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="New shelf name" aria-label="New shelf name" maxLength={120} />
            <button type="submit" className="bks-btn" disabled={!name.trim() || !!busy}>{busy === 'new' ? 'Making…' : '＋ New shelf'}</button>
          </form>
        </>}
        {follow && <div className="bks-add-follow" role="status">
          {follow.status === 'followed' && <p>The downloader now follows <strong>{follow.name}</strong>: its new books go to Wanted as they come out.</p>}
          {follow.status === 'following' && <p>The downloader already follows <strong>{follow.name}</strong> for new books.</p>}
          {follow.status === 'none' && <p>Hardcover has no series called {follow.name} to follow for new books.</p>}
          {follow.status === 'error' && <p>The downloader could not follow it: {follow.message}</p>}
          {follow.status === 'choose' && <><p>Which series should the downloader follow for new books?</p>
            <div className="bks-add-choices">{follow.choices.map(c => <button key={c.external} type="button" className="bks-btn" disabled={!!busy} onClick={() => pick(c.external)}>
              {c.name}{c.author ? ` · ${c.author}` : ''} · {c.books} book{c.books === 1 ? '' : 's'}{c.owned ? ` · ${c.owned} here` : ''}</button>)}
              <button type="button" className="bks-linkbtn" onClick={() => setFollow(null)}>None of these</button></div></>}
        </div>}
        {what?.type !== 'book' && data && <p className="bks-muted bks-add-hint">A series or line stays complete: books added to the library later join it on the shelf.</p>}
      </div>
    </div>, booksLayer());
}

// Several books at once (Library › Select, 2026-12-01): each shelf the reader can change, with Add N books.
export function AddManyToShelf({ bookIds, onClose, onDone }) {
  const [shelves, setShelves] = useState(null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(''), [done, setDone] = useState({}), [name, setName] = useState('');
  useEffect(() => {
    getJson('/api/bookshelf/shelves').then(d => setShelves([d.nightstand, ...d.mine, ...d.library.filter(s => s.canEdit)]), e => setError(e.message));
    const esc = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  async function addTo(id) {
    setBusy(id); setError('');
    try {
      let n = 0;
      for (const b of bookIds) { const r = await post(`/api/bookshelf/shelves/${encodeURIComponent(id)}/items`, { type: 'book', id: b }); if (r.added) n++; }
      setDone(d => ({ ...d, [id]: n })); changed(); onDone?.();
    } catch (e) { setError(e.message); }
    setBusy('');
  }
  async function create(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy('new'); setError('');
    try { const { shelf } = await post('/api/bookshelf/shelves', { name: name.trim() }); setShelves(l => [...l, shelf]); setName(''); setBusy(''); await addTo(shelf.id); }
    catch (e2) { setError(e2.message); setBusy(''); }
  }
  const n = bookIds.length;
  return createPortal(
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bks-dialog" role="dialog" aria-modal="true" aria-labelledby="bks-add-many-title">
        <header className="bks-dialog-head">
          <div><p className="bks-eyebrow">Add to a shelf</p><h2 id="bks-add-many-title">{n} book{n === 1 ? '' : 's'}</h2></div>
          <button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        {error && <p className="bks-dialog-error" role="alert">{error}</p>}
        {!shelves && !error && <p className="bks-muted">Loading your shelves…</p>}
        {shelves && <ul className="bks-add-list">{shelves.map(s => <li key={s.id}>
          <span className="bks-add-name">{s.name}{s.visibility === 'library' && <small> · Library shelf</small>}</span>
          <button type="button" className={`bks-btn${done[s.id] != null ? ' is-on' : ''}`} disabled={!!busy} onClick={() => addTo(s.id)}>
            {busy === s.id ? 'Adding…' : done[s.id] != null ? `✓ ${done[s.id]} added` : `＋ Add ${n}`}</button></li>)}</ul>}
        {shelves && <form className="bks-add-new" onSubmit={create}>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="New shelf name" aria-label="New shelf name" maxLength={120} />
          <button type="submit" className="bks-btn" disabled={!name.trim() || !!busy}>{busy === 'new' ? 'Making…' : '＋ New shelf'}</button>
        </form>}
        <p className="bks-muted bks-add-hint">Books already on a shelf are not added twice.</p>
      </div>
    </div>, booksLayer());
}
