import React, { useEffect, useMemo, useRef, useState } from 'react';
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

// A department's own views (2026-12-01): the Fiction Library is Books, Series and Authors of fiction only.
const DEPTS = { fiction: { title: 'Fiction Library', all: 'All fiction', noun: 'fiction' }, nonfiction: { title: 'Non-fiction Library', all: 'All non-fiction', noun: 'non-fiction' } };
const deptViews = dept => [{ key: 'books', path: `/books/${dept}`, label: 'Books' }, { key: 'series', path: `/books/${dept}/series`, label: 'Series' },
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
  const view = viewList.find(v => v.key === tab);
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
  // The Non-fiction Library (2026-12-01): each book's section and shelf (placement.js), small sections on Other subjects.
  const nonfiction = dept === 'nonfiction' && tab === 'books';
  const placeOf = useMemo(() => (nonfiction ? homesFor((data?.books || []).filter(b => shelfOf(b) === 'nonfiction'), data?.taxonomy?.scheme) : null), [nonfiction, data]);
  const sectionSel = nonfiction ? params.get('section') || '' : '', shelfSel = nonfiction && sectionSel ? params.get('shelf') || '' : '';
  const visible = useMemo(() => (placeOf ? rows.filter(b => (!sectionSel || placeOf.of(b).section === sectionSel) && (!shelfSel || placeOf.of(b).shelf === shelfSel)) : rows),
    [placeOf, rows, sectionSel, shelfSel]);
  const filtered = bookBrowse?.filtered ?? Boolean(q.trim());
  const activeFilters = bookBrowse?.filters.filter(filter => filter.value) || [];
  const total = tab === 'genres' ? new Set((data?.books || []).flatMap(b => b.genres || [])).size : dept && tab === 'books' ? counts[dept] : data?.[tab]?.length || 0;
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
    <div className={`bks-wrap bks-catalog${bookBrowse ? ' bks-catalog-books' : ''}${dept && bookBrowse ? ' bks-catalog-dept' : ''}`}>
      <BkTitle title={D ? D.title : 'Library'} icon={dept === 'fiction' ? 'fiction' : 'library'}>
        <nav aria-label="Library views" className="bks-view-switch">
          {viewList.map(v => {
            const count = v.key === tab && data ? total : dept ? null : totals?.[v.key];
            return <Link key={v.key} to={{ pathname: v.path, search: v.key === tab ? params.toString() : viewSearch }} aria-current={v.key === tab ? 'page' : undefined}>
              {v.label}{count != null && <span className="bks-tab-count">{count}</span>}
            </Link>;
          })}
        </nav>
        {nonfiction && data && <SectionBar places={placeOf} section={sectionSel} shelf={shelfSel} params={params} replaceParams={next => setParams(next, { replace: true })} />}
        {dept === 'fiction' && tab === 'books' && data && <GenreBar dept={dept} books={data.books || []} taxonomy={data.taxonomy} params={params} update={update} replaceParams={next => setParams(next, { replace: true })} />}
        {!dept && tab === 'books' && <div className="bks-shelf-switch" role="group" aria-label="Book classification">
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
            {tab === 'books' ? <>{dept ? <option value="shelf">Author A–Z</option> : null}<option value="title">Title</option>{!dept && <option value="author">Author</option>}<option value="recent">Recently added</option><option value="year">Year</option></> :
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
      {dept && tab === 'books' && data && <DeptNotes dept={dept} counts={counts} />}
      {dept && tab === 'books' && sort === 'shelf' && (!nonfiction || shelfSel) && visible.length > 24 && <LetterJump books={visible} />}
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
        <NonfictionShelves books={visible} places={placeOf} section={sectionSel} shelf={shelfSel} markers={sort === 'shelf'} params={params} replaceParams={next => setParams(next, { replace: true })} /></SelectContext.Provider>}
      {!nonfiction && rows.length > 0 && tab === 'books' && <SelectContext.Provider value={selection}><Bookcase books={rows} label={D ? D.title : 'Library'} showTitles
        tags={dept && sort === 'shelf'} markers={dept && sort === 'shelf'} /></SelectContext.Provider>}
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

// ── The Fiction Library's header (2026-12-01; the user's browsing brief) ──
// All fiction and the department's genres in this library, the largest first; the rest under More genres. A genre
// shows its subgenres (its tags, then tags any genre may have) as filters; the author order is kept.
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
function GenreBar({ dept, books, taxonomy, params, update, replaceParams }) {
  const D = DEPTS[dept];
  const kindOf = new Map((taxonomy?.genres || []).map(g => [g.name.toLowerCase(), g.kind]));
  const tagGenre = new Map((taxonomy?.tags || []).map(t => [t.name.toLowerCase(), t.genre]));
  const mine = books.filter(b => shelfOf(b) === dept);
  const counts = new Map();
  for (const b of mine) for (const g of new Set(b.genres || [])) if (!kindOf.has(g.toLowerCase()) || kindOf.get(g.toLowerCase()) === dept) counts.set(g, (counts.get(g) || 0) + 1);
  const genres = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const current = (params.get('genre') || '').toLowerCase();
  const shown = genres.slice(0, GENRES_SHOWN);
  const more = genres.slice(GENRES_SHOWN);
  const inMore = more.find(([g]) => g.toLowerCase() === current);
  const choose = g => { const next = new URLSearchParams(params); if (g) next.set('genre', g); else next.delete('genre'); next.delete('tag'); replaceParams(next); };
  // Subgenres: the chosen genre's own tags first, then tags any genre may have, each with how many of its books.
  const tagCounts = new Map();
  if (current) for (const b of mine) if ((b.genres || []).some(g => g.toLowerCase() === current)) for (const t of b.tags || []) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  const own = t => (tagGenre.get(t.toLowerCase()) || '').toLowerCase() === current;
  const tags = [...tagCounts].filter(([t]) => own(t) || !tagGenre.get(t.toLowerCase())).sort((a, b) => own(b[0]) - own(a[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
  const tag = (params.get('tag') || '').toLowerCase();
  const barRef = useChosenInView(current);
  return <>
    <div className="bks-shelf-switch bks-genre-bar" role="group" aria-label={`${D.title} sections`} ref={barRef}>
      <button type="button" aria-pressed={!current} onClick={() => choose('')}>{D.all}<span className="bks-tab-count">{mine.length}</span></button>
      {shown.map(([g, n]) => <button key={g} type="button" aria-pressed={g.toLowerCase() === current} onClick={() => choose(g)}>{g}<span className="bks-tab-count">{n}</span></button>)}
      {more.length > 0 && <details className="bks-more-genres">
        <summary aria-label="More genres" className={inMore ? 'is-on' : ''}>{inMore ? inMore[0] : 'More genres'}</summary>
        <div role="menu">{more.map(([g, n]) => <button key={g} type="button" role="menuitem" aria-pressed={g.toLowerCase() === current}
          onClick={e => { e.currentTarget.closest('details').open = false; choose(g); }}>{g}<span className="bks-tab-count">{n}</span></button>)}</div>
      </details>}
      {/* On a phone the sections scroll sideways instead, with every genre in the row. */}
      {more.map(([g, n]) => <button key={g} type="button" className="bks-genre-overflow" aria-pressed={g.toLowerCase() === current} onClick={() => choose(g)}>{g}<span className="bks-tab-count">{n}</span></button>)}
    </div>
    {current && tags.length > 0 && <div className="bks-subgenres" role="group" aria-label="Subgenres">
      {/* The genre's own subgenres, then (set apart: user, 2026-12-01, useful but not how the shelves are organised) the
          tags any genre may have: Adventure, Classics, Time Travel… */}
      {tags.map(([t, n], i) => <React.Fragment key={t}>
        {!own(t) && (i === 0 || own(tags[i - 1][0])) && <span className="bks-subgenre-sep">Across genres</span>}
        <button type="button" className={`bks-subgenre${own(t) ? '' : ' is-general'}`} aria-pressed={t.toLowerCase() === tag}
          onClick={() => update('tag', t.toLowerCase() === tag ? '' : t)}>{t}<span>{n}</span></button>
      </React.Fragment>)}
    </div>}
  </>;
}

// What is not in this department: books not yet sorted into fiction or non-fiction, or a library with none of it.
function DeptNotes({ dept, counts }) {
  const D = DEPTS[dept];
  if (!counts[dept]) return <BkEmpty title={`No ${D.noun} in this library`}>Choose another library in the sidebar, or <Link to="/books/library">browse every book</Link>.</BkEmpty>;
  if (!counts.unclassified) return null;
  return <p className="bks-dept-note">{counts.unclassified} book{counts.unclassified === 1 ? ' is' : 's are'} not sorted into fiction or non-fiction yet. <Link to="/books/library?shelf=unclassified">See {counts.unclassified === 1 ? 'it' : 'them'}</Link></p>;
}

// Jump to an author letter (the first book of each letter carries its tab on the shelf).
function LetterJump({ books }) {
  const letters = [...new Set(books.map(b => b.letter).filter(Boolean))];
  if (letters.length < 3) return null;
  return <nav className="bks-alphabet bks-letter-jump" aria-label="Jump to authors by letter">{letters.map(l => <a key={l} href={`#bks-letter-${l}`}
    onClick={e => { e.preventDefault(); document.getElementById(`bks-letter-${l}`)?.closest('.bks-shelf-slot')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}>{l}</a>)}</nav>;
}

// ── The Non-fiction Library (2026-12-01; claude/BOOKS_CLASSIFICATION_PLAN.md, phase 4) ──
// Like a library's stacks: sections (History & World Regions, Politics & Government, Religion…), each opening into its
// shelves (Middle East & North Africa, International Relations, Islam…), books by author on each. A section with fewer
// than 5 books stands on Other subjects, as a shelf of its own (user, 2026-12-01). Every book stands once.
const OTHER_SUBJECTS = 'Other subjects', MIN_SECTION = 5;
function homesFor(books, scheme) {
  const raw = b => b.home?.section || OTHER_SUBJECTS;
  const size = new Map();
  for (const b of books) size.set(raw(b), (size.get(raw(b)) || 0) + 1);
  const small = s => s !== OTHER_SUBJECTS && (size.get(s) || 0) < MIN_SECTION;
  const of = b => (small(raw(b)) ? { section: OTHER_SUBJECTS, shelf: raw(b) } : { section: raw(b), shelf: b.home?.shelf || 'General' });
  const total = new Map(), shelves = new Map();
  for (const b of books) {
    const p = of(b);
    total.set(p.section, (total.get(p.section) || 0) + 1);
    const m = shelves.get(p.section) || shelves.set(p.section, new Map()).get(p.section);
    m.set(p.shelf, (m.get(p.shelf) || 0) + 1);
  }
  // Sections: the largest first, Other subjects last. Shelves: the scheme's order (regions first), General last.
  const sections = [...total].sort((a, b) => (a[0] === OTHER_SUBJECTS) - (b[0] === OTHER_SUBJECTS) || b[1] - a[1] || a[0].localeCompare(b[0]));
  const planned = name => scheme?.sections?.find(s => s.name === name)?.shelves || [];
  const shelfOrder = name => [...(shelves.get(name) || [])].sort((a, b) => (a[0] === 'General') - (b[0] === 'General')
    || ((planned(name).indexOf(a[0]) + 1 || 99) - (planned(name).indexOf(b[0]) + 1 || 99)) || b[1] - a[1] || a[0].localeCompare(b[0]));
  return { of, sections, shelvesOf: shelfOrder };
}

function SectionBar({ places, section, shelf, params, replaceParams }) {
  const set = (sec, sh) => { const next = new URLSearchParams(params); if (sec) next.set('section', sec); else next.delete('section'); if (sh) next.set('shelf', sh); else next.delete('shelf'); replaceParams(next); };
  const all = places.sections.reduce((n, [, c]) => n + c, 0);
  const shown = places.sections.slice(0, GENRES_SHOWN), more = places.sections.slice(GENRES_SHOWN);
  const inMore = more.find(([s]) => s === section);
  const shelves = section ? places.shelvesOf(section) : [];
  const barRef = useChosenInView(section);
  return <>
    <div className="bks-shelf-switch bks-genre-bar" role="group" aria-label="Non-fiction Library sections" ref={barRef}>
      <button type="button" aria-pressed={!section} onClick={() => set('', '')}>All non-fiction<span className="bks-tab-count">{all}</span></button>
      {shown.map(([s, n]) => <button key={s} type="button" aria-pressed={s === section} onClick={() => set(s, '')}>{s}<span className="bks-tab-count">{n}</span></button>)}
      {more.length > 0 && <details className="bks-more-genres">
        <summary aria-label="More sections" className={inMore ? 'is-on' : ''}>{inMore ? inMore[0] : 'More sections'}</summary>
        <div role="menu">{more.map(([s, n]) => <button key={s} type="button" role="menuitem" aria-pressed={s === section}
          onClick={e => { e.currentTarget.closest('details').open = false; set(s, ''); }}>{s}<span className="bks-tab-count">{n}</span></button>)}</div>
      </details>}
      {more.map(([s, n]) => <button key={s} type="button" className="bks-genre-overflow" aria-pressed={s === section} onClick={() => set(s, '')}>{s}<span className="bks-tab-count">{n}</span></button>)}
    </div>
    {section && shelves.length > 1 && <div className="bks-subgenres" role="group" aria-label={`${section} shelves`}>
      <button type="button" className="bks-subgenre" aria-pressed={!shelf} onClick={() => set(section, '')}>Every shelf</button>
      {shelves.map(([sh, n]) => <button key={sh} type="button" className="bks-subgenre" aria-pressed={sh === shelf} onClick={() => set(section, sh === shelf ? '' : sh)}>{sh}<span>{n}</span></button>)}
    </div>}
  </>;
}

const SECTION_ROW = 40;
function NonfictionShelves({ books, places, section, shelf, markers, params, replaceParams }) {
  const set = (sec, sh) => { const next = new URLSearchParams(params); if (sec) next.set('section', sec); else next.delete('section'); if (sh) next.set('shelf', sh); else next.delete('shelf'); replaceParams(next); window.scrollTo({ top: 0 }); };
  // One shelf: the whole bookcase, by author with letter tabs.
  if (section && shelf) return <section className="bks-nf-shelf" aria-label={`${section}: ${shelf}`}>
    <p className="bks-nf-crumb"><button type="button" className="bks-linkbtn" onClick={() => set(section, '')}>{section}</button> › <strong>{shelf}</strong></p>
    <Bookcase books={books} label={`${section}: ${shelf}`} showTitles markers={markers} />
  </section>;
  const groups = new Map();
  for (const b of books) { const p = places.of(b), k = section ? p.shelf : p.section; (groups.get(k) || groups.set(k, []).get(k)).push(b); }
  const order = (section ? places.shelvesOf(section) : places.sections).map(([name]) => name).filter(name => groups.has(name));
  return <div className="bks-series-shelves bks-nf-rows">
    {order.map(name => {
      const list = groups.get(name);
      return <section key={name} className="bks-series-shelf" aria-label={name}>
        <header className="bks-series-head">
          <h3><button type="button" className="bks-plate" onClick={() => (section ? set(section, name) : set(name, ''))}>{name}</button></h3>
          <span className="bks-volume-count">{list.length} book{list.length === 1 ? '' : 's'}</span>
          {!section && <span className="bks-series-byline">{places.shelvesOf(name).filter(([sh]) => sh !== 'General').slice(0, 4).map(([sh]) => sh).join(' · ')}</span>}
        </header>
        <WoodShelf books={list.slice(0, SECTION_ROW)} label={name} />
      </section>;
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
