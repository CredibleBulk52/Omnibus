import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import PageHeader from '../../components/PageHeader';
import { Loading, Empty, ErrorNote } from '../../components/StateMessage';
import { isAdmin } from '../../App';
import BookCard, { BookCover } from './BookCard';
import { getJson, coverUrl, sqlTime } from './booksApi';
import './books.css';

// Books side, phase 1a (2026-11-25; claude/BOOKS_DESIGN.md): the books found in the books folder, by book,
// author or series. Admins scan the folder from here and open the scan report.
const TABS = [['books', 'Books'], ['authors', 'Authors'], ['series', 'Series']];

export default function BooksHome() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'books';
  const sort = params.get('sort') || 'title';
  const [q, setQ] = useState('');
  const [summary, setSummary] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [scanning, setScanning] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, d] = await Promise.all([getJson('/api/bookshelf/summary'),
        tab === 'books' ? getJson(`/api/bookshelf/books?sort=${encodeURIComponent(sort)}`) : getJson(`/api/bookshelf/${tab}`)]);
      setSummary(s); setData(d); setScanning(s.scanning);
    } catch (e) { setError(e.message); }
  }, [tab, sort]);
  useEffect(() => { setData(null); load(); }, [load]);

  // While a scan runs, check every 3 s and reload when it ends.
  useEffect(() => {
    if (!scanning) return undefined;
    const t = setInterval(async () => {
      try { const s = await getJson('/api/bookshelf/summary'); if (!s.scanning) { setScanning(false); load(); } } catch {}
    }, 3000);
    return () => clearInterval(t);
  }, [scanning, load]);

  const startScan = async () => {
    try { await getJson('/api/admin/bookshelf/scan', { method: 'POST' }); setScanning(true); } catch (e) { setError(e.message); }
  };
  const setParam = (k, v) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  const needle = q.trim().toLowerCase();
  const rows = useMemo(() => {
    if (!data) return [];
    const list = data[tab] || [];
    if (!needle) return list;
    if (tab === 'books') return list.filter(b => b.title.toLowerCase().includes(needle) || b.authors.some(a => a.name.toLowerCase().includes(needle)) || (b.series?.name || '').toLowerCase().includes(needle));
    return list.filter(x => x.name.toLowerCase().includes(needle) || (x.authors || []).some(a => a.name.toLowerCase().includes(needle)));
  }, [data, tab, needle]);

  const last = summary?.lastScan;
  const note = summary ? `${summary.books} books · ${summary.authors} authors · ${summary.series} series` : null;
  return (
    <div className="bks-page">
      <PageHeader title="Books" />
      <div className="curated-page">
        {note && <p className="bks-counts">{note}</p>}
        {isAdmin() && (
          <div className="bks-adminbar">
            <button className="adm-btn adm-btn-primary" onClick={startScan} disabled={scanning}>{scanning ? 'Scanning…' : 'Scan books folder'}</button>
            <Link className="adm-btn" to="/books/report">Scan report</Link>
            <span className="bks-muted" title={summary?.root}>
              {summary && !summary.rootFound ? `Books folder ${summary.root} not found` : last?.finished_at ? `Last scan ${sqlTime(last.finished_at)}${last.error ? ' — failed' : ''}` : 'Not scanned yet'}
            </span>
          </div>
        )}
        <div className="bks-toolbar">
          <div className="bks-tabs" role="tablist">
            {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={`bks-tab ${tab === k ? 'on' : ''}`} onClick={() => setParam('tab', k === 'books' ? null : k)}>{label}</button>)}
          </div>
          <input className="find-box bks-find" value={q} onChange={e => setQ(e.target.value)} placeholder={`Find ${tab}…`} aria-label={`Find ${tab}`} />
          {tab === 'books' && (
            <select className="bks-sort" value={sort} onChange={e => setParam('sort', e.target.value === 'title' ? null : e.target.value)} aria-label="Sort">
              <option value="title">Title</option><option value="author">Author</option><option value="recent">Recently added</option><option value="year">Year</option>
            </select>
          )}
        </div>
        {error && <ErrorNote onRetry={load}>{error}</ErrorNote>}
        {!error && !data && <Loading />}
        {data && summary && summary.books === 0 && (
          <Empty title="No books yet">{isAdmin() ? 'Scan the books folder to fill this page.' : 'An admin has not scanned the books folder yet.'}</Empty>
        )}
        {data && summary?.books > 0 && rows.length === 0 && <Empty title="Nothing matches">Try other words.</Empty>}
        {data && tab === 'books' && <div className="bks-grid">{rows.map(b => <BookCard key={b.id} book={b} />)}</div>}
        {data && tab === 'authors' && (
          <div className="bks-grid bks-grid-people">
            {rows.map(a => (
              <Link key={a.id} className="bks-card" to={`/books/author/${a.id}`}>
                <div className="bks-card-art">{a.coverBook ? <img className="bks-cover" src={coverUrl(a.coverBook)} alt="" loading="lazy" /> : <div className="bks-cover bks-cover-none"><span>{a.name}</span></div>}</div>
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
                <div className="bks-card-art">{s.coverBook ? <BookCover book={{ id: s.coverBook, title: s.name, hasCover: true }} /> : <div className="bks-cover bks-cover-none"><span>{s.name}</span></div>}
                  <span className="bks-pos">{s.books}</span></div>
                <strong className="bks-card-title">{s.name}</strong>
                {s.authors?.length > 0 && <span className="bks-card-sub">{s.authors.map(a => a.name).join(', ')}</span>}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
