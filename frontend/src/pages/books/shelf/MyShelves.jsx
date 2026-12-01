import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { BkTitle, BkLoading, BkError } from '../ui';
import { getJson, coverUrl } from '../booksApi';
import { clothFor } from '../BookCard';
import { isAdmin } from '../../../App';
import { booksLayer } from './BookMenu';
import { SHELVES_CHANGED } from './AddToShelf';
import RuleBuilder, { blankRules, hasValue, rulesForServer } from './RuleBuilder';

// ─── My Shelves (2026-12-01; claude/BOOKS_SHELVES_PLAN.md) ───
// My Nightstand first, then the reader's own shelves, the shelves they follow, and the library's shelves.
// + Create a shelf; Find shared shelves (others' shared shelves: open, follow).
const post = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
export const countLine = s => `${s.books} book${s.books === 1 ? '' : 's'}${s.finished ? ` · ${s.finished} finished` : ''}`;

export function ShelfCard({ shelf, big = false }) {
  const covers = shelf.covers || [];
  return (
    <Link to={`/books/shelves/${encodeURIComponent(shelf.id)}`} className={`bks-shelf-card${big ? ' is-big' : ''}${shelf.kind === 'nightstand' ? ' is-nightstand' : ''}`}>
      <span className="bks-shelf-card-art" aria-hidden="true">
        {covers.length ? covers.slice(0, 3).map((id, i) => <img key={id} src={coverUrl(id)} alt="" loading="lazy" style={{ '--i': i }} />)
          : shelf.books ? Array.from({ length: Math.min(3, shelf.books) }, (_, i) => <span key={i} className="bks-shelf-card-cloth" style={{ '--i': i, '--cloth-a': clothFor(`${shelf.name}${i}`)[0], '--cloth-b': clothFor(`${shelf.name}${i}`)[1] }} />)
          : <span className="bks-shelf-card-empty">{shelf.kind === 'nightstand' ? 'Nothing on it yet' : 'Empty shelf'}</span>}
      </span>
      <span className="bks-shelf-card-text">
        <strong>{shelf.name}</strong>
        <small>{countLine(shelf)}{shelf.groups ? ` · ${shelf.groups} series or line${shelf.groups === 1 ? '' : 's'}` : ''}{shelf.ruled ? ' · fills itself' : ''}</small>
        <small className="bks-shelf-card-who">{shelf.visibility === 'library' ? (shelf.onHome ? 'Library shelf · on Books Home' : 'Library shelf') : shelf.mine ? (shelf.visibility === 'shared' ? `Shared${shelf.followers ? ` · ${shelf.followers} following` : ''}` : 'Private') : `${shelf.owner?.name || 'A reader'}'s shelf`}</small>
      </span>
    </Link>
  );
}

// A new shelf: books the reader picks, or books that match rules (stage 3, like the comics' Smart Box).
function NewShelf({ library = false, onClose, onMade }) {
  const [name, setName] = useState(''), [description, setDescription] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [ruled, setRuled] = useState(false), [rules, setRules] = useState(blankRules), [sort, setSort] = useState('author');
  async function make(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try { const { shelf } = await post('/api/bookshelf/shelves', { name, description, library, ...(ruled ? { rules: rulesForServer(rules), sort } : {}) }); onMade(shelf); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  return createPortal(
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className={`bks-dialog${ruled ? ' bks-dialog-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="bks-new-shelf" onSubmit={make}>
        <header className="bks-dialog-head"><div><p className="bks-eyebrow">{library ? 'For everyone' : 'Yours'}</p><h2 id="bks-new-shelf">{library ? 'New library shelf' : 'New shelf'}</h2></div>
          <button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        {error && <p className="bks-dialog-error" role="alert">{error}</p>}
        <label className="bks-field"><span>Name</span><input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={120} required /></label>
        <label className="bks-field"><span>Description (optional)</span><textarea value={description} onChange={e => setDescription(e.target.value)} rows={2} maxLength={1000} /></label>
        <fieldset className="bks-add-what bks-shelf-kind">
          <legend>What goes on it</legend>
          <label className={!ruled ? 'is-on' : ''}><input type="radio" name="bks-shelf-kind" checked={!ruled} onChange={() => setRuled(false)} />
            <span><b>Books I pick</b><small>Add books, series and lines from their ⋮ menu or their page; arrange them by hand.</small></span></label>
          <label className={ruled ? 'is-on' : ''}><input type="radio" name="bks-shelf-kind" checked={ruled} onChange={() => setRuled(true)} />
            <span><b>Books that match rules</b><small>It fills itself: books that join the library and match the rules join the shelf.</small></span></label>
        </fieldset>
        {ruled && <RuleBuilder rules={rules} onChange={setRules} sort={sort} onSort={setSort} />}
        <p className="bks-muted">{library ? 'Every reader sees a library shelf; only admins change it.' : ruled ? 'Private until you share it. Rules about your reading show each reader their own books.' : 'Private until you share it. Add books from their ⋮ menu or their page.'}</p>
        <div className="bks-dialog-actions"><button type="button" className="bks-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="bks-btn bks-btn-primary" disabled={!name.trim() || busy || (ruled && !hasValue(rules))}>{busy ? 'Making…' : 'Make the shelf'}</button></div>
      </form>
    </div>, booksLayer());
}

function FindShared({ onClose, onChanged }) {
  const [list, setList] = useState(null), [q, setQ] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState('');
  useEffect(() => { getJson('/api/bookshelf/shelves/shared').then(d => setList(d.shelves), e => setError(e.message)); }, []);
  const shown = useMemo(() => (list || []).filter(s => !q.trim() || `${s.name} ${s.owner?.name || ''}`.toLowerCase().includes(q.trim().toLowerCase())), [list, q]);
  async function follow(s) {
    setBusy(s.id);
    try { await getJson(`/api/bookshelf/shelves/${encodeURIComponent(s.id)}/follow`, { method: s.following ? 'DELETE' : 'POST' }); setList(l => l.map(x => (x.id === s.id ? { ...x, following: !s.following } : x))); onChanged(); }
    catch (e) { setError(e.message); }
    setBusy('');
  }
  return createPortal(
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bks-dialog bks-dialog-wide" role="dialog" aria-modal="true" aria-labelledby="bks-find-shared">
        <header className="bks-dialog-head"><div><p className="bks-eyebrow">Other readers</p><h2 id="bks-find-shared">Find shared shelves</h2></div>
          <button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        <input className="bks-find" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search by shelf or reader" aria-label="Search shared shelves" autoFocus />
        {error && <p className="bks-dialog-error" role="alert">{error}</p>}
        {!list && !error && <p className="bks-muted">Loading…</p>}
        {list && !list.length && <p className="bks-muted">No one has shared a shelf yet. Share one of yours from its page.</p>}
        <ul className="bks-add-list">
          {shown.map(s => <li key={s.id}>
            <span className="bks-add-name"><Link to={`/books/shelves/${encodeURIComponent(s.id)}`} onClick={onClose}>{s.name}</Link>
              <small> · {s.owner?.name || 'A reader'} · {s.books} book{s.books === 1 ? '' : 's'}</small></span>
            <button type="button" className={`bks-btn${s.following ? ' is-on' : ''}`} disabled={!!busy} aria-pressed={s.following} onClick={() => follow(s)}>{s.following ? '★ Following' : '☆ Follow'}</button>
          </li>)}
        </ul>
      </div>
    </div>, booksLayer());
}

export default function MyShelvesPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [making, setMaking] = useState(null);    // 'mine' | 'library'
  const [finding, setFinding] = useState(false);
  const [requests, setRequests] = useState([]);   // books this reader asked for (2026-12-01)
  const load = useCallback(() => {
    getJson('/api/bookshelf/requests/mine').then(d => setRequests(d.requests || []), () => {});
    return getJson('/api/bookshelf/shelves').then(d => { setData(d); setError(null); }, e => setError(e.message));
  }, []);
  useEffect(() => { document.title = 'My Shelves · Books · Omnibus'; load(); }, [load]);
  useEffect(() => { window.addEventListener(SHELVES_CHANGED, load); return () => window.removeEventListener(SHELVES_CHANGED, load); }, [load]);
  const admin = isAdmin();
  return (
    <div className="bks-wrap bks-my-shelves">
      <BkTitle icon="shelves" eyebrow="Yours" title="My Shelves" note="Your Nightstand, the shelves you make, and the ones you follow.">
        <div className="bks-title-actions">
          <button type="button" className="bks-btn bks-btn-primary" onClick={() => setMaking('mine')}>＋ Create a shelf</button>
          <button type="button" className="bks-btn" onClick={() => setFinding(true)}>Find shared shelves{data?.sharedCount ? ` (${data.sharedCount})` : ''}</button>
        </div>
      </BkTitle>
      {error && <BkError onRetry={load}>{error}</BkError>}
      {!data && !error && <BkLoading />}
      {data && <>
        <section className="bks-shelf-section" aria-labelledby="bks-ns-head">
          <h2 className="bks-h2" id="bks-ns-head">My Nightstand</h2>
          <p className="bks-note">What you mean to read next: books, and whole series that keep their new books coming.</p>
          <ShelfCard shelf={data.nightstand} big />
        </section>
        <section className="bks-shelf-section" aria-labelledby="bks-mine-head">
          <h2 className="bks-h2" id="bks-mine-head">My shelves</h2>
          {data.mine.length ? <div className="bks-shelf-grid">{data.mine.map(s => <ShelfCard key={s.id} shelf={s} />)}</div>
            : <p className="bks-note">No shelves yet. Make one, then add books from a cover's ⋮ or a book's Manage menu.</p>}
        </section>
        {data.following.length > 0 && <section className="bks-shelf-section" aria-labelledby="bks-follow-head">
          <h2 className="bks-h2" id="bks-follow-head">Following</h2>
          <div className="bks-shelf-grid">{data.following.map(s => <ShelfCard key={s.id} shelf={s} />)}</div>
        </section>}
        {requests.length > 0 && <section className="bks-shelf-section" aria-labelledby="bks-req-head">
          <h2 className="bks-h2" id="bks-req-head">Books you asked for</h2>
          <ul className="bks-request-list">{requests.slice(0, 20).map(r => <li key={r.id}><strong>{r.title}</strong>
            <span>{r.series ? `${r.series}${r.position ? ` #${r.position}` : ''} · ` : ''}{r.status === 'open' ? 'Waiting for the admin' : r.status === 'done' ? 'Done' : 'Not added'}{r.adminNote ? ` · “${r.adminNote}”` : ''}</span></li>)}</ul>
        </section>}
        {(data.library.length > 0 || admin) && <section className="bks-shelf-section" aria-labelledby="bks-lib-head">
          <div className="bks-row-head"><h2 className="bks-h2" id="bks-lib-head">Library shelves</h2>
            {admin && <button type="button" className="bks-btn" onClick={() => setMaking('library')}>＋ New library shelf</button>}</div>
          {data.library.length ? <div className="bks-shelf-grid">{data.library.map(s => <ShelfCard key={s.id} shelf={s} />)}</div>
            : <p className="bks-note">No library shelves yet. Shelves made here are seen by every reader.</p>}
        </section>}
      </>}
      {making && <NewShelf library={making === 'library'} onClose={() => setMaking(null)} onMade={s => { setMaking(null); navigate(`/books/shelves/${encodeURIComponent(s.id)}`); }} />}
      {finding && <FindShared onClose={() => setFinding(false)} onChanged={load} />}
    </div>
  );
}
