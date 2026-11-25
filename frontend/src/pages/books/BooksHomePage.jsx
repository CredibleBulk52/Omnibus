import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { isAdmin } from '../../App';
import { BookCover } from './BookCard';
import { BkLoading, BkError, BkEmpty } from './ui';
import { getJson, coverUrl } from './booksApi';

// The Books home (2026-11-25; the night reading room chosen from three mockups): the newest books on a wood
// shelf, series to pick up, authors. "Tonight's book" (what you are reading) arrives with the reader.
export default function BooksHomePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [scanning, setScanning] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      const [summary, recent, series, authors] = await Promise.all([getJson('/api/bookshelf/summary'), getJson('/api/bookshelf/books?sort=recent'),
        getJson('/api/bookshelf/series'), getJson('/api/bookshelf/authors')]);
      setData({ summary, recent: recent.books.slice(0, 12), series: series.series, authors: authors.authors });
      setScanning(summary.scanning);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { document.title = 'Books · Omnibus'; }, []);
  useEffect(() => {
    if (!scanning) return undefined;
    const t = setInterval(async () => { try { const s = await getJson('/api/bookshelf/summary'); if (!s.scanning) { setScanning(false); load(); } } catch {} }, 3000);
    return () => clearInterval(t);
  }, [scanning, load]);
  const scan = async () => { try { await getJson('/api/admin/bookshelf/scan', { method: 'POST' }); setScanning(true); } catch (e) { setError(e.message); } };

  if (error) return <div className="bks-wrap"><BkError onRetry={load}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap"><BkLoading /></div>;
  const { summary } = data;
  if (!summary.books) return (
    <div className="bks-wrap">
      <BkEmpty title={scanning ? 'Reading the books folder…' : 'No books yet'}>
        {isAdmin() ? (summary.rootFound ? 'Scan the books folder to fill your shelves.' : `The books folder ${summary.root} is not there. Is it mounted?`) : 'An admin has not scanned the books folder yet.'}
      </BkEmpty>
      {isAdmin() && summary.rootFound && <p style={{ textAlign: 'center' }}><button type="button" className="bks-btn bks-btn-primary" onClick={scan} disabled={scanning}>{scanning ? 'Scanning…' : 'Scan books folder'}</button></p>}
    </div>
  );
  // Series with the most books here first; authors likewise.
  const series = [...data.series].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)).slice(0, 8);
  const authors = [...data.authors].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)).slice(0, 12);
  return (
    <>
      <section className="bks-band">
        <div className="bks-wrap bks-band-inner">
          <div>
            <p className="bks-eyebrow">Your library</p>
            <h1 className="bks-hero-title">{summary.books} books on the shelves</h1>
            <p className="bks-note">{summary.authors} authors · {summary.series} series</p>
          </div>
          <div className="bks-band-actions">
            <Link className="bks-btn bks-btn-primary" to="/books/library">Browse the library</Link>
            {isAdmin() && <button type="button" className="bks-btn" onClick={scan} disabled={scanning}>{scanning ? 'Scanning…' : 'Scan books folder'}</button>}
          </div>
        </div>
      </section>
      <div className="bks-wrap bks-home">
        <section aria-labelledby="bks-new">
          <div className="bks-row-head"><h2 id="bks-new" className="bks-h2">New on the shelves</h2><Link to="/books/library?sort=recent">All {summary.books} books</Link></div>
          <div className="bks-woodcase">
            <div className="bks-shelf-row">
              {data.recent.map(b => (
                <Link key={b.id} to={`/books/book/${b.id}`} className="bks-shelf-book" title={`${b.title}${b.authors.length ? ' — ' + b.authors.map(a => a.name).join(', ') : ''}`}>
                  <BookCover book={b} />
                </Link>
              ))}
            </div>
            <div className="bks-board" aria-hidden="true" />
          </div>
        </section>
        {series.length > 0 && (
          <section aria-labelledby="bks-series">
            <div className="bks-row-head"><h2 id="bks-series" className="bks-h2">Series to pick up</h2><Link to="/books/series">All series</Link></div>
            <div className="bks-series-grid">
              {series.map(s => (
                <Link key={s.id} to={`/books/series/${s.id}`} className="bks-series-card">
                  <span className="bks-series-covers" aria-hidden="true">
                    {(s.covers || []).map(id => <img key={id} src={coverUrl(id)} alt="" loading="lazy" />)}
                    {!(s.covers || []).length && <span className="bks-cover bks-cover-none"><span>{s.name}</span></span>}
                  </span>
                  <strong>{s.name}</strong>
                  <span className="bks-muted">{s.authors?.map(a => a.name).join(', ')}{s.authors?.length ? ' · ' : ''}{s.books} book{s.books === 1 ? '' : 's'}</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        {authors.length > 0 && (
          <section aria-labelledby="bks-authors">
            <div className="bks-row-head"><h2 id="bks-authors" className="bks-h2">Authors</h2><Link to="/books/authors">All authors</Link></div>
            <div className="bks-chiprow">
              {authors.map(a => <Link key={a.id} to={`/books/author/${a.id}`} className="bks-author-chip">{a.name}<span>{a.books}</span></Link>)}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
