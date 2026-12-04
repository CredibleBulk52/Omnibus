import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { getJson } from '../booksApi';
import { BkTitle, BkBack, BkLoading, BkError, BkEmpty } from '../ui';
import { BookTile, BookCard, useCoverCheck, useRequested } from './discoverParts';
import './discover.css';

// ─── Discover › See all (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// One Discover shelf in full: every prize book of that kind (winners, shortlists or both; by prize and decade), every
// book adapted to screen in the last six years (film or TV; by year), every New York Times number one since 1950 (by
// decade and year), Hardcover's most read books, or the Gutenberg classics. Newest
// first or shuffled; 60 at a time with Load more. The filters live in the address, so a filtered list can be shared.
// Covers are looked up for the books shown, and the page checks back while they come in.
const PAGE = 60;
const RESULTS = [['won', 'Winners'], ['shortlisted', 'Shortlisted'], ['all', 'Both']];
const KINDS = [['', 'Film and TV'], ['film', 'Films'], ['tv', 'TV series']];
const NOTES = { prize: 'Every prize book of this kind the library does not have.', screen: 'Books adapted for film or TV in the last six years.',
  best: 'Every New York Times number one since 1950, newest first.', popular: 'The books the most Hardcover readers have read.',
  classic: 'Well-known books with a free ebook at Project Gutenberg.' };

export default function DiscoverShelfPage({ canDownload = false }) {
  const { shelf } = useParams();
  const [params, setParams] = useSearchParams();
  const filters = Object.fromEntries(['result', 'award', 'decade', 'kind', 'year', 'order', 'seed'].map(k => [k, params.get(k) || '']));
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const [data, setData] = useState(null), [error, setError] = useState(''), [open, setOpen] = useState(null), [more, setMore] = useState(false);
  const [requested, addRequested] = useRequested(data?.requested);
  const url = (offset, limit) => `/api/bookshelf/discover/shelf/${encodeURIComponent(shelf)}?${query}${query ? '&' : ''}offset=${offset}&limit=${limit}`;
  const load = useCallback(async () => {
    setError('');
    try { setData(await getJson(url(0, PAGE))); } catch (e) { setError(e.message); }
  }, [shelf, query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setData(null); load(); }, [load]);
  // Checking back for covers: the books already shown (up to 120), in place.
  const reload = useCallback(async () => {
    const n = Math.min(120, data?.items?.length || PAGE);
    try { const d = await getJson(url(0, n)); setData(cur => ({ ...d, items: [...d.items, ...(cur?.items || []).slice(n)] })); } catch { /* next time */ }
  }, [data?.items?.length, shelf, query]); // eslint-disable-line react-hooks/exhaustive-deps
  useCoverCheck(data, reload, query);
  async function loadMore() {
    setMore(true);
    try { const d = await getJson(url(data.items.length, PAGE)); setData(cur => ({ ...d, items: [...cur.items, ...d.items] })); } catch (e) { setError(e.message); }
    setMore(false);
  }
  const set = (k, v) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); if (k === 'result') p.delete('award'); setParams(p, { replace: true }); };
  const back = <BkBack to="/books/discover" label="Discover" />;

  if (error && !data) return <div className="bks-wrap bks-dc"><BkTitle title="Discover" back={back} icon="compass" /><BkError onRetry={load}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap bks-dc"><BkTitle title="Discover" back={back} icon="compass" /><BkLoading label="Finding books…" /></div>;
  const f = data.facets || {};
  const option = (list, label) => (list || []).map(x => <option key={x.value} value={x.value}>{label ? label(x) : x.value} ({x.n})</option>);
  return (
    <div className={`bks-wrap bks-dc bks-dc-all bks-dc-${data.kind}`}>
      <BkTitle title={data.label} eyebrow={data.library?.name || 'Discover'} back={back} icon="compass" note={NOTES[data.kind]} />
      <div className="bks-dc-filters" role="group" aria-label="Filters">
        {data.kind === 'prize' && <>
          <span className="bks-dc-seg" role="group" aria-label="Result">
            {RESULTS.map(([v, label]) => <button key={v} type="button" aria-pressed={(filters.result || 'won') === v} onClick={() => set('result', v === 'won' ? '' : v)}>{label}</button>)}
          </span>
          <select aria-label="Prize" value={filters.award} onChange={e => set('award', e.target.value)}>
            <option value="">Every prize</option>{option(f.awards, x => x.label)}
          </select>
          <select aria-label="Decade" value={filters.decade} onChange={e => set('decade', e.target.value)}>
            <option value="">Any decade</option>{option(f.decades, x => `${x.value}s`)}
          </select>
        </>}
        {data.kind === 'screen' && <span className="bks-dc-seg" role="group" aria-label="Film or TV">
          {KINDS.map(([v, label]) => <button key={v || 'all'} type="button" aria-pressed={filters.kind === v} onClick={() => set('kind', v)}>{label}</button>)}
        </span>}
        {data.kind === 'best' && <select aria-label="Decade" value={filters.decade} onChange={e => { const p = new URLSearchParams(params); if (e.target.value) p.set('decade', e.target.value); else p.delete('decade'); p.delete('year'); setParams(p, { replace: true }); }}>
          <option value="">Any decade</option>{option(f.decades, x => `${x.value}s`)}
        </select>}
        {(data.kind === 'screen' || data.kind === 'best') && <select aria-label="Year" value={filters.year} onChange={e => set('year', e.target.value)}>
          <option value="">Any year</option>{option(f.years)}
        </select>}
        <span className="bks-dc-seg" role="group" aria-label="Order">
          <button type="button" aria-pressed={filters.order !== 'shuffle'} onClick={() => { const p = new URLSearchParams(params); p.delete('order'); p.delete('seed'); setParams(p, { replace: true }); }}>Newest</button>
          <button type="button" aria-pressed={filters.order === 'shuffle'} onClick={() => { const p = new URLSearchParams(params); p.set('order', 'shuffle'); p.set('seed', String(Math.floor(Math.random() * 2 ** 31) + 1)); setParams(p, { replace: true }); }}>
            ⤮ {filters.order === 'shuffle' ? 'Shuffle again' : 'Shuffle'}</button>
        </span>
        <span className="bks-dc-count" role="status">{data.total} book{data.total === 1 ? '' : 's'}{data.pending > 0 ? ' · fetching covers…' : ''}</span>
      </div>
      {!data.items.length ? <BkEmpty title="No books here">Try other filters.</BkEmpty> : (
        <ol className="bks-dc-grid">
          {data.items.map(item => <li key={item.key}><BookTile item={item} onOpen={setOpen} /></li>)}
        </ol>
      )}
      {data.items.length < data.total && <p className="bks-dc-more"><button type="button" className="bks-btn" disabled={more} onClick={loadMore}>{more ? 'Loading…' : `Load more (${data.total - data.items.length} left)`}</button></p>}
      {error && <p className="bks-dc-error" role="alert">{error}</p>}
      {open && <BookCard item={open} canDownload={canDownload} onClose={() => setOpen(null)}
        requested={requested.has(String(open.title).toLowerCase())} onRequested={addRequested} />}
    </div>
  );
}
