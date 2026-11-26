import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BkTitle, BkLoading, BkError } from './ui';
import { PlannedShelf, WoodShelf } from './shelves';
import BkIcon from './icons';
import { getJson } from './booksApi';

// Top Shelf, Reading Orders and My Shelves (2026-11-25 visual pass; data comes in the next step, see
// claude/BOOKS_DESIGN.md). What exists today is shown for real (series orders, shelves by genre); what is
// planned is a labelled empty shelf, never made-up books.

function Plan({ icon, title, children, plate, link }) {
  return (
    <section className="bks-plan">
      <header className="bks-plan-head">
        <span className="bks-discover-icon"><BkIcon name={icon} size={22} /></span>
        <div>
          <h2 className="bks-h2">{title}</h2>
          <p className="bks-note">{children}</p>
        </div>
        {link}
      </header>
      <PlannedShelf plate={plate} />
    </section>
  );
}

export function TopShelfPage() {
  useEffect(() => { document.title = 'Top Shelf · Books · Omnibus'; }, []);
  return (
    <div className="bks-wrap">
      <BkTitle eyebrow="Discover" title="Top Shelf" note="The books worth having, each marked when it is already on your shelves." />
      <div className="bks-plans">
        <Plan icon="top" title="Award winners" plate="Winners and nominees · coming next">
          Hugo, Nebula, Locus, Arthur C. Clarke, World Fantasy, Booker, Pulitzer and more, year by year.
        </Plan>
        <Plan icon="library" title="Essentials" plate="Essential lists · coming next">
          The series and standalones to start with in each genre, kept as hand-picked lists.
        </Plan>
        <Plan icon="authors" title="Picks for this library" plate="Picks · built when an admin asks">
          Suggestions built by the assistant from what you already own. Only made when an admin asks.
        </Plan>
        <Plan icon="orders" title="Universe reading orders" plate="Universe orders · coming next" link={<Link className="bks-plan-link" to="/books/reading-orders">Reading Orders ›</Link>}>
          Star Trek, Star Wars, The Expanse and other big shared worlds, in order.
        </Plan>
      </div>
    </div>
  );
}

export function ReadingOrdersPage() {
  const [series, setSeries] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { document.title = 'Reading Orders · Books · Omnibus'; }, []);
  useEffect(() => { getJson('/api/bookshelf/series').then(d => setSeries(d.series), e => setError(e.message)); }, []);
  const longest = useMemo(() => [...(series || [])].sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)), [series]);
  return (
    <div className="bks-wrap">
      <BkTitle eyebrow="Discover" title="Reading Orders" note="Which book comes next, for a series, a shared universe or a list of your own." />
      <div className="bks-plans">
        <section className="bks-plan">
          <header className="bks-plan-head">
            <span className="bks-discover-icon"><BkIcon name="series" size={22} /></span>
            <div>
              <h2 className="bks-h2">Your series, in order</h2>
              <p className="bks-note">Every series in the library already stands in reading order.</p>
            </div>
            <Link className="bks-plan-link" to="/books/series">All series ›</Link>
          </header>
          {error && <BkError>{error}</BkError>}
          {!error && !series && <BkLoading />}
          {series && series.length === 0 && <PlannedShelf plate="No series found yet" />}
          {series && series.length > 0 && (
            <ol className="bks-order-list">
              {longest.slice(0, 12).map(s => (
                <li key={s.id}>
                  <Link to={`/books/series/${s.id}`}><strong>{s.name}</strong></Link>
                  <span className="bks-muted">{(s.authors || []).map(a => a.name).join(', ')}</span>
                  <span className="bks-order-steps" aria-label={`${s.books} books`}>
                    {(s.entries || []).slice(0, 10).map(e => <Link key={e.id} to={`/books/book/${e.id}`} title={e.title}>{e.position || '·'}</Link>)}
                    {(s.entries || []).length > 10 && <span>+{s.entries.length - 10}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <Plan icon="orders" title="Universe reading orders" plate="Universe orders · coming next">
          Star Trek, Star Wars, The Expanse and other shared worlds: publication or story order, with what you have and what is missing.
        </Plan>
        <Plan icon="shelves" title="Your reading orders" plate="Make your own · coming next" link={<Link className="bks-plan-link" to="/books/shelves">My Shelves ›</Link>}>
          Put books in the order you want to read them, track progress, and share the order with other readers.
        </Plan>
      </div>
    </div>
  );
}

export function MyShelvesPage() {
  const [books, setBooks] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { document.title = 'My Shelves · Books · Omnibus'; }, []);
  useEffect(() => { getJson('/api/bookshelf/books?sort=title').then(d => setBooks(d.books), e => setError(e.message)); }, []);
  // Shelves that fill themselves: one per genre with at least two books, biggest first.
  const byGenre = useMemo(() => {
    const m = new Map();
    for (const b of books || []) for (const g of new Set(b.genres || [])) (m.get(g) || m.set(g, []).get(g)).push(b);
    return [...m.entries()].filter(([, list]) => list.length >= 2).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 8);
  }, [books]);
  return (
    <div className="bks-wrap">
      <BkTitle eyebrow="Yours" title="My Shelves" note="Shelves you make, shelves others share, and shelves that fill themselves." />
      <div className="bks-plans">
        <Plan icon="shelves" title="Your shelves" plate="Make a shelf · coming next">
          A shelf of books in any order, or a reading order. Share one, and follow other readers' shelves, as with comic boxes.
        </Plan>
        <section className="bks-plan">
          <header className="bks-plan-head">
            <span className="bks-discover-icon"><BkIcon name="library" size={22} /></span>
            <div>
              <h2 className="bks-h2">Library shelves</h2>
              <p className="bks-note">Filled from the books' genres. More rules (era, length, award) can come later.</p>
            </div>
          </header>
          {error && <BkError>{error}</BkError>}
          {!error && !books && <BkLoading />}
          {books && byGenre.length === 0 && <PlannedShelf plate="No genres found yet" />}
          {byGenre.length > 0 && (
            <div className="bks-series-shelves">
              {byGenre.map(([g, list]) => (
                <section key={g} className="bks-series-shelf" aria-label={g}>
                  <header className="bks-series-head"><span className="bks-plate">{g}</span><span className="bks-muted">{list.length} books</span></header>
                  <WoodShelf books={list} label={g} />
                </section>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
