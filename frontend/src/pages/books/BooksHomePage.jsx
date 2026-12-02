import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isAdmin, useAppSettings } from '../../App';
import { BookCover } from './BookCard';
import { SignShelf, SeriesShelf, DisplayShelf } from './shelves';
import { BkLoading, BkError, BkEmpty } from './ui';
import { getJson, seriesJacket } from './booksApi';
import { loadFinished } from './shelf/readState';
import { displayMix, dailyOrder } from './shelfDisplay';
import './booksHome.css';

// The Books home (2026-11-25; the night reading room chosen from three mockups). Rebuilt 2026-12-02 (user: attractive,
// promoting what Omnibus does, as the comics home does; not the same things every day; non-fiction too):
//   the reading room band with a door to each Library and today's series;
//   Continue reading and New in your series (this reader's);
//   New on the shelves (one book per series or author, so one import does not fill it);
//   New books: Recently released (the library's newest publications) and Coming soon (followed series and authors);
//   feature panels (Series in order, My Shelves, Following, Top Shelf);
//   today's subject from the Non-fiction Library; Series to pick up (the ones begun first); Authors, as a card drawer.
// The enamel sign marks a shelf; other sections take a quieter heading (a kicker, a serif title and a gilt rule) so the
// page is not one sign after another.
export default function BooksHomePage() {
  const navigate = useNavigate();
  const settings = useAppSettings();
  const canDownload = isAdmin() || settings.download_manager_admin_only !== 'true';
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [scanning, setScanning] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      const [summary, recent, series, authors] = await Promise.all([getJson('/api/bookshelf/summary'), getJson('/api/bookshelf/books?sort=recent&meta=1'),
        getJson('/api/bookshelf/series'), getJson('/api/bookshelf/authors')]);
      setData({ summary, books: recent.books, series: series.series, authors: authors.authors });
      setScanning(summary.scanning);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { document.title = 'Books · Omnibus'; }, []);
  const [reading, setReading] = useState([]);
  useEffect(() => { getJson('/api/bookshelf/reading').then(d => setReading(d.books || []), () => {}); }, []);
  // Coming soon: the books of followed series and authors (readers who may use Downloads).
  const [coming, setComing] = useState([]);
  useEffect(() => { if (canDownload) getJson('/api/book-downloads/monitor/coming').then(d => setComing(Array.isArray(d) ? d : []), () => {}); }, [canDownload]);
  // The books this reader has finished: a series begun and not finished is picked up first.
  const [finished, setFinished] = useState(null);
  useEffect(() => { let live = true; loadFinished().then(f => { if (live) setFinished(f); }, () => {}); return () => { live = false; }; }, []);
  const [releaseTab, setReleaseTab] = useState('released');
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
  const books = data.books;
  // New on the shelves: the newest first, one book per series (or per author for books in no series).
  const seenNew = new Set();
  const recent = books.filter(b => { const k = b.series?.id ? `s:${b.series.id}` : `a:${b.authors?.[0]?.id || b.authors?.[0]?.name || b.id}`; if (seenNew.has(k)) return false; seenNew.add(k); return true; }).slice(0, 16);
  // Recently released: by the year it first came out, the newest additions first within a year.
  const released = books.filter(b => b.year).map((b, i) => [b, i]).sort((x, y) => y[0].year - x[0].year || x[1] - y[1]).slice(0, 16).map(x => x[0]);
  // Series to pick up: those this reader has begun and not finished, then a different handful each day.
  const done = id => !!finished?.has(id), going = new Set(reading.map(b => b.id));
  const multi = data.series.filter(s => (s.entries?.length || s.books) >= 2);
  const begun = multi.filter(s => { const e = s.entries || []; const n = e.filter(b => done(b.id)).length; return (n > 0 || e.some(b => going.has(b.id))) && n < e.length; })
    .sort((a, b) => b.books - a.books || a.name.localeCompare(b.name));
  // (For the daily ones: series of three books or more with jacket art, while there are enough of them.)
  const rest = multi.filter(s => !begun.includes(s)), fuller = rest.filter(s => (s.entries?.length || 0) >= 3 && s.entries.some(b => b.hasCover));
  const series = [...begun, ...dailyOrder(fuller.length >= 4 ? fuller : rest, 'home-series')].slice(0, 4);
  // Today's series (the band), from the series with jacket art.
  const withArt = data.series.filter(s => (s.entries?.length || 0) >= 2 && s.entries.some(b => b.hasCover));
  const featured = dailyOrder(withArt, 'home-feature')[0] || data.series.find(s => s.entries?.some(b => b.hasCover));
  const jacket = featured ? seriesJacket(featured) : books.find(book => book.hasCover);
  // Today's subject from the Non-fiction Library: a subject with five books or more, its daily mix.
  const bySubject = new Map();
  for (const b of books) if (b.kind === 'nonfiction' && b.cls?.home) (bySubject.get(b.cls.home) || bySubject.set(b.cls.home, []).get(b.cls.home)).push(b);
  const subject = dailyOrder([...bySubject].filter(([, list]) => list.length >= 5).map(([name]) => name), 'home-subject')[0] || null;
  const count = { fiction: books.filter(b => b.kind === 'fiction').length, nonfiction: books.filter(b => b.kind === 'nonfiction').length };
  const authors = [...data.authors].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)).slice(0, 18);
  // Covers for the feature panels: a different few each day.
  const covered = books.filter(b => b.hasCover);
  const art = (key, from = covered) => dailyOrder(from, key).slice(0, 3);
  const promos = [
    { key: 'series', tone: 'green', to: '/books/series', kicker: 'Series', title: 'Begin at book one.', text: 'Every series in the library, in reading order.', cta: 'Browse series',
      art: (dailyOrder(withArt, 'promo-series')[0]?.entries || []).filter(b => b.hasCover).slice(0, 3) },
    { key: 'shelves', tone: 'oxblood', to: '/books/shelves', kicker: 'My Shelves', title: 'Keep the next one close.', text: 'Your Nightstand, shelves you make and share, and the library’s own.', cta: 'Open My Shelves',
      art: reading.filter(b => b.hasCover !== false).length >= 2 ? reading.slice(0, 3).map(b => ({ ...b, hasCover: b.hasCover ?? true })) : art('promo-shelves') },
    canDownload && { key: 'follow', tone: 'navy', to: '/books/downloads?tab=series', kicker: 'Downloads', title: 'Never miss the next book.', text: 'Follow a series or an author and new books arrive on their own.', cta: 'Follow a series',
      art: art('promo-follow', covered.filter(b => b.series)) },
    { key: 'top', tone: 'umber', to: '/books/top-shelf', kicker: 'Top Shelf', soon: true, title: 'The best of the stacks.', text: 'Award winners, essentials and picks for this library.', cta: 'See what is planned',
      art: art('promo-top') },
  ].filter(Boolean);
  const shownReleases = releaseTab === 'coming' && coming.length ? coming : released;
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
            <div className="bks-band-actions bks-doors">
              <Link className="bks-btn bks-btn-primary" to="/books/fiction">Fiction Library{count.fiction > 0 && <small>{count.fiction}</small>}</Link>
              <Link className="bks-btn bks-btn-primary" to="/books/nonfiction">Non-fiction Library{count.nonfiction > 0 && <small>{count.nonfiction}</small>}</Link>
            </div>
          </div>
          {jacket && (
            <Link to={featured ? `/books/series/${featured.id}` : `/books/book/${jacket.id}`} className="bks-feature">
              <BookCover book={jacket} />
              <div className="bks-feature-copy">
                <span className="bks-feature-label">{featured ? 'Today’s series' : 'Recently shelved'}</span>
                <strong>{featured ? featured.name : jacket.title}</strong>
                <span>{featured ? `${featured.books} ${featured.books === 1 ? 'book' : 'books'} in your library` : jacket.authors?.map(a => a.name).join(', ')}</span>
              </div>
            </Link>
          )}
        </section>
      </div>
      <div className="bks-wrap bks-home">
        {reading.length > 0 && (
          <SignShelf name="Continue reading" as="h2" id="bks-continue">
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
          </SignShelf>
        )}
        {fresh.length > 0 && <SignShelf name="New in your series" as="h2" id="bks-fresh" aside={<Link to="/books/shelves/nightstand">My Nightstand</Link>}
          books={fresh} tags label="New in the series on your Nightstand" />}
        <SignShelf name="New on the shelves" as="h2" id="bks-new" aside={<Link to="/books/library?sort=recent">All {summary.books} books</Link>} books={recent} />

        {released.length > 0 && <section className="bks-releases" aria-labelledby="bks-releases">
          <header className="bks-releases-head">
            <div><span className="bks-kicker">New books</span>
              <h2 id="bks-releases">{releaseTab === 'coming' && coming.length ? 'Coming soon' : 'Recently released'}</h2></div>
            {coming.length > 0 && <div className="bks-release-tabs" role="group" aria-label="Which new books">
              <button type="button" aria-pressed={releaseTab !== 'coming'} onClick={() => setReleaseTab('released')}>Recently released</button>
              <button type="button" aria-pressed={releaseTab === 'coming'} onClick={() => setReleaseTab('coming')}>Coming soon<small>{coming.length}</small></button>
            </div>}
          </header>
          <div className="bks-release-rail" tabIndex={0} role="region" aria-label={releaseTab === 'coming' && coming.length ? 'Coming soon from the series and authors you follow' : 'Recently released books in the library'}>
            {shownReleases.map(b => (shownReleases === coming
              ? <Link key={b.id} className="bks-release" to={`/books/downloads?tab=${b.follow.kind === 'author' ? 'authors' : 'series'}&group=${encodeURIComponent(b.follow.id)}`}>
                <RemoteCover book={b} />
                <strong>{b.title}</strong><span>{(b.authors || []).join(', ')}</span>
                <small className="bks-release-date">{b.upcoming ? releaseDay(b.released) : 'Out now'}{b.status && b.status !== 'imported' ? ' · wanted' : ''}</small>
              </Link>
              : <Link key={b.id} className="bks-release" to={`/books/book/${b.id}`}>
                <BookCover book={b} />
                <strong>{b.title}</strong><span>{b.authors?.map(a => a.name).join(', ')}</span>
                <small className="bks-release-date">{b.year}</small>
              </Link>))}
          </div>
        </section>}

        <section className="bks-promos" aria-label="Around the library">
          {promos.map(p => <Link key={p.key} to={p.to} className={`bks-promo is-${p.tone}`}>
            <span className="bks-promo-copy">
              <span className="bks-kicker">{p.kicker}{p.soon && <i className="bks-promo-soon">Coming soon</i>}</span>
              <strong>{p.title}</strong>
              <span>{p.text}</span>
              <span className="bks-promo-cta">{p.cta}<span aria-hidden="true"> ›</span></span>
            </span>
            {p.art.length > 0 && <span className={`bks-promo-art has-${Math.min(3, p.art.length)}`} aria-hidden="true">{p.art.slice(0, 3).map(b => <BookCover key={b.id} book={b} />)}</span>}
          </Link>)}
        </section>

        {subject && <DisplayShelf name={subject} byline="Today from the Non-fiction Library" count={bySubject.get(subject).length}
          books={displayMix(bySubject.get(subject), `home|${subject}`, { limit: 16 })} onOpen={() => navigate(`/books/nonfiction?section=${encodeURIComponent(subject)}`)} />}

        {libShelves.map((s, i) => (
          <SignShelf key={s.id} name={s.name} as="h2" id={`bks-lib-${s.id}`} className="bks-home-libshelf" to={`/books/shelves/${encodeURIComponent(s.id)}`}
            byline={s.description || null} books={s.books}
            aside={<>
              {isAdmin() && libShelves.length > 1 && <span className="bks-home-order">
                <button type="button" className="bks-iconbtn" aria-label={`Move ${s.name} up on Home`} disabled={i === 0} onClick={() => moveLibShelf(i, -1)}>↑</button>
                <button type="button" className="bks-iconbtn" aria-label={`Move ${s.name} down on Home`} disabled={i === libShelves.length - 1} onClick={() => moveLibShelf(i, 1)}>↓</button>
              </span>}
              <Link to={`/books/shelves/${encodeURIComponent(s.id)}`}>{s.total > s.books.length ? `All ${s.total}` : 'Open the shelf'}</Link>
            </>} />
        ))}
        {series.length > 0 && (
          <section aria-labelledby="bks-series">
            <HomeHead kicker={begun.length ? 'Where you left off, and more' : 'Reading in order'} title="Series to pick up" to="/books/series" link={`All ${summary.series} series`} id="bks-series" />
            <div className="bks-series-shelves">{series.map(s => <SeriesShelf key={s.id} series={s} compact />)}</div>
          </section>
        )}
        {authors.length > 0 && (
          <section aria-labelledby="bks-authors">
            <HomeHead kicker="The card catalogue" title="Authors" to="/books/authors" link={`All ${summary.authors} authors`} id="bks-authors" />
            <div className="bks-drawer">
              <div className="bks-drawer-cards">
                {authors.map(a => <Link key={a.id} to={`/books/author/${a.id}`} className="bks-index-card">
                  <strong>{a.name}</strong><span>{a.books} {a.books === 1 ? 'book' : 'books'}</span></Link>)}
              </div>
              <div className="bks-drawer-front" aria-hidden="true"><span className="bks-drawer-label">Most on the shelves</span><span className="bks-drawer-pull" /></div>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

// A section's heading where there is no sign: a small kicker, the title, and a gilt rule running to its link.
function HomeHead({ kicker, title, to, link, id }) {
  return (
    <div className="bks-home-head">
      <div><span className="bks-kicker">{kicker}</span><h2 id={id}>{title}</h2></div>
      <span className="bks-home-rule" aria-hidden="true" />
      {to && <Link to={to}>{link}<span aria-hidden="true"> ›</span></Link>}
    </div>
  );
}

// A jacket from the book sources (a book the library does not have yet), or the cloth stand-in.
function RemoteCover({ book }) {
  const [failed, setFailed] = useState(false);
  if (book.cover && !failed) return <img className="bks-cover" src={book.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  return <BookCover book={{ title: book.title, author: book.authors?.[0], hasCover: false }} />;
}
const releaseDay = iso => { const d = new Date(`${iso}T00:00:00`); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
