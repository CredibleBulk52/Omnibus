import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Bookcase, SignShelf, BOOKENDS_FROM } from './shelves';
import { BkTitle, BkLoading, BkEmpty, BkError } from './ui';
import { getJson, shelfLabels, shelfOf } from './booksApi';
import { bookFilters, browseBooks, editionsOf } from './bookFilters';
import { textMatches } from './searchMatch';
import BkIcon from './icons';
import { SelectContext } from './shelf/selectContext';
import { AddManyToShelf } from './shelf/AddToShelf';
import { markRead } from './shelf/readState';
import { isAdmin } from '../../App';
import { DEPTS, LetterJump } from './library/sections';
import { GenreBar, DeptNotes, FictionShelves } from './library/fiction';
import { homesFor, SectionBar, NonfictionShelves } from './library/nonfiction';
import { SeriesCatalog, AuthorDirectory, authorSortName } from './library/catalogs';
// The Library page (2026-11-25; split 2026-12 clean-up): the header, views and toolbar here; the Fiction and Non-fiction
// libraries, the shared section row, and the Series and Authors views in ./library.

// Audiobooks (2026-12-06, user: "their own shelf for audio books in libraries browser", a tab in each library): the
// Books view with Ebook or audiobook set to Audiobook (bookFilters.js), shown as a tab rather than a filter.
const AUDIOBOOKS = { key: 'audiobooks', label: 'Audiobooks' };
const views = [
  { key: 'books', path: '/books/library', label: 'Books' },
  { ...AUDIOBOOKS, path: '/books/library' },
  { key: 'series', path: '/books/series', label: 'Series' },
  { key: 'authors', path: '/books/authors', label: 'Authors' },
  // Shelves by genre (2026-12-01; user: moved from My Shelves, a view beside the Genre filter).
  { key: 'genres', path: '/books/genres', label: 'Genres' },
];

function matches(row, tab, needle) {
  if (!needle) return true;
  const fields = [row.name, row.title, row.series?.name, ...(row.authors || []).map(a => a.name)];
  if (tab === 'series') fields.push(...(row.entries || []).map(book => book.title));
  return textMatches(fields, needle);
}

const deptViews = dept => [{ key: 'books', path: `/books/${dept}`, label: 'Books' }, { ...AUDIOBOOKS, path: `/books/${dept}` }, { key: 'series', path: `/books/${dept}/series`, label: 'Series' },
  { key: 'authors', path: `/books/${dept}/authors`, label: 'Authors' }];

export default function BooksLibrary({ tab = 'books', dept = null }) {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  // A department's books stand in the bookstore order: by author, a series together in reading order.
  const sort = params.get('sort') || (tab === 'books' ? (dept ? 'shelf' : 'title') : 'name');
  const endpoint = tab === 'books' ? `/api/bookshelf/books?sort=${encodeURIComponent(sort)}${dept ? '&meta=1' : ''}`
    : tab === 'genres' ? '/api/bookshelf/books?sort=title' : `/api/bookshelf/${tab}${dept ? `?kind=${dept}` : ''}`;
  const D = dept ? DEPTS[dept] : null;
  const viewList = dept ? deptViews(dept) : views;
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
  // Admins: classify the chosen books again (2026-12-07, tagging v2 step 4: the trial), in the background; the answers
  // are in Manage library › Catalog, under the run.
  async function classifySelected() {
    setSelNote('');
    try {
      await getJson('/api/admin/bookshelf/classify/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [...chosen] }) });
      const n = chosen.size, many = n === 1 ? 'book' : 'books';
      setSelNote(`Classifying ${n} ${many}…`);
      // Until it finishes (the trial, 2026-12-07: "i cant really tell"): then what it did, and where to see it.
      for (let i = 0; i < 200; i++) {
        await new Promise(r => setTimeout(r, 3000));
        const { job } = await getJson('/api/admin/bookshelf/classify/job');
        if (!job) break;
        if (job.running) { setSelNote(`Classifying ${n} ${many}… ${job.done} of ${job.total}`); continue; }
        setSelNote(`Classified: ${job.applied} applied${job.review ? `, ${job.review} waiting for you` : ''}${job.skipped ? `, ${job.skipped} left as changed by hand` : ''}${job.failed ? `, ${job.failed} failed` : ''}. The answers are in Manage library › Catalog › Recent runs.`);
        break;
      }
    } catch (e) { setSelNote(e.message); }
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
  const audioTab = tab === 'books' && (params.get('edition') || '').toLowerCase() === 'audiobook';
  const current = audioTab ? 'audiobooks' : tab;
  const view = viewList.find(v => v.key === current);
  useEffect(() => { document.title = `${view.label} · ${D ? D.title : 'Library'} · Omnibus`; }, [view, D]);

  const result = response?.endpoint === endpoint ? response : null;
  const data = result?.data;
  const selected = params.get('shelf');
  const shelf = dept && tab === 'books' ? dept : tab === 'books' && Object.keys(shelfLabels).includes(selected) ? selected : 'all';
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
  // The Non-fiction Library (the classifier's places, book_class): each book on every one of its shelves, with no home
  // among them (2026-12-07, tagging v2), and in Regional Studies; small subjects on Other subjects.
  const nonfiction = dept === 'nonfiction' && tab === 'books';
  const placeOf = useMemo(() => (nonfiction ? homesFor((data?.books || []).filter(b => shelfOf(b) === 'nonfiction'), data?.taxonomy?.scheme) : null), [nonfiction, data]);
  const sectionSel = nonfiction ? params.get('section') || '' : '', shelfSel = nonfiction && sectionSel ? params.get('shelf') || '' : '';
  const visible = useMemo(() => (placeOf ? rows.filter(b => placeOf.at(b, sectionSel, shelfSel)) : rows),
    [placeOf, rows, sectionSel, shelfSel]);
  const genreSel = (params.get('genre') || '').toLowerCase();
  // The Fiction Library opens on a display shelf for each genre, and one for all fiction (user, 2026-12-02); a genre, or
  // ?all=1 (all fiction, A–Z), is the full bookcase.
  const allFiction = dept === 'fiction' && tab === 'books' && !genreSel && params.get('all') === '1';
  const fictionOverview = dept === 'fiction' && tab === 'books' && !genreSel && !allFiction;
  // In a Library the toolbar stays one line (user, 2026-12-02: the header got busy): the Fiction Library's genre is its
  // chosen tab, not a filter; Clear filters and the A–Z jump sit in the toolbar instead of on lines of their own.
  const deptBooks = Boolean(dept) && tab === 'books';
  const tabNotFilter = key => (dept === 'fiction' && key === 'genre') || (audioTab && key === 'edition');
  const activeFilters = bookBrowse?.filters.filter(filter => filter.value && !tabNotFilter(filter.key)) || [];
  const filtered = deptBooks || audioTab ? Boolean(q.trim()) || activeFilters.length > 0 : bookBrowse?.filtered ?? Boolean(q.trim());
  const total = tab === 'genres' ? new Set((data?.books || []).flatMap(b => b.genres || [])).size : dept && tab === 'books' ? counts[dept] : data?.[tab]?.length || 0;
  const shelfTotal = tab === 'books' ? counts[shelf] : total;
  const label = tab === 'series' || shelfTotal !== 1 ? tab : tab.slice(0, -1);
  // The display shelves show a daily mix (shelfDisplay.js) in the usual order with nothing searched or filtered; a
  // search, a filter or another sort shows the books themselves, in that order.
  const mixing = deptBooks && sort === 'shelf' && !filtered && (nonfiction ? !shelfSel : fictionOverview);
  const viewSearch = q ? new URLSearchParams({ q }).toString() : '';
  const update = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    next.delete('q');
    for (const { key } of bookFilters) if (!tabNotFilter(key)) next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <div className={`bks-wrap bks-catalog${dept ? ' bks-department' : ''}${bookBrowse ? ' bks-catalog-books' : ''}${dept && bookBrowse ? ' bks-catalog-dept' : ''}`}>
      <BkTitle title={D ? D.title : 'Library'} icon={dept === 'fiction' ? 'fiction' : 'library'}>
        <nav aria-label="Library views" className="bks-view-switch">
          {viewList.map(v => {
            const here = v.key === current;
            const count = here && data ? (audioTab ? (data.books || []).filter(b => (shelf === 'all' || shelfOf(b) === shelf) && editionsOf(b).includes('Audiobook')).length : total) : dept ? null : totals?.[v.key];
            const search = here ? params.toString() : v.key === 'audiobooks' ? new URLSearchParams({ ...(q ? { q } : {}), edition: 'audiobook' }).toString() : viewSearch;
            return <Link key={v.key} to={{ pathname: v.path, search }} aria-current={here ? 'page' : undefined}>
              {v.label}{count != null && <span className="bks-tab-count">{count}</span>}
            </Link>;
          })}
        </nav>
        {nonfiction && data && <SectionBar places={placeOf} section={sectionSel} params={params} replaceParams={next => setParams(next, { replace: true })} books={data.books || []} />}
        {dept === 'fiction' && tab === 'books' && data && <GenreBar dept={dept} books={data.books || []} taxonomy={data.taxonomy} params={params} replaceParams={next => setParams(next, { replace: true })} />}
        {!dept && tab === 'books' && <div className="bks-shelf-switch" role="group" aria-label="Book classification">
          {Object.entries(shelfLabels).map(([key, name]) => <button key={key} type="button" aria-pressed={shelf === key}
            onClick={() => update('shelf', key === 'all' ? '' : key)}>
            {name}{data && <span className="bks-tab-count">{counts[key]}</span>}
          </button>)}
        </div>}
        <div className="bks-toolbar" role="group" aria-label="Library filters and sorting">
          <label className="bks-search-field">{bookBrowse && <BkIcon name="search" size={16} />}
            <input className="bks-find" type="search" value={q} onChange={e => update('q', e.target.value)}
              placeholder={deptBooks ? `Search your ${D.noun} library…` : bookBrowse ? 'Search title, author, ISBN…' : `Filter ${tab}…`} aria-label={`Filter ${tab}`} />
          </label>
          {bookBrowse && <button type="button" className="bks-filter-toggle" aria-expanded={filtersOpen}
            aria-controls="book-filter-fields" onClick={() => setFiltersOpen(open => !open)}>
            Filters{activeFilters.length > 0 && <span className="bks-tab-count">{activeFilters.length}</span>}
          </button>}
          {tab === 'books' && <button type="button" className="bks-filter-toggle" aria-pressed={!!chosen} onClick={() => { setSelNote(''); setChosen(s => (s ? null : new Set())); }}>
            {chosen ? 'Done' : 'Select'}</button>}
          {deptBooks && filtered && <>
            <button type="button" className="bks-clear-filters" onClick={clearFilters}>Clear filters</button>
            <span className="bks-sr-only" role="status">{visible.length.toLocaleString()} {visible.length === 1 ? 'book' : 'books'}</span>
          </>}
          {deptBooks && sort === 'shelf' && (nonfiction ? shelfSel : !fictionOverview) && visible.length >= BOOKENDS_FROM && <LetterJump books={visible} />}
          {tab !== 'series' && <label className="bks-sort-label"><span>Sort by</span><select className="bks-sort" value={sort} onChange={e => update('sort', e.target.value)} aria-label={`Sort ${tab}`}>
            {tab === 'books' ? <>{dept ? <option value="shelf">{mixing ? 'Daily mix' : 'Author A–Z'}</option> : null}<option value="title">Title</option>{!dept && <option value="author">Author</option>}<option value="recent">Recently added</option><option value="year">Year</option></> :
              <><option value="name">Name A–Z</option><option value="count">Most books</option></>}
          </select></label>}
        </div>
        {bookBrowse && <div id="book-filter-fields" className="bks-filter-fields" hidden={!filtersOpen} role="group" aria-label="Metadata filters">
          {bookBrowse.filters.filter(f => !tabNotFilter(f.key)).map(({ key, label, value, options }) => <label key={key} className="bks-filter-field">
            <span>{label}</span>
            <select className="bks-sort" data-active={value ? 'true' : undefined} value={value}
              onChange={e => update(key, e.target.value)} disabled={!options.length}>
              <option value="">Any</option>
              {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>)}
        </div>}
      </BkTitle>
      {data && filtered && !deptBooks && <div className="bks-filter-summary">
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
      {dept && tab === 'books' && data && <DeptNotes dept={dept} counts={counts} />}
      {allFiction && <p className="bks-nf-crumb"><button type="button" className="bks-linkbtn" onClick={() => update('all', '')}>Fiction shelves</button> › <strong>All fiction, A–Z</strong></p>}
      {data && !(dept && tab === 'books' && !counts[dept]) && !rows.length && <BkEmpty title={filtered ? 'Nothing matches' : shelf === 'all' ? 'Nothing here yet' : 'This shelf is empty'}>{filtered ? (bookBrowse ? 'Try another search or clear a filter.' : 'Try another search.') : shelf === 'all' ? 'Books appear here after a library scan.' : 'Choose another shelf to keep browsing.'}</BkEmpty>}
      {chosen && <div className="bks-select-bar" role="toolbar" aria-label="Selected books">
        <span>{chosen.size ? `${chosen.size} selected` : 'Pick books on the shelves'}</span>
        <button type="button" className="bks-linkbtn" onClick={() => setChosen(new Set(visible.map(b => b.id)))}>All {visible.length}</button>
        {chosen.size > 0 && <>
          <button type="button" className="bks-btn bks-btn-primary" onClick={() => setAdding(true)}>＋ Add to a shelf</button>
          <button type="button" className="bks-btn" onClick={() => markSelected(true)}>✓ Mark as read</button>
          <button type="button" className="bks-btn" onClick={() => markSelected(false)}>↺ Mark as unread</button>
          {isAdmin() && <button type="button" className="bks-btn" disabled={chosen.size > 50} title={chosen.size > 50 ? 'At most 50 books at a time' : 'Ask the classifier afresh for these books (about 2¢ each); a book in a series is asked with its series'}
            onClick={classifySelected}>Classify again</button>}
          <button type="button" className="bks-linkbtn" onClick={() => setChosen(new Set())}>Clear</button>
        </>}
        {selNote && <small role="status">{selNote}</small>}
      </div>}
      {nonfiction && visible.length > 0 && <SelectContext.Provider value={selection}>
        <NonfictionShelves books={visible} places={placeOf} section={sectionSel} shelf={shelfSel} markers={sort === 'shelf'} mix={mixing} params={params} replaceParams={next => setParams(next, { replace: true })} /></SelectContext.Provider>}
      {fictionOverview && rows.length > 0 && <SelectContext.Provider value={selection}>
        <FictionShelves books={rows} taxonomy={data?.taxonomy} mix={mixing} params={params} replaceParams={next => setParams(next, { replace: true })} /></SelectContext.Provider>}
      {!nonfiction && !fictionOverview && rows.length > 0 && tab === 'books' && <SelectContext.Provider value={selection}><Bookcase books={rows} label={D ? D.title : 'Library'} showTitles
        tags={dept && sort === 'shelf'} markers={dept && sort === 'shelf'} /></SelectContext.Provider>}
      {adding && chosen && <AddManyToShelf bookIds={[...chosen]} onClose={() => setAdding(false)} />}
      {rows.length > 0 && tab === 'series' && <SeriesCatalog series={rows} filtered={Boolean(q.trim())} />}
      {rows.length > 0 && tab === 'authors' && <AuthorDirectory authors={rows} grouped={sort !== 'count'} />}
      {rows.length > 0 && tab === 'genres' && <div className="bks-series-shelves bks-genre-shelves">
        {rows.map(g => <SignShelf key={g.name} small className="bks-series-shelf" name={g.name} to={`/books/genre/${encodeURIComponent(g.name)}`}
          aside={<span className="bks-volume-count">{g.books.length} book{g.books.length === 1 ? '' : 's'}</span>} books={g.books.slice(0, 40)} />)}
      </div>}
    </div>
  );
}
