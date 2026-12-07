import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { isAdmin, useAppSettings } from '../../App';
import { BookCover } from './BookCard';
import { SignShelf, SeriesShelf } from './shelves';
import { BkLoading, BkError, BkEmpty } from './ui';
import { getJson, seriesJacket } from './booksApi';
import { loadFinished } from './shelf/readState';
import { displayMix, dailyOrder } from './shelfDisplay';
import ClubCard from './club/ClubCard';
import './booksHome.css';

// The Books home (2026-11-25; the night reading room chosen from three mockups). Rebuilt 2026-12-02 (user: attractive,
// promoting what Omnibus does, as the comics home does; not the same things every day; non-fiction too):
//   the reading room band with a door to each Library and today's series;
//   Continue reading and New in your series (this reader's);
//   then two columns, as on the comics home (user, later that day): at the left New books, a list (Coming soon from
//   followed series and authors, then Recently released, the library's newest publications); at the right
//   New on the shelves (one book per series or author, so one import does not fill it), the feature panels
//   (Series in order, My Shelves, Discover, Top Shelf), the library's own shelves, two Series to pick up (the ones
//   begun first) and two shelves from the Non-fiction Library, new each day;
//   Authors, as a card drawer, across the page.
// A narrow screen has one column, and New books is a rail.
// The enamel sign marks a shelf; other sections take a quieter heading (a kicker, a serif title and a gilt rule) so the
// page is not one sign after another.
export default function BooksHomePage() {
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
  // New in your series (2026-12-01): books that joined a series on this reader's Nightstand.
  const [fresh, setFresh] = useState([]);
  useEffect(() => { getJson('/api/bookshelf/shelves/nightstand/new').then(d => setFresh(d.books || []), () => {}); }, []);
  // The Discover and Top Shelf panels' covers (2026-12-04, user): books the library does not have, from Discover; the
  // library's own books that are on the Top Shelf (award winners and books on screen).
  const [discoverArt, setDiscoverArt] = useState([]), [topArt, setTopArt] = useState([]);
  useEffect(() => {
    getJson('/api/bookshelf/discover').then(d => {
      const s = d.sections || {};
      const all = [...(s.prizes || []).flatMap(g => g.items), ...(s.screen || []), ...(s.reads || []).flatMap(r => r.items)].filter(b => /^https:\/\//.test(b.cover || ''));
      setDiscoverArt(dailyOrder([...new Map(all.map(b => [b.key, b])).values()], 'promo-discover', { idOf: b => b.key }).slice(0, 3));
    }, () => {});
    getJson('/api/bookshelf/top-shelf').then(d => {
      const entries = [...(d.groups || []).flatMap(g => g.entries || []), ...(d.adapted?.entries || [])];
      const covers = entries.map(e => e.book || e.series?.coverBook).filter(b => b?.hasCover);
      setTopArt(dailyOrder([...new Map(covers.map(b => [b.id, b])).values()], 'promo-top').slice(0, 3));
    }, () => {});
  }, []);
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
  const released = books.filter(b => b.year).map((b, i) => [b, i]).sort((x, y) => y[0].year - x[0].year || x[1] - y[1]).slice(0, RELEASED_MOST).map(x => x[0]);
  // Series to pick up: those this reader has begun and not finished, then a different handful each day.
  const done = id => !!finished?.has(id), going = new Set(reading.map(b => b.id));
  const multi = data.series.filter(s => (s.entries?.length || s.books) >= 2);
  const begun = multi.filter(s => { const e = s.entries || []; const n = e.filter(b => done(b.id)).length; return (n > 0 || e.some(b => going.has(b.id))) && n < e.length; })
    .sort((a, b) => b.books - a.books || a.name.localeCompare(b.name));
  // (For the daily ones: series of three books or more with jacket art, while there are enough of them.)
  const rest = multi.filter(s => !begun.includes(s)), fuller = rest.filter(s => (s.entries?.length || 0) >= 3 && s.entries.some(b => b.hasCover));
  const series = [...begun, ...dailyOrder(fuller.length >= 4 ? fuller : rest, 'home-series')].slice(0, 2);
  // Today's series (the band), from the series with jacket art.
  const withArt = data.series.filter(s => (s.entries?.length || 0) >= 2 && s.entries.some(b => b.hasCover));
  const featured = dailyOrder(withArt, 'home-feature')[0] || data.series.find(s => s.entries?.some(b => b.hasCover));
  const jacket = featured ? seriesJacket(featured) : books.find(book => book.hasCover);
  // Two shelves from the Non-fiction Library, new each day: shelves of five books or more, from two subjects where
  // there are two; a whole subject stands in while the library has too few such shelves. A book counts on every one
  // of its shelves (2026-12-07, tagging v2: no home among them).
  const nonfiction = books.filter(b => b.kind === 'nonfiction' && b.cls?.shelves?.length);
  const gather = keysOf => {
    const m = new Map();
    for (const b of nonfiction) for (const [k, subject, shelf] of keysOf(b)) { const e = m.get(k) || m.set(k, { id: k, subject, shelf, books: [] }).get(k); if (!e.books.includes(b)) e.books.push(b); }
    return [...m.values()].filter(e => e.books.length >= 5);
  };
  const shelfPool = dailyOrder(gather(b => b.cls.shelves.filter(s => s.shelf).map(s => [`${s.subject}\u203a${s.shelf}`, s.subject, s.shelf])), 'home-nf-shelves');
  const subjectPool = dailyOrder(gather(b => b.cls.shelves.map(s => [s.subject, s.subject, null])), 'home-nf-subjects');
  const subjects = [];
  const take = (pool, ok) => { for (const s of pool) if (subjects.length < 2 && !subjects.includes(s) && ok(s)) subjects.push(s); };
  const newSubject = s => !subjects.some(x => x.subject === s.subject);
  take(shelfPool, newSubject);      // a shelf from each of two subjects
  take(shelfPool, () => true);      // or two shelves of the one subject that has them
  take(subjectPool, newSubject);    // or a whole subject
  const count = { fiction: books.filter(b => b.kind === 'fiction').length, nonfiction: books.filter(b => b.kind === 'nonfiction').length };
  const authors = [...data.authors].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)).slice(0, AUTHOR_CARDS);
  // Covers for the feature panels: a different few each day.
  const covered = books.filter(b => b.hasCover);
  const art = (key, from = covered) => dailyOrder(from, key).slice(0, 3);
  const promos = [
    { key: 'series', tone: 'green', to: '/books/series', kicker: 'Series', title: 'Begin at book one.', text: 'Every series in the library, in reading order.', cta: 'Browse series',
      art: (dailyOrder(withArt, 'promo-series')[0]?.entries || []).filter(b => b.hasCover).slice(0, 3) },
    { key: 'shelves', tone: 'oxblood', to: '/books/shelves', kicker: 'My Shelves', title: 'Keep the next one close.', text: 'Your Nightstand, shelves you make and share, and the library’s own.', cta: 'Open My Shelves',
      art: reading.filter(b => b.hasCover !== false).length >= 2 ? reading.slice(0, 3).map(b => ({ ...b, hasCover: b.hasCover ?? true })) : art('promo-shelves') },
    // Discover in Downloads' place (2026-12-04, user), for every reader: covers of books the library does not have.
    { key: 'discover', tone: 'navy', to: '/books/discover', kicker: 'Discover', title: 'Find your next book.', text: 'Prize winners, stories on screen and widely read books the library does not have yet.', cta: 'Open Discover',
      art: discoverArt },
    { key: 'top', tone: 'umber', to: '/books/top-shelf', kicker: 'Top Shelf', title: 'The best of the stacks.', text: 'The award winners and books on screen already in this library.', cta: 'Open the Top Shelf',
      art: topArt },
  ].filter(Boolean);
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
        {/* The book club (2026-12-05): its book and next meeting, when there is one. */}
        <ClubCard />
        {reading.length > 0 && (
          <SignShelf name={reading.some(b => b.listening) ? 'Continue' : 'Continue reading'} as="h2" id="bks-continue">
            {/* Listening counts (2026-12-06): a book listened to further than read opens in the player. */}
            <div className="bks-shelf-frame bks-continue">{reading.map(b => {
              const percent = Math.round(b.fraction * 100);
              return <Link key={b.id} to={`/books/${b.listening ? 'listen' : 'read'}/${encodeURIComponent(b.id)}`} className="bks-continue-card">
                <div className="bks-continue-jacket"><BookCover book={b} />
                  <span className="bks-continue-ribbon">{percent}%<span className="bks-sr-only">{b.listening ? ' listened' : ' read'}</span></span>
                </div>
                <span className="bks-continue-copy"><strong>{b.title}</strong>
                  <span>{b.authors?.join(', ')}{b.listening && <> · <em className="bks-continue-listening">listening</em></>}</span>
                  {(b.chapter || b.minutesLeft) && <span className="bks-continue-where">{[b.chapter, b.minutesLeft ? `${b.minutesLeft >= 60 ? `${Math.floor(b.minutesLeft / 60)} h ${b.minutesLeft % 60} m` : `${b.minutesLeft} min`} left` : null].filter(Boolean).join(' · ')}</span>}
                  <span className="bks-continue-bar" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>
                </span>
              </Link>;
            })}</div>
          </SignShelf>
        )}
        {fresh.length > 0 && <SignShelf name="New in your series" as="h2" id="bks-fresh" aside={<Link to="/books/shelves/nightstand">My Nightstand</Link>}
          books={fresh} tags label="New in the series on your Nightstand" />}
        <div className={`bks-home-grid${released.length || coming.length || fresh.length ? ' has-list' : ''}`}>
          {(released.length > 0 || coming.length > 0 || fresh.length > 0) && <NewBooks coming={coming} released={released} fresh={fresh} canFollow={canDownload} />}
          <div className="bks-home-main">
            <SignShelf name="New on the shelves" as="h2" id="bks-new" aside={<Link to="/books/library?sort=recent">All {summary.books} books</Link>} books={recent} />

            <section className={`bks-promos has-${promos.length}`} aria-label="Around the library">
              {promos.map(p => <Link key={p.key} to={p.to} className={`bks-promo is-${p.tone}`}>
                <span className="bks-promo-copy">
                  <span className="bks-kicker">{p.kicker}{p.soon && <i className="bks-promo-soon">Coming soon</i>}</span>
                  <strong>{p.title}</strong>
                  <span>{p.text}</span>
                  <span className="bks-promo-cta">{p.cta}<span aria-hidden="true"> ›</span></span>
                </span>
                {p.art.length > 0 && <span className={`bks-promo-art has-${Math.min(3, p.art.length)}`} aria-hidden="true">{p.art.slice(0, 3).map(b => (b.key && b.cover
                  ? <img key={b.key} className="bks-cover" src={b.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} />
                  : <BookCover key={b.id} book={b} />))}</span>}
              </Link>)}
            </section>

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
            {subjects.length > 0 && (
              <section aria-labelledby="bks-subjects">
                <HomeHead kicker="Non-fiction Library" title="Today’s subject shelves" to="/books/nonfiction" link="All subjects" id="bks-subjects" />
                <div className="bks-series-shelves">{subjects.map(s => {
                  const to = `/books/nonfiction?section=${encodeURIComponent(s.subject)}${s.shelf ? `&shelf=${encodeURIComponent(s.shelf)}` : ''}`;
                  return <SignShelf key={s.id} small name={s.shelf || s.subject} to={to} byline={s.shelf ? s.subject : null} className="bks-series-shelf"
                    aside={<Link to={to} className="bks-volume-count">{s.books.length} books</Link>}
                    books={displayMix(s.books, `home|${s.id}`, { limit: 16 })} label={s.shelf ? `${s.shelf}, in ${s.subject}` : s.subject} />;
                })}</div>
              </section>
            )}
          </div>
        </div>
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

// New books: what is coming from the series and authors this reader follows, then the library's newest publications.
// Beside the shelves it is a list as tall as they are, holding the rows that fit (no list scrolling inside the page);
// on a narrow screen it is a rail. Coming soon takes five rows at most, so the library's own books always show.
const RELEASED_MOST = 30, RAIL_RELEASED = 16, SOON_ROWS = 5, AUTHOR_CARDS = 12;   // 12 cards fill 6, 4, 3 or 2 columns
// fresh (2026-12-02; user): new books of the series on this reader's Nightstand lead Recently released, stamped so.
function NewBooks({ coming, released, fresh = [], canFollow }) {
  const list = useRef(null);
  const rows = useRowsThatFit(list, `${coming.length}|${released.length}|${fresh.length}`);
  const soon = rows == null ? coming : coming.slice(0, Math.max(0, Math.min(SOON_ROWS, rows - 3)));
  const lead = new Set(fresh.map(b => b.id));
  const all = [...fresh.map(b => ({ ...b, fresh: true })), ...released.filter(b => !lead.has(b.id))];
  const out = all.slice(0, rows == null ? RAIL_RELEASED : Math.max(0, rows - soon.length));
  return (
    <aside className="bks-releases" aria-labelledby="bks-releases">
      <header className="bks-releases-head"><span className="bks-kicker">New and coming</span><h2 id="bks-releases">New books</h2></header>
      <div className="bks-release-list" ref={list}>
        {soon.length > 0 && <section aria-labelledby="bks-soon">
          <h3 id="bks-soon">Coming soon</h3>
          <ul>{soon.map(b => <li key={b.id}><Link className="bks-release is-soon" to={`/books/downloads?tab=${b.follow.kind === 'author' ? 'authors' : 'series'}&group=${encodeURIComponent(b.follow.id)}`}>
            <RemoteCover book={b} />
            <span className="bks-release-copy"><strong>{b.title}</strong><span>{(b.authors || []).join(', ')}</span>
              <small className="bks-release-date">{b.upcoming ? releaseDay(b.released) : 'Out now'}{b.status && b.status !== 'imported' ? ' · wanted' : ''}</small></span>
          </Link></li>)}</ul>
        </section>}
        {out.length > 0 && <section aria-labelledby="bks-out">
          <h3 id="bks-out">Recently released</h3>
          <ul>{out.map(b => <li key={b.id}><Link className={`bks-release${b.fresh ? ' is-fresh' : ''}`} to={`/books/book/${b.id}`}
            title={b.fresh && b.newIn ? `New in ${b.newIn}, a series on your Nightstand` : undefined}>
            <BookCover book={b} />
            <span className="bks-release-copy"><strong>{b.title}</strong><span>{b.authors?.map(a => a.name || a).join(', ')}</span>
              <small className="bks-release-date">{b.fresh ? 'New in your series' : b.year}</small></span>
          </Link></li>)}</ul>
        </section>}
      </div>
      {canFollow && <Link className="bks-releases-foot" to="/books/downloads?tab=series">{coming.length > soon.length ? `All ${coming.length} on the way` : 'Follow a series or author'}<span aria-hidden="true"> ›</span></Link>}
    </aside>
  );
}
// How many rows the list holds at its present height, or null where it is a rail (or cannot be measured). Rows are
// one height and the headings another (booksHome.css), so the count is a division, not a trial.
function useRowsThatFit(ref, key) {
  const [rows, setRows] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const row = el.querySelector('li');
      if (!row || !el.clientHeight || !row.offsetHeight || getComputedStyle(el).flexDirection !== 'column') return setRows(null);
      const heads = [...el.querySelectorAll('h3')].reduce((n, h) => n + h.offsetHeight, 0);
      setRows(Math.max(3, Math.floor((el.clientHeight - heads) / row.offsetHeight)));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref, key]);
  return rows;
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
