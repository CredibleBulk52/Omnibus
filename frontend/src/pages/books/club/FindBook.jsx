import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getJson } from '../booksApi';
import { booksLayer } from '../shelf/BookMenu';
import { Jacket } from '../discover/discoverParts';
import Nominate from './Nominate';
import { useClubSummary } from './NominateButton';
import { accountSide } from '../../../components/sideChoice';

// ─── Find a book to nominate (2026-12-05, user: "a search modal for finding books for book club in the book club
// page") ───
// One box searches the library (the books a member can open), the Comics side (series, Timeline events, Top Shelf runs,
// reading lists and Essentials; 2026-12-05, one club across both sides) and Discover's catalogue (books the library
// lacks). Each result says whether the club already has it; the rest have Nominate, which opens the Nominate dialog.
const STATE = { pool: 'On the shelf', reading: 'The club’s read', read: 'Read by the club' };
const COMIC_KINDS = { series: 'Series', event: 'Timeline event', run: 'Great run', list: 'Reading list' };
const SHOW = 15;
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// A result's cover, or a cloth jacket when it has none (or it fails to load).
function Thumb({ src, item }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? <img className="bks-cover" src={src} alt="" loading="lazy" onError={() => setFailed(true)} /> : <Jacket item={item} />;
}

export default function FindBook({ pool, left, onClose }) {
  const club = useClubSummary();
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);   // { library: [], wider: [] } | null
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(null);     // { bookId?, item?, title }
  const box = useRef(null), seq = useRef(0), picking = useRef(false);
  picking.current = !!pick;
  useEffect(() => {
    box.current?.querySelector('input')?.focus();
    const esc = e => { if (e.key === 'Escape' && !picking.current) onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound(null); setBusy(false); return undefined; }
    const n = ++seq.current;
    setBusy(true);
    const t = setTimeout(async () => {
      const enc = encodeURIComponent(term);
      // The search box's best title matches first, then every book whose title, author or series has the words.
      const comicsToo = accountSide() !== 'books';
      const [best, all, wide, comic] = await Promise.all([
        getJson(`/api/bookshelf/suggest?q=${enc}&limit=10`).catch(() => ({ results: [] })),
        getJson(`/api/bookshelf/books?q=${enc}`).catch(() => ({ books: [] })),
        getJson(`/api/bookshelf/discover/search?q=${enc}`).catch(() => ({ items: [] })),
        comicsToo ? fetch(`/api/search/suggest?q=${enc}`).then(r => (r.ok ? r.json() : { results: [] })).catch(() => ({ results: [] })) : { results: [] },
      ]);
      if (n !== seq.current) return;
      const seen = new Set(), library = [];
      for (const r of best.results || []) if (r.type === 'book' && !seen.has(r.id)) { seen.add(r.id); library.push({ bookId: r.id, title: r.label, sub: r.sub, thumb: r.thumb }); }
      for (const c of all.books || []) if (!seen.has(c.id)) { seen.add(c.id); library.push({ bookId: c.id, title: c.title, thumb: c.hasCover ? `/api/bookshelf/covers/${encodeURIComponent(c.id)}` : null,
        sub: [(c.authors || []).map(a => a.name).join(', '), c.series ? `${c.series.name}${c.series.position ? ` #${c.series.position}` : ''}` : '', c.year].filter(Boolean).join(' · ') }); }
      const comics = (comic.results || []).filter(r => COMIC_KINDS[r.type]).slice(0, 10)
        .map(r => ({ comic: { kind: r.type, id: String(r.id) }, title: r.label, sub: [r.type === 'list' && r.sub ? r.sub : COMIC_KINDS[r.type], r.type === 'list' ? '' : r.sub].filter(Boolean).join(' · '), thumb: r.thumb }));
      setFound({ library, comics, wider: (wide.items || []).slice(0, 8) });
      setBusy(false);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  // Books not in the library are matched to the pool by title.
  const wanted = new Set((pool || []).filter(e => e.type === 'wanted').map(e => norm(e.title)));
  const stateOf = r => (r.comic ? club?.comics?.[`${r.comic.kind}:${r.comic.id}`] : r.bookId ? club?.books?.[r.bookId] : wanted.has(norm(r.title)) ? 'pool' : null);
  const full = left <= 0;
  const row = (r, key) => {
    const state = stateOf(r);
    return (
      <li key={key} className={state ? 'is-club' : ''}>
        <Thumb src={r.thumb} item={r.item || { title: r.title, authors: [] }} />
        <div className="bkc-find-copy"><strong>{r.title}</strong>{r.sub && <span>{r.sub}</span>}</div>
        {state ? <span className="bkc-find-state">★ {STATE[state]}</span>
          : <button type="button" className="bks-btn" disabled={full} title={full ? 'Your share of the pool is full' : undefined}
            onClick={() => setPick(r.comic ? { comic: r.comic, title: r.title } : r.bookId ? { bookId: r.bookId, title: r.title } : { item: r.item, title: r.title })}>Nominate</button>}
      </li>
    );
  };
  const lib = found?.library || [], wider = found?.wider || [], comics = found?.comics || [];
  return createPortal(<>
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget && !pick) onClose(); }}>
      <div className="bks-dialog bks-dialog-wide bkc-find" role="dialog" aria-modal="true" aria-labelledby="bkc-find-title" ref={box}>
        <header className="bks-dialog-head">
          <div><p className="bks-eyebrow">{club?.name || 'The book club'}</p><h2 id="bkc-find-title">Find a book or comic to nominate</h2></div>
          <button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <input type="search" className="bkc-find-input" value={q} onChange={e => setQ(e.target.value)} placeholder="Title, author, series or event" aria-label="Search for a book or comic" />
        <p className="bks-note">{full ? 'Your share of the pool is full. Withdraw a book to nominate another.' : left === Infinity ? 'Nominate as many as you like.' : `You can nominate ${left} more.`}</p>
        <div className="bkc-find-results" aria-live="polite" aria-busy={busy}>
          {!found ? (q.trim().length >= 2 ? <p className="bks-note">Searching…</p> : null) : <>
            <h3 className="bkc-find-h">In the library</h3>
            {lib.length ? <ul className="bkc-find-list">{lib.slice(0, SHOW).map(r => row(r, r.bookId))}</ul>
              : <p className="bks-note">No book in the library matches.</p>}
            {lib.length > SHOW && <p className="bks-note">And {lib.length - SHOW} more. Add a word to narrow it down.</p>}
            {accountSide() !== 'books' && <>
              <h3 className="bkc-find-h">In Comics</h3>
              {comics.length ? <ul className="bkc-find-list">{comics.map(r => row(r, `${r.comic.kind}:${r.comic.id}`))}</ul>
                : <p className="bks-note">No series, event, run or list matches.</p>}
            </>}
            <h3 className="bkc-find-h">Not in the library yet</h3>
            {wider.length ? <ul className="bkc-find-list">{wider.map(it => row({ title: it.title, sub: [(it.authors || []).join(', '), it.year].filter(Boolean).join(' · '), item: it }, it.key))}</ul>
              : <p className="bks-note">Nothing more in Discover’s catalogue.</p>}
            {wider.length > 0 && <p className="bks-note">If the club picks one of these, someone will need to get a copy.</p>}
          </>}
        </div>
      </div>
    </div>
    {pick && <Nominate bookId={pick.bookId || null} item={pick.item || null} comic={pick.comic || null} title={pick.title} onClose={() => setPick(null)} />}
  </>, booksLayer());
}
