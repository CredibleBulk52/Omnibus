import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import { clothFor } from '../BookCard';
import Nominate from '../club/Nominate';

// ─── Discover's pieces (2026-12-04; claude/BOOKS_DISCOVER.md): a book's jacket and tag, a shelf row, the book's card
// with Want it / Request it, and the check-back while covers are being looked up. Used by the Discover page and a
// shelf's See all page.
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const mainPart = s => String(s || '').split(/\s*[:(]\s*/)[0];
const KIND = { film: 'Film', tv: 'TV series' };
const kindName = k => KIND[k] || 'Screen';
const SOURCE = { hardcover: 'Hardcover', openlibrary: 'Open Library', google: 'Google Books' };
const STALE_POLLS = 3, MAX_POLLS = 60;

export function Jacket({ item }) {
  const [failed, setFailed] = useState(false);
  if (item.cover && !failed) return <img className="bks-cover bks-dc-img" src={item.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  const [a, b] = clothFor(item.title);
  return (
    <div className="bks-cover bks-cover-none bks-dc-img" style={{ '--cloth-a': a, '--cloth-b': b }} aria-hidden="true">
      <span className="bks-cn-title">{item.title}</span>
      {item.authors?.[0] && <span className="bks-cn-author">{item.authors[0]}</span>}
    </div>
  );
}

// "152,300" → "152k".
const short = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
// The short line under a cover: what a search matched, the newest prize (a shortlist said so), the newest adaptation,
// the weeks at number one, Hardcover's readers, or a free ebook.
export function tagOf(item) {
  if (item.matched?.length) return item.matched[0].replace(/^(Mood|Genre|Tag): /, '');
  if (item.awards?.length) {
    const a = [...item.awards].sort((x, y) => y.year - x.year)[0];
    return `${a.short} ${a.year}${a.result === 'shortlisted' ? ' · shortlist' : ''}${item.awards.length > 1 ? ` +${item.awards.length - 1}` : ''}`;
  }
  if (item.adaptations?.length) { const a = item.adaptations[0]; return `${kindName(a.kind)} ${a.year || ''}`.trim(); }
  if (item.weeks) return `#1 · ${item.weeks} week${item.weeks === 1 ? '' : 's'}`;
  if (item.free) return 'Free ebook';
  if (item.readers) return `${short(item.readers)} readers`;
  return '';
}

export function BookTile({ item, onOpen }) {
  const tag = tagOf(item);
  return (
    <button type="button" className="bks-dc-book" onClick={() => onOpen(item)} aria-label={`${item.title} by ${(item.authors || []).join(', ')}`}>
      <Jacket item={item} />
      {tag && <span className="bks-dc-tag">{tag}</span>}
      <span className="bks-dc-title">{item.title}</span>
      <span className="bks-dc-author">{(item.authors || []).join(', ')}</span>
    </button>
  );
}

// A whole series (2026-12-05, user: Want it looked for a book of the series' name): Follow the series (Downloads finds
// it, follows it and wants its books out already; when it is not clear which record, the reader picks one) or, for a
// reader who may not download, Request the series.
function GetSeries({ item, canDownload, requested, onRequested }) {
  const [state, setState] = useState(requested ? { status: 'requested' } : null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const name = item.series.name || item.title, author = (item.authors || [])[0] || '';
  async function act(fn) { setBusy(true); setError(''); try { setState(await fn()); } catch (e) { setError(e.message); } setBusy(false); }
  const follow = external => act(() => post('/api/bookshelf/discover/follow', { name, author, ...(external ? { external } : {}) }));
  const request = () => act(async () => { await post('/api/bookshelf/requests', { title: name, author, series: name, note: 'From Discover: the whole series' }); onRequested?.(item.title); return { status: 'requested' }; });
  const s = state?.status;
  if (s === 'requested') return <p className="bks-dc-done" role="status">Requested the series. An admin will see it.</p>;
  if (s === 'followed') return <p className="bks-dc-done" role="status">Following “{state.name}”.{state.wanted ? ` ${state.wanted} book${state.wanted === 1 ? '' : 's'} on Wanted;` : ''} new books will come on their own. <Link to="/books/downloads?tab=series">Downloads</Link></p>;
  if (s === 'following') return <p className="bks-dc-done" role="status">Downloads already follows “{state.name}”. <Link to="/books/downloads?tab=series">Downloads</Link></p>;
  if (s === 'none') return <p className="bks-dc-done" role="status">Downloads could not find this series. Try <Link to="/books/downloads?tab=series">Downloads › Series</Link>.</p>;
  if (s === 'choose') return <div className="bks-dc-choose">
    <p>Which series is it?</p>
    {state.choices.map(c => <button key={c.external} type="button" className="bks-btn" disabled={busy} onClick={() => follow(c.external)}>{c.name}{c.author ? ` · ${c.author}` : ''}{c.books ? ` · ${c.books} books` : ''}</button>)}
    {error && <p className="bks-dc-error" role="alert">{error}</p>}
  </div>;
  return (
    <div className="bks-dc-actions">
      {canDownload
        ? <button type="button" className="bks-btn bks-btn-primary" disabled={busy} onClick={() => follow()}>{busy ? 'Looking…' : 'Follow the series'}</button>
        : <button type="button" className="bks-btn bks-btn-primary" disabled={busy} onClick={request}>{busy ? 'Asking…' : 'Request the series'}</button>}
      {error && <p className="bks-dc-error" role="alert">{error}</p>}
    </div>
  );
}

// Want it (Downloads' search by title and author; the same title, not already in the library) or Request.
function GetIt(props) {
  return props.item.series ? <GetSeries {...props} /> : <GetBook {...props} />;
}
function GetBook({ item, canDownload, requested, onRequested }) {
  const [state, setState] = useState(requested ? 'requested' : 'idle');
  const [error, setError] = useState('');
  async function act(fn) { setState('busy'); setError(''); try { setState(await fn()); } catch (e) { setError(e.message); setState('idle'); } }
  if (state === 'wanted') return <p className="bks-dc-done" role="status">On Wanted. <Link to="/books/downloads?tab=wanted">Downloads</Link></p>;
  if (state === 'requested') return <p className="bks-dc-done" role="status">Requested. An admin will see it.</p>;
  if (state === 'owned') return <p className="bks-dc-done" role="status">Downloads says the library has this one already.</p>;
  if (state === 'none') return <p className="bks-dc-done" role="status">Downloads could not find this book. Try <Link to="/books/downloads">Downloads</Link> with other words.</p>;
  const author = (item.authors || [])[0] || '';
  const want = () => act(async () => {
    const r = await getJson(`/api/book-downloads/find?${new URLSearchParams({ title: mainPart(item.title), ...(author ? { author } : {}) })}`);
    const books = Array.isArray(r) ? r : r.books || [];
    const same = books.filter(b => norm(mainPart(b.title)) === norm(mainPart(item.title)));
    if (!same.length) return 'none';
    const pick = same.find(b => !b.owned);
    if (!pick) return 'owned';
    if (!pick.wanted) await post(`/api/book-downloads/${encodeURIComponent(pick.id)}/want`);
    return 'wanted';
  });
  const request = () => act(async () => { await post('/api/bookshelf/requests', { title: item.title, author, note: 'From Discover' }); onRequested?.(item.title); return 'requested'; });
  return (
    <div className="bks-dc-actions">
      {canDownload
        ? <button type="button" className="bks-btn bks-btn-primary" disabled={state === 'busy'} onClick={want}>{state === 'busy' ? 'Looking…' : 'Want it'}</button>
        : <button type="button" className="bks-btn bks-btn-primary" disabled={state === 'busy'} onClick={request}>{state === 'busy' ? 'Asking…' : 'Request it'}</button>}
      {error && <p className="bks-dc-error" role="alert">{error}</p>}
    </div>
  );
}

function NominateLink({ item }) {
  const [open, setOpen] = useState(false);
  return <>
    <p className="bks-dc-club"><button type="button" className="bks-linkbtn" onClick={() => setOpen(true)}>☆ Nominate for the book club</button></p>
    {open && <Nominate item={item} title={item.title} onClose={() => setOpen(false)} />}
  </>;
}

export function BookCard({ item, onClose, canDownload, requested, onRequested }) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="bks-dc-modal">
      <button type="button" className="bks-dc-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <article className="bks-dc-card" role="dialog" aria-modal="true" aria-labelledby="bks-dc-card-title">
        <button ref={closeRef} type="button" className="bks-dc-close" aria-label="Close" onClick={onClose}>×</button>
        <div className="bks-dc-card-cover"><Jacket item={item} /></div>
        <div className="bks-dc-card-copy">
          <h2 id="bks-dc-card-title">{item.title}</h2>
          <p className="bks-dc-card-by">{(item.authors || []).join(', ')}</p>
          <ul className="bks-dc-why">
            {(item.awards || []).map(a => <li key={`${a.award}-${a.year}`}><span className="bks-dc-seal" aria-hidden="true">★</span>{a.name}, {a.year}{a.result === 'shortlisted' ? ' (shortlisted)' : ''}</li>)}
            {(item.adaptations || []).map(a => <li key={`${a.title}-${a.year}`}><span className="bks-dc-seal" aria-hidden="true">▶</span>{kindName(a.kind)}: {a.title}{a.year ? ` (${a.year})` : ''}</li>)}
            {item.series ? <li><span className="bks-dc-seal" aria-hidden="true">≡</span>A series{item.series.name && item.series.name !== item.title ? `: ${item.series.name}` : ''}{item.series.book ? ` (shown here: ${item.series.book})` : ''}</li> : null}
            {item.free ? <li><span className="bks-dc-seal" aria-hidden="true">✓</span>Public domain: free from Project Gutenberg</li> : null}
            {item.readers >= 1000 ? <li><span className="bks-dc-seal" aria-hidden="true">♥</span>Read by {item.readers.toLocaleString()} Hardcover readers</li> : null}
            {item.weeks ? <li><span className="bks-dc-seal" aria-hidden="true">#1</span>New York Times {item.kind === 'nonfiction' ? 'nonfiction' : 'fiction'} number one for {item.weeks} week{item.weeks === 1 ? '' : 's'}{item.firstWeek ? `, from ${new Date(`${item.firstWeek}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}` : ''}</li> : null}
          </ul>
          {(item.moods?.length > 0 || item.genres?.length > 0) && <p className="bks-dc-feel" aria-label="Genres and moods">
            {(item.genres || []).slice(0, 4).map(g => <span key={`g-${g}`} className="bks-dc-chip">{g}</span>)}
            {(item.moods || []).slice(0, 4).map(m => <span key={`m-${m}`} className="bks-dc-chip is-mood">{m}</span>)}
          </p>}
          {item.blurb ? <p className="bks-dc-blurb">{item.blurb}</p> : <p className="bks-dc-blurb is-empty">No description yet.</p>}
          <GetIt item={item} canDownload={canDownload} requested={requested} onRequested={onRequested} />
          {/* The book club (2026-12-05): a book the library lacks can be nominated too. */}
          {!item.noClub && <NominateLink item={item} />}
          <p className="bks-dc-links">
            {item.free && <a className="bks-dc-hc" href={item.free.url} target="_blank" rel="noreferrer noopener">{item.free.search ? 'Find it at Project Gutenberg' : 'Free at Project Gutenberg'} ↗</a>}
            {item.link && <a className="bks-dc-hc" href={item.link} target="_blank" rel="noreferrer noopener">On {SOURCE[item.linkSource] || 'Hardcover'} ↗</a>}
          </p>
        </div>
      </article>
    </div>
  );
}

// Covers still being looked up: call reload every 20 s while the count of books waiting goes down; stop after 3 checks
// with no progress (Hardcover down, or only books no source can find) or 60 in all.
// key: a new list (another shuffle, other filters) starts the count again.
export function useCoverCheck(data, reload, key = '') {
  const polls = useRef({ n: 0, stale: 0, last: null, key });
  useEffect(() => {
    if (polls.current.key !== key) polls.current = { n: 0, stale: 0, last: null, key };
    const p = polls.current;
    if (data?.pending != null) { p.stale = p.last != null && data.pending >= p.last ? p.stale + 1 : 0; p.last = data.pending; }
    if (!data?.pending || p.n >= MAX_POLLS || p.stale >= STALE_POLLS) return undefined;
    const t = setTimeout(() => { p.n++; reload(); }, 20000);
    return () => clearTimeout(t);
  }, [data, reload, key]);
}

// The requests this reader has open (lowercased titles), and a way to add one.
export function useRequested(list) {
  const [requested, setRequested] = useState(() => new Set());
  useEffect(() => { if (list) setRequested(new Set(list)); }, [list]);
  return [requested, t => setRequested(r => new Set([...r, String(t).toLowerCase()]))];
}
