import React, { useState } from 'react';
import { getJson } from './booksApi';

// Where a non-fiction book is shelved (2026-12-01; backend/books/placement.js): its section and shelf, and why, like a
// call number. Admins change it here; their choice stays until they send it back to the rules.
const WHY = { lcc: 'from its Library of Congress call number', tags: 'from its genre and tags', admin: 'chosen by an admin' };
const send = (url, method, body) => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

export default function PlacementRow({ bookId, placement, admin }) {
  const [home, setHome] = useState(placement);
  const [scheme, setScheme] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  if (!home) return null;
  async function edit() {
    setError('');
    try { const s = scheme || await getJson('/api/admin/bookshelf/placement/scheme'); setScheme(s); setDraft({ section: home.section, shelf: home.shelf }); }
    catch (e) { setError(e.message); }
  }
  async function save(e) {
    e.preventDefault(); setError('');
    try { setHome((await send(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/placement`, 'PUT', draft)).placement); setDraft(null); }
    catch (err) { setError(err.message); }
  }
  async function reset() {
    setError('');
    try { setHome((await send(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/placement`, 'DELETE')).placement); setDraft(null); }
    catch (err) { setError(err.message); }
  }
  const shelves = scheme?.sections.find(s => s.name === draft?.section)?.shelves || ['General'];
  return <span className="bks-placement">
    <span><strong>{home.section}</strong>{home.shelf && home.shelf !== 'General' && <> › {home.shelf}</>}</span>
    <small>{home.callNumber ? `LC ${home.callNumber} · ` : ''}{WHY[home.source] || ''}{!home.saved ? ' (not yet applied)' : ''}</small>
    {admin && !draft && <span className="bks-placement-actions">
      <button type="button" className="bks-linkbtn" onClick={edit}>Change</button>
      {home.locked && <button type="button" className="bks-linkbtn" onClick={reset}>Back to the rules</button>}
    </span>}
    {draft && <form className="bks-placement-form" onSubmit={save}>
      <label><span>Section</span><select value={draft.section} onChange={e => setDraft({ section: e.target.value, shelf: scheme.sections.find(s => s.name === e.target.value)?.shelves[0] || 'General' })}>
        {scheme.sections.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}</select></label>
      <label><span>Shelf</span><select value={draft.shelf} onChange={e => setDraft(d => ({ ...d, shelf: e.target.value }))}>
        {shelves.map(s => <option key={s} value={s}>{s}</option>)}</select></label>
      <button type="submit" className="bks-btn bks-btn-primary">Save</button>
      <button type="button" className="bks-btn" onClick={() => setDraft(null)}>Cancel</button>
    </form>}
    {error && <small className="bks-placement-error" role="alert">{error}</small>}
  </span>;
}
