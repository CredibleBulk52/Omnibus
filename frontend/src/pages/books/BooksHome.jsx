import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookCover, clothFor } from './BookCard';
import { Bookcase, WoodShelf } from './shelves';
import { BkTitle, BkLoading, BkEmpty, BkError } from './ui';
import { authorLine, getJson, seriesJacket, shelfLabels, shelfOf } from './booksApi';
import { bookFilters, browseBooks } from './bookFilters';
import { textMatches } from './searchMatch';
import BkIcon from './icons';
import { SelectContext } from './shelf/selectContext';
import { AddManyToShelf } from './shelf/AddToShelf';
import { markRead } from './shelf/readState';

const views = [
  { key: 'books', path: '/books/library', label: 'Books' },
  { key: 'series', path: '/books/series', label: 'Series' },
  { key: 'authors', path: '/books/authors', label: 'Authors' },
  // Shelves by genre (2026-12-01; user: moved from My Shelves, a view beside the Genre filter).
  { key: 'genres', path: '/books/genres', label: 'Genres' },
];
const portraits = import.meta.glob('./assets/author-photos/*.{jpg,jpeg,png,webp}', {
  eager: true, import: 'default',
});
const portraitById = new Map(Object.entries(portraits).map(([path, url]) => [
  path.split('/').pop().replace(/\.[^.]+$/, ''), url,
]));

function matches(row, tab, needle) {
  if (!needle) return true;
  const fields = [row.name, row.title, row.series?.name, ...(row.authors || []).map(a => a.name)];
  if (tab === 'series') fields.push(...(row.entries || []).map(book => book.title));
  return textMatches(fields, needle);
}

export default function BooksLibrary({ tab = 'books' }) {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const sort = params.get('sort') || (tab === 'books' ? 'title' : 'name');
  const endpoint = tab === 'books' ? `/api/bookshelf/books?sort=${encodeURIComponent(sort)}` : tab === 'genres' ? '/api/bookshelf/books?sort=title' : `/api/bookshelf/${tab}`;
  const [response, setResponse] = useState(null);
  const [totals, setTotals] = useState(null);
  const [retry, setRetry] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Select (2026-12-01): pick books on the bookcase, then add them to a shelf or mark them read or unread.
  const [chosen, setChosen] = useState(null);   // Set of ids while selecting, else null
  const [adding, setAdding] = useState(false);
  const [selNote, setSelNote] = useState('');
  const selection = useMemo(() => (chosen ? { selected: chosen, toggle: id => setChosen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }) } : null), [chosen]);
  useEffect(() => { setChosen(null); }, [tab]);
  async function markSelected(read) {
    setSelNote('');
    try { await markRead([...chosen], read); setSelNote(`${chosen.size} book${chosen.size === 1 ? '' : 's'} marked as ${read ? 'read' : 'unread'}.`); }
    catch (e) { setSelNote(e.message); }
  }
  useEffect(() => {
    const controller = new AbortController();
    getJson('/api/bookshelf/summary', { signal: controller.signal }).then(setTotals, () => {});
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    let active = true;
    getJson(endpoint).then(data => {
      if (active) setResponse({ endpoint, data });
    }, error => {
      if (active) setResponse({ endpoint, error: error.message });
    });
    return () => { active = false; };
  }, [endpoint, retry]);
  const view = views.find(v => v.key === tab);
  useEffect(() => { document.title = `${view.label} · Library · Omnibus`; }, [view]);

  const result = response?.endpoint === endpoint ? response : null;
  const data = result?.data;
  const selected = params.get('shelf');
  const shelf = tab === 'books' && Object.keys(shelfLabels).includes(selected) ? selected : 'all';
  const counts = useMemo(() => {
    const counts = { all: 0, fiction: 0, nonfiction: 0, unclassified: 0 };
    for (const book of data?.books || []) { counts.all++; counts[shelfOf(book)]++; }
    return counts;
  }, [data]);
  const bookBrowse = useMemo(() => tab === 'books' ? browseBooks(data?.books || [], params, shelf) : null,
    [data, params, shelf, tab]);
  const rows = useMemo(() => {
    if (bookBrowse) return bookBrowse.rows;
    const needle = q.trim().toLocaleLowerCase();
    if (tab === 'genres') {
      const m = new Map();
      for (const b of data?.books || []) for (const g of new Set(b.genres || [])) (m.get(g) || m.set(g, []).get(g)).push(b);
      return [...m].map(([name, books]) => ({ name, books })).filter(g => textMatches([g.name], needle))
        .sort((a, b) => (sort === 'count' ? b.books.length - a.books.length : 0) || a.name.localeCompare(b.name));
    }
    const list = (data?.[tab] || []).filter(row => matches(row, tab, needle));
    if (tab === 'authors') list.sort((a, b) =>
      (sort === 'count' ? b.books - a.books : 0) || authorSortName(a).localeCompare(authorSortName(b)));
    return list;
  }, [bookBrowse, data, tab, q, sort]);
  const filtered = bookBrowse?.filtered ?? Boolean(q.trim());
  const activeFilters = bookBrowse?.filters.filter(filter => filter.value) || [];
  const total = tab === 'genres' ? new Set((data?.books || []).flatMap(b => b.genres || [])).size : data?.[tab]?.length || 0;
  const shelfTotal = tab === 'books' ? counts[shelf] : total;
  const label = tab === 'series' || shelfTotal !== 1 ? tab : tab.slice(0, -1);
  const viewSearch = q ? new URLSearchParams({ q }).toString() : '';
  const update = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    next.delete('q');
    for (const { key } of bookFilters) next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <div className={`bks-wrap bks-catalog${bookBrowse ? ' bks-catalog-books' : ''}`}>
      <BkTitle title="Library" icon="library">
        <nav aria-label="Library views" className="bks-view-switch">
          {views.map(v => {
            const count = v.key === tab && data ? total : totals?.[v.key];
            return <Link key={v.key} to={{ pathname: v.path, search: v.key === tab ? params.toString() : viewSearch }} aria-current={v.key === tab ? 'page' : undefined}>
              {v.label}{count != null && <span className="bks-tab-count">{count}</span>}
            </Link>;
          })}
        </nav>
        {tab === 'books' && <div className="bks-shelf-switch" role="group" aria-label="Book classification">
          {Object.entries(shelfLabels).map(([key, name]) => <button key={key} type="button" aria-pressed={shelf === key}
            onClick={() => update('shelf', key === 'all' ? '' : key)}>
            {name}{data && <span className="bks-tab-count">{counts[key]}</span>}
          </button>)}
        </div>}
        <div className="bks-toolbar" role="group" aria-label="Library filters and sorting">
          <label className="bks-search-field">{bookBrowse && <BkIcon name="search" size={16} />}
            <input className="bks-find" type="search" value={q} onChange={e => update('q', e.target.value)}
              placeholder={bookBrowse ? 'Search title, author, ISBN…' : `Filter ${tab}…`} aria-label={`Filter ${tab}`} />
          </label>
          {bookBrowse && <button type="button" className="bks-filter-toggle" aria-expanded={filtersOpen}
            aria-controls="book-filter-fields" onClick={() => setFiltersOpen(open => !open)}>
            Filters{activeFilters.length > 0 && <span className="bks-tab-count">{activeFilters.length}</span>}
          </button>}
          {tab === 'books' && <button type="button" className="bks-filter-toggle" aria-pressed={!!chosen} onClick={() => { setSelNote(''); setChosen(s => (s ? null : new Set())); }}>
            {chosen ? 'Done' : 'Select'}</button>}
          {tab !== 'series' && <label className="bks-sort-label"><span>Sort by</span><select className="bks-sort" value={sort} onChange={e => update('sort', e.target.value)} aria-label={`Sort ${tab}`}>
            {tab === 'books' ? <><option value="title">Title</option><option value="author">Author</option><option value="recent">Recently added</option><option value="year">Year</option></> :
              <><option value="name">Name A–Z</option><option value="count">Most books</option></>}
          </select></label>}
        </div>
        {bookBrowse && <div id="book-filter-fields" className="bks-filter-fields" hidden={!filtersOpen} role="group" aria-label="Metadata filters">
          {bookBrowse.filters.map(({ key, label, value, options }) => <label key={key} className="bks-filter-field">
            <span>{label}</span>
            <select className="bks-sort" data-active={value ? 'true' : undefined} value={value}
              onChange={e => update(key, e.target.value)} disabled={!options.length}>
              <option value="">Any</option>
              {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>)}
        </div>}
      </BkTitle>
      {data && filtered && <div className="bks-filter-summary">
        <span className="bks-catalog-count" role="status">{rows.length} of {shelfTotal} {label}</span>
        {activeFilters.map(({ key, label: field, value, options }) => {
          const name = options.find(([id]) => id === value)?.[1] || value;
          return <button key={key} type="button" className="bks-filter-chip" onClick={() => update(key, '')}
            aria-label={`Remove ${field} filter: ${name}`}><span>{name}</span><BkIcon name="close" size={12} /></button>;
        })}
        {bookBrowse && <button type="button" className="bks-clear-filters" onClick={clearFilters}>Clear filters</button>}
      </div>}
      {result?.error && <BkError onRetry={() => { setResponse(null); setRetry(n => n + 1); }}>{result.error}</BkError>}
      {!result && <BkLoading />}
      {data && !rows.length && <BkEmpty title={filtered ? 'Nothing matches' : shelf === 'all' ? 'Nothing here yet' : 'This shelf is empty'}>{filtered ? (bookBrowse ? 'Try another search or clear a filter.' : 'Try another search.') : shelf === 'all' ? 'Books appear here after a library scan.' : 'Choose another shelf to keep browsing.'}</BkEmpty>}
      {chosen && <div className="bks-select-bar" role="toolbar" aria-label="Selected books">
        <span>{chosen.size ? `${chosen.size} selected` : 'Pick books on the shelves'}</span>
        <button type="button" className="bks-linkbtn" onClick={() => setChosen(new Set(rows.map(b => b.id)))}>All {rows.length}</button>
        {chosen.size > 0 && <>
          <button type="button" className="bks-btn bks-btn-primary" onClick={() => setAdding(true)}>＋ Add to a shelf</button>
          <button type="button" className="bks-btn" onClick={() => markSelected(true)}>✓ Mark as read</button>
          <button type="button" className="bks-btn" onClick={() => markSelected(false)}>↺ Mark as unread</button>
          <button type="button" className="bks-linkbtn" onClick={() => setChosen(new Set())}>Clear</button>
        </>}
        {selNote && <small role="status">{selNote}</small>}
      </div>}
      {rows.length > 0 && tab === 'books' && <SelectContext.Provider value={selection}><Bookcase books={rows} label="Library" showTitles /></SelectContext.Provider>}
      {adding && chosen && <AddManyToShelf bookIds={[...chosen]} onClose={() => setAdding(false)} />}
      {rows.length > 0 && tab === 'series' && <SeriesCatalog series={rows} filtered={Boolean(q.trim())} />}
      {rows.length > 0 && tab === 'authors' && <AuthorDirectory authors={rows} grouped={sort !== 'count'} />}
      {rows.length > 0 && tab === 'genres' && <div className="bks-series-shelves bks-genre-shelves">
        {rows.map(g => <section key={g.name} className="bks-series-shelf" aria-label={g.name}>
          <header className="bks-series-head"><h3><Link className="bks-plate" to={`/books/genre/${encodeURIComponent(g.name)}`}>{g.name}</Link></h3>
            <span className="bks-volume-count">{g.books.length} book{g.books.length === 1 ? '' : 's'}</span></header>
          <WoodShelf books={g.books.slice(0, 40)} label={g.name} />
        </section>)}
      </div>}
    </div>
  );
}

function SeriesCatalog({ series, filtered }) {
  const largest = series.reduce((best, item) => item.books > best.books ? item : best);
  const spotlight = !filtered && series.length > 3 && largest.books >= 3;
  return (
    <>
      {spotlight && <SeriesSpotlight series={largest} />}
      {spotlight && <h2 className="bks-series-index-heading">Series A–Z</h2>}
      <ul className="bks-series-grid" aria-label="Series in the library">
        {series.map(item => <li key={item.id}><SeriesCard series={item} /></li>)}
      </ul>
    </>
  );
}

function SeriesSpotlight({ series }) {
  const lead = seriesJacket(series);
  const companions = (series.entries || []).filter(book => book.hasCover && book.id !== lead.id).slice(0, 2);
  return (
    <Link className="bks-series-spotlight" to={`/books/series/${series.id}`}>
      <div className="bks-series-imprint">
        <span className="bks-series-kicker">Largest series</span>
        <h2>{series.name}</h2>
        <span className="bks-series-holdings">{series.books} books in your library</span>
        <span className="bks-series-open">Explore series <span aria-hidden="true">→</span></span>
      </div>
      <div className="bks-series-display" aria-hidden="true">
        <div className="bks-series-display-books">
          {companions.map((book, i) => <BookCover key={book.id} book={book} className={`bks-display-side side-${i + 1}`} />)}
          <BookCover book={lead} className="bks-display-lead" />
        </div>
      </div>
    </Link>
  );
}

function SeriesCard({ series }) {
  const lead = seriesJacket(series);
  const authors = authorLine(series.authors);
  return (
    <Link className="bks-series-card" to={`/books/series/${series.id}`} title={series.name}>
      <BookCover book={lead} />
      <div className="bks-series-entry">
        <strong>{series.name}</strong>
        {authors && <span className="bks-series-contributors">{authors}</span>}
        <span className="bks-series-entry-foot">{series.books} {series.books === 1 ? 'book' : 'books'}<span aria-hidden="true">↗</span></span>
      </div>
    </Link>
  );
}

function authorSortName(author) {
  return author.sort_name || author.name;
}

function AuthorDirectory({ authors, grouped }) {
  if (!grouped) return <div className="bks-author-grid">{authors.map(author => <AuthorCard key={author.id} author={author} />)}</div>;
  const groups = new Map();
  for (const author of authors) {
    const initial = authorSortName(author).trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleUpperCase()[0] || '#';
    if (!groups.has(initial)) groups.set(initial, []);
    groups.get(initial).push(author);
  }
  return <>
    {groups.size > 1 && <nav className="bks-alphabet" aria-label="Jump to author initial">{[...groups.keys()].map(letter =>
      <a key={letter} href={`#authors-${letter}`}>{letter}</a>)}</nav>}
    {[...groups].map(([letter, list]) => <section key={letter} className="bks-letter-section" aria-labelledby={`authors-${letter}`}>
      <h2 id={`authors-${letter}`}>{letter}</h2>
      <div className="bks-author-grid">{list.map(author => <AuthorCard key={author.id} author={author} />)}</div>
    </section>)}
  </>;
}

function AuthorCard({ author }) {
  const [cloth, shade] = clothFor(author.name);
  const words = author.name.trim().split(/\s+/);
  const initials = (words[0][0] + (words.length > 1 ? words.at(-1)[0] : '')).toLocaleUpperCase();
  const photo = portraitById.get(String(author.id));
  return <Link className="bks-author-card" to={`/books/author/${author.id}`}>
    <span className="bks-bookplate" style={{ '--cloth-a': cloth, '--cloth-b': shade }} aria-hidden="true">
      {initials}{photo && <img src={photo} alt="" loading="lazy" onError={e => { e.currentTarget.hidden = true; }} />}
    </span>
    <strong>{author.name}</strong><span className="bks-muted">{author.books} {author.books === 1 ? 'book' : 'books'}</span>
  </Link>;
}
