import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';

// Where a book stands (2026-12-02; backend/books/classifier.js): every genre, or subject and shelf, its own labels
// name (2026-12-07, tagging v2; backend/books/shelving.js); Regional Studies; the young readers' views.
// Read only since 2026-12-08 (user: "Tags only"): a book's shelves come from its genres and tags, edited in one place
// (Metadata › Edit). A shelf name past the limit of three is shown as not used; a book changed by hand has no limit.
const WHY = { classifier: 'by the classifier', admin: 'chosen by an admin', tags: 'by its labels (not classified yet)', hand: 'by its labels, changed by hand' };
const dept = kind => (kind === 'fiction' ? { path: '/books/fiction', name: 'Fiction', key: 'genre' } : { path: '/books/nonfiction', name: 'Non-fiction', key: 'section' });
const spot = s => `${s.subject}${s.shelf ? ` › ${s.shelf}` : ''}`;
function SpotLink({ kind, home, shelf }) {
  const d = dept(kind), q = new URLSearchParams({ [d.key]: home, ...(shelf ? { shelf } : {}) });
  return <Link to={`${d.path}?${q}`}>{home}{shelf ? ` › ${shelf}` : ''}</Link>;
}

export default function ShelvingRow({ bookId, shelving, admin }) {
  const [home, setHome] = useState(shelving);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(null);   // null | 'asking' | a message after classifying again
  if (!home && !admin) return null;
  // Classify again (2026-12-02): the AI asked afresh; an answer it is not sure of waits in Manage library › Catalog.
  async function classifyAgain() {
    setError(''); setAgain('asking');
    try {
      const r = await getJson(`/api/admin/bookshelf/books/${encodeURIComponent(bookId)}/classify-again`, { method: 'POST' });
      if (r.shelving) setHome(r.shelving);
      setAgain(r.failed ? `The classifier could not answer${r.error ? `: ${r.error.replace(/^[^:]+: /, '')}` : ''}.`
        : r.review ? 'The new answer waits for you in Manage library › Catalog (Waiting for you).'
        : r.applied === 0 ? 'Not changed: its genres or tags were changed by hand.'
        : r.books > 1 ? `Classified again, with its series (${r.books} books).` : 'Classified again.');
    } catch (err) { setAgain(null); setError(err.message); }
  }
  const hand = home?.source === 'hand';
  return <span className="bks-shelving">
    {home ? <>
      {(home.shelves?.length ? home.shelves : [{ subject: home.home, shelf: home.shelf }]).map(s => (
        <span key={`${s.subject}|${s.shelf || ''}`}><strong><SpotLink kind={home.kind} home={s.subject} shelf={s.shelf} /></strong></span>))}
      {home.over?.length > 0 && <span className="bks-also-line">Not used (a book stands on at most three shelves unless changed by hand): {home.over.map(spot).join(' · ')}</span>}
      {home.regions?.length > 0 && <span className="bks-also-line">Regional Studies: {home.regions.map((r, i) => <React.Fragment key={r}>{i > 0 && ' · '}<Link to={`/books/nonfiction?section=${encodeURIComponent('Regional Studies')}&shelf=${encodeURIComponent(r)}`}>{r}</Link></React.Fragment>)}</span>}
      {home.view && <span className="bks-also-line">Also in <Link to={`${dept(home.kind).path}?audience=${encodeURIComponent(home.audience)}`}>{home.view}</Link></span>}
      <small>{WHY[home.source] || ''}{home.source === 'classifier' && home.confidence ? ` (${home.confidence})` : ''}</small>
    </> : <small>Not classified yet</small>}
    {again && again !== 'asking' && <small role="status">{again}</small>}
    {admin && <span className="bks-placement-actions">
      <Link className="bks-linkbtn" to={`/books/book/${encodeURIComponent(bookId)}/metadata?edit=1`}
        title="A book's shelves come from its genres and tags">Edit genres and tags</Link>
      {!hand && <button type="button" className="bks-linkbtn" disabled={again === 'asking'} onClick={classifyAgain}
        title="Ask the classifier again (a few seconds; about 1¢). A book in a series is asked with its series.">{again === 'asking' ? 'Classifying…' : 'Classify again'}</button>}
    </span>}
    {error && <small className="bks-placement-error" role="alert">{error}</small>}
  </span>;
}
