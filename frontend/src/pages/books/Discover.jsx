import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BkTitle, BkLoading, BkError } from './ui';
import { WoodShelf } from './shelves';
import BkIcon from './icons';
import { getJson } from './booksApi';

// Top Shelf, Reading Orders and My Shelves (2026-11-25 visual pass; data comes in the next step, see
// claude/BOOKS_DESIGN.md). What exists today is shown for real (series orders, shelves by genre); what is
// planned is described separately from the shelves available to browse.

function Plan({ icon, title, children, link }) {
  return (
    <section className="bks-plan-slip">
      <span className="bks-slip-icon"><BkIcon name={icon} size={23} /></span>
      <div>
        <h2 className="bks-h2">{title}</h2>
        <p>{children}</p>
        {link}
      </div>
    </section>
  );
}

export function TopShelfPage() {
  useEffect(() => { document.title = 'Top Shelf · Books · Omnibus'; }, []);
  return (
    <div className="bks-wrap bks-top-shelf">
      <BkTitle icon="top" eyebrow="Discover" title="Top Shelf" note="Award winners, essentials and picks for your library. These collections are coming soon." />
      <div className="bks-slips">
        <Plan icon="top" title="Award winners">
          Hugo, Nebula, Locus, Arthur C. Clarke, World Fantasy, Booker, Pulitzer and more, year by year.
        </Plan>
        <Plan icon="library" title="Essentials">
          The series and standalones to start with in each genre, kept as hand-picked lists.
        </Plan>
        <Plan icon="authors" title="Picks for this library">
          Recommendations based on the books you own, prepared when an admin requests them.
        </Plan>
        <Plan icon="orders" title="Universe reading orders" link={<Link className="bks-plan-link" to="/books/reading-orders">Browse reading orders →</Link>}>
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
      <BkTitle icon="orders" eyebrow="Discover" title="Reading Orders" note="Find the next book in a series or shared universe." />
      <div className="bks-orders-layout">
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
          {series && series.length === 0 && <p className="bks-note">No series found yet.</p>}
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
        <div className="bks-upcoming">
          <h2 className="bks-h2">Coming soon</h2>
          <Plan icon="orders" title="Universe reading orders">
            Explore Star Trek, Star Wars and other shared worlds in publication or story order.
          </Plan>
          <Plan icon="shelves" title="Your reading orders" link={<Link className="bks-plan-link" to="/books/shelves">My Shelves →</Link>}>
            Arrange books in your own reading order, track progress and share the list.
          </Plan>
        </div>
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
      <BkTitle icon="shelves" eyebrow="Yours" title="My Shelves" note="Browse your collection by genre." />
      <div className="bks-personal-note">
        <BkIcon name="shelves" />
        <div><strong>Personal shelves</strong><span>Creating and sharing your own shelves is coming soon.</span></div>
      </div>
      <section aria-label="Genre shelves">
        {error && <BkError>{error}</BkError>}
        {!error && !books && <BkLoading />}
        {books && byGenre.length === 0 && <p className="bks-note">No genres with two or more books yet.</p>}
        {byGenre.length > 0 && (
          <div className="bks-series-shelves">
            {byGenre.map(([g, list]) => (
              <section key={g} className="bks-series-shelf" aria-label={g}>
                <header className="bks-series-head"><Link className="bks-plate" to={`/books/genre/${encodeURIComponent(g)}`}>{g}</Link><span className="bks-muted">{list.length} books</span></header>
                <WoodShelf books={list} label={g} />
              </section>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
