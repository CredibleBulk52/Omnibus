import React, { useCallback, useEffect, useState } from 'react';
import { BkEmpty, BkError, BkLoading } from './ui';
import { getJson } from './booksApi';

// Downloads › Requests (2026-12-01; claude/BOOKS_SHELVES_PLAN.md): books readers asked for from a shelf's missing
// placeholders. Get puts one from a followed series in Wanted; Done and Dismiss close it, with a note the reader sees
// on their shelves.
const post = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const when = s => (s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

export default function BookRequests() {
  const [list, setList] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(null), [notes, setNotes] = useState({});
  const load = useCallback(() => getJson('/api/admin/bookshelf/requests').then(d => { setList(d.requests); setError(''); }, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  async function act(r, fn) { setBusy(r.id); setError(''); try { await fn(); await load(); } catch (e) { setError(e.message); } setBusy(null); }
  if (!list) return error ? <BkError onRetry={load}>{error}</BkError> : <BkLoading />;
  if (!list.length) return <BkEmpty title="No requests">Readers who may not download ask for missing books from their shelves; they show here.</BkEmpty>;
  return <>
    {error && <BkError>{error}</BkError>}
    <ul className="bks-dl-list">{list.map(r => <li key={r.id}><div className="bks-dl-row">
      <div className="bks-dl-copy"><strong>{r.title}{r.format && <span className="bks-dl-format bks-dl-format-audio">{r.format === 'audio' ? 'Audiobook' : 'Ebook'}</span>}</strong>
        <small>{[r.author, r.series && `${r.series}${r.position ? ` #${r.position}` : ''}`, r.user && `asked by ${r.user}`, when(r.created_at)].filter(Boolean).join(' · ')}</small>
        <p>{r.status === 'open' ? 'Open' : r.status === 'done' ? `Done ${when(r.handled_at)}` : `Dismissed ${when(r.handled_at)}`}{r.admin_note ? ` · ${r.admin_note}` : ''}</p>
        {r.status === 'open' && <input className="bks-dl-log-search" placeholder="Note for the reader (optional)" aria-label={`Note for the reader about ${r.title}`} value={notes[r.id] || ''}
          onChange={e => setNotes(n => ({ ...n, [r.id]: e.target.value }))} maxLength={1000} />}</div>
      <div className="bks-dl-actions">{r.status === 'open' ? <>
        {r.canGet && <button type="button" className="bks-btn bks-btn-primary" disabled={busy === r.id} onClick={() => act(r, () => post(`/api/admin/bookshelf/requests/${r.id}/get`))}>Get</button>}
        <button type="button" className="bks-btn" disabled={busy === r.id} onClick={() => act(r, () => post(`/api/admin/bookshelf/requests/${r.id}`, { status: 'done', note: notes[r.id] || null }, 'PUT'))}>Done</button>
        <button type="button" className="bks-btn" disabled={busy === r.id} onClick={() => act(r, () => post(`/api/admin/bookshelf/requests/${r.id}`, { status: 'dismissed', note: notes[r.id] || null }, 'PUT'))}>Dismiss</button>
      </> : <button type="button" className="bks-btn" disabled={busy === r.id} onClick={() => act(r, () => post(`/api/admin/bookshelf/requests/${r.id}`, { status: 'open' }, 'PUT'))}>Reopen</button>}</div>
    </div></li>)}</ul>
  </>;
}
