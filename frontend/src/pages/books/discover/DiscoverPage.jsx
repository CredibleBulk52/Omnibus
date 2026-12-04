import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import { clothFor } from '../BookCard';
import { BkTitle, BkLoading, BkError, BkEmpty } from '../ui';
import './discover.css';

// ─── Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// Books that are not in the library: prize winners (one shelf per kind of prize), books on screen lately, and the
// New York Times number ones. Covers and blurbs come from Hardcover, looked up once per book and kept (the server fills
// them in a few at a time, so the page asks again while some are pending). A book opens a card with why it is here,
// its blurb, and Want it (readers who may download: Downloads' search finds it and puts it on Wanted) or Request.
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const mainPart = s => String(s || '').split(/\s*[:(]\s*/)[0];
const KIND = { film: 'Film', tv: 'TV series' };
const kindName = k => KIND[k] || 'Screen';
// Covers still coming: ask again every 20 s while the count of books waiting goes down; stop after 3 asks with no
// progress (Hardcover down, or only books it cannot find left).
const SOURCE = { hardcover: 'Hardcover', openlibrary: 'Open Library', google: 'Google Books' };
const STALE_POLLS = 3, MAX_POLLS = 60;

function Jacket({ item }) {
  const [failed, setFailed] = useState(false);
  if (item.cover && !failed) return <img className="bks-cover bks-dc-img" src={item.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  const [a, b] = clothFor(item.title);
  return (
    <div className="bks-cover bks-cover-none bks-dc-img" style={{ '--cloth-a': a, '--cloth-b': b }} aria-hidden="true">
      <span className="bks-cn-title">{item.title}</span>
      {item.authors?.[0] && <span className="bks-cn-author">{item.authors[0]}</span>}
    </div>
  );
}

// The short line under a cover: the newest prize, the newest adaptation, or the weeks at number one.
function tagOf(item) {
  if (item.awards?.length) { const a = [...item.awards].sort((x, y) => y.year - x.year)[0]; return `${a.short} ${a.year}${item.awards.length > 1 ? ` +${item.awards.length - 1}` : ''}`; }
  if (item.adaptations?.length) { const a = item.adaptations[0]; return `${kindName(a.kind)} ${a.year || ''}`.trim(); }
  if (item.weeks) return `#1 · ${item.weeks} week${item.weeks === 1 ? '' : 's'}`;
  return '';
}

function Shelf({ title, note, items, onOpen, flavour }) {
  if (!items?.length) return null;
  return (
    <section className={`bks-dc-shelf bks-dc-${flavour}`} aria-label={title}>
      <header className="bks-dc-shelf-head"><h3>{title}</h3>{note && <p>{note}</p>}</header>
      <ol className="bks-dc-row">
        {items.map(item => (
          <li key={item.key}>
            <button type="button" className="bks-dc-book" onClick={() => onOpen(item)} aria-label={`${item.title} by ${(item.authors || []).join(', ')}`}>
              <Jacket item={item} />
              {tagOf(item) && <span className="bks-dc-tag">{tagOf(item)}</span>}
              <span className="bks-dc-title">{item.title}</span>
              <span className="bks-dc-author">{(item.authors || []).join(', ')}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="bks-dc-ledge" aria-hidden="true" />
    </section>
  );
}

// Want it (Downloads' search by title and author; the same title, not already in the library) or Request.
function GetIt({ item, canDownload, requested, onRequested }) {
  const [state, setState] = useState(requested ? 'requested' : 'idle');
  const [error, setError] = useState('');
  async function act(fn) { setState('busy'); setError(''); try { setState(await fn()); } catch (e) { setError(e.message); setState('idle'); } }
  if (state === 'wanted') return <p className="bks-dc-done" role="status">On Wanted. <Link to="/books/downloads?tab=wanted">Downloads</Link></p>;
  if (state === 'requested') return <p className="bks-dc-done" role="status">Requested. An admin will see it.</p>;
  if (state === 'owned') return <p className="bks-dc-done" role="status">Downloads says the library has this one already.</p>;
  if (state === 'none') return <p className="bks-dc-done" role="status">Downloads could not find this book. Try <Link to="/books/downloads">Downloads</Link> with other words.</p>;
  const author = (item.authors || [])[0] || '';
  const want = () => act(async () => {
    const r = await getJson(`/api/book-downloads/find?${new URLSearchParams({ title: mainPart(item.title), ...(author ? { author } : {}) })}`);
    const books = Array.isArray(r) ? r : r.books || [];
    const same = books.filter(b => norm(mainPart(b.title)) === norm(mainPart(item.title)));
    if (!same.length) return 'none';
    const pick = same.find(b => !b.owned);
    if (!pick) return 'owned';
    if (!pick.wanted) await post(`/api/book-downloads/${encodeURIComponent(pick.id)}/want`);
    return 'wanted';
  });
  const request = () => act(async () => { await post('/api/bookshelf/requests', { title: item.title, author, note: 'From Discover' }); onRequested?.(item.title); return 'requested'; });
  return (
    <div className="bks-dc-actions">
      {canDownload
        ? <button type="button" className="bks-btn bks-btn-primary" disabled={state === 'busy'} onClick={want}>{state === 'busy' ? 'Looking…' : 'Want it'}</button>
        : <button type="button" className="bks-btn bks-btn-primary" disabled={state === 'busy'} onClick={request}>{state === 'busy' ? 'Asking…' : 'Request it'}</button>}
      {error && <p className="bks-dc-error" role="alert">{error}</p>}
    </div>
  );
}

function BookCard({ item, onClose, canDownload, requested, onRequested }) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="bks-dc-modal">
      <button type="button" className="bks-dc-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <article className="bks-dc-card" role="dialog" aria-modal="true" aria-labelledby="bks-dc-card-title">
        <button ref={closeRef} type="button" className="bks-dc-close" aria-label="Close" onClick={onClose}>×</button>
        <div className="bks-dc-card-cover"><Jacket item={item} /></div>
        <div className="bks-dc-card-copy">
          <h2 id="bks-dc-card-title">{item.title}</h2>
          <p className="bks-dc-card-by">{(item.authors || []).join(', ')}</p>
          <ul className="bks-dc-why">
            {(item.awards || []).map(a => <li key={`${a.award}-${a.year}`}><span className="bks-dc-seal" aria-hidden="true">★</span>{a.name}, {a.year}</li>)}
            {(item.adaptations || []).map(a => <li key={`${a.title}-${a.year}`}><span className="bks-dc-seal" aria-hidden="true">▶</span>{kindName(a.kind)}: {a.title}{a.year ? ` (${a.year})` : ''}</li>)}
            {item.weeks ? <li><span className="bks-dc-seal" aria-hidden="true">#1</span>New York Times {item.kind === 'nonfiction' ? 'nonfiction' : 'fiction'} number one for {item.weeks} week{item.weeks === 1 ? '' : 's'}{item.firstWeek ? `, from ${new Date(`${item.firstWeek}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}` : ''}</li> : null}
          </ul>
          {item.blurb ? <p className="bks-dc-blurb">{item.blurb}</p> : <p className="bks-dc-blurb is-empty">No description yet.</p>}
          <GetIt item={item} canDownload={canDownload} requested={requested} onRequested={onRequested} />
          {item.link && <a className="bks-dc-hc" href={item.link} target="_blank" rel="noreferrer noopener">On {SOURCE[item.linkSource] || 'Hardcover'} ↗</a>}
        </div>
      </article>
    </div>
  );
}

const SECTIONS = [['prizes', 'Prize winners'], ['screen', 'On screen'], ['bestsellers', 'Best sellers']];

export default function DiscoverPage({ canDownload = false }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [open, setOpen] = useState(null);
  const [requested, setRequested] = useState(() => new Set());
  const polls = useRef({ n: 0, stale: 0, last: null });
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setError('');
    try {
      const d = await getJson('/api/bookshelf/discover');
      setData(d);
      setRequested(new Set(d.requested || []));
      return d;
    } catch (e) { if (!quiet) setError(e.message); return null; }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Covers still being looked up: ask again while they keep coming.
  useEffect(() => {
    const p = polls.current;
    if (data?.pending != null) { p.stale = p.last != null && data.pending >= p.last ? p.stale + 1 : 0; p.last = data.pending; }
    if (!data?.pending || p.n >= MAX_POLLS || p.stale >= STALE_POLLS) return undefined;
    const t = setTimeout(() => { p.n++; load(true); }, 20000);
    return () => clearTimeout(t);
  }, [data, load]);

  if (error) return <div className="bks-wrap bks-dc"><BkTitle title="Discover" icon="compass" /><BkError onRetry={() => load()}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap bks-dc"><BkTitle title="Discover" icon="compass" /><BkLoading label="Finding books…" /></div>;
  const s = data.sections || {};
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
        {s.prizes.map(g => <Shelf key={g.key} title={g.label} items={g.items} onOpen={setOpen} flavour="prize" />)}
      </section>}

      {counts.screen > 0 && <section id="dc-screen" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>On screen</span></h2>
        <Shelf title="Read it before (or after) you watch" note="Films and series of the last few years" items={s.screen} onOpen={setOpen} flavour="screen" />
      </section>}

      {counts.bestsellers > 0 && <section id="dc-bestsellers" className="bks-dc-section">
        <h2 className="bks-dc-banner"><span>Best sellers</span></h2>
        <Shelf title="Fiction number ones" note="The New York Times list, newest first" items={s.bestsellers.fiction} onOpen={setOpen} flavour="best" />
        <Shelf title="Non-fiction number ones" note="The New York Times list, newest first" items={s.bestsellers.nonfiction} onOpen={setOpen} flavour="best" />
      </section>}

      {open && <BookCard item={open} canDownload={canDownload} onClose={() => setOpen(null)}
        requested={requested.has(String(open.title).toLowerCase())} onRequested={t => setRequested(r => new Set([...r, String(t).toLowerCase()]))} />}
    </div>
  );
}
