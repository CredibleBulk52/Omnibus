import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import BookCard, { BookCover } from './BookCard';
import { BkTitle, BkLoading, BkEmpty, BkError } from './ui';
import { getJson } from './booksApi';

// The library (2026-11-25): every book, author or series found in the books folder, with a find box and
// sorting. /books/library, /books/authors and /books/series in the Books shell; ?q= and ?sort= in the address.
const TABS = { books: ['Library', 'Every book'], authors: ['Authors', 'Everyone on the shelves'], series: ['Series', 'Series in reading order'] };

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
    return list.filter(x => x.name.toLowerCase().includes(needle) || (x.authors || []).some(a => a.name.toLowerCase().includes(needle)));
  }, [data, tab, needle]);

  return (
    <div className="bks-wrap">
      <BkTitle title={TABS[tab][0]} note={data ? `${rows.length}${needle ? ` of ${(data[tab] || []).length}` : ''} ${tab === 'books' ? 'books' : tab}` : TABS[tab][1]} />
      <div className="bks-toolbar">
        <input className="bks-find" value={q} onChange={e => setQ(e.target.value)} placeholder={`Find ${tab === 'books' ? 'books' : tab}…`} aria-label={`Find ${tab}`} />
        {tab === 'books' && (
          <select className="bks-sort" value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort">
            <option value="title">Title</option><option value="author">Author</option><option value="recent">Recently added</option><option value="year">Year</option>
          </select>
        )}
      </div>
      {error && <BkError onRetry={load}>{error}</BkError>}
      {!error && !data && <BkLoading />}
      {data && rows.length === 0 && <BkEmpty title={needle ? 'Nothing matches' : 'Nothing here yet'}>{needle ? 'Try other words.' : 'Scan the books folder from the Books home.'}</BkEmpty>}
      {data && tab === 'books' && <div className="bks-grid">{rows.map(b => <BookCard key={b.id} book={b} />)}</div>}
      {data && tab === 'authors' && (
        <div className="bks-grid bks-grid-people">
          {rows.map(a => (
            <Link key={a.id} className="bks-card" to={`/books/author/${a.id}`}>
              <div className="bks-card-art"><BookCover book={{ id: a.coverBook, title: a.name, hasCover: !!a.coverBook }} /></div>
              <strong className="bks-card-title">{a.name}</strong>
              <span className="bks-card-sub">{a.books} book{a.books === 1 ? '' : 's'}</span>
            </Link>
          ))}
        </div>
      )}
      {data && tab === 'series' && (
        <div className="bks-grid">
          {rows.map(s => (
            <Link key={s.id} className="bks-card" to={`/books/series/${s.id}`}>
              <div className="bks-card-art"><BookCover book={{ id: s.coverBook, title: s.name, hasCover: !!s.coverBook }} /><span className="bks-pos">{s.books}</span></div>
              <strong className="bks-card-title">{s.name}</strong>
              {s.authors?.length > 0 && <span className="bks-card-sub">{s.authors.map(a => a.name).join(', ')}</span>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
