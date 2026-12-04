import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import { BkTitle, BkLoading, BkError, BkEmpty } from '../ui';
import { BookTile, BookCard, useCoverCheck, useRequested } from './discoverParts';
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

export default function DiscoverPage({ canDownload = false }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [open, setOpen] = useState(null);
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
  return (
    <div className="bks-wrap bks-dc">
      <BkTitle title="Discover" eyebrow={data.library?.name || null} icon="compass"
        note="Books the library does not have yet: prize winners, stories on screen, and the best sellers." />
      <nav className="bks-dc-jump" aria-label="Discover sections">
        {SECTIONS.filter(([k]) => counts[k]).map(([k, label]) => <a key={k} href={`#dc-${k}`}>{label}</a>)}
        {data.pending > 0 && <span className="bks-dc-pending" role="status">Fetching covers…</span>}
      </nav>
      {none && <BkEmpty title="Nothing to suggest">The library has every book Discover knows about.</BkEmpty>}

      {counts.prizes > 0 && <section id="dc-prizes" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>Prize winners you don't have</span></h2>
        {s.prizes.map(g => <Shelf key={g.key} id={g.id} total={g.total} title={g.label} items={g.items} onOpen={setOpen} flavour="prize" />)}
      </section>}

      {counts.screen > 0 && <section id="dc-screen" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>On screen</span></h2>
        <Shelf id="screen" total={totals.screen} title="Read it before (or after) you watch" note="Films and series of the last few years" items={s.screen} onOpen={setOpen} flavour="screen" />
      </section>}

      {counts.bestsellers > 0 && <section id="dc-bestsellers" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>Best sellers</span></h2>
        <Shelf id="best-fiction" total={totals['best-fiction']} title="Fiction number ones" note="The New York Times list, newest first" items={s.bestsellers.fiction} onOpen={setOpen} flavour="best" />
        <Shelf id="best-nonfiction" total={totals['best-nonfiction']} title="Non-fiction number ones" note="The New York Times list, newest first" items={s.bestsellers.nonfiction} onOpen={setOpen} flavour="best" />
      </section>}

      {open && <BookCard item={open} canDownload={canDownload} onClose={() => setOpen(null)}
        requested={requested.has(String(open.title).toLowerCase())} onRequested={addRequested} />}
    </div>
  );
}
