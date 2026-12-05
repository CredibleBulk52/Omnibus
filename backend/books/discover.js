'use strict';
// ─── Books: Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// Books NOT in the library, from what Omnibus already keeps (no AI):
//   prizes     award winners (data/book_awards.json + the monthly updates), one shelf per award group, the groups
//              the library already holds most winners of first; newest first; a book's awards together.
//   screen     films and TV of the last few years (the weekly Wikidata list) based on books not in the library (not
//              comics, manga, games or legends: adaptations.js isBook).
//   reads      widely read: New York Times number ones since 1950 (bestsellers.js, fiction and nonfiction),
//              Hardcover Most Read (hardcoverPopular.js: the books the most Hardcover readers have read) and
//              Gutenberg Classics (gutenberg.js: well-known works with a free Project Gutenberg ebook).
// The Fiction library shows fiction, the Non-fiction library non-fiction (prizes by group, number ones by list,
// Hardcover's by its genres).
// A book counts as in the library when a book there has the same title (or the part before a subtitle) and an author
// with the same surname — the same test as Top Shelf's.
//
// Covers and blurbs (user: from Hardcover, cached): each book is looked up once (the same sources and token as the
// lookups; the lookup lane spaces the requests within each source's limit) and the answer kept in book_discover_meta —
// found for 60 days, not found for 14, a failed search for 1. Books not looked up yet are named in `pending`; a slow
// background pass asks about up to 30 of them each time the page is opened and every 5 minutes on its own. Until then
// the page draws a cloth binding. The order (user, 2026-12-04: more coverage):
//   1. Hardcover by title and author: the same title (or the part before a subtitle), an author of the same surname.
//   2. The title is a series' name (Wikidata's "Tales of Dunk and Egg", "Harry Potter"): a hit of that series, else
//      Hardcover's series by that name and author → its most read book.
//   3. Open Library, then Google Books, for whatever is still missing (cover, description), or everything when
//      Hardcover had nothing, failed, or cannot be asked (no token, its limit, an outage).
//
// Search (user, 2026-12-04: Hardcover's genres and moods, for Discover only): each lookup keeps the Hardcover record's
// genres, moods and tags; a background pass looks up every book Discover knows (not only the shelves' first 24), and
// GET /api/bookshelf/discover/search finds books by those, or by title and author, in what is kept (no request per
// search).
//
// GET /api/bookshelf/discover → { library, sections: { prizes: [{ id, key, label, total, items }], screen: [items],
//   reads: [{ id, label, note, total, items }] }, totals, pending, requested: [lowercased titles] }
// item: { key, title, authors, year, cover, blurb, link, linkSource, genres, moods, awards?: [{ short, name, year,
//   result }], adaptations?: [{ title, kind, year }], weeks?, firstWeek?, kind?, readers?, free?: { url, search } }
const { titleKey, surname, mainPart, seriesKey } = require('./topShelf');
const { looksForeign } = require('./language');
const { synopsisOf } = require('./bookCards');
const { isBook, TYPED_YEARS } = require('./adaptations');
const { bookUrl } = require('./gutenberg');

const PER_SHELF = 24, SCREEN_YEARS = 4, ASK_EACH_VISIT = 30, FILL_MINUTES = 2;
const READS = [['best-fiction', 'NYT number ones · Fiction', 'New York Times number-one fiction, newest first'],
  ['best-nonfiction', 'NYT number ones · Non-fiction', 'New York Times number-one non-fiction, newest first'],
  ['hc-most-read', 'Hardcover Most Read', 'The books the most Hardcover readers have read'],
  ['gutenberg', 'Gutenberg Classics', 'Well-known books, free from Project Gutenberg']];
const NONFICTION_GENRES = /^(non-?fiction|history|biography|memoir|autobiography|science|philosophy|self[- ]help|true crime|politics|economics|business|psychology|essays?)$/i;
// Wikidata's disambiguation after a title ("La bola negra (play)", "Dune (novel)"): not part of the book's name, and it
// keeps Hardcover from finding the book.
const plainTitle = t => String(t || '').replace(/\s*\((?:[^()]*\b(?:novel|novella|novels|play|book|books|story|stories|poem|memoir|series|trilogy|comic|short story collection)\b[^()]*)\)\s*$/i, '').trim() || String(t || '');
const FOUND_DAYS = 60, MISSING_DAYS = 14, FAILED_DAYS = 1, MAX_FAILS = 3;
// Looked-up books are asked about again spread over a month, not all on one day (2026-12-05: the first fill found
// 7,400 books in nine hours; all would have come due again together). A book's own spread, from its key.
const spreadDays = (key, span) => { let h = 0; for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % span; };
const { background } = require('./sources/lane');
// Errors that stop a pass (nothing would work until they clear): no token, a refused token, Hardcover down or limiting.
const STOPS = /token|answered (?:401|403|429|5\d\d)|Could not reach/i;
const GROUP_LABEL = { sf_fantasy: 'Science fiction & fantasy prize winners', horror: 'Horror prize winners', crime: 'Crime & mystery prize winners',
  literary: 'Literary prize winners', nonfiction: 'Non-fiction prize winners' };
// Surnames one letter apart (a typo in a source: Wikipedia's "Erin Flanigan" for Flanagan), when both are 5+ letters.
function nearName(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
// A book series in Wikidata's kinds (book or novel series, trilogy… cycle): a Discover entry that is a whole series.
const SERIES_TYPES = new Set(['Q277759', 'Q1667921', 'Q13593966', 'Q47068459', 'Q614101', 'Q52269333', 'Q2617970', 'Q867335', 'Q27888335', 'Q7725310']);
// Unfinished works (Wikidata Q108419088, e.g. Lorca's "La bola negra"): rarely a book anyone can get; not on screen.
const UNFINISHED = 'Q108419088';
const keyOf = (title, authors) => `${titleKey(mainPart(title))}|${surname((authors || [])[0] || '')}`;

function createDiscover({ db, topShelf, adaptations = null, bestsellers = null, mostRead = null, gutenberg = null, hardcover = null, openlibrary = null, google = null, logger = null, now = () => new Date(), auto = true }) {
  db.exec('CREATE TABLE IF NOT EXISTS book_discover_meta (key TEXT PRIMARY KEY, data TEXT, found INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL)');
  const metaOf = db.prepare('SELECT key, data, found, fetched_at FROM book_discover_meta WHERE key = ?');
  const putMeta = db.prepare('INSERT OR REPLACE INTO book_discover_meta (key, data, found, fetched_at) VALUES (?, ?, ?, ?)');
  // Books not found before a change to how books are found (the series and fallback steps, 2026-12-04; surnames one
  // letter off, the same day): asked again once per change.
  const RESOLVER = '#resolver-3';
  if (!metaOf.get(RESOLVER)) db.transaction(() => { db.exec('DELETE FROM book_discover_meta WHERE found <= 0'); putMeta.run(RESOLVER, null, 0, Date.now()); })();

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
  // found: 1 found, 0 not found, -1 the search failed for this book (asked again the next day). A book found before
  // genres and moods were kept (2026-12-04) is looked up again once, when Hardcover can be asked.
  const fresh = row => row && Date.now() - row.fetched_at < (row.found > 0 ? FOUND_DAYS + spreadDays(row.key, 30) : row.found < 0 ? FAILED_DAYS : MISSING_DAYS + spreadDays(row.key, 7)) * 86400000
    && !(row.found > 0 && hardcover && !String(row.data).includes('"genres"'));
  const metaData = row => { try { return row?.found > 0 ? JSON.parse(row.data) : null; } catch { return null; } };
  // An item with what its card shows: from the lookups' cache, or its own (Hardcover Most Read carries its own).
  function withMeta(item, pending) {
    if (item.own) { const { own, ...rest } = item; return { ...rest, ...own }; }
    const row = metaOf.get(item.key);
    if (pending && !fresh(row)) pending.push(item);
    const m = metaData(row);
    return { ...item, cover: m?.cover || null, blurb: m?.blurb || null, link: m?.url || null, linkSource: m?.url ? m.source || 'hardcover' : null,
      readers: item.readers ?? m?.readers ?? null, genres: m?.genres || [], moods: m?.moods || [], tags: m?.tags || [],
      series: m?.series || item.series || null };
  }

  const https = u => (/^https:\/\//.test(u || '') ? u : null);
  const pop = h => Number(h.popularity || h.readers || 0);
  // The most read, one with a cover first.
  // The same series, or one name the other's start ("The Enola Holmes Mysteries" and Hardcover's "Enola Holmes").
  const sameSeries = (a, b) => { const x = seriesKey(a), y = seriesKey(b); return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 6 && (x.startsWith(`${y} `) || y.startsWith(`${x} `)))); };
  const best = list => [...list].sort((a, b) => (!!https(b.coverUrl) - !!https(a.coverUrl)) || pop(b) - pop(a))[0] || null;

  // One book → { data, failed }: data { cover, blurb, url, source, readers, year } or null; failed when a source
  // could not answer (the book is asked about again the next day). state.hardcoverDown: stop asking Hardcover this pass.
  async function resolve(it, state) {
    const author = (it.authors || [])[0] || '';
    const sn = new Set((it.authors || []).map(surname));
    const want = new Set([titleKey(it.title), titleKey(mainPart(it.title))]);
    const sameTitle = h => want.has(titleKey(h.title)) || want.has(titleKey(mainPart(h.title)));
    const byAuthor = h => (h.authors || []).some(a => sn.has(surname(a.name)));
    // With the same title, a surname one letter off is the same author.
    const nearAuthor = h => (h.authors || []).some(a => [...sn].some(n => nearName(n, surname(a.name))));
    let got = null, failed = false, asSeries = null;
    if (hardcover && !state.hardcoverDown) {
      try {
        const hits = await hardcover.search({ title: it.title, author, limit: 5 });
        const err = hits.find(h => h.error);
        if (err) throw new Error(err.error);
        const mine = hits.filter(byAuthor);
        got = best(mine.filter(sameTitle)) || best(hits.filter(h => sameTitle(h) && nearAuthor(h)));
        if (!got) {
          got = best(mine.filter(h => (h.series || []).some(x => sameSeries(x.name, it.title))));
          if (got) asSeries = { name: (got.series || []).find(x => sameSeries(x.name, it.title))?.name || it.title };
        }
        if (!got && hardcover.findGroups) {
          const groups = (await hardcover.findGroups('series', mainPart(it.title))).filter(g => !g.foreign && sameSeries(g.name, it.title) && (!g.author || sn.has(surname(g.author))));
          const g = groups.sort((a, b) => b.readers - a.readers)[0];
          if (g) got = best((await hardcover.groupBooks('series', g.id)).filter(b => byAuthor(b) && !b.compilation && !b.duplicateOf && !looksForeign(b.title)));
          if (got) asSeries = { name: g.name };
        }
      } catch (e) {
        if (STOPS.test(e.message)) { state.hardcoverDown = e.message; logger?.warn?.('books-discover', 'Hardcover could not be asked; trying Open Library and Google Books', { error: e.message }); }
        else failed = true;
      }
    }
    // Hardcover's genres, moods and tags (a search hit's own lists; a series' book: its Genre tags).
    const doc = got?.raw?.search || {};
    const list = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.length <= 60).slice(0, 12) : []);
    let data = got ? { cover: https(got.coverUrl), blurb: synopsisOf(got.description, 900), url: got.url || null, source: 'hardcover', readers: pop(got) || null, year: got.firstPublished || null,
      genres: list(doc.genres || got.subjects), moods: list(doc.moods || got.moods), tags: list(doc.tags),
      // The title named a series (2026-12-05): its name as Hardcover has it, and the book shown for it.
      ...(asSeries ? { series: { ...asSeries, book: got.title } } : {}) } : null;
    // Hardcover refused: the pass stops here (2026-12-05: not Open Library and Google Books instead, which spent
    // Google's daily quota on covers for books nobody had asked about).
    // (Without a Hardcover token, or when it is unreachable, Open Library and Google Books still fill in.)
    if (state.hardcoverDown && /429|Too Many/i.test(state.hardcoverDown)) return { data: null, failed: true, down: true };
    // Open Library, then Google Books, for what is still missing.
    for (const [source, src] of [['openlibrary', openlibrary], ['google', google]]) {
      if (!src || (data?.cover && data?.blurb)) continue;
      try {
        let h = best((await src.search({ title: mainPart(it.title), author, limit: 5 })).filter(x => sameTitle(x) && nearAuthor(x)));
        if (!h) continue;
        if (!h.description && !data?.blurb && src.details) { try { h = await src.details(h); } catch { /* the cover alone */ } }
        data ||= { cover: null, blurb: null, url: null, source, readers: null, year: null, genres: [], moods: [], tags: [] };
        if (!data.cover && https(h.coverUrl)) data.cover = https(h.coverUrl);
        if (!data.blurb && h.description) data.blurb = synopsisOf(h.description, 900);
        if (!data.url && h.url) { data.url = h.url; data.source = source; }
        if (!data.year && h.firstPublished) data.year = Number(String(h.firstPublished).slice(0, 4)) || null;
      } catch { failed = true; }
    }
    if (data && !got && !data.cover && !data.blurb) data = null;
    return { data, failed: !data && (failed || !!state.hardcoverDown) };
  }

  let asking = false;
  // Background work (lane.js): the reader's own lookups go first, and Hardcover is asked at most 15 times a minute.
  const ask = items => background(() => askNow(items));
  async function askNow(items) {
    if (asking || !(hardcover || openlibrary || google)) return;
    if (hardcover?.resting?.()) return;   // Hardcover is refusing: wait for it
    asking = true;
    let fails = 0;
    const state = {};
    try {
      for (const it of items.slice(0, ASK_EACH_VISIT)) {
        // Hardcover out and nothing else to ask: stop, and remember nothing (the books are asked about next time).
        if (state.hardcoverDown && !openlibrary && !google) break;
        const { data, failed, down } = await resolve(it, state);
        if (down) break;   // nothing recorded: asked about on a later pass
        if (state.hardcoverDown && !openlibrary && !google) break;
        if (data) { putMeta.run(it.key, JSON.stringify(data), 1, Date.now()); fails = 0; continue; }
        // Looked up again (for genres and moods) and nothing this time: the cover and description found before stay.
        const prev = metaData(metaOf.get(it.key));
        if (prev) { putMeta.run(it.key, JSON.stringify({ genres: [], moods: [], tags: [], ...prev }), 1, Date.now()); continue; }
        // Not found anywhere: again in 14 days. A source failed: again tomorrow, the rest now; a few in a row stop the pass.
        putMeta.run(it.key, null, failed ? -1 : 0, Date.now());
        if (!failed) { fails = 0; continue; }
        if (++fails >= MAX_FAILS) { logger?.warn?.('books-discover', `Covers could not be looked up for ${fails} books in a row; they wait`, { title: it.title }); break; }
      }
    } finally { asking = false; }
  }

  // Everything Discover could show a reader, by shelf, before covers: 'prize-<group>' (every award row of a book, won
  // or not), 'screen' (adaptations of the last TYPED_YEARS years: the years whose books are known to be books),
  // 'best-fiction' and 'best-nonfiction' (a book's years at number one together), 'hc-most-read' and 'gutenberg'.
  // Books in the library are left out; a library's kind narrows them.
  function pools(lib) {
    // One library picked (a limited user's several: none named; libScope.js).
    const one = typeof lib === 'string' ? lib : null;
    const library = one ? db.prepare('SELECT id, name, kind FROM book_libraries WHERE id = ?').get(one) || null : null;
    const kind = library?.kind === 'fiction' || library?.kind === 'nonfiction' ? library.kind : null;
    const idx = libraryIndex(null);
    const shelves = new Map();
    const byBook = new Map();
    for (const r of topShelf.awardRows()) {
      if (r.names === 'series' || !r.title || !(r.authors || []).length || !GROUP_LABEL[r.group]) continue;
      if (kind === 'fiction' && r.group === 'nonfiction') continue;
      if (kind === 'nonfiction' && r.group !== 'nonfiction') continue;
      if (owns(idx, r.title, r.authors)) continue;
      const k = `${r.group}:${keyOf(r.title, r.authors)}`;
      const it = byBook.get(k) || byBook.set(k, { key: keyOf(r.title, r.authors), title: r.title, authors: r.authors, group: r.group, all: [] }).get(k);
      if (!it.all.some(a => a.award === r.award && a.year === r.year)) it.all.push({ award: r.award, short: r.short, name: r.name, year: r.year, result: r.result === 'won' ? 'won' : 'shortlisted' });
    }
    for (const key of Object.keys(GROUP_LABEL)) shelves.set(`prize-${key}`, { id: `prize-${key}`, kind: 'prize', group: key, label: GROUP_LABEL[key], items: [...byBook.values()].filter(i => i.group === key) });

    const since = now().getUTCFullYear() - TYPED_YEARS;
    const screenBy = new Map();
    for (const a of adaptations?.current() || []) {
      const title = plainTitle(a.book.title);
      if (!a.year || a.year < since || !(a.authors || []).length || isBook(a.book.types) === false || (a.book.types || []).includes(UNFINISHED) || owns(idx, title, a.authors)) continue;
      const k = keyOf(title, a.authors);
      const it = screenBy.get(k) || screenBy.set(k, { key: k, title, authors: a.authors, year: a.year, wikis: 0, adaptations: [],
        ...((a.book.types || []).some(t => SERIES_TYPES.has(t)) ? { series: { name: title } } : {}) }).get(k);
      if (!it.adaptations.some(x => x.title === a.title && x.year === a.year)) it.adaptations.push({ title: a.title, kind: a.kind, year: a.year });
      it.year = Math.max(it.year, a.year); it.wikis = Math.max(it.wikis, a.wikis || 0);
    }
    shelves.set('screen', { id: 'screen', kind: 'screen', label: 'On screen', items: [...screenBy.values()].map(i => ({ ...i, adaptations: i.adaptations.sort((x, y) => (y.year || 0) - (x.year || 0)) }))
      .sort((a, b) => b.year - a.year || b.wikis - a.wikis) });

    // Number ones: a book at number one in several years is one book, its weeks added up; newest last week first.
    const best = { fiction: new Map(), nonfiction: new Map() };
    for (const b of bestsellers?.current() || []) {
      if ((kind && b.kind !== kind) || !best[b.kind] || !b.title || !(b.authors || []).length || owns(idx, b.title, b.authors)) continue;
      const k = keyOf(b.title, b.authors);
      const year = Number(String(b.firstWeek).slice(0, 4)) || b.year;
      const it = best[b.kind].get(k) || best[b.kind].set(k, { key: k, title: b.title, authors: b.authors, year, weeks: 0, firstWeek: b.firstWeek, kind: b.kind, years: [], last: '' }).get(k);
      it.weeks += b.weeks || 0;
      if (String(b.firstWeek) < String(it.firstWeek)) { it.firstWeek = b.firstWeek; it.year = year; }
      if (String(b.firstWeek) > it.last) it.last = String(b.firstWeek);
      if (!it.years.includes(year)) it.years.push(year);
    }
    const bestList = m => [...m.values()].sort((a, b) => b.last.localeCompare(a.last)).map(({ last, ...i }) => i);
    // Hardcover Most Read: its own cover, description, genres and moods; by Hardcover's genres for a library's kind.
    const kindOf = genres => ((genres || []).some(g => NONFICTION_GENRES.test(g)) ? 'nonfiction' : (genres || []).some(g => /^fiction$/i.test(g)) ? 'fiction' : null);
    const popular = (mostRead?.current() || []).filter(b => !owns(idx, b.title, b.authors) && (!kind || !kindOf(b.genres) || kindOf(b.genres) === kind))
      .map(b => ({ key: keyOf(b.title, b.authors), title: b.title, authors: b.authors, year: b.year, readers: b.readers,
        own: { cover: b.cover, blurb: synopsisOf(b.description, 900), link: b.url, linkSource: b.url ? 'hardcover' : null, genres: b.genres || [], moods: b.moods || [] } }));
    // Gutenberg Classics: the card's free copy is Project Gutenberg's page for the book (or a search there).
    const classics = (gutenberg?.current() || []).filter(b => !owns(idx, b.title, b.authors))
      .map(b => ({ key: keyOf(b.title, b.authors), title: b.title, authors: b.authors, wikis: b.wikis, free: { url: bookUrl(b), search: !!b.search } }));
    const [bf, bn, hc, gb] = READS;
    shelves.set(bf[0], { id: bf[0], kind: 'best', label: bf[1], note: bf[2], items: bestList(best.fiction) });
    shelves.set(bn[0], { id: bn[0], kind: 'best', label: bn[1], note: bn[2], items: bestList(best.nonfiction) });
    shelves.set(hc[0], { id: hc[0], kind: 'popular', label: hc[1], note: hc[2], items: popular });
    shelves.set(gb[0], { id: gb[0], kind: 'classic', label: gb[1], note: gb[2], items: classics });
    return { library, shelves };
  }

  // A shelf's books for the filters: prizes by result (won | shortlisted | all; shortlisted takes in longlists), award
  // and decade; on screen by kind (film | tv) and year; number ones by decade and year. Prize books carry the awards
  // that match, newest first, and the year of the newest.
  function filtered(shelf, f = {}) {
    const decade = Number(f.decade) || null, year = Number(f.year) || null;
    if (shelf.kind === 'prize') {
      const result = ['won', 'shortlisted', 'all'].includes(f.result) ? f.result : 'won';
      const out = [];
      for (const it of shelf.items) {
        const awards = it.all.filter(a => (result === 'all' || a.result === result) && (!f.award || a.award === f.award) && (!decade || (a.year >= decade && a.year < decade + 10)))
          .sort((a, b) => b.year - a.year || (a.result === 'won' ? -1 : 1));
        if (awards.length) out.push({ key: it.key, title: it.title, authors: it.authors, year: awards[0].year, awards });
      }
      return out.sort((a, b) => b.year - a.year || b.awards.length - a.awards.length || a.title.localeCompare(b.title));
    }
    if (shelf.kind === 'screen') return shelf.items.filter(i => (!f.kind || i.adaptations.some(a => a.kind === f.kind)) && (!year || i.adaptations.some(a => a.year === year)))
      .map(({ wikis, ...i }) => i);
    if (shelf.kind === 'best') return shelf.items.filter(i => (!year || i.years.includes(year)) && (!decade || i.years.some(y => y >= decade && y < decade + 10)));
    if (shelf.kind === 'classic') return shelf.items.map(({ wikis, ...i }) => i);
    return shelf.items;
  }
  // The choices a shelf's filters offer, with counts.
  function facets(shelf, f = {}) {
    const count = list => [...list.reduce((m, v) => m.set(v, (m.get(v) || 0) + 1), new Map())].map(([value, n]) => ({ value, n }));
    if (shelf.kind === 'prize') {
      const result = ['won', 'shortlisted', 'all'].includes(f.result) ? f.result : 'won';
      const rows = shelf.items.flatMap(i => i.all).filter(a => result === 'all' || a.result === result);
      const names = new Map(rows.map(a => [a.award, a.short]));
      return { awards: count(rows.map(a => a.award)).map(x => ({ ...x, label: names.get(x.value) })).sort((a, b) => a.label.localeCompare(b.label)),
        decades: count(rows.map(a => Math.floor(a.year / 10) * 10)).sort((a, b) => b.value - a.value) };
    }
    if (shelf.kind === 'screen') return { kinds: count(shelf.items.flatMap(i => [...new Set(i.adaptations.map(a => a.kind))])), years: count(shelf.items.flatMap(i => [...new Set(i.adaptations.map(a => a.year))])).sort((a, b) => b.value - a.value) };
    if (shelf.kind === 'best') {
      const decade = Number(f.decade) || null;
      return { decades: count(shelf.items.flatMap(i => [...new Set(i.years.map(y => Math.floor(y / 10) * 10))])).sort((a, b) => b.value - a.value),
        years: count(shelf.items.flatMap(i => i.years).filter(y => !decade || (y >= decade && y < decade + 10))).sort((a, b) => b.value - a.value) };
    }
    return {};
  }
  // A seeded shuffle (the same seed, the same order: "Shuffle" then "Load more" pages through one draw).
  function shuffled(list, seed) {
    let t = (Number(seed) >>> 0) || 1;
    const rnd = () => { t = (t + 0x6D2B79F5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const requestedBy = userId => { try { return db.prepare("SELECT lower(title) AS t FROM book_requests WHERE user_id = ? AND status = 'open'").all(String(userId || '')).map(r => r.t); } catch { return []; } };
  const lookUp = pending => { const missing = [...new Map(pending.map(p => [p.key, p])).values()]; if (auto && missing.length) ask(missing).catch(() => {}); return missing.length; };

  function page(lib, userId) {
    const { library, shelves } = pools(lib);
    const pending = [];
    const top = (id, n, f) => filtered(shelves.get(id), f).slice(0, n).map(i => withMeta(i, pending));
    // The groups the library already holds most winners of come first (Top Shelf's count), then the usual order.
    const held = new Map();
    try { for (const g of topShelf.page(lib, userId).groups) held.set(g.key, g.entries.length); } catch { /* none */ }
    const order = ['sf_fantasy', 'literary', 'crime', 'horror', 'nonfiction'];
    const prizes = order.map(key => ({ id: `prize-${key}`, key, label: GROUP_LABEL[key], total: filtered(shelves.get(`prize-${key}`)).length, items: top(`prize-${key}`, PER_SHELF) }))
      .filter(g => g.items.length).sort((a, b) => (held.get(b.key) || 0) - (held.get(a.key) || 0) || order.indexOf(a.key) - order.indexOf(b.key));
    const since = now().getUTCFullYear() - SCREEN_YEARS;
    const screenAll = shelves.get('screen');
    const screen = filtered(screenAll).filter(i => i.year >= since).slice(0, 36).map(i => withMeta(i, pending));
    const reads = READS.map(([id]) => { const sh = shelves.get(id); return { id, label: sh.label, note: sh.note, total: sh.items.length, items: top(id, PER_SHELF) }; }).filter(r => r.items.length);
    const totals = Object.fromEntries([...shelves.values()].map(sh => [sh.id, sh.kind === 'prize' ? filtered(sh).length : sh.items.length]));
    return { library: library ? { id: library.id, name: library.name } : null, sections: { prizes, screen, reads }, totals, pending: lookUp(pending), requested: requestedBy(userId) };
  }

  // One shelf in full (See all) or a shuffled draw of it (Shuffle). f: the filters above, order 'newest' | 'shuffle',
  // seed, offset, limit (up to 120).
  function shelf(lib, userId, id, f = {}) {
    const { library, shelves } = pools(lib);
    const s = shelves.get(id);
    if (!s) return null;
    const all = filtered(s, f);
    const list = f.order === 'shuffle' ? shuffled(all, f.seed) : all;
    const offset = Math.max(0, Number(f.offset) || 0), limit = Math.min(120, Math.max(1, Number(f.limit) || 60));
    const pending = [];
    const items = list.slice(offset, offset + limit).map(i => withMeta(i, pending));
    return { library: library ? { id: library.id, name: library.name } : null, id, kind: s.kind, label: s.label, note: s.note || null, total: all.length, offset, items,
      facets: facets(s, f), pending: lookUp(pending), requested: requestedBy(userId) };
  }

  // Every book Discover knows, once each (prize books with all their awards; a book on several shelves with all it is).
  function everything(shelves) {
    const by = new Map();
    for (const sh of shelves.values()) {
      const list = sh.kind === 'prize' ? filtered(sh, { result: 'all' }) : sh.kind === 'best' || sh.kind === 'classic' || sh.kind === 'screen' ? filtered(sh) : sh.items;
      for (const it of list) {
        const cur = by.get(it.key);
        if (!cur) { by.set(it.key, { ...it }); continue; }
        if (it.awards) cur.awards = [...(cur.awards || []), ...it.awards.filter(a => !(cur.awards || []).some(x => x.award === a.award && x.year === a.year))];
        for (const k of ['adaptations', 'weeks', 'firstWeek', 'kind', 'readers', 'own', 'free']) if (it[k] != null && cur[k] == null) cur[k] = it[k];
      }
    }
    return [...by.values()];
  }

  // Search (2026-12-04): every word of q in a book's title, authors, Hardcover genres, moods or tags (what is kept;
  // nothing is asked). A mood or genre named in full counts most, then the title, then the author. → { total, items
  // (each with matched: ['Mood: dark']), suggestions: { moods, genres } (the most common, for chips) }.
  function search(lib, userId, q, f = {}) {
    const { library, shelves } = pools(lib);
    const all = everything(shelves).map(i => withMeta(i, null));
    const fold = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
    const words = fold(q).split(/[^a-z0-9'-]+/).filter(w => w.length >= 2).slice(0, 8);
    const phrase = fold(q).trim();
    const tally = (pick, n) => [...all.reduce((m, i) => { for (const v of pick(i) || []) m.set(v, (m.get(v) || 0) + 1); return m; }, new Map())]
      .filter(([v]) => v.length <= 30).sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, n2]) => ({ value, n: n2 }));
    const suggestions = { moods: tally(i => i.moods, 40), genres: tally(i => i.genres, 60) };   // drop-downs, most common first
    // "mood:dark", "genre:space opera" (the chips): that mood or genre only.
    const only = /^\s*(mood|genre)\s*:\s*(.+?)\s*$/i.exec(String(q));
    if (only) {
      const field = only[1].toLowerCase() === 'mood' ? 'moods' : 'genres', want = fold(only[2]);
      const items = all.filter(i => (i[field] || []).some(v => fold(v) === want))
        .sort((a, b) => (b.readers || 0) - (a.readers || 0) || (b.awards?.length || 0) - (a.awards?.length || 0) || a.title.localeCompare(b.title));
      const offset = Math.max(0, Number(f.offset) || 0), limit = Math.min(120, Math.max(1, Number(f.limit) || 60));
      const label = `${field === 'moods' ? 'Mood' : 'Genre'}: ${only[2]}`;
      return { library: library ? { id: library.id, name: library.name } : null, q: String(q), total: items.length, offset,
        items: items.slice(offset, offset + limit).map(i => ({ ...i, matched: [label] })), suggestions, requested: requestedBy(userId) };
    }
    if (!words.length) return { library: library ? { id: library.id, name: library.name } : null, q: '', total: 0, items: [], suggestions, requested: requestedBy(userId) };
    const hits = [];
    for (const it of all) {
      const meta = [...(it.moods || []).map(v => ['Mood', v]), ...(it.genres || []).map(v => ['Genre', v]), ...(it.tags || []).map(v => ['Tag', v])];
      const title = fold(it.title), by = fold((it.authors || []).join(' '));
      let score = 0;
      const matched = [];
      for (const [label, v] of meta) if (fold(v) === phrase) { score += label === 'Tag' ? 6 : 10; matched.push(`${label}: ${v}`); }
      const ok = words.every(w => {
        const m = meta.find(([, v]) => fold(v).split(/[^a-z0-9'-]+/).includes(w));
        if (m) { score += m[0] === 'Tag' ? 2 : 4; if (!matched.includes(`${m[0]}: ${m[1]}`)) matched.push(`${m[0]}: ${m[1]}`); return true; }
        if (title.split(/[^a-z0-9'-]+/).includes(w)) { score += 3; return true; }
        if (by.split(/[^a-z0-9'-]+/).includes(w)) { score += 3; return true; }
        if (title.includes(w) || by.includes(w)) { score += 1; return true; }
        return false;
      });
      if (ok) hits.push({ it, score, matched: matched.slice(0, 3) });
    }
    hits.sort((a, b) => b.score - a.score || (b.it.readers || 0) - (a.it.readers || 0) || (b.it.awards?.length || 0) - (a.it.awards?.length || 0) || a.it.title.localeCompare(b.it.title));
    const offset = Math.max(0, Number(f.offset) || 0), limit = Math.min(120, Math.max(1, Number(f.limit) || 60));
    return { library: library ? { id: library.id, name: library.name } : null, q: String(q), total: hits.length, offset,
      items: hits.slice(offset, offset + limit).map(h => ({ ...h.it, matched: h.matched })), suggestions, requested: requestedBy(userId) };
  }

  // Covers, genres and moods fill in without anyone visiting (2026-12-04, user: coverage, then search): every 2
  // minutes the next 30 books still to look up — the shelves' first, then every book Discover knows — are asked
  // about through the lookup lane (about 15 a minute: a quarter of Hardcover's limit).
  function waiting() {
    const { shelves } = pools(null);
    const pending = [];
    const firsts = [...shelves.values()].flatMap(sh => filtered(sh).slice(0, sh.id === 'screen' ? 36 : PER_SHELF));
    for (const it of [...firsts, ...everything(shelves)]) {
      if (it.own || pending.some(p => p.key === it.key)) continue;
      if (!fresh(metaOf.get(it.key))) pending.push(it);
      if (pending.length >= ASK_EACH_VISIT) break;
    }
    return pending;
  }
  function startTimer() {
    const tick = () => { try { const p = waiting(); if (p.length) ask(p).catch(() => {}); } catch (e) { logger?.warn?.('books-discover', 'Cover pass failed', { error: e.message }); } };
    // The first pass 15 minutes after a start (2026-12-05: sixteen restarts in a day each began a pass after 3).
    const first = setTimeout(tick, 15 * 60 * 1000); first.unref?.();
    const t = setInterval(tick, FILL_MINUTES * 60 * 1000); t.unref?.();
  }
  return { page, shelf, search, ask, waiting, keyOf, startTimer };
}

// Follow a whole series from Discover (2026-12-05, user: Want it on a series entry looked for a book of the series'
// name): Downloads' series search by name; with the author's surname and the same name (or one the other's start) one
// clear record → followed, and its books already out put on Wanted (the series is not in the library); several → the
// choices, and the reader picks one (external). Already followed → said so.
async function followSeries({ monitor, name, author, external = null, logger = null }) {
  const flat = t => seriesKey(String(t || '').replace(/&/g, ' and '));
  const same = (a, b) => { const x = flat(a), y = flat(b); return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 6 && (x.startsWith(`${y} `) || y.startsWith(`${x} `)))); };
  let hit = null;
  if (external) hit = { id: String(external) };
  else {
    const had = monitor.followOf(name);
    if (had) return { status: 'following', name: had.name };
    const hits = (await monitor.searchGroups('series', name)).filter(h => h.books > 0 && !h.foreign);
    const sn = surname(author || '');
    const mine = hits.filter(h => !sn || !h.author || surname(h.author) === sn);
    const exact = mine.filter(h => same(h.name, name));
    if (exact.length === 1 || (exact.length > 1 && (exact[0].readers || 0) >= 4 * (exact[1].readers || 0))) hit = exact[0];
    else {
      const choices = (exact.length ? exact : mine.length ? mine : hits).slice(0, 6).map(h => ({ external: String(h.id), name: h.name, author: h.author || null, books: h.books }));
      return choices.length ? { status: 'choose', name, choices } : { status: 'none', name };
    }
  }
  const f = monitor.followHit('series', String(hit.id));
  await monitor.refresh(f.id);
  let wanted = 0;
  for (const b of monitor.membersOf(f.id)) {
    if (b.owned || b.upcoming || b.extra || b.status) continue;   // in the library, not out yet, an extra, or in Downloads already
    try { monitor.fillOne(f.id, b.work); wanted++; } catch { /* left for Downloads */ }
  }
  logger?.info?.('books-discover', `Following "${f.name}" from Discover; ${wanted} book${wanted === 1 ? '' : 's'} wanted`, {});
  return { status: 'followed', name: f.name, follow: f.id, wanted };
}

function registerDiscover({ app, db, requireAuth, libOf, topShelf, adaptations, bestsellers, mostRead = null, gutenberg = null, hardcover, openlibrary = null, google = null, monitor = null, canDownload = () => false, logger }) {
  const D = createDiscover({ db, topShelf, adaptations, bestsellers, mostRead, gutenberg, hardcover, openlibrary, google, logger });
  if (process.env.NODE_ENV !== 'test') D.startTimer();
  app.get('/api/bookshelf/discover', requireAuth, (req, res) => {
    try { res.json(D.page(libOf(req), req.user?.sub || req.user?.id)); }
    catch (e) { logger?.error?.('books-discover', 'Discover failed', { error: e.message }); res.status(500).json({ error: 'Discover could not be built' }); }
  });
  // See all and Shuffle (2026-12-04): one shelf, filtered, newest first or shuffled.
  app.get('/api/bookshelf/discover/shelf/:id', requireAuth, (req, res) => {
    try {
      const q = req.query || {}, pick = k => (typeof q[k] === 'string' ? q[k].slice(0, 40) : undefined);
      const out = D.shelf(libOf(req), req.user?.sub || req.user?.id, String(req.params.id).slice(0, 40),
        { result: pick('result'), award: pick('award'), decade: pick('decade'), kind: pick('kind'), year: pick('year'), order: pick('order'), seed: pick('seed'), offset: pick('offset'), limit: pick('limit') });
      if (!out) return res.status(404).json({ error: 'No such shelf' });
      res.json(out);
    } catch (e) { logger?.error?.('books-discover', 'Discover shelf failed', { error: e.message }); res.status(500).json({ error: 'The shelf could not be built' }); }
  });
  // Follow a series entry (readers who may download). body: { name, author, external? }.
  app.post('/api/bookshelf/discover/follow', requireAuth, async (req, res) => {
    try {
      if (!monitor || !canDownload(req)) return res.status(403).json({ error: 'Downloads are not available to you.' });
      const name = String(req.body?.name || '').trim().slice(0, 200), author = String(req.body?.author || '').trim().slice(0, 200);
      if (name.length < 2) return res.status(400).json({ error: 'Which series?' });
      res.json(await followSeries({ monitor, name, author, external: req.body?.external ? String(req.body.external).slice(0, 80) : null, logger }));
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : `The series could not be followed: ${e.message}` }); }
  });
  // Search (2026-12-04): q in titles, authors and Hardcover's genres, moods and tags; no q → the suggestions only.
  app.get('/api/bookshelf/discover/search', requireAuth, (req, res) => {
    try {
      const q = req.query || {}, pick = k => (typeof q[k] === 'string' ? q[k].slice(0, 120) : undefined);
      res.json(D.search(libOf(req), req.user?.sub || req.user?.id, pick('q') || '', { offset: pick('offset'), limit: pick('limit') }));
    } catch (e) { logger?.error?.('books-discover', 'Discover search failed', { error: e.message }); res.status(500).json({ error: 'The search could not be run' }); }
  });
  return D;
}

module.exports = { registerDiscover, createDiscover, plainTitle, nearName, followSeries };
