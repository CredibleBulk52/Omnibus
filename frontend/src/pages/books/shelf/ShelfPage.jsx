import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BkTitle, BkBack, BkLoading, BkError } from '../ui';
import { Bookcase, SignShelf } from '../shelves';
import { getJson } from '../booksApi';
import { useConfirm } from '../../../components/Confirm';
import { ShelfContext } from './shelfContext';
import { booksLayer } from './BookMenu';
import { SHELVES_CHANGED } from './AddToShelf';
import { countLine } from './MyShelves';
import RuleBuilder, { withKeys, hasValue, rulesForServer, SORT_LABELS } from './RuleBuilder';
import { BookTile, BookCard, useRequested } from '../discover/discoverParts';
import '../discover/discover.css';

// ─── A shelf (2026-12-01; claude/BOOKS_SHELVES_PLAN.md) ───
// Books added on their own stand on the first bookcase, in the order the owner arranges; each series or publisher's
// line added as a group has its own shelf below, in reading order (books joining the library join it). A book that
// is also in one of those groups is shown there only. ✓ marks what this reader has finished. The owner renames,
// shares, arranges and deletes; others follow (a live link) or copy.
const post = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

// Edit: name and description; a rule shelf's rules and order; a library shelf on Books Home (admins).
function EditShelf({ shelf, data, onClose, onSaved }) {
  const [name, setName] = useState(shelf.name), [description, setDescription] = useState(shelf.description || ''), [error, setError] = useState('');
  const [rules, setRules] = useState(() => (shelf.ruled ? withKeys(data.rules) : null)), [sort, setSort] = useState(data.sort || 'author');
  const [onHome, setOnHome] = useState(!!shelf.onHome);
  async function save(e) {
    e.preventDefault();
    try {
      await post(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}`, { name, description, ...(shelf.ruled ? { rules: rulesForServer(rules), sort } : {}),
        ...(shelf.visibility === 'library' ? { onHome } : {}) }, 'PUT');
      onSaved();
    } catch (err) { setError(err.message); }
  }
  return createPortal(
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={`bks-dialog${shelf.ruled ? ' bks-dialog-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="bks-edit-shelf" onSubmit={save}>
        <header className="bks-dialog-head"><h2 id="bks-edit-shelf">Edit shelf</h2><button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        {error && <p className="bks-dialog-error" role="alert">{error}</p>}
        <label className="bks-field"><span>Name</span><input value={name} onChange={e => setName(e.target.value)} maxLength={120} disabled={shelf.kind === 'nightstand'} required /></label>
        <label className="bks-field"><span>Description</span><textarea value={description} onChange={e => setDescription(e.target.value)} rows={shelf.ruled ? 2 : 3} maxLength={1000} /></label>
        {shelf.ruled && <RuleBuilder rules={rules} onChange={setRules} sort={sort} onSort={setSort} />}
        {shelf.visibility === 'library' && <label className="bks-check"><input type="checkbox" checked={onHome} onChange={e => setOnHome(e.target.checked)} />
          <span>Show on Books Home <small>as a row every reader sees</small></span></label>}
        <div className="bks-dialog-actions"><button type="button" className="bks-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="bks-btn bks-btn-primary" disabled={!!rules && !hasValue(rules)}>Save</button></div>
      </form>
    </div>, booksLayer());
}

// A series' books with its missing ones in their places (numbers in order; unnumbered ones last).
const num = p => { const n = parseFloat(p); return Number.isFinite(n) ? n : 1e9; };
const withMissing = g => [...g.books, ...(g.missing || []).map(m => ({ ...m, series: g.name }))].sort((a, b) => num(a.position) - num(b.position));

// The downloader and a series on the shelf (2026-12-01): following its new books, or a Follow button for readers who
// may download. When Hardcover has more than one series of that name, the reader picks.
function FollowNote({ group, canDownload, onChanged }) {
  const [busy, setBusy] = useState(false), [choices, setChoices] = useState(null), [note, setNote] = useState('');
  async function follow(external) {
    setBusy(true); setNote('');
    try {
      const r = await post(`/api/bookshelf/series/${encodeURIComponent(group.id)}/follow`, external ? { external } : {});
      if (r.status === 'choose') setChoices(r.choices);
      else if (r.status === 'followed' || r.status === 'following') { setChoices(null); onChanged(); }
      else setNote(r.status === 'none' ? 'Hardcover has no series of that name to follow.' : r.message || 'The downloader could not follow it.');
    } catch (e) { setNote(e.message); }
    setBusy(false);
  }
  if (group.follow) return <span className="bks-follow-note" title="The downloader adds its new books to Wanted as they come out">{group.follow.error ? 'Downloader: could not check' : 'Downloader: following new books'}</span>;
  if (!canDownload) return null;
  return <span className="bks-follow-note">
    <button type="button" className="bks-linkbtn" disabled={busy} onClick={() => follow(null)}>{busy ? 'Looking…' : 'Follow for new books'}</button>
    {note && <small role="status"> {note}</small>}
    {choices && <span className="bks-follow-choices" role="group" aria-label="Which series?">
      <small>Which series on Hardcover?</small>
      {choices.map(c => <button key={c.external} type="button" className="bks-btn" disabled={busy} onClick={() => follow(c.external)}>
        {c.name}{c.author ? ` · ${c.author}` : ''} · {c.books} book{c.books === 1 ? '' : 's'}{c.owned ? ` · ${c.owned} here` : ''}</button>)}
      <button type="button" className="bks-linkbtn" onClick={() => setChoices(null)}>Cancel</button>
    </span>}
  </span>;
}

// Arrange: the shelf's own books, moved up or down (keyboard and touch friendly), then saved in that order.
function Arrange({ shelf, books, groups, onClose, onSaved }) {
  const [list, setList] = useState(books);
  const [busy, setBusy] = useState(false);
  const moveBy = (i, d) => setList(l => { const j = i + d; if (j < 0 || j >= l.length) return l; const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; return n; });
  async function save() {
    setBusy(true);
    await post(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}/order`, { items: [...list.map(b => ({ type: 'book', id: b.id })), ...groups.map(g => ({ type: g.type, id: g.id }))] }, 'PUT').catch(() => {});
    onSaved();
  }
  return <section className="bks-arrange" aria-label="Arrange this shelf">
    <ol>{list.map((b, i) => <li key={b.id}><span className="bks-arrange-n">{i + 1}</span><span className="bks-arrange-t">{b.title}<small>{(b.authors || []).map(a => a.name).join(', ')}</small></span>
      <button type="button" className="bks-iconbtn" aria-label={`Move ${b.title} up`} disabled={i === 0} onClick={() => moveBy(i, -1)}>↑</button>
      <button type="button" className="bks-iconbtn" aria-label={`Move ${b.title} down`} disabled={i === list.length - 1} onClick={() => moveBy(i, 1)}>↓</button></li>)}</ol>
    <div className="bks-dialog-actions"><button type="button" className="bks-btn" onClick={onClose}>Cancel</button><button type="button" className="bks-btn bks-btn-primary" disabled={busy} onClick={save}>Save this order</button></div>
  </section>;
}

export default function ShelfPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [arranging, setArranging] = useState(false);
  const [note, setNote] = useState('');
  const [showMissing, setShowMissing] = useState(true);
  const [openGap, setOpenGap] = useState(null);
  const [requested, addRequested] = useRequested(null);
  const load = useCallback(() => getJson(`/api/bookshelf/shelves/${encodeURIComponent(id)}`).then(d => { setData(d); setError(null); }, e => setError(e.message)), [id]);
  useEffect(() => { setData(null); load(); }, [load]);
  useEffect(() => { window.addEventListener(SHELVES_CHANGED, load); return () => window.removeEventListener(SHELVES_CHANGED, load); }, [load]);
  useEffect(() => { if (data) document.title = `${data.shelf.name} · Books · Omnibus`; }, [data]);
  const shelf = data?.shelf;
  const remove = useCallback(async (type, itemId) => {
    await getJson(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}/items/${type}/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
    await load();
  }, [shelf?.id, load]);   // eslint-disable-line react-hooks/exhaustive-deps
  const context = useMemo(() => (shelf ? { shelfId: shelf.id, canEdit: shelf.canEdit, canDownload: !!data.canDownload, singles: new Set((data.books || []).map(b => b.id)), remove: b => remove('book', b.id) } : null), [shelf, data, remove]);
  const back = <BkBack to="/books/shelves" label="My Shelves" />;
  if (error) return <div className="bks-wrap">{back}<BkError onRetry={load}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap">{back}<BkLoading /></div>;

  async function act(fn, message) { setNote(''); try { await fn(); if (message) setNote(message); await load(); } catch (e) { setNote(e.message); } }
  const share = () => act(() => post(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}`, { visibility: shelf.visibility === 'shared' ? 'private' : 'shared' }, 'PUT'),
    shelf.visibility === 'shared' ? 'Private again: no one else sees it, and follows have ended.' : 'Shared: other readers can find it under Find shared shelves.');
  const follow = () => act(() => getJson(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}/follow`, { method: shelf.following ? 'DELETE' : 'POST' }));
  async function copy() {
    try { const { shelf: made } = await post(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}/copy`); navigate(`/books/shelves/${encodeURIComponent(made.id)}`); } catch (e) { setNote(e.message); }
  }
  async function del() {
    if (!await confirm({ title: 'Delete this shelf?', message: `“${shelf.name}” goes for everyone${shelf.followers ? ` (${shelf.followers} following it)` : ''}. The books stay in the library.`, confirmLabel: 'Delete shelf', danger: true })) return;
    try { await getJson(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}`, { method: 'DELETE' }); navigate('/books/shelves'); } catch (e) { setNote(e.message); }
  }
  const eyebrow = shelf.kind === 'nightstand' ? (shelf.mine ? 'Yours' : `${shelf.owner?.name || 'A reader'}'s Nightstand`)
    : shelf.visibility === 'library' ? 'Library shelf' : shelf.mine ? (shelf.visibility === 'shared' ? 'Yours · shared' : 'Yours · private') : `${shelf.owner?.name || 'A reader'}'s shelf`;
  const empty = !data.books.length && !data.groups.length && !data.wanted?.length;
  // A rule shelf (2026-12-02): books added by hand join its rules' books; a book taken off stays off until put back.
  const byHand = (data.books || []).filter(b => b.byHand).length;
  const restore = bookId => act(() => getJson(`/api/bookshelf/shelves/${encodeURIComponent(shelf.id)}/hidden/${encodeURIComponent(bookId)}`, { method: 'DELETE' }));
  return (
    <ShelfContext.Provider value={context}>
      <div className="bks-wrap bks-shelf-page">
        <BkTitle icon="shelves" eyebrow={eyebrow} back={back} title={shelf.name}
          note={<>{shelf.description && <>{shelf.description}<br /></>}{countLine(shelf)}{shelf.wanted ? ` · ${shelf.wanted} not in the library yet` : ''}{shelf.ruled && <> · fills itself from its rules{byHand ? `, ${byHand} added by hand` : ''} · {(SORT_LABELS[data.sort] || SORT_LABELS.author).toLowerCase()}</>}</>}>
          <div className="bks-title-actions">
            {shelf.canEdit && <button type="button" className="bks-btn" onClick={() => setEditing(true)}>{shelf.ruled ? 'Edit rules' : 'Edit'}</button>}
            {shelf.canEdit && !shelf.ruled && data.books.length > 1 &&<button type="button" className="bks-btn" onClick={() => setArranging(a => !a)} aria-pressed={arranging}>Arrange</button>}
            {shelf.mine && shelf.visibility !== 'library' && <button type="button" className={`bks-btn${shelf.visibility === 'shared' ? ' is-on' : ''}`} aria-pressed={shelf.visibility === 'shared'} onClick={share}>
              {shelf.visibility === 'shared' ? 'Shared ✓' : 'Share'}</button>}
            {!shelf.mine && shelf.visibility === 'shared' && <button type="button" className={`bks-btn${shelf.following ? ' is-on' : ''}`} aria-pressed={shelf.following} onClick={follow}>{shelf.following ? '★ Following' : '☆ Follow'}</button>}
            {(!shelf.mine || shelf.kind !== 'nightstand') && <button type="button" className="bks-btn" onClick={copy}>{shelf.mine ? 'Duplicate' : 'Copy to my shelves'}</button>}
            {shelf.canEdit && shelf.kind !== 'nightstand' && <button type="button" className="bks-btn bks-btn-danger" onClick={del}>Delete</button>}
          </div>
        </BkTitle>
        {note && <p className="bks-dev-note" role="status">{note}</p>}
        {empty && shelf.ruled && <div className="bks-dev-empty">
          <p>No books match these rules{data.lib ? ' in this library' : ''} right now.</p>
          <p className="bks-muted">Books that join the library and match will appear here by themselves.{shelf.canEdit ? ' Or change the rules with Edit rules, or add a book by hand with Add to a shelf.' : ''}</p>
        </div>}
        {empty && !shelf.ruled && <div className="bks-dev-empty">
          <p>{shelf.canEdit ? 'Nothing on this shelf yet.' : 'This shelf is empty.'}</p>
          {shelf.canEdit && <p className="bks-muted">Use a cover's ⋮ menu, or Manage book on a book's page, and choose <strong>Add to a shelf</strong>. For a book in a series, you can add the whole series; its books stay in order and new ones join it.</p>}
          {shelf.canEdit && <Link className="bks-btn" to="/books/library">Browse the library</Link>}
        </div>}
        {arranging && <Arrange shelf={shelf} books={data.books} groups={data.groups} onClose={() => setArranging(false)} onSaved={() => { setArranging(false); load(); }} />}
        {!arranging && data.books.length > 0 && <section className="bks-shelf-section" aria-label={data.groups.length ? 'Books on their own' : shelf.name}>
          {data.groups.length > 0 && <h2 className="bks-h2">On their own</h2>}
          <Bookcase books={data.books} label={`${shelf.name}: books on their own`} />
        </section>}
        {/* Gaps (2026-12-05, the bookseller's shelves): books the library lacks, kept until they arrive; each opens Discover's card. */}
        {!arranging && data.wanted?.length > 0 && <section className="bks-shelf-section bks-shelf-wanted" aria-label="Not in the library yet">
          <h2 className="bks-h2">Not in the library yet</h2>
          <p className="bks-note">When one of these joins the library, it takes its place on the shelf by itself.</p>
          <ol className="bks-dc-grid">{data.wanted.map(w => <li key={w.key}><BookTile item={w} onOpen={setOpenGap} />
            {shelf.canEdit && <button type="button" className="bks-linkbtn" onClick={() => remove('wanted', w.key)} aria-label={`Remove ${w.title} from this shelf`}>Remove</button>}</li>)}</ol>
        </section>}
        {openGap && <BookCard item={openGap} canDownload={!!data.canDownload} onClose={() => setOpenGap(null)}
          requested={requested.has(String(openGap.title).toLowerCase())} onRequested={addRequested} />}
        {data.groups.some(g => g.missing?.length) && <label className="bks-missing-toggle"><input type="checkbox" checked={showMissing} onChange={e => setShowMissing(e.target.checked)} />
          Show books the library does not have ({data.groups.reduce((n, g) => n + (g.missing?.length || 0), 0)})</label>}
        {data.groups.length > 0 && <div className="bks-series-shelves bks-shelf-groups">
          {data.groups.map(g => (
            <SignShelf key={`${g.type}:${g.id}`} small className="bks-series-shelf" name={g.name} to={g.type === 'series' ? `/books/series/${encodeURIComponent(g.id)}` : null}
              aside={<>
                <span className="bks-volume-count">{g.type === 'line' ? 'Line · ' : ''}{g.total} book{g.total === 1 ? '' : 's'}{g.finished ? ` · ${g.finished} finished` : ''}</span>
                {shelf.canEdit && <button type="button" className="bks-linkbtn" onClick={() => remove(g.type, g.id)} aria-label={`Remove ${g.name} from this shelf`}>Remove</button>}
                {g.type === 'series' && <FollowNote group={g} canDownload={!!data.canDownload} onChanged={load} />}
              </>}
              books={showMissing ? withMissing(g) : g.books} tags label={`${g.name}, in reading order`} />
          ))}
        </div>}
        {shelf.canEdit && data.hidden?.length > 0 && <section className="bks-shelf-gone" aria-label="Taken off this shelf">
          <h2 className="bks-h2">Taken off this shelf</h2>
          <p className="bks-note">The rules match these books, but you took them off. They stay off until you put them back.</p>
          <ul>{data.hidden.map(b => <li key={b.id}><Link to={`/books/book/${encodeURIComponent(b.id)}`}>{b.title}</Link>
            <button type="button" className="bks-linkbtn" onClick={() => restore(b.id)}>Put back</button></li>)}</ul>
        </section>}
        {data.gone.length > 0 && <section className="bks-shelf-gone" aria-label="Not in the library any more">
          <h2 className="bks-h2">Not found in the library</h2>
          <p className="bks-note">These were on the shelf but are no longer in the library (deleted, or renamed outside Omnibus).</p>
          <ul>{data.gone.map(g => <li key={`${g.type}:${g.id}`}><span>{g.label || g.id} <small>({g.type})</small></span>
            {shelf.canEdit && <button type="button" className="bks-linkbtn" onClick={() => remove(g.type, g.id)}>Remove</button>}</li>)}</ul>
        </section>}
        {editing && <EditShelf shelf={shelf} data={data} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(); }} />}
      </div>
    </ShelfContext.Provider>
  );
}
