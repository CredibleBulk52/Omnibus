import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookCover, clothFor } from './BookCard';
import { Bookcase, SignShelf, DisplayShelf, BOOKENDS_FROM } from './shelves';
import { displayMix } from './shelfDisplay';
import { BkTitle, BkLoading, BkEmpty, BkError } from './ui';
import { authorLine, getJson, seriesJacket, shelfLabels, shelfOf } from './booksApi';
import { bookFilters, browseBooks, editionsOf } from './bookFilters';
import { textMatches } from './searchMatch';
import BkIcon from './icons';
import { SelectContext } from './shelf/selectContext';
import { AddManyToShelf } from './shelf/AddToShelf';
import { markRead } from './shelf/readState';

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

// A department's own views (2026-12-01): the Fiction Library is Books, Series and Authors of fiction only.
const DEPTS = { fiction: { title: 'Fiction Library', all: 'All fiction', noun: 'fiction' }, nonfiction: { title: 'Non-fiction Library', all: 'All non-fiction', noun: 'non-fiction' } };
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
  // The Non-fiction Library (2026-12-02: the classifier's places, book_class): each book on its home subject and shelf,
  // a second copy on its second subject and in Regional Studies; small subjects on Other subjects.
  const nonfiction = dept === 'nonfiction' && tab === 'books';
  const placeOf = useMemo(() => (nonfiction ? homesFor((data?.books || []).filter(b => shelfOf(b) === 'nonfiction'), data?.taxonomy?.scheme) : null), [nonfiction, data]);
  const sectionSel = nonfiction ? params.get('section') || '' : '', shelfSel = nonfiction && sectionSel ? params.get('shelf') || '' : '';
  const visible = useMemo(() => (placeOf ? rows.filter(b => placeOf.at(b, sectionSel, shelfSel)) : rows),
    [placeOf, rows, sectionSel, shelfSel]);
  // The Fiction Library: a book on its second genre is a second copy, marked "Also here" (2026-12-02).
  const genreSel = (params.get('genre') || '').toLowerCase();
  const fictionRows = useMemo(() => (dept === 'fiction' && genreSel ? rows.map(b => (b.cls?.home && b.cls.home.toLowerCase() !== genreSel ? { ...b, also: b.cls.home } : b)) : rows), [dept, genreSel, rows]);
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
          <button type="button" className="bks-linkbtn" onClick={() => setChosen(new Set())}>Clear</button>
        </>}
        {selNote && <small role="status">{selNote}</small>}
      </div>}
      {nonfiction && visible.length > 0 && <SelectContext.Provider value={selection}>
        <NonfictionShelves books={visible} places={placeOf} section={sectionSel} shelf={shelfSel} markers={sort === 'shelf'} mix={mixing} params={params} replaceParams={next => setParams(next, { replace: true })} /></SelectContext.Provider>}
      {fictionOverview && rows.length > 0 && <SelectContext.Provider value={selection}>
        <FictionShelves books={rows} taxonomy={data?.taxonomy} mix={mixing} params={params} replaceParams={next => setParams(next, { replace: true })} /></SelectContext.Provider>}
      {!nonfiction && !fictionOverview && rows.length > 0 && tab === 'books' && <SelectContext.Provider value={selection}><Bookcase books={fictionRows} label={D ? D.title : 'Library'} showTitles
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

// ── The Fiction Library's header (2026-12-01; the user's browsing brief) ──
// All fiction and the department's genres in this library, the largest first; the rest under More genres. (A genre's
// subgenre chips were removed on 2026-12-02, user: the Tag filter under Filters already has them.)
const GENRES_SHOWN = 6;
// On a phone the section row scrolls sideways: keep the chosen one in view (without moving the page).
function useChosenInView(key) {
  const ref = useRef(null);
  useEffect(() => {
    const bar = ref.current, on = bar?.querySelector('button[aria-pressed="true"]:not([role="menuitem"])');
    if (!bar || !on || bar.scrollWidth <= bar.clientWidth) return;
    bar.scrollLeft = Math.max(0, on.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2);
  }, [key]);
  return ref;
}
// The section row stays on one line (user, 2026-12-02: the header got busy): where it would wrap, one more section moves
// under "More" until it fits. A phone scrolls the row sideways instead (no wrapping there, so nothing moves).
function useTabsThatFit(ref, max, key) {
  const [fit, setFit] = useState({ n: max, key });
  const n = fit.key === key ? fit.n : max;
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || n <= 2 || getComputedStyle(bar).flexWrap !== 'wrap') return;
    const kids = [...bar.children].filter(c => c.offsetParent);
    if (kids.length > 1 && kids[kids.length - 1].offsetTop > kids[0].offsetTop + 8) setFit({ n: n - 1, key });
  });
  useEffect(() => {
    const bar = ref.current;
    if (!bar || typeof ResizeObserver === 'undefined') return undefined;
    let width = bar.clientWidth;
    const ro = new ResizeObserver(() => { if (bar.clientWidth !== width) { width = bar.clientWidth; setFit(f => ({ ...f, n: max })); } });
    ro.observe(bar);
    return () => ro.disconnect();
  }, [ref, max]);
  return n;
}
function MobileSectionSelect({ label, all, options, value, onChange }) {
  return <select className="bks-section-select" aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
    <option value="">{all}</option>
    {options.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
  </select>;
}

function GenreBar({ dept, books, taxonomy, params, replaceParams }) {
  const D = DEPTS[dept];
  const kindOf = new Map((taxonomy?.genres || []).map(g => [g.name.toLowerCase(), g.kind]));
  const mine = books.filter(b => shelfOf(b) === dept);
  const counts = new Map();
  for (const b of mine) for (const g of new Set(b.genres || [])) if (!kindOf.has(g.toLowerCase()) || kindOf.get(g.toLowerCase()) === dept) counts.set(g, (counts.get(g) || 0) + 1);
  const genres = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const current = (params.get('genre') || '').toLowerCase();
  const barRef = useChosenInView(current);
  const fits = useTabsThatFit(barRef, GENRES_SHOWN, `${current}|${params.get('audience') || ''}|${genres.length}`);
  const shown = genres.slice(0, fits);
  const more = genres.slice(fits);
  const inMore = more.find(([g]) => g.toLowerCase() === current);
  const choose = g => { const next = new URLSearchParams(params); if (g) next.set('genre', g); else next.delete('genre'); next.delete('tag'); next.delete('all'); replaceParams(next); };
  return <>
    <div className="bks-shelf-switch bks-genre-bar" role="group" aria-label={`${D.title} sections`} ref={barRef}>
      <button type="button" aria-pressed={!current} onClick={() => choose('')}>{D.all}<span className="bks-tab-count">{mine.length}</span></button>
      {shown.map(([g, n]) => <button key={g} type="button" aria-pressed={g.toLowerCase() === current} onClick={() => choose(g)}>{g}<span className="bks-tab-count">{n}</span></button>)}
      {more.length > 0 && <details className="bks-more-genres">
        <summary aria-label="More genres" className={inMore ? 'is-on' : ''}>{inMore ? inMore[0] : 'More genres'}</summary>
        <div role="menu">{more.map(([g, n]) => <button key={g} type="button" role="menuitem" aria-pressed={g.toLowerCase() === current}
          onClick={e => { e.currentTarget.closest('details').open = false; choose(g); }}>{g}<span className="bks-tab-count">{n}</span></button>)}</div>
      </details>}
      <MobileSectionSelect label="Browse by genre" all="All genres" options={genres} value={genres.find(([g]) => g.toLowerCase() === current)?.[0] || ''} onChange={choose} />
      <AudienceChips books={mine} params={params} replaceParams={replaceParams} />
    </div>
  </>;
}

// What is not in this department: books not yet sorted into fiction or non-fiction, or a library with none of it.
function DeptNotes({ dept, counts }) {
  const D = DEPTS[dept];
  if (!counts[dept]) return <BkEmpty title={`No ${D.noun} in this library`}>Choose another library in the sidebar, or <Link to="/books/library">browse every book</Link>.</BkEmpty>;
  if (!counts.unclassified) return null;
  return <p className="bks-dept-note">{counts.unclassified} book{counts.unclassified === 1 ? ' is' : 's are'} not sorted into fiction or non-fiction yet. <Link to="/books/library?shelf=unclassified">See {counts.unclassified === 1 ? 'it' : 'them'}</Link></p>;
}

// Jump to an author letter: a small A–Z menu in the toolbar (the bookend of each letter stands on the shelf; on a
// phone, the brass tab on the letter's first book).
function LetterJump({ books }) {
  const letters = [...new Set(books.map(b => b.letter).filter(Boolean))];
  if (letters.length < 3) return null;
  const go = (e, l) => {
    e.currentTarget.closest('details').open = false;
    const el = document.getElementById(`bks-letter-${l}`);
    (el?.closest('.bks-shelf-slot') || el)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  return <details className="bks-letter-pop">
    <summary className="bks-filter-toggle" aria-label="Jump to an author letter">A–Z</summary>
    <div role="menu" aria-label="Jump to authors by letter">{letters.map(l => <button key={l} type="button" role="menuitem" onClick={e => go(e, l)}>{l}</button>)}</div>
  </details>;
}

// ── The Fiction Library's display shelves (2026-12-02; user) ──
// One scrolling shelf for each genre the library has, the largest first, and one for all fiction at the end. A sign
// opens the full bookcase of its genre (no shelves inside a genre); a book with a second genre stands on both, marked
// "Also here" on the second. Search and Filters narrow every shelf.
function FictionShelves({ books, taxonomy, mix, params, replaceParams }) {
  const open = (genre, all) => {
    const next = new URLSearchParams(params);
    next.delete('tag'); next.delete('genre'); next.delete('all');
    if (genre) next.set('genre', genre); else if (all) next.set('all', '1');
    replaceParams(next); window.scrollTo({ top: 0 });
  };
  const kindOf = new Map((taxonomy?.genres || []).map(g => [g.name.toLowerCase(), g.kind]));
  const groups = new Map();
  for (const b of books) for (const g of new Set(b.genres || [])) {
    if (kindOf.has(g.toLowerCase()) && kindOf.get(g.toLowerCase()) !== 'fiction') continue;
    (groups.get(g) || groups.set(g, []).get(g)).push(b.cls?.home && b.cls.home !== g ? { ...b, also: b.cls.home } : b);
  }
  const order = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const shown = (list, name) => (mix ? displayMix(list, name, { limit: SECTION_ROW }) : list.slice(0, SECTION_ROW));
  return <div className="bks-series-shelves bks-nf-rows">
    {order.map(([name, list]) => <DisplayShelf key={name} name={name} motif={name} count={list.length} books={shown(list, name)} onOpen={() => open(name)} />)}
    <DisplayShelf name="All fiction" motif="All fiction" count={books.length} books={shown(books, 'All fiction')} onOpen={() => open('', true)} />
  </div>;
}

// Young Adult and Children's (2026-12-02; user: a choice in the genre bar): second copies of the books for younger
// readers, as a filter on the audience (shown only when the department has some).
const AUDIENCES = [['young adult', 'Young Adult'], ['children', 'Children’s']];
function AudienceChips({ books, params, replaceParams }) {
  const current = (params.get('audience') || '').toLowerCase();
  const counts = AUDIENCES.map(([key, name]) => [key, name, books.filter(b => (b.cls?.audience || b.audience || '').toLowerCase() === key).length]).filter(x => x[2] > 0);
  if (!counts.length) return null;
  const choose = key => { const next = new URLSearchParams(params); if (key && key !== current) next.set('audience', key); else next.delete('audience'); replaceParams(next); };
  return <>
    <span className="bks-bar-sep" aria-hidden="true" />
    {counts.map(([key, name, n]) => <button key={key} type="button" className="bks-audience-chip" aria-pressed={current === key} onClick={() => choose(key)}>{name}<span className="bks-tab-count">{n}</span></button>)}
  </>;
}

// ── The Non-fiction Library (2026-12-02; claude/BOOKS_METADATA_PLAN.md, cutover step 2) ──
// Like a bookshop's sections: the 17 subjects, each opening into its shelves (History by period, Politics and Social
// Sciences by International Relations, Society…), books by author on each. A book stands on its home subject and
// shelf; a second copy stands on its second subject and in Regional Studies (its main place's region), marked
// "Also here". A subject with fewer than 5 books at home stands on Other subjects (user, 2026-12-01); books the
// classifier has not placed yet wait there too.
const OTHER_SUBJECTS = 'Other subjects', REGIONAL = 'Regional Studies', UNPLACED = 'Not classified yet', MIN_SECTION = 5;
function homesFor(books, scheme) {
  const homeCount = new Map();
  for (const b of books) if (b.cls?.home) homeCount.set(b.cls.home, (homeCount.get(b.cls.home) || 0) + 1);
  const small = s => (homeCount.get(s) || 0) < MIN_SECTION;
  const spot = (section, shelf, also) => (small(section) ? { section: OTHER_SUBJECTS, shelf: section, also } : { section, shelf: shelf || 'General', also });
  // Every place a book stands: home first, then its second subject, then Regional Studies.
  const subjects = new Set((scheme?.subjects || []).map(s => s.name));
  const placesOf = b => {
    const c = b.cls;
    if (!c?.home || (subjects.size && !subjects.has(c.home))) return [{ section: OTHER_SUBJECTS, shelf: UNPLACED, also: null }];
    const out = [spot(c.home, c.shelf, null)];
    // The second copy names its home (another subject, or another shelf of the same one: Islam, also on Christianity).
    if (c.second) out.push(spot(c.second, c.secondShelf, c.shelf ? `${c.home} › ${c.shelf}` : c.home));
    for (const r of c.regions || []) out.push({ section: REGIONAL, shelf: r, also: null });   // a view of every subject: no "Also here" marks
    return out.filter((p, i) => out.findIndex(q => q.section === p.section && q.shelf === p.shelf) === i);
  };
  const memo = new Map(), of = b => memo.get(b.id) || memo.set(b.id, placesOf(b)).get(b.id);
  const total = new Map(), shelves = new Map();
  for (const b of books) {
    const seen = new Set();
    for (const p of of(b)) {
      if (!seen.has(p.section)) { total.set(p.section, (total.get(p.section) || 0) + 1); seen.add(p.section); }
      const m = shelves.get(p.section) || shelves.set(p.section, new Map()).get(p.section);
      m.set(p.shelf, (m.get(p.shelf) || 0) + 1);
    }
  }
  // Subjects: the largest first; Regional Studies, then Other subjects, last. Shelves: the scheme's order, General last.
  const rank = s => (s === OTHER_SUBJECTS ? 2 : s === REGIONAL ? 1 : 0);
  const sections = [...total].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
  const planned = name => (name === REGIONAL ? scheme?.regions : name === OTHER_SUBJECTS ? (scheme?.subjects || []).map(s => s.name) : scheme?.subjects?.find(s => s.name === name)?.shelves) || [];
  const shelvesOf = name => [...(shelves.get(name) || [])].sort((a, b) => (a[0] === 'General' || a[0] === UNPLACED) - (b[0] === 'General' || b[0] === UNPLACED)
    || ((planned(name).indexOf(a[0]) + 1 || 99) - (planned(name).indexOf(b[0]) + 1 || 99)) || b[1] - a[1] || a[0].localeCompare(b[0]));
  // Is the book in this section (and shelf)? → its place there, or null.
  const at = (b, section, shelf) => (!section ? of(b)[0] : of(b).find(p => p.section === section && (!shelf || p.shelf === shelf)) || null);
  return { of, at, sections, shelvesOf, books: books.length };
}

// (The chosen section's shelf chips were removed on 2026-12-02, user: the section's page shows each shelf under its sign.)
function SectionBar({ places, section, params, replaceParams, books }) {
  const set = (sec, sh) => { const next = new URLSearchParams(params); if (sec) next.set('section', sec); else next.delete('section'); if (sh) next.set('shelf', sh); else next.delete('shelf'); replaceParams(next); };
  const all = places.books;
  const barRef = useChosenInView(section);
  const fits = useTabsThatFit(barRef, GENRES_SHOWN, `${section}|${params.get('audience') || ''}|${places.sections.length}`);
  const shown = places.sections.slice(0, fits), more = places.sections.slice(fits);
  const inMore = more.find(([s]) => s === section);
  return <>
    <div className="bks-shelf-switch bks-genre-bar" role="group" aria-label="Non-fiction Library sections" ref={barRef}>
      <button type="button" aria-pressed={!section} onClick={() => set('', '')}>All non-fiction<span className="bks-tab-count">{all}</span></button>
      {shown.map(([s, n]) => <button key={s} type="button" aria-pressed={s === section} onClick={() => set(s, '')}>{s}<span className="bks-tab-count">{n}</span></button>)}
      {more.length > 0 && <details className="bks-more-genres">
        <summary aria-label="More sections" className={inMore ? 'is-on' : ''}>{inMore ? inMore[0] : 'More sections'}</summary>
        <div role="menu">{more.map(([s, n]) => <button key={s} type="button" role="menuitem" aria-pressed={s === section}
          onClick={e => { e.currentTarget.closest('details').open = false; set(s, ''); }}>{s}<span className="bks-tab-count">{n}</span></button>)}</div>
      </details>}
      <MobileSectionSelect label="Browse by subject" all="All subjects" options={places.sections} value={section} onChange={s => set(s, '')} />
      <AudienceChips books={books.filter(b => shelfOf(b) === 'nonfiction')} params={params} replaceParams={replaceParams} />
    </div>
  </>;
}

const SECTION_ROW = 40;
// A book standing as a second copy here carries its home ("Also here").
const marked = (b, p) => (p?.also ? { ...b, also: p.also } : b);
function NonfictionShelves({ books, places, section, shelf, markers, mix, params, replaceParams }) {
  const set = (sec, sh) => { const next = new URLSearchParams(params); if (sec) next.set('section', sec); else next.delete('section'); if (sh) next.set('shelf', sh); else next.delete('shelf'); replaceParams(next); window.scrollTo({ top: 0 }); };
  // One shelf: the whole bookcase, by author with letter tabs.
  if (section && shelf) return <section className="bks-nf-shelf" aria-label={`${section}: ${shelf}`}>
    <p className="bks-nf-crumb"><button type="button" className="bks-linkbtn" onClick={() => set(section, '')}>{section}</button> › <strong>{shelf}</strong></p>
    <Bookcase books={books.map(b => marked(b, places.at(b, section, shelf)))} label={`${section}: ${shelf}`} showTitles markers={markers} />
  </section>;
  const groups = new Map();
  for (const b of books) {
    const spots = section ? places.of(b).filter(p => p.section === section) : places.of(b);
    for (const p of spots) {
      const k = section ? p.shelf : p.section, list = groups.get(k) || groups.set(k, []).get(k);
      if (!list.some(x => x.id === b.id)) list.push(marked(b, p));
    }
  }
  const order = (section ? places.shelvesOf(section) : places.sections).map(([name]) => name).filter(name => groups.has(name));
  return <div className="bks-series-shelves bks-nf-rows">
    {order.map(name => {
      const list = groups.get(name);
      return <DisplayShelf key={name} name={name} count={list.length} books={mix ? displayMix(list, `${section}|${name}`, { limit: SECTION_ROW }) : list.slice(0, SECTION_ROW)} onOpen={() => (section ? set(section, name) : set(name, ''))}
        byline={section ? null : places.shelvesOf(name).filter(([sh]) => sh !== 'General').slice(0, 4).map(([sh]) => sh).join(' · ')} />;
    })}
  </div>;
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
