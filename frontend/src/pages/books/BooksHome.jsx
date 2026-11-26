import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookCover } from './BookCard';
import { Bookcase, SeriesShelf } from './shelves';
import { BkTitle, BkLoading, BkEmpty, BkError } from './ui';
import { getJson } from './booksApi';

// The library (2026-11-25): every book as a bookcase, authors with their covers fanned out, and one wood
// shelf per series in reading order. /books/library, /books/authors and /books/series; ?q= and ?sort= in the address.
const TABS = {
  books: ['Library', 'Every book on the shelves'],
  authors: ['Authors', 'Everyone on the shelves'],
  series: ['Series', 'Each series on its own shelf, in reading order'],
};

export default function BooksLibrary({ tab = 'books' }) {
  const [params, setParams] = useSearchParams();
  const sort = params.get('sort') || 'title';
  const [q, setQ] = useState(params.get('q') || '');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { setQ(params.get('q') || ''); }, [params]);
  useEffect(() => { document.title = `${TABS[tab][0]} · Books · Omnibus`; }, [tab]);

  const load = useCallback(async () => {
    setError(null);
    try { setData(await getJson(tab === 'books' ? `/api/bookshelf/books?sort=${encodeURIComponent(sort)}` : `/api/bookshelf/${tab}`)); }
    catch (e) { setError(e.message); }
  }, [tab, sort]);
  useEffect(() => { setData(null); load(); }, [load]);
  const setSort = v => { const p = new URLSearchParams(params); if (v === 'title') p.delete('sort'); else p.set('sort', v); setParams(p, { replace: true }); };

  const needle = q.trim().toLowerCase();
  const rows = useMemo(() => {
    const list = data?.[tab] || [];
    if (!needle) return list;
    if (tab === 'books') return list.filter(b => b.title.toLowerCase().includes(needle) || b.authors.some(a => a.name.toLowerCase().includes(needle)) || (b.series?.name || '').toLowerCase().includes(needle));
    return list.filter(x => x.name.toLowerCase().includes(needle) || (x.authors || []).some(a => a.name.toLowerCase().includes(needle))
      || (x.entries || []).some(e => e.title.toLowerCase().includes(needle)));
  }, [data, tab, needle]);
  const total = (data?.[tab] || []).length;
  const noun = tab === 'books' ? 'book' : tab === 'authors' ? 'author' : 'series';
  const count = n => `${n} ${noun}${n === 1 || noun === 'series' ? '' : 's'}`;

  return (
    <div className="bks-wrap">
      <BkTitle eyebrow="Browse" title={TABS[tab][0]} note={data ? (needle ? `${rows.length} of ${count(total)}` : count(total)) : TABS[tab][1]}>
        <div className="bks-toolbar">
          <input className="bks-find" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={`Find ${tab === 'books' ? 'books' : tab}…`} aria-label={`Find ${tab}`} />
          {tab === 'books' && (
            <select className="bks-sort" value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort">
              <option value="title">Title</option><option value="author">Author</option><option value="recent">Recently added</option><option value="year">Year</option>
            </select>
          )}
        </div>
      </BkTitle>
      {error && <BkError onRetry={load}>{error}</BkError>}
      {!error && !data && <BkLoading />}
      {data && rows.length === 0 && <BkEmpty title={needle ? 'Nothing matches' : 'Nothing here yet'}>{needle ? 'Try other words.' : 'Scan the books folder from the Books home.'}</BkEmpty>}
      {data && rows.length > 0 && tab === 'books' && <Bookcase books={rows} label="Library" />}
      {data && rows.length > 0 && tab === 'authors' && (
        <div className="bks-author-grid">{rows.map(a => <AuthorCard key={a.id} author={a} />)}</div>
      )}
      {data && rows.length > 0 && tab === 'series' && (
        <div className="bks-series-shelves">{rows.map(s => <SeriesShelf key={s.id} series={s} />)}</div>
      )}
    </div>
  );
}

// An author: up to three of their covers fanned out, the name and how many books are here.
export function AuthorCard({ author }) {
  const covers = author.covers?.length ? author.covers : author.coverBook ? [author.coverBook] : [];
  const initials = author.name.split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <Link className="bks-author-card" to={`/books/author/${author.id}`}>
      <span className={`bks-fan bks-fan-${covers.length}`} aria-hidden="true">
        {covers.length ? covers.map(id => <BookCover key={id} book={{ id, title: author.name, hasCover: true }} />) : <span className="bks-monogram">{initials}</span>}
      </span>
      <strong>{author.name}</strong>
      <span className="bks-muted">{author.books} book{author.books === 1 ? '' : 's'}</span>
    </Link>
  );
}
