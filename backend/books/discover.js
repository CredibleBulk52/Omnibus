'use strict';
// ─── Books: Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// Books NOT in the library, from what Omnibus already keeps (no AI):
//   prizes     award winners (data/book_awards.json + the monthly updates), one shelf per award group, the groups
//              the library already holds most winners of first; newest first; a book's awards together.
//   screen     films and TV of the last few years (the weekly Wikidata list) based on books not in the library (not
//              comics, manga, games or legends: adaptations.js isBook).
//   bestsellers New York Times number-one books of this year and last (bestsellers.js), fiction and nonfiction.
// The Fiction library shows fiction, the Non-fiction library non-fiction (prizes by group, best sellers by list).
// A book counts as in the library when a book there has the same title (or the part before a subtitle) and an author
// with the same surname — the same test as Top Shelf's.
//
// Covers and blurbs (user: from Hardcover, cached): each book is looked up once on Hardcover by title and author (the
// same source and token as the lookups; the lookup lane spaces the requests) and the answer kept in
// book_discover_meta — found for 60 days, not found for 14. Books not looked up yet are named in `pending`; a slow
// background pass asks for up to 30 of them each time the page is opened and every 5 minutes on its own.
// Until then the page draws a cloth binding.
//
// GET /api/bookshelf/discover → { library, sections: { prizes: [{ key, label, items }], screen: [items],
//   bestsellers: { fiction: [items], nonfiction: [items] } }, pending, requested: [lowercased titles] }
// item: { key, title, authors, year, cover, blurb, hardcover: url|null, awards?: [{ short, name, year }],
//   adaptations?: [{ title, kind, year }], weeks?, firstWeek?, kind? }
const { titleKey, surname, mainPart } = require('./topShelf');
const { synopsisOf } = require('./bookCards');
const { isBook } = require('./adaptations');

const PER_SHELF = 24, SCREEN_YEARS = 4, ASK_EACH_VISIT = 30, FILL_MINUTES = 5;
// Wikidata's disambiguation after a title ("La bola negra (play)", "Dune (novel)"): not part of the book's name, and it
// keeps Hardcover from finding the book.
const plainTitle = t => String(t || '').replace(/\s*\((?:[^()]*\b(?:novel|novella|novels|play|book|books|story|stories|poem|memoir|series|trilogy|comic|short story collection)\b[^()]*)\)\s*$/i, '').trim() || String(t || '');
const FOUND_DAYS = 60, MISSING_DAYS = 14, FAILED_DAYS = 1, MAX_FAILS = 3;
// Errors that stop a pass (nothing would work until they clear): no token, a refused token, Hardcover down or limiting.
const STOPS = /token|answered (?:401|403|429|5\d\d)|Could not reach/i;
const GROUP_LABEL = { sf_fantasy: 'Science fiction & fantasy prize winners', horror: 'Horror prize winners', crime: 'Crime & mystery prize winners',
  literary: 'Literary prize winners', nonfiction: 'Non-fiction prize winners' };
const keyOf = (title, authors) => `${titleKey(mainPart(title))}|${surname((authors || [])[0] || '')}`;

function createDiscover({ db, topShelf, adaptations = null, bestsellers = null, hardcover = null, logger = null, now = () => new Date(), auto = true }) {
  db.exec('CREATE TABLE IF NOT EXISTS book_discover_meta (key TEXT PRIMARY KEY, data TEXT, found INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL)');
  const metaOf = db.prepare('SELECT data, found, fetched_at FROM book_discover_meta WHERE key = ?');
  const putMeta = db.prepare('INSERT OR REPLACE INTO book_discover_meta (key, data, found, fetched_at) VALUES (?, ?, ?, ?)');

  // The library's books by title key → [Set of author surnames] (optionally one library).
  function libraryIndex(lib) {
    const books = db.prepare(`SELECT id, title FROM books ${lib ? 'WHERE library_id = ?' : ''}`).all(...(lib ? [lib] : []));
    const names = new Map();
    for (const r of db.prepare(`SELECT c.book_id, p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.role IN ('author', 'editor')`).iterate())
      (names.get(r.book_id) || names.set(r.book_id, new Set()).get(r.book_id)).add(surname(r.name));
    const idx = new Map();
    for (const b of books) for (const k of new Set([titleKey(b.title), titleKey(mainPart(b.title))])) (idx.get(k) || idx.set(k, []).get(k)).push(names.get(b.id) || new Set());
    return idx;
  }
  // In the whole library, not just the chosen one: a book owned in Fiction is not "missing" from Non-fiction.
  const owns = (idx, title, authors) => {
    const sn = (authors || []).map(surname).filter(Boolean);
    return [titleKey(title), titleKey(mainPart(title))].some(k => (idx.get(k) || []).some(set => sn.some(n => set.has(n))));
  };
  // found: 1 found, 0 not found, -1 the search failed for this book (asked again the next day).
  const fresh = row => row && Date.now() - row.fetched_at < (row.found > 0 ? FOUND_DAYS : row.found < 0 ? FAILED_DAYS : MISSING_DAYS) * 86400000;
  function withMeta(item, pending) {
    const row = metaOf.get(item.key);
    if (!fresh(row)) pending.push(item);
    const m = row?.found > 0 ? JSON.parse(row.data) : null;
    return { ...item, cover: m?.cover || null, blurb: m?.blurb || null, hardcover: m?.url || null, readers: m?.readers ?? null };
  }

  let asking = false;
  // Hardcover by title and author → the record with the same title (or the part before a subtitle) and an author of
  // the same surname, the most read of those.
  async function ask(items) {
    if (asking || !hardcover) return;
    asking = true;
    let fails = 0;
    try {
      for (const it of items.slice(0, ASK_EACH_VISIT)) {
        let hits = [];
        try {
          hits = await hardcover.search({ title: it.title, author: (it.authors || [])[0] || '', limit: 5 });
          const err = hits.find(h => h.error);
          if (err) throw new Error(err.error);
        } catch (e) {
          // No token, a limit or an outage: stop, and remember nothing (the books are asked about next time).
          if (STOPS.test(e.message)) { logger?.warn?.('books-discover', 'Hardcover could not be asked; covers wait', { error: e.message }); break; }
          // One book's search failed (Hardcover: "Search failed. Please try again."): that book again tomorrow, the
          // rest now; a few in a row and the pass stops.
          putMeta.run(it.key, null, -1, Date.now());
          if (++fails >= MAX_FAILS) { logger?.warn?.('books-discover', `Hardcover's search failed for ${fails} books in a row; covers wait`, { error: e.message, title: it.title }); break; }
          continue;
        }
        fails = 0;
        const sn = new Set((it.authors || []).map(surname));
        const want = new Set([titleKey(it.title), titleKey(mainPart(it.title))]);
        const best = hits.filter(h => (want.has(titleKey(h.title)) || want.has(titleKey(mainPart(h.title)))) && (h.authors || []).some(a => sn.has(surname(a.name))))
          .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))[0];
        const data = best ? { cover: /^https:\/\//.test(best.coverUrl || '') ? best.coverUrl : null, blurb: synopsisOf(best.description, 900), url: best.url || null,
          readers: best.popularity || null, year: best.firstPublished || null } : null;
        putMeta.run(it.key, data ? JSON.stringify(data) : null, data ? 1 : 0, Date.now());
      }
    } finally { asking = false; }
  }

  function page(lib, userId) {
    const library = lib ? db.prepare('SELECT id, name, kind FROM book_libraries WHERE id = ?').get(lib) || null : null;
    const kind = library?.kind === 'fiction' || library?.kind === 'nonfiction' ? library.kind : null;
    const idx = libraryIndex(null);
    const pending = [];

    // Prize winners not in the library, merged per book.
    const byBook = new Map();
    for (const r of topShelf.awardRows()) {
      if (r.result !== 'won' || r.names === 'series' || !r.title || !(r.authors || []).length) continue;
      if (kind === 'fiction' && r.group === 'nonfiction') continue;
      if (kind === 'nonfiction' && r.group !== 'nonfiction') continue;
      if (owns(idx, r.title, r.authors)) continue;
      const k = keyOf(r.title, r.authors);
      const it = byBook.get(k) || byBook.set(k, { key: k, title: r.title, authors: r.authors, year: r.year, group: r.group, awards: [] }).get(k);
      if (!it.awards.some(a => a.award === r.award && a.year === r.year)) it.awards.push({ award: r.award, short: r.short, name: r.name, year: r.year });
      if (r.year > it.year) it.year = r.year;
    }
    // The groups the library already holds most winners of come first (Top Shelf's count), then the usual order.
    const held = new Map();
    try { for (const g of topShelf.page(lib, userId).groups) held.set(g.key, g.entries.length); } catch { /* none */ }
    const order = ['sf_fantasy', 'literary', 'crime', 'horror', 'nonfiction'];
    const prizes = order.map(key => ({ key, label: GROUP_LABEL[key],
      items: [...byBook.values()].filter(i => i.group === key).sort((a, b) => b.year - a.year || b.awards.length - a.awards.length || a.title.localeCompare(b.title))
        .slice(0, PER_SHELF).map(({ group, ...i }) => withMeta(i, pending)) }))
      .filter(g => g.items.length).sort((a, b) => (held.get(b.key) || 0) - (held.get(a.key) || 0) || order.indexOf(a.key) - order.indexOf(b.key));

    // On screen: recent films and TV of books not in the library; a book once, its adaptations together.
    const since = now().getUTCFullYear() - SCREEN_YEARS;
    const screenBy = new Map();
    for (const a of adaptations?.current() || []) {
      const title = plainTitle(a.book.title);
      if (!a.year || a.year < since || !(a.authors || []).length || isBook(a.book.types) === false || owns(idx, title, a.authors)) continue;
      const k = keyOf(title, a.authors);
      const it = screenBy.get(k) || screenBy.set(k, { key: k, title, authors: a.authors, year: a.year, wikis: 0, adaptations: [] }).get(k);
      it.adaptations.push({ title: a.title, kind: a.kind, year: a.year });
      it.year = Math.max(it.year, a.year); it.wikis = Math.max(it.wikis, a.wikis || 0);
    }
    const screen = [...screenBy.values()].sort((a, b) => b.year - a.year || b.wikis - a.wikis).slice(0, 36)
      .map(({ wikis, ...i }) => withMeta({ ...i, adaptations: i.adaptations.sort((x, y) => (y.year || 0) - (x.year || 0)) }, pending));

    // Best sellers: number ones not in the library, newest first.
    const best = { fiction: [], nonfiction: [] };
    for (const b of [...(bestsellers?.current() || [])].sort((x, y) => String(y.firstWeek).localeCompare(String(x.firstWeek)))) {
      if (kind && b.kind !== kind) continue;
      if (owns(idx, b.title, b.authors) || best[b.kind].length >= PER_SHELF) continue;
      best[b.kind].push(withMeta({ key: keyOf(b.title, b.authors), title: b.title, authors: b.authors, year: Number(String(b.firstWeek).slice(0, 4)) || b.year,
        weeks: b.weeks, firstWeek: b.firstWeek, kind: b.kind }, pending));
    }

    const requested = (() => { try { return db.prepare("SELECT lower(title) AS t FROM book_requests WHERE user_id = ? AND status = 'open'").all(String(userId || '')).map(r => r.t); } catch { return []; } })();
    const missing = [...new Map(pending.map(p => [p.key, p])).values()];
    if (auto && missing.length) ask(missing).catch(() => {});
    return { library: library ? { id: library.id, name: library.name } : null, sections: { prizes, screen, bestsellers: best }, pending: missing.length, requested };
  }
  // Covers fill in without anyone visiting (2026-12-04, user: coverage): every few minutes the books still to look up
  // are asked about, 30 at a time through the lookup lane. All libraries' books are in the unfiltered page.
  function startTimer() {
    const tick = () => { try { page(null, null); } catch (e) { logger?.warn?.('books-discover', 'Cover pass failed', { error: e.message }); } };
    const first = setTimeout(tick, 3 * 60 * 1000); first.unref?.();
    const t = setInterval(tick, FILL_MINUTES * 60 * 1000); t.unref?.();
  }
  return { page, ask, keyOf, startTimer };
}

function registerDiscover({ app, db, requireAuth, libOf, topShelf, adaptations, bestsellers, hardcover, logger }) {
  const D = createDiscover({ db, topShelf, adaptations, bestsellers, hardcover, logger });
  if (process.env.NODE_ENV !== 'test') D.startTimer();
  app.get('/api/bookshelf/discover', requireAuth, (req, res) => {
    try { res.json(D.page(libOf(req), req.user?.sub || req.user?.id)); }
    catch (e) { logger?.error?.('books-discover', 'Discover failed', { error: e.message }); res.status(500).json({ error: 'Discover could not be built' }); }
  });
  return D;
}

module.exports = { registerDiscover, createDiscover, plainTitle };
