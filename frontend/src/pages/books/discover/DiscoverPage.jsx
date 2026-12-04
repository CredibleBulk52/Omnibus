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
// and See all (the full list with filters: DiscoverShelfPage).

// A shelf: its heading, Shuffle / Newest, See all, and the row of books on a wooden ledge.
function Shelf({ id, title, note, items, total, onOpen, flavour }) {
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
        <h3>{title}</h3>{note && <p>{draw ? 'A random draw from the whole list' : note}</p>}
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

const SECTIONS = [['prizes', 'Prize winners'], ['screen', 'On screen'], ['bestsellers', 'Best sellers']];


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

export default function DiscoverPage({ canDownload = false }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [open, setOpen] = useState(null);
  const [params, setParams] = useSearchParams();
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
  const counts = { prizes: (s.prizes || []).reduce((n, g) => n + g.items.length, 0), screen: (s.screen || []).length,
    bestsellers: (s.bestsellers?.fiction || []).length + (s.bestsellers?.nonfiction || []).length };
  const none = !counts.prizes && !counts.screen && !counts.bestsellers;
  const category = params.get('category');
  const available = SECTIONS.filter(([key]) => counts[key]);
  const active = available.some(([key]) => key === category) ? category : 'all';
  const includes = key => active === 'all' || active === key;
  const prizes = includes('prizes') ? (s.prizes || []).map(group => group.items) : [];
  const best = includes('bestsellers') ? [s.bestsellers?.fiction || [], s.bestsellers?.nonfiction || []] : [];
  const lists = [prizes[0] || [], includes('screen') ? s.screen || [] : [], ...best, ...prizes.slice(1)];
  function filter(key) {
    const next = new URLSearchParams(params);
    if (key === 'all') next.delete('category');
    else next.set('category', key);
    setParams(next, {replace:true, preventScrollReset:true});
  }
  return (
    <div className="bks-wrap bks-dc">
      <BookshopWindow lists={lists} onOpen={setOpen} />
      {!none && <div className="bks-dc-categories" role="group" aria-label="Filter Discover">
        {[['all','All'], ...available].map(([key,label]) =>
          <button type="button" key={key} aria-pressed={active === key} onClick={() => filter(key)}>{label}</button>)}
        {data.pending > 0 && <span className="bks-dc-pending" role="status">Fetching covers…</span>}
      </div>}
      {none && <BkEmpty title="Nothing to suggest">The library has every book Discover knows about.</BkEmpty>}

      {includes('prizes') && counts.prizes > 0 && <section id="dc-prizes" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>Prize winners</span></h2>
        {s.prizes.map(g => <Shelf key={g.key} id={g.id} total={g.total} title={g.label} items={g.items} onOpen={setOpen} flavour="prize" />)}
      </section>}

      {includes('screen') && counts.screen > 0 && <section id="dc-screen" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>On screen</span></h2>
        <Shelf id="screen" total={totals.screen} title="Read it before (or after) you watch" note="Films and series of the last few years" items={s.screen} onOpen={setOpen} flavour="screen" />
      </section>}

      {includes('bestsellers') && counts.bestsellers > 0 && <section id="dc-bestsellers" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>Best sellers</span></h2>
        <Shelf id="best-fiction" total={totals['best-fiction']} title="Fiction number ones" note="The New York Times list, newest first" items={s.bestsellers.fiction} onOpen={setOpen} flavour="best" />
        <Shelf id="best-nonfiction" total={totals['best-nonfiction']} title="Non-fiction number ones" note="The New York Times list, newest first" items={s.bestsellers.nonfiction} onOpen={setOpen} flavour="best" />
      </section>}

      {open && <BookCard item={open} canDownload={canDownload} onClose={() => setOpen(null)}
        requested={requested.has(String(open.title).toLowerCase())} onRequested={addRequested} />}
    </div>
  );
}
