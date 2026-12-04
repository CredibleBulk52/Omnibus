import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getJson } from '../booksApi';
import { BkTitle, BkLoading, BkError, BkEmpty } from '../ui';
import { BookTile, BookCard, Jacket, tagOf, useCoverCheck, useRequested } from './discoverParts';
import './discover.css';

// ─── Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// Books that are not in the library: prize winners (one shelf per kind of prize), books on screen lately, and the
// New York Times number ones. Covers and blurbs are looked up once per book and kept (the server fills them in a few at
// a time, so the page asks again while some are pending). A book opens a card with why it is here, its blurb, and
// Want it (readers who may download) or Request it. Each shelf has Shuffle (a random draw from the shelf's full list)
// and See all (the full list with filters: DiscoverShelfPage). Widely read (2026-12-04): NYT number ones since 1950,
// Hardcover Most Read and Gutenberg Classics. Search: titles, authors and Hardcover's genres and moods, with the most
// common moods and genres in two drop-downs (user, 2026-12-04: not long rows of chips); the words live in the address (?q=).

// A shelf: its heading (or its tabs), Shuffle / Newest, See all, and the row of books on a wooden ledge.
function Shelf({ id, title, note, items, total, onOpen, flavour, tabs = null, onTab = null }) {
  const [draw, setDraw] = useState(null);   // { seed, data } while shuffled
  const shuffle = useCallback(async (seed = Math.floor(Math.random() * 2 ** 31) + 1) => {
    try { setDraw({ seed, data: await getJson(`/api/bookshelf/discover/shelf/${encodeURIComponent(id)}?order=shuffle&seed=${seed}&limit=24`) }); } catch { /* keep the shelf as it is */ }
  }, [id]);
  const reload = useCallback(() => { if (draw) shuffle(draw.seed); }, [draw, shuffle]);
  useCoverCheck(draw?.data, reload, draw?.seed);
  const shown = draw?.data?.items || items;
  if (!shown?.length) return null;
  return (
    <section className={`bks-dc-shelf bks-dc-${flavour}`} aria-label={title}>
      <header className="bks-dc-shelf-head">
        {tabs ? <div className="bks-dc-tabs" role="tablist" aria-label={tabs.label}>
          {tabs.list.map(t => <button key={t.id} type="button" role="tab" aria-selected={t.id === id} onClick={() => onTab(t.id)}>{t.tab}</button>)}
        </div> : <h3>{title}</h3>}
        {note && <p>{draw ? 'A random draw from the whole list' : note}</p>}
        {id && <span className="bks-dc-shelf-tools">
          <button type="button" className="bks-dc-tool" onClick={() => shuffle()} aria-label={`Shuffle ${title}`}>⤮ Shuffle</button>
          {draw && <button type="button" className="bks-dc-tool" onClick={() => setDraw(null)}>Newest</button>}
          <Link className="bks-dc-tool" to={`/books/discover/${encodeURIComponent(id)}`}>See all{total ? ` ${total}` : ''} →</Link>
        </span>}
      </header>
      <ol className="bks-dc-row">
        {shown.map(item => <li key={item.key}><BookTile item={item} onOpen={onOpen} /></li>)}
      </ol>
      <div className="bks-dc-ledge" aria-hidden="true" />
    </section>
  );
}

// One shelf per section with tabs on its wooden header (user, 2026-12-04: ten full-width shelves made a long page).
// The tab chosen lives in the address (?prizes=…, ?reads=…), so coming back from See all keeps it.
function TabbedShelf({ name, label, list, onOpen, params, setParams }) {
  const chosen = list.find(t => t.id === params.get(name)) || list[0];
  if (!chosen) return null;
  const choose = id => { const p = new URLSearchParams(params); if (id === list[0].id) p.delete(name); else p.set(name, id); setParams(p, { replace: true, preventScrollReset: true }); };
  return <Shelf key={chosen.id} id={chosen.id} total={chosen.total} title={chosen.label} note={chosen.note} items={chosen.items} onOpen={onOpen} flavour={chosen.flavour}
    tabs={list.length > 1 ? { label, list } : null} onTab={choose} />;
}

const SECTIONS = [['prizes', 'Prize winners'], ['screen', 'On screen'], ['reads', 'Widely read']];
const PRIZE_TAB = { sf_fantasy: 'Sci-fi & fantasy', literary: 'Literary', crime: 'Crime & mystery', horror: 'Horror', nonfiction: 'Non-fiction' };
const READ_TAB = { 'best-fiction': 'NYT Fiction', 'best-nonfiction': 'NYT Non-fiction', 'hc-most-read': 'Hardcover Most Read', gutenberg: 'Gutenberg Classics' };
const FLAVOUR = { 'best-fiction': 'best', 'best-nonfiction': 'best', 'hc-most-read': 'popular', gutenberg: 'classic' };

function BookshopWindow({ lists, onOpen }) {
  const [chosen, setChosen] = useState(null);
  // Rotate across shelves so that a large prize list cannot crowd out film or best sellers.
  const picks = new Map();
  for (let i = 0; lists.some(list => i < list.length); i++) {
    for (const list of lists) {
      const book = list[i];
      if (book && !picks.has(book.key)) picks.set(book.key, book);
    }
  }
  const books = [...picks.values()];
  const index = Math.max(0, books.findIndex(book => book.key === chosen));
  const book = books[index];
  return <header className="bks-dc-window">
    <div className="bks-dc-sign">
      <h1>Discover</h1>
      <p>Find your next book beyond the library.</p>
    </div>
    {book && <div className="bks-dc-pick">
      <button className="bks-dc-window-cover" aria-label={'View details for ' + book.title} onClick={() => onOpen(book)}>
        <Jacket key={book.key} item={book} />
      </button>
      <div className="bks-dc-pick-copy">
        <div aria-live="polite">
          <small>{tagOf(book)}</small>
          <h2>{book.title}</h2>
          <p>{book.authors?.join(', ')}</p>
          {book.blurb && <p className="bks-dc-excerpt">{book.blurb}</p>}
        </div>
        <div className="bks-dc-pick-actions">
          <button onClick={() => onOpen(book)}>Book details</button>
          {books.length > 1 && <button onClick={() => setChosen(books[(index + 1) % books.length].key)}>Another pick <span aria-hidden="true">→</span></button>}
        </div>
      </div>
    </div>}
  </header>;
}

// The search: a box, a Mood and a Genre drop-down, and the books found (60 at a time).
function DiscoverSearch({ q, setQ, onOpen }) {
  const [text, setText] = useState(q);
  const [found, setFound] = useState(null), [chips, setChips] = useState(null), [more, setMore] = useState(false);
  useEffect(() => { setText(q); }, [q]);
  useEffect(() => { getJson('/api/bookshelf/discover/search').then(d => setChips(d.suggestions), () => {}); }, []);
  // Typing settles for a moment before the address (and the search) follows.
  useEffect(() => { const t = setTimeout(() => { if (text.trim() !== q) setQ(text.trim()); }, 350); return () => clearTimeout(t); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!q) { setFound(null); return undefined; }
    let live = true;
    getJson(`/api/bookshelf/discover/search?q=${encodeURIComponent(q)}`).then(d => { if (live) setFound(d); }, e => { if (live) setFound({ error: e.message, items: [] }); });
    return () => { live = false; };
  }, [q]);
  async function loadMore() {
    setMore(true);
    try { const d = await getJson(`/api/bookshelf/discover/search?q=${encodeURIComponent(q)}&offset=${found.items.length}`); setFound(cur => ({ ...d, items: [...cur.items, ...d.items] })); } catch { /* try again */ }
    setMore(false);
  }
  // A drop-down searches that mood or genre only ("mood:dark"); typed words also search titles and authors.
  const pick = (field, v) => { const term = v ? `${field}:${v}` : ''; setText(term); setQ(term); };
  const chosen = field => { const m = new RegExp(`^${field}:(.+)$`, 'i').exec(q); return m ? m[1] : ''; };
  const menu = (field, label, list) => (list?.length > 0 || chosen(field)) && (
    <select aria-label={label} value={chosen(field)} onChange={e => pick(field, e.target.value)}>
      <option value="">{label}</option>
      {chosen(field) && !(list || []).some(x => x.value === chosen(field)) && <option value={chosen(field)}>{chosen(field)}</option>}
      {(list || []).map(x => <option key={x.value} value={x.value}>{x.value} ({x.n})</option>)}
    </select>);
  return (
    <section className="bks-dc-search" aria-label="Search Discover">
      <div className="bks-dc-searchbox">
        <input type="search" value={text} onChange={e => setText(e.target.value)} placeholder="Search moods, genres, titles, authors…" aria-label="Search Discover" />
        {menu('mood', 'Mood', chips?.moods)}
        {menu('genre', 'Genre', chips?.genres)}
        {text && <button type="button" className="bks-dc-tool" onClick={() => { setText(''); setQ(''); }}>Clear</button>}
      </div>
      {q && (!found ? <BkLoading label="Searching…" /> : found.error ? <BkError>{found.error}</BkError> : !found.items.length
        ? <BkEmpty title="Nothing found">Moods and genres come from Hardcover and fill in as Discover looks books up.</BkEmpty>
        : <>
          <p className="bks-dc-count" role="status">{found.total} book{found.total === 1 ? '' : 's'} for “{q.replace(/^(mood|genre):\s*/i, '')}”</p>
          <ol className="bks-dc-grid">{found.items.map(item => <li key={item.key}><BookTile item={item} onOpen={onOpen} /></li>)}</ol>
          {found.items.length < found.total && <p className="bks-dc-more"><button type="button" className="bks-btn" disabled={more} onClick={loadMore}>{more ? 'Loading…' : `Load more (${found.total - found.items.length} left)`}</button></p>}
        </>)}
    </section>
  );
}

export default function DiscoverPage({ canDownload = false }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [open, setOpen] = useState(null);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const setQ = v => { const p = new URLSearchParams(params); if (v) p.set('q', v); else p.delete('q'); setParams(p, { replace: true, preventScrollReset: true }); };
  const [requested, addRequested] = useRequested(data?.requested);
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setError('');
    try { setData(await getJson('/api/bookshelf/discover')); } catch (e) { if (!quiet) setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const reload = useCallback(() => load(true), [load]);
  useCoverCheck(data, reload);

  if (error) return <div className="bks-wrap bks-dc"><BkTitle title="Discover" icon="compass" /><BkError onRetry={() => load()}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap bks-dc"><BkTitle title="Discover" icon="compass" /><BkLoading label="Finding books…" /></div>;
  const s = data.sections || {}, totals = data.totals || {};
  const reads = s.reads || [];
  const counts = { prizes: (s.prizes || []).reduce((n, g) => n + g.items.length, 0), screen: (s.screen || []).length, reads: reads.reduce((n, r) => n + r.items.length, 0) };
  const none = !counts.prizes && !counts.screen && !counts.reads;
  const category = params.get('category');
  const available = SECTIONS.filter(([key]) => counts[key]);
  const active = available.some(([key]) => key === category) ? category : 'all';
  const includes = key => active === 'all' || active === key;
  const prizes = includes('prizes') ? (s.prizes || []).map(group => group.items) : [];
  const widely = includes('reads') ? reads.map(r => r.items) : [];
  const lists = [prizes[0] || [], includes('screen') ? s.screen || [] : [], ...widely, ...prizes.slice(1)];
  function filter(key) {
    const next = new URLSearchParams(params);
    if (key === 'all') next.delete('category');
    else next.set('category', key);
    setParams(next, {replace:true, preventScrollReset:true});
  }
  return (
    <div className="bks-wrap bks-dc">
      <BookshopWindow lists={lists} onOpen={setOpen} />
      <DiscoverSearch q={q} setQ={setQ} onOpen={setOpen} />
      {!q && <>
        {!none && <div className="bks-dc-categories" role="group" aria-label="Filter Discover">
          {[['all','All'], ...available].map(([key,label]) =>
            <button type="button" key={key} aria-pressed={active === key} onClick={() => filter(key)}>{label}</button>)}
          {data.pending > 0 && <span className="bks-dc-pending" role="status">Fetching covers…</span>}
        </div>}
        {none && <BkEmpty title="Nothing to suggest">The library has every book Discover knows about.</BkEmpty>}

        {includes('prizes') && counts.prizes > 0 && <section id="dc-prizes" className="bks-dc-section">
          <h2 className="bks-dc-banner"><span>Prize winners</span></h2>
          <TabbedShelf name="prizes" label="Kind of prize" params={params} setParams={setParams} onOpen={setOpen}
            list={s.prizes.map(g => ({ id: g.id, tab: PRIZE_TAB[g.key] || g.label, label: g.label, total: g.total, items: g.items, flavour: 'prize' }))} />
        </section>}

        {includes('screen') && counts.screen > 0 && <section id="dc-screen" className="bks-dc-section">
          <h2 className="bks-dc-banner"><span>On screen</span></h2>
          <Shelf id="screen" total={totals.screen} title="Read it before (or after) you watch" note="Films and series of the last few years" items={s.screen} onOpen={setOpen} flavour="screen" />
        </section>}

        {includes('reads') && counts.reads > 0 && <section id="dc-reads" className="bks-dc-section">
          <h2 className="bks-dc-banner"><span>Widely read</span></h2>
          <TabbedShelf name="reads" label="Widely read lists" params={params} setParams={setParams} onOpen={setOpen}
            list={reads.map(r => ({ id: r.id, tab: READ_TAB[r.id] || r.label, label: r.label, note: r.note, total: r.total, items: r.items, flavour: FLAVOUR[r.id] || 'best' }))} />
        </section>}
      </>}

      {open && <BookCard item={open} canDownload={canDownload} onClose={() => setOpen(null)}
        requested={requested.has(String(open.title).toLowerCase())} onRequested={addRequested} />}
    </div>
  );
}
