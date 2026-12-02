import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';

// Where a book stands (2026-12-02; backend/books/classifier.js, book_class): its home genre, or subject and shelf; a
// second that earned its place; Regional Studies; the young readers' views. Admins change the home, shelf and second
// here; their choice stays until they send the book back to the classifier.
const send = (url, method, body) => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const WHY = { classifier: 'by the classifier', admin: 'chosen by an admin' };
const dept = kind => (kind === 'fiction' ? { path: '/books/fiction', name: 'Fiction', key: 'genre' } : { path: '/books/nonfiction', name: 'Non-fiction', key: 'section' });
function SpotLink({ kind, home, shelf }) {
  const d = dept(kind), q = new URLSearchParams({ [d.key]: home, ...(shelf ? { shelf } : {}) });
  return <Link to={`${d.path}?${q}`}>{home}{shelf ? ` › ${shelf}` : ''}</Link>;
}

export default function ShelvingRow({ bookId, kind, shelving, admin }) {
  const [home, setHome] = useState(shelving);
  const [scheme, setScheme] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  if (!home && !admin) return null;
  const fiction = (home?.kind || kind) === 'fiction';
  const shelvesOf = name => scheme?.subjects.find(s => s.name === name)?.shelves || [];
  async function edit() {
    setError('');
    try {
      const s = scheme || await getJson('/api/admin/bookshelf/classify/scheme'); setScheme(s);
      const first = fiction ? s.fiction[0] : s.subjects[0].name;
      setDraft({ home: home?.home || first, shelf: home?.shelf || '', second: home?.second || '', secondShelf: home?.secondShelf || '' });
    } catch (e) { setError(e.message); }
  }
  async function save(e) {
    e.preventDefault(); setError('');
    try { setHome((await send(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/class`, 'PUT', draft)).shelving); setDraft(null); }
    catch (err) { setError(err.message); }
  }
  async function reset() {
    setError('');
    try { setHome((await send(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/class`, 'DELETE')).shelving); setDraft(null); }
    catch (err) { setError(err.message); }
  }
  const homes = scheme ? (fiction ? scheme.fiction : scheme.subjects.map(s => s.name)) : [];
  const pick = (k, v) => setDraft(d => {
    const next = { ...d, [k]: v };
    if (k === 'home') next.shelf = shelvesOf(v)[0] || '';
    if (k === 'second') next.secondShelf = shelvesOf(v)[0] || '';
    return next;
  });
  return <span className="bks-shelving">
    {home ? <>
      <span><strong><SpotLink kind={home.kind} home={home.home} shelf={home.shelf} /></strong></span>
      {home.second && <span className="bks-also-line">Also here: <SpotLink kind={home.kind} home={home.second} shelf={home.secondShelf} /></span>}
      {home.regions?.length > 0 && <span className="bks-also-line">Regional Studies: {home.regions.map((r, i) => <React.Fragment key={r}>{i > 0 && ' · '}<Link to={`/books/nonfiction?section=${encodeURIComponent('Regional Studies')}&shelf=${encodeURIComponent(r)}`}>{r}</Link></React.Fragment>)}</span>}
      {home.view && <span className="bks-also-line">Also in <Link to={`${dept(home.kind).path}?audience=${encodeURIComponent(home.audience)}`}>{home.view}</Link></span>}
      <small>{WHY[home.source] || ''}{home.source === 'classifier' && home.confidence ? ` (${home.confidence})` : ''}</small>
    </> : <small>Not classified yet</small>}
    {admin && !draft && <span className="bks-placement-actions">
      <button type="button" className="bks-linkbtn" onClick={edit}>Change</button>
      {home?.source === 'admin' && <button type="button" className="bks-linkbtn" onClick={reset}>Back to the classifier</button>}
    </span>}
    {draft && <form className="bks-shelving-form" onSubmit={save}>
      <label><span>{fiction ? 'Genre' : 'Subject'}</span><select value={draft.home} onChange={e => pick('home', e.target.value)}>
        {homes.map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      {!fiction && shelvesOf(draft.home).length > 0 && <label><span>Shelf</span><select value={draft.shelf} onChange={e => pick('shelf', e.target.value)}>
        {shelvesOf(draft.home).map(n => <option key={n} value={n}>{n}</option>)}</select></label>}
      <label><span>Also here</span><select value={draft.second} onChange={e => pick('second', e.target.value)}>
        <option value="">None</option>{homes.filter(n => n !== draft.home).map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      {!fiction && draft.second && shelvesOf(draft.second).length > 0 && <label><span>Its shelf</span><select value={draft.secondShelf} onChange={e => pick('secondShelf', e.target.value)}>
        {shelvesOf(draft.second).map(n => <option key={n} value={n}>{n}</option>)}</select></label>}
      <button type="submit" className="bks-btn bks-btn-primary">Save</button>
      <button type="button" className="bks-btn" onClick={() => setDraft(null)}>Cancel</button>
    </form>}
    {error && <small className="bks-placement-error" role="alert">{error}</small>}
  </span>;
}
