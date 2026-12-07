import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';

// Where a book stands (2026-12-02; backend/books/classifier.js, book_class): every genre, or subject and shelf, it is
// placed on, with no home among them (2026-12-07, claude/BOOKS_TAGGING_V2.md); Regional Studies; the young readers'
// views. Admins change its two shelves here; their choice stays until they send the book back to the classifier.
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
  const [again, setAgain] = useState(null);   // null | 'asking' | a message after classifying again
  if (!home && !admin) return null;
  // The form may move the book between fiction and non-fiction (2026-12-05; Three Utopias to Philosophy).
  const fiction = (draft?.kind || home?.kind || kind) === 'fiction';
  const shelvesOf = name => scheme?.subjects.find(s => s.name === name)?.shelves || [];
  async function edit() {
    setError('');
    try {
      const s = scheme || await getJson('/api/admin/bookshelf/classify/scheme'); setScheme(s);
      const k = home?.kind || kind || 'nonfiction', first = k === 'fiction' ? s.fiction[0] : s.subjects[0].name;
      setDraft({ kind: k, home: home?.home || first, shelf: home?.shelf || '', second: home?.second || '', secondShelf: home?.secondShelf || '' });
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
  // Classify again (2026-12-02): the AI asked afresh; an answer it is not sure of waits in Manage library › Catalog.
  async function classifyAgain() {
    setError(''); setAgain('asking');
    try {
      const r = await send(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/classify-again`, 'POST');
      if (r.shelving) setHome(r.shelving);
      setAgain(r.failed ? `The classifier could not answer${r.error ? `: ${r.error.replace(/^[^:]+: /, '')}` : ''}.`
        : r.review ? 'The new answer waits for you in Manage library › Catalog (Waiting for you).'
        : r.books > 1 ? `Classified again, with its series (${r.books} books).` : 'Classified again.');
    } catch (err) { setAgain(null); setError(err.message); }
  }
  const homes = scheme ? (fiction ? scheme.fiction : scheme.subjects.map(s => s.name)) : [];
  // The second may be another shelf of the same subject (Islam and Christianity), when it has more than one shelf.
  const seconds = homes.filter(n => n !== draft?.home || (!fiction && shelvesOf(n).length > 1));
  const secondShelves = draft ? shelvesOf(draft.second).filter(n => draft.second !== draft.home || n !== draft.shelf) : [];
  const pick = (k, v) => setDraft(d => {
    if (k === 'kind') { const h = v === 'fiction' ? scheme.fiction[0] : scheme.subjects[0].name; return { kind: v, home: h, shelf: v === 'fiction' ? '' : shelvesOf(h)[0] || '', second: '', secondShelf: '' }; }
    const next = { ...d, [k]: v };
    if (k === 'home') next.shelf = shelvesOf(v)[0] || '';
    if (k === 'second') next.secondShelf = shelvesOf(v).find(n => v !== next.home || n !== next.shelf) || '';
    return next;
  });
  return <span className="bks-shelving">
    {home ? <>
      {(home.shelves?.length ? home.shelves : [{ subject: home.home, shelf: home.shelf }]).map(s => (
        <span key={`${s.subject}|${s.shelf || ''}`}><strong><SpotLink kind={home.kind} home={s.subject} shelf={s.shelf} /></strong></span>))}
      {home.regions?.length > 0 && <span className="bks-also-line">Regional Studies: {home.regions.map((r, i) => <React.Fragment key={r}>{i > 0 && ' · '}<Link to={`/books/nonfiction?section=${encodeURIComponent('Regional Studies')}&shelf=${encodeURIComponent(r)}`}>{r}</Link></React.Fragment>)}</span>}
      {home.view && <span className="bks-also-line">Also in <Link to={`${dept(home.kind).path}?audience=${encodeURIComponent(home.audience)}`}>{home.view}</Link></span>}
      <small>{WHY[home.source] || ''}{home.source === 'classifier' && home.confidence ? ` (${home.confidence})` : ''}</small>
    </> : <small>Not classified yet</small>}
    {again && again !== 'asking' && <small role="status">{again}</small>}
    {admin && !draft && <span className="bks-placement-actions">
      <button type="button" className="bks-linkbtn" onClick={edit}>Change</button>
      <button type="button" className="bks-linkbtn" disabled={again === 'asking'} onClick={classifyAgain}
        title="Ask the classifier again (a few seconds; about 1¢). A book in a series is asked with its series.">{again === 'asking' ? 'Classifying…' : 'Classify again'}</button>
      {home?.source === 'admin' && <button type="button" className="bks-linkbtn" onClick={reset}>Back to the classifier</button>}
    </span>}
    {draft && <form className="bks-shelving-form" onSubmit={save}>
      <label><span>Fiction or non-fiction</span><select value={draft.kind} onChange={e => pick('kind', e.target.value)}>
        <option value="fiction">Fiction</option><option value="nonfiction">Non-fiction</option></select></label>
      <label><span>{fiction ? 'Genre' : 'Subject'}</span><select value={draft.home} onChange={e => pick('home', e.target.value)}>
        {homes.map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      {!fiction && shelvesOf(draft.home).length > 0 && <label><span>Shelf</span><select value={draft.shelf} onChange={e => pick('shelf', e.target.value)}>
        {shelvesOf(draft.home).map(n => <option key={n} value={n}>{n}</option>)}</select></label>}
      <label><span>Also on</span><select value={draft.second} onChange={e => pick('second', e.target.value)}>
        <option value="">None</option>{seconds.map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      {!fiction && draft.second && secondShelves.length > 0 && <label><span>Its shelf</span><select value={draft.secondShelf} onChange={e => pick('secondShelf', e.target.value)}>
        {secondShelves.map(n => <option key={n} value={n}>{n}</option>)}</select></label>}
      <button type="submit" className="bks-btn bks-btn-primary">Save</button>
      <button type="button" className="bks-btn" onClick={() => setDraft(null)}>Cancel</button>
    </form>}
    {error && <small className="bks-placement-error" role="alert">{error}</small>}
  </span>;
}
