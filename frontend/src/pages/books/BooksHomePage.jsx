import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { isAdmin } from '../../App';
import { BookCover } from './BookCard';
import { WoodShelf, SeriesShelf } from './shelves';
import { BkLoading, BkError, BkEmpty } from './ui';
import BkIcon from './icons';
import { getJson, seriesJacket } from './booksApi';

// The Books home (2026-11-25; the night reading room chosen from three mockups): a lamp-lit band with the
// newest covers, the newest books on a wood shelf, series to pick up (each on its own shelf), where to look
// next, and authors. Continue Reading (2026-12-01, the reader): this reader's books started and not finished.
export default function BooksHomePage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [scanning, setScanning] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      const [summary, recent, series, authors] = await Promise.all([getJson('/api/bookshelf/summary'), getJson('/api/bookshelf/books?sort=recent'),
        getJson('/api/bookshelf/series'), getJson('/api/bookshelf/authors')]);
      setData({ summary, recent: recent.books.slice(0, 16), series: series.series, authors: authors.authors });
      setScanning(summary.scanning);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { document.title = 'Books · Omnibus'; }, []);
  const [reading, setReading] = useState([]);
  useEffect(() => { getJson('/api/bookshelf/reading').then(d => setReading(d.books || []), () => {}); }, []);
  // New in your series (2026-12-01): books that joined a series on this reader's Nightstand.
  const [fresh, setFresh] = useState([]);
  useEffect(() => { getJson('/api/bookshelf/shelves/nightstand/new').then(d => setFresh(d.books || []), () => {}); }, []);
  // Library shelves an admin put on Home (2026-12-01, shelves stage 3), each a row, in the admin's order.
  const [libShelves, setLibShelves] = useState([]);
  const loadLibShelves = useCallback(() => getJson('/api/bookshelf/home').then(d => setLibShelves(d.shelves || []), () => {}), []);
  useEffect(() => { loadLibShelves(); }, [loadLibShelves]);
  const moveLibShelf = async (i, d) => {
    const ids = libShelves.map(s => s.id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setLibShelves(l => ids.map(id => l.find(s => s.id === id)));
    await getJson('/api/bookshelf/home/order', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(() => {});
    loadLibShelves();
  };
  useEffect(() => {
    if (!scanning) return undefined;
    const t = setInterval(async () => { try { const s = await getJson('/api/bookshelf/summary'); if (!s.scanning) { setScanning(false); load(); } } catch {} }, 3000);
    return () => clearInterval(t);
  }, [scanning, load]);

  if (error) return <div className="bks-wrap"><BkError onRetry={load}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap"><BkLoading /></div>;
  const { summary } = data;
  if (!summary.books) return (
    <div className="bks-wrap">
      <BkEmpty title={scanning ? 'Reading the books folder…' : 'No books yet'}>
        {isAdmin() ? (summary.rootFound ? 'Scan the books folder to fill your shelves.' : `The books folder ${summary.root} is not there. Is it mounted?`) : 'An admin has not scanned the books folder yet.'}
      </BkEmpty>
      {isAdmin() && summary.rootFound && <p className="bks-scan-link"><Link to="/books/report">Open scan report</Link></p>}
    </div>
  );
  // Series with the most books here first; authors likewise.
  const series = [...data.series].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)).slice(0, 4);
  const authors = [...data.authors].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)).slice(0, 16);
  // Open with Pern when present. Other collections feature their largest series with jacket art.
  const candidates = [...data.series].filter(s => s.entries?.some(b => b.hasCover))
    .sort((a, b) => b.books - a.books || a.name.localeCompare(b.name));
  const featured = candidates.find(s => s.name === 'Dragonriders of Pern') || candidates[0];
  const jacket = featured ? seriesJacket(featured) : data.recent.find(book => book.hasCover);
  return (
    <>
      <div className="bks-wrap bks-frontispiece">
        <section className="bks-band" aria-label="The reading room">
          <div className="bks-band-text">
            <h1 className="bks-hero-title">The reading <em>room</em></h1>
            <p className="bks-library-counts">
              <Link to="/books/library">{summary.books} {summary.books === 1 ? 'book' : 'books'}</Link>
              <Link to="/books/authors">{summary.authors} author{summary.authors === 1 ? '' : 's'}</Link>
              <Link to="/books/series">{summary.series} series</Link>
            </p>
            <div className="bks-band-actions">
              <Link className="bks-btn bks-btn-primary" to="/books/library">Browse the library</Link>
            </div>
          </div>
          {jacket && (
            <Link to={featured ? `/books/series/${featured.id}` : `/books/book/${jacket.id}`} className="bks-feature">
              <BookCover book={jacket} />
              <div className="bks-feature-copy">
                <span className="bks-feature-label">{featured ? 'Featured series' : 'Recently shelved'}</span>
                <strong>{featured ? featured.name : jacket.title}</strong>
                <span>{featured ? `${featured.books} ${featured.books === 1 ? 'book' : 'books'} in your library` : jacket.authors?.map(a => a.name).join(', ')}</span>
              </div>
            </Link>
          )}
        </section>
      </div>
      <div className="bks-wrap bks-home">
        {reading.length > 0 && (
          <section aria-labelledby="bks-continue">
            <div className="bks-row-head"><h2 id="bks-continue" className="bks-h2">Continue reading</h2></div>
            <div className="bks-shelf-frame bks-continue">{reading.map(b => {
              const percent = Math.round(b.fraction * 100);
              return <Link key={b.id} to={`/books/read/${encodeURIComponent(b.id)}`} className="bks-continue-card">
                <div className="bks-continue-jacket"><BookCover book={b} />
                  <span className="bks-continue-ribbon">{percent}%<span className="bks-sr-only"> read</span></span>
                </div>
                <span className="bks-continue-copy"><strong>{b.title}</strong>
                  <span>{b.authors?.join(', ')}</span>
                  {b.chapter && <span className="bks-continue-where">{b.chapter}</span>}
                  <span className="bks-continue-bar" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>
                </span>
              </Link>;
            })}</div>
          </section>
        )}
        {fresh.length > 0 && (
          <section aria-labelledby="bks-fresh">
            <div className="bks-row-head"><h2 id="bks-fresh" className="bks-h2">New in your series</h2><Link to="/books/shelves/nightstand">My Nightstand</Link></div>
            <WoodShelf books={fresh} tags label="New in the series on your Nightstand" />
          </section>
        )}
        <section aria-labelledby="bks-new">
          <div className="bks-row-head"><h2 id="bks-new" className="bks-h2">New on the shelves</h2><Link to="/books/library?sort=recent">All {summary.books} books</Link></div>
          <WoodShelf books={data.recent} label="New on the shelves" />
        </section>
        {libShelves.map((s, i) => (
          <section key={s.id} aria-labelledby={`bks-lib-${s.id}`} className="bks-home-libshelf">
            <div className="bks-row-head">
              <h2 id={`bks-lib-${s.id}`} className="bks-h2">{s.name}</h2>
              {isAdmin() && libShelves.length > 1 && <span className="bks-home-order">
                <button type="button" className="bks-iconbtn" aria-label={`Move ${s.name} up on Home`} disabled={i === 0} onClick={() => moveLibShelf(i, -1)}>↑</button>
                <button type="button" className="bks-iconbtn" aria-label={`Move ${s.name} down on Home`} disabled={i === libShelves.length - 1} onClick={() => moveLibShelf(i, 1)}>↓</button>
              </span>}
              <Link to={`/books/shelves/${encodeURIComponent(s.id)}`}>{s.total > s.books.length ? `All ${s.total}` : 'Open the shelf'}</Link>
            </div>
            {s.description && <p className="bks-note bks-home-libshelf-note">{s.description}</p>}
            <WoodShelf books={s.books} label={s.name} />
          </section>
        ))}
        {series.length > 0 && (
          <section aria-labelledby="bks-series">
            <div className="bks-row-head"><h2 id="bks-series" className="bks-h2">Series to pick up</h2><Link to="/books/series">All {summary.series} series</Link></div>
            <div className="bks-series-shelves">{series.map(s => <SeriesShelf key={s.id} series={s} compact />)}</div>
          </section>
        )}
        <section aria-labelledby="bks-discover">
          <div className="bks-row-head"><h2 id="bks-discover" className="bks-h2">Find your next book</h2></div>
          <div className="bks-discover">
            <DiscoverCard to="/books/top-shelf" icon="top" title="Top Shelf" text="Award winners, essentials and picks for this library." />
            <DiscoverCard to="/books/series" icon="orders" title="Series in order" text="Every series in the library, in reading order." />
            <DiscoverCard to="/books/shelves" icon="shelves" title="My Shelves" text="Your Nightstand, shelves you make and share, and the library's shelves." />
          </div>
        </section>
        {authors.length > 0 && (
          <section aria-labelledby="bks-authors">
            <div className="bks-row-head"><h2 id="bks-authors" className="bks-h2">Authors</h2><Link to="/books/authors">All {summary.authors} authors</Link></div>
            <div className="bks-chiprow">
              {authors.map(a => <Link key={a.id} to={`/books/author/${a.id}`} className="bks-author-chip">{a.name}<span>{a.books}</span></Link>)}
            </div>
          </section>
        )}
      </div>
    </>
  );
}

function DiscoverCard({ to, icon, title, text }) {
  return (
    <Link to={to} className="bks-discover-card">
      <span className="bks-discover-icon"><BkIcon name={icon} size={24} /></span>
      <strong>{title}</strong>
      <span>{text}</span>
    </Link>
  );
}
