import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';

// Where a book stands (2026-12-02; backend/books/classifier.js): every genre, or subject and shelf, its own labels
// name, with no home among them (2026-12-07, tagging v2; backend/books/shelving.js); Regional Studies; the young
// readers' views. Admins choose up to three shelves here; their choice stays until they send the book back to the
// classifier.
const send = (url, method, body) => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const WHY = { classifier: 'by the classifier', admin: 'chosen by an admin', tags: 'by its labels (not classified)' };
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
      const mine = (home?.kind === k ? home.shelves || [] : []).map(x => ({ subject: x.subject, shelf: x.shelf || '' }));
      setDraft({ kind: k, shelves: mine.length ? mine : [{ subject: first, shelf: k === 'fiction' ? '' : (s.subjects[0].shelves[0] || '') }] });
    } catch (e) { setError(e.message); }
  }
  async function save(e) {
    e.preventDefault(); setError('');
    const body = { kind: draft.kind, shelves: draft.shelves.map(x => ({ subject: x.subject, shelf: x.shelf || null })) };
    try { setHome((await send(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/class`, 'PUT', body)).shelving); setDraft(null); }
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
  const max = scheme?.maxShelves || 3;
  // The first shelf of a subject not chosen yet for it (each shelf once).
  const freeShelf = (subject, list, skip = -1) => shelvesOf(subject).find(n => !list.some((x, i) => i !== skip && x.subject === subject && x.shelf === n)) || '';
  const pick = (k, v) => setDraft(d => {
    if (k === 'kind') { const h = v === 'fiction' ? scheme.fiction[0] : scheme.subjects[0].name; return { kind: v, shelves: [{ subject: h, shelf: v === 'fiction' ? '' : shelvesOf(h)[0] || '' }] }; }
    return d;
  });
  const setShelf = (i, key, v) => setDraft(d => {
    const list = d.shelves.map((x, j) => (j === i ? { ...x, [key]: v } : x));
    if (key === 'subject') list[i].shelf = fiction ? '' : freeShelf(v, list, i);
    return { ...d, shelves: list };
  });
  const addShelf = () => setDraft(d => {
    const subject = d.shelves[d.shelves.length - 1]?.subject || homes[0];
    const shelf = fiction ? '' : freeShelf(subject, d.shelves);
    return { ...d, shelves: [...d.shelves, fiction ? { subject: homes.find(n => !d.shelves.some(x => x.subject === n)) || subject, shelf: '' } : { subject, shelf }] };
  });
  const dropShelf = i => setDraft(d => ({ ...d, shelves: d.shelves.filter((_, j) => j !== i) }));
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
      {draft.shelves.map((x, i) => <span key={i} className="bks-shelving-pick">
        <label><span>{fiction ? 'Genre' : 'Subject'}{draft.shelves.length > 1 ? ` ${i + 1}` : ''}</span><select value={x.subject} onChange={e => setShelf(i, 'subject', e.target.value)}>
          {homes.map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        {!fiction && shelvesOf(x.subject).length > 0 && <label><span>Shelf</span><select value={x.shelf} onChange={e => setShelf(i, 'shelf', e.target.value)}>
          {shelvesOf(x.subject).map(n => <option key={n} value={n}>{n}</option>)}</select></label>}
        {draft.shelves.length > 1 && <button type="button" className="bks-linkbtn" onClick={() => dropShelf(i)} aria-label={`Remove ${x.subject}${x.shelf ? ` › ${x.shelf}` : ''}`}>Remove</button>}
      </span>)}
      {draft.shelves.length < max && <button type="button" className="bks-linkbtn" onClick={addShelf}>Add a shelf</button>}
      <button type="submit" className="bks-btn bks-btn-primary">Save</button>
      <button type="button" className="bks-btn" onClick={() => setDraft(null)}>Cancel</button>
    </form>}
    {error && <small className="bks-placement-error" role="alert">{error}</small>}
  </span>;
}
