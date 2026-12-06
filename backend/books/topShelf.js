'use strict';
// ─── Books: Top Shelf (2026-12-03; claude/BOOKS_TOP_SHELF.md) ───
// Award winners and shortlisted books in the reader's library, from the bundled table data/book_awards.json (each
// award's Wikipedia list, cross-checked with Wikidata and Post45; a source per row). Matched without AI: the same
// title (or an alternative title; a subtitle may be left off) and an author with the same surname; a book first
// published more than two years after the award is another book of that name. Hugo Best Series names a series: it
// matches a series of the same name with a book by that author.
//
// GET /api/bookshelf/top-shelf (?library=): the page's data (contract: claude/BOOKS_TOP_SHELF_UI_PROMPT.md §4).
//   ?edition=audiobook | ebook (2026-12-06, user: "filter options for audio books … topshelf"): only the books with an
//   audiobook (or an ebook) in the library; a series counts with two or more of those.
// Award shelves by group (a series with two or more books in the library is one entry; groups with fewer than three
// entries are gathered into "More Prize Winners", key 'other'), a featured entry, acclaimed
// authors, and the Adapted and Acclaimed sections (empty until they are built).
// GET /api/bookshelf/books/:id/awards: one book's awards, for its page.
// Adapted to screen (2026-12-03): films and TV based on the library's books and series (adaptations.js, Wikidata, no
// AI), matched like the awards: title and an author surname; a film dated before the book was first published is
// another work. A book in a series of two or more is shown under the series. Newest adaptation first.
// GET /api/bookshelf/books/:id/adaptations; admin GET /api/admin/bookshelf/adaptations (the list's status) and
// POST …/adaptations/refresh (pull it again now). Award winners newer than the table: awardUpdates.js (monthly);
// admin GET /api/admin/bookshelf/award-updates and POST …/award-updates/refresh.
// Critically acclaimed was dropped (user, 2026-12-04: the award winners are plenty); the response has no acclaimed.
const fs = require('fs');
const path = require('path');
const L = require('./libScope');   // the libraries a request may see (2026-12-05)

const GROUPS = [['sf_fantasy', 'Science Fiction & Fantasy'], ['horror', 'Horror'], ['crime', 'Crime & Mystery'],
  ['literary', 'Literary Prizes'], ['nonfiction', 'Non-fiction Prizes']];
const RESULT_RANK = { won: 0, shortlisted: 1, longlisted: 2 };
const MIN_GROUP = 3;          // a group with fewer entries is left out (unless no group has that many)
const AUTHORS = 12;

const flat = s => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ')
  .replace(/[‘’'`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const titleKey = s => flat(String(s || '').replace(/\(.*?\)/g, ' ')).replace(/^(the|a|an) /, '');
const mainPart = s => String(s || '').split(/:| — | - /)[0];
const seriesKey = s => titleKey(s).replace(/\b(series|saga|cycle|sequence|trilogy|chronicles|books?|novels?)\b/g, ' ').replace(/\s+/g, ' ').trim();
// "Frank Herbert" → "herbert"; "Eddie S. Glaude, Jr." → "glaude"; "Ngũgĩ wa Thiong'o" → "thiongo".
const surname = name => {
  const words = flat(String(name || '').replace(/,?\s+(jr|sr|ii|iii|iv)\.?$/i, '')).split(' ').filter(Boolean);
  return words[words.length - 1] || '';
};

// extra: rows from the monthly Wikidata check (awardUpdates.js), for years after the table's last; one the table
// already has (same award, year and title) is left out.
function loadTable(file, extra = []) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byTitle = new Map(), bySeries = new Map(), latest = new Map();
  for (const r of data.rows) latest.set(r.award, Math.max(latest.get(r.award) || 0, r.year));
  const known = new Set(data.rows.map(r => `${r.award}|${r.year}|${titleKey(r.title)}`));
  const added = extra.filter(r => r.year > (latest.get(r.award) || 0) && !known.has(`${r.award}|${r.year}|${titleKey(r.title)}`));
  const rows = [];
  for (const r of [...data.rows, ...added]) {
    const meta = data.awards[r.award];
    if (!meta) continue;
    const row = { ...r, short: meta.short, name: meta.name, group: meta.group, names: meta.names || null, surnames: new Set((r.authors || []).map(surname).filter(Boolean)) };
    rows.push(row);
    if (meta.names === 'series') { const k = seriesKey(r.title); if (k) (bySeries.get(k) || bySeries.set(k, []).get(k)).push(row); continue; }
    const keys = new Set([r.title, ...(r.alt_titles || [])].flatMap(t => [titleKey(t), titleKey(mainPart(t))]).filter(k => k.length > 1));
    for (const k of keys) (byTitle.get(k) || byTitle.set(k, []).get(k)).push(row);
  }
  return { version: `${data.version}+${added.length}`, byTitle, bySeries, latest, added: added.length, rows };
}

// The awards a book's record matches. book: { title, subtitle, first_published, year }, authors: [name].
function matchBook(table, book, authors) {
  const names = new Set(authors.map(surname).filter(Boolean));
  if (!names.size) return [];
  const keys = new Set([titleKey(book.title), titleKey(mainPart(book.title))]);
  if (book.subtitle) keys.add(titleKey(`${book.title}: ${book.subtitle}`));
  const first = Number(book.first_published) || null;
  const out = new Map();
  for (const k of keys) for (const r of table.byTitle.get(k) || []) {
    if (![...r.surnames].some(s => names.has(s))) continue;
    if (first && r.year < first - 2) continue;
    out.set(`${r.award}|${r.year}|${r.category || ''}`, r);
  }
  return [...out.values()];
}

const awardView = (r, book = null) => ({ award: r.award, short: r.short, name: r.name, group: r.group, year: r.year, result: r.result,
  ...(r.category ? { category: r.category } : {}), source: r.source, ...(book ? { book } : {}) });
const byRank = (a, b) => RESULT_RANK[a.result] - RESULT_RANK[b.result] || b.year - a.year || a.short.localeCompare(b.short);

// The adaptations list, indexed by book title and by series name (rows are { id, title, kind, year, wikis, book, authors }).
function indexAdaptations(rows) {
  const byTitle = new Map(), bySeries = new Map();
  for (const r of rows) {
    const row = { ...r, surnames: new Set((r.authors || []).map(surname).filter(Boolean)) };
    for (const k of new Set([titleKey(r.book.title), titleKey(mainPart(r.book.title))])) if (k.length > 1) (byTitle.get(k) || byTitle.set(k, []).get(k)).push(row);
    const sk = seriesKey(r.book.title);
    if (sk.length > 1) (bySeries.get(sk) || bySeries.set(sk, []).get(sk)).push(row);
  }
  return { byTitle, bySeries };
}
function matchAdaptations(index, book, authors) {
  const names = new Set(authors.map(surname).filter(Boolean));
  if (!names.size) return [];
  const first = Number(book.first_published) || null;
  const out = new Map();
  for (const k of new Set([titleKey(book.title), titleKey(mainPart(book.title))]))
    for (const r of index.byTitle.get(k) || [])
      if ([...r.surnames].some(n => names.has(n)) && !(first && r.year && r.year < first - 1)) out.set(r.id, r);
  return [...out.values()];
}
const adaptationView = (r, book = null) => ({ title: r.title, kind: r.kind, year: r.year || null, wikidata: r.id,
  source: `https://www.wikidata.org/wiki/${r.id}`, basedOn: r.book.title, ...(book ? { book } : {}) });
const byNewest = (a, b) => (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title);

function createTopShelf({ db, file = path.join(__dirname, '..', 'data', 'book_awards.json'), logger = null, now = () => new Date(), adaptations = null, awardUpdates = null }) {
  let adaptIndex = { list: null, index: { byTitle: new Map(), bySeries: new Map() } };
  const adaptOf = () => {
    const list = adaptations?.current() || [];
    if (adaptIndex.list !== list) adaptIndex = { list, index: indexAdaptations(list) };
    return adaptIndex.index;
  };
  let table = null, tableExtra = null;
  const tableOf = () => {
    const extra = awardUpdates?.current() || [];
    if (!table || extra !== tableExtra) {
      tableExtra = extra;
      try { table = loadTable(file, extra); } catch (e) { logger?.warn?.('books-topshelf', 'Award table could not be read', { error: e.message }); table = { version: null, byTitle: new Map(), bySeries: new Map(), latest: new Map() }; }
    }
    return table;
  };
  const q = {
    // lib: one library, or a limited user's (libScope.js, 2026-12-05).
    books: lib => { const w = L.where(lib, 'library_id', ' WHERE '); return db.prepare(`SELECT id, title, subtitle, first_published, year, cover_copy_id, cover_file, library_id FROM books${w.sql}`).all(...w.args); },
    authors: db.prepare(`SELECT c.book_id, p.id, p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.role IN ('author', 'editor') ORDER BY c.book_id, c.role = 'editor', c.position`),
    mains: db.prepare(`SELECT e.book_id, e.series_id, e.position, e.sort, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.main = 1`),
    entries: db.prepare('SELECT e.book_id, e.series_id, e.position, e.sort FROM book_series_entries e'),
    series: db.prepare('SELECT id, name FROM book_series'),
    finished: db.prepare('SELECT book_id FROM book_progress WHERE user_id = ? AND finished = 1'),
  };
  const display = (() => { try { return db.prepare('SELECT id, display, kind FROM book_series_rules'); } catch { return null; } })();

  // Every award matched in the library (or one library), with what the page needs to build entries. Kept for a minute.
  let cache = { key: null, at: 0, value: null };
  function matched(lib) {
    const AI = adaptOf();
    const key = `${L.key(lib)}|${tableOf().version}|${adaptIndex.list?.length || 0}`;
    if (cache.key === key && cache.list === adaptIndex.list && Date.now() - cache.at < 60000) return cache.value;
    const T = tableOf();
    const books = q.books(lib);
    const ids = new Set(books.map(b => b.id));
    const authorsBy = new Map();
    for (const a of q.authors.iterate()) if (ids.has(a.book_id)) (authorsBy.get(a.book_id) || authorsBy.set(a.book_id, []).get(a.book_id)).push({ id: a.id, name: a.name });
    const awards = new Map();            // book id → [row]
    for (const b of books) {
      const rows = matchBook(T, b, (authorsBy.get(b.id) || []).map(a => a.name));
      if (rows.length) awards.set(b.id, rows);
    }
    // Series awards (Hugo Best Series): a series of that name holding a book by one of the named authors.
    const seriesAwards = new Map();      // series id → [row]
    if (T.bySeries.size) {
      const members = new Map();
      for (const e of q.entries.iterate()) if (ids.has(e.book_id)) (members.get(e.series_id) || members.set(e.series_id, []).get(e.series_id)).push(e.book_id);
      for (const s of q.series.iterate()) {
        const rows = T.bySeries.get(seriesKey(s.name));
        if (!rows || !members.has(s.id)) continue;
        const names = new Set(members.get(s.id).flatMap(id => (authorsBy.get(id) || []).map(a => surname(a.name))));
        const hit = rows.filter(r => [...r.surnames].some(n => names.has(n)));
        if (hit.length) seriesAwards.set(s.id, hit);
      }
    }
    // Adaptations: of a book, and of a whole series (a book series on Wikidata named like the library's series).
    const adapted = new Map(), seriesAdapted = new Map();
    for (const b of books) {
      const rows = matchAdaptations(AI, b, (authorsBy.get(b.id) || []).map(a => a.name));
      if (rows.length) adapted.set(b.id, rows);
    }
    if (AI.bySeries.size) {
      const members = new Map();
      for (const e of q.entries.iterate()) if (ids.has(e.book_id)) (members.get(e.series_id) || members.set(e.series_id, []).get(e.series_id)).push(e.book_id);
      for (const s of q.series.iterate()) {
        const rows = AI.bySeries.get(seriesKey(s.name));
        if (!rows || !members.has(s.id)) continue;
        const names = new Set(members.get(s.id).flatMap(id => (authorsBy.get(id) || []).map(a => surname(a.name))));
        // A series row only when it is not simply one of the series' own books (that one is matched as a book).
        const own = new Set(members.get(s.id).map(id => titleKey(books.find(b => b.id === id)?.title)));
        const hit = rows.filter(r => [...r.surnames].some(n => names.has(n)) && !own.has(titleKey(r.book.title)));
        if (hit.length) seriesAdapted.set(s.id, hit);
      }
    }
    const value = { books: new Map(books.map(b => [b.id, b])), authorsBy, awards, seriesAwards, adapted, seriesAdapted };
    cache = { key, list: adaptIndex.list, at: Date.now(), value };
    return value;
  }

  // Only the books with that edition (the matching itself is shared, so the cache serves both).
  function onlyEdition(M, edition) {
    const ids = new Set(db.prepare(`SELECT DISTINCT book_id FROM book_copies WHERE ${edition === 'audiobook' ? "kind = 'audio'" : "kind IS NOT 'audio'"}`).all().map(r => r.book_id));
    const keep = map => new Map([...map].filter(([id]) => ids.has(id)));
    return { ...M, books: keep(M.books), awards: keep(M.awards), adapted: keep(M.adapted) };
  }
  function page(lib, userId, edition = '') {
    let M = matched(lib);
    if (edition === 'audiobook' || edition === 'ebook') M = onlyEdition(M, edition);
    const done = new Set(q.finished.all(String(userId || '')).map(r => r.book_id));
    const names = new Map((display?.all() || []).filter(r => r.display).map(r => [r.id, r.display]));
    const ref = id => { const b = M.books.get(id); return { id, title: b.title, hasCover: !!(b.cover_copy_id || b.cover_file), author: M.authorsBy.get(id)?.[0]?.name || '' }; };
    // Each book's main series, and the books of each series in the library, in order.
    const mainOf = new Map(), inSeries = new Map();
    for (const e of q.mains.iterate()) {
      if (!M.books.has(e.book_id)) continue;
      mainOf.set(e.book_id, e);
      (inSeries.get(e.series_id) || inSeries.set(e.series_id, []).get(e.series_id)).push(e);
    }
    for (const list of inSeries.values()) list.sort((a, b) => (a.sort ?? 1e9) - (b.sort ?? 1e9) || M.books.get(a.book_id).title.localeCompare(M.books.get(b.book_id).title));
    const asSeries = id => { const m = mainOf.get(id); return m && inSeries.get(m.series_id).length >= 2 ? m.series_id : null; };
    const seriesOf = sid => {
      const list = inSeries.get(sid) || [];
      const one = list.find(e => parseFloat(e.position) === 1) || list[0];
      return { id: sid, name: names.get(sid) || list[0]?.name || '', count: list.length, read: list.filter(e => done.has(e.book_id)).length,
        coverBook: ref(one.book_id), stack: list.filter(e => e !== one).slice(0, 3).map(e => ref(e.book_id)) };
    };
    const author = id => { const a = M.authorsBy.get(id)?.[0]; return a ? { id: a.id, name: a.name } : null; };

    // Entries, built per group: a book's awards in that group, or a series' (its books' and its own).
    const entries = new Map();            // `${group}|${key}` → entry
    const add = (group, key, make, award) => {
      const k = `${group}|${key}`;
      const e = entries.get(k) || entries.set(k, { group, ...make() }).get(k);
      e.awards.push(award);
    };
    const bookEntry = id => () => {
      const b = M.books.get(id);
      return { type: 'book', key: `book:${id}`, title: b.title, author: author(id), awards: [],
        book: { ...ref(id), year: Number(b.first_published || b.year) || null, finished: done.has(id) } };
    };
    const seriesEntry = (sid, viaBook) => () => {
      const s = seriesOf(sid);
      return { type: 'series', key: `series:${sid}`, title: s.name, author: author(viaBook || s.coverBook.id), awards: [], series: s };
    };
    for (const [id, rows] of M.awards) {
      const sid = asSeries(id);
      for (const r of rows) {
        if (sid) add(r.group, `series:${sid}`, seriesEntry(sid, id), awardView(r, { id, title: M.books.get(id).title, position: mainOf.get(id)?.position ?? null }));
        else add(r.group, `book:${id}`, bookEntry(id), awardView(r));
      }
    }
    for (const [sid, rows] of M.seriesAwards) {
      if (!inSeries.has(sid)) continue;
      for (const r of rows) add(r.group, `series:${sid}`, seriesEntry(sid), awardView(r));
    }
    const all = [...entries.values()];
    for (const e of all) { e.awards.sort(byRank); e.wins = e.awards.filter(a => a.result === 'won').length; }
    const order = (a, b) => b.wins - a.wins || RESULT_RANK[a.awards[0].result] - RESULT_RANK[b.awards[0].result] || b.awards.length - a.awards.length || a.title.localeCompare(b.title);
    const strip = ({ group, ...e }) => e;
    let groups = GROUPS.map(([key, label]) => ({ key, label, entries: all.filter(e => e.group === key).sort(order) })).filter(g => g.entries.length);
    // A group with only one or two entries joins the others in "More Prize Winners" (a book in two small groups once).
    const small = groups.filter(g => g.entries.length < MIN_GROUP);
    if (small.length && groups.length > small.length) {
      const more = new Map();
      for (const e of small.flatMap(g => g.entries)) {
        const m = more.get(e.key);
        if (m) { m.awards = [...m.awards, ...e.awards].sort(byRank); m.wins += e.wins; } else more.set(e.key, { ...e, awards: [...e.awards] });
      }
      groups = [...groups.filter(g => g.entries.length >= MIN_GROUP), { key: 'other', label: 'More Prize Winners', entries: [...more.values()].sort(order) }];
    }
    groups = groups.map(g => ({ ...g, entries: g.entries.map(strip) }));

    // The same book or series can sit in two groups; the featured one and the stats count it once, with all its awards.
    const merged = new Map();
    for (const e of all) {
      const m = merged.get(e.key);
      if (m) { m.awards.push(...e.awards); m.wins += e.wins; } else merged.set(e.key, { ...strip(e), awards: [...e.awards] });
    }
    for (const m of merged.values()) m.awards.sort(byRank);
    // Featured: one of the five most decorated winners, a different one each day.
    const ranked = [...merged.values()].sort((a, b) => b.wins - a.wins || b.awards.length - a.awards.length || a.title.localeCompare(b.title));
    const top = (ranked.some(e => e.wins) ? ranked.filter(e => e.wins) : ranked).slice(0, 5);
    const day = Math.floor(now().getTime() / 86400000);
    const featured = top.length ? top[day % top.length] : null;

    // Acclaimed authors: two wins, or three awards of any result, across their books in the library.
    const people = new Map();
    for (const [id, rows] of M.awards) for (const a of (M.authorsBy.get(id) || []).filter(a => rows.some(r => r.surnames.has(surname(a.name))))) {
      const p = people.get(a.id) || people.set(a.id, { id: a.id, name: a.name, wins: 0, shortlisted: 0, books: [] }).get(a.id);
      for (const r of rows) r.result === 'won' ? p.wins++ : p.shortlisted++;
      p.books.push({ id, wins: rows.filter(r => r.result === 'won').length });
    }
    const authors = [...people.values()].filter(p => p.wins >= 2 || p.wins + p.shortlisted >= 3)
      .sort((a, b) => b.wins - a.wins || b.shortlisted - a.shortlisted || a.name.localeCompare(b.name)).slice(0, AUTHORS)
      .map(p => ({ ...p, books: p.books.sort((a, b) => b.wins - a.wins).slice(0, 4).map(b => ref(b.id)) }));

    // Adapted to screen: one entry per book or series, every adaptation listed, newest first.
    const screen = new Map();
    const addScreen = (key, make, view) => {
      const e = screen.get(key) || screen.set(key, { ...make(), adaptations: [] }).get(key);
      if (!e.adaptations.some(a => a.wikidata === view.wikidata)) e.adaptations.push(view);
    };
    for (const [id, rows] of M.adapted) {
      const sid = asSeries(id);
      for (const r of rows) {
        if (sid) addScreen(`series:${sid}`, seriesEntry(sid, id), adaptationView(r, { id, title: M.books.get(id).title, position: mainOf.get(id)?.position ?? null }));
        else addScreen(`book:${id}`, bookEntry(id), adaptationView(r));
      }
    }
    for (const [sid, rows] of M.seriesAdapted) {
      if (!inSeries.has(sid)) continue;
      for (const r of rows) addScreen(`series:${sid}`, seriesEntry(sid), adaptationView(r));
    }
    const adaptedEntries = [...screen.values()].map(e => {
      e.adaptations.sort(byNewest);
      const awards = merged.get(e.key)?.awards || [];
      const a = e.adaptations[0];
      return { ...e, awards, wins: awards.filter(x => x.result === 'won').length,
        adaptation: { title: a.title, kind: a.kind, year: a.year, upcoming: false } };
    }).sort((x, y) => (y.adaptation.year || 0) - (x.adaptation.year || 0) || y.adaptations.length - x.adaptations.length || x.title.localeCompare(y.title));

    const winners = [...M.awards.values()].filter(rows => rows.some(r => r.result === 'won')).length;
    const awardKeys = new Set([...M.awards.values(), ...M.seriesAwards.values()].flat().map(r => r.award));
    return { library: L.one(lib) ? (db.prepare('SELECT id, name FROM book_libraries WHERE id = ?').get(L.one(lib)) || null) : null,
      stats: { winners, shortlisted: M.awards.size - winners, awards: awardKeys.size },
      featured, groups, authors, adapted: { entries: adaptedEntries, coming: [] } };
  }

  function bookAwards(id) {
    const b = db.prepare('SELECT id, title, subtitle, first_published, year FROM books WHERE id = ?').get(id);
    if (!b) return null;
    const names = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.position`).all(id).map(r => r.name);
    const rows = matchBook(tableOf(), b, names).map(r => awardView(r));
    // Its series' own awards (Hugo Best Series), when the series is named in the table with this book's author.
    const T = tableOf(), sn = new Set(names.map(surname));
    for (const s of db.prepare('SELECT s.id, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').all(id))
      for (const r of T.bySeries.get(seriesKey(s.name)) || []) if ([...r.surnames].some(n => sn.has(n))) rows.push({ ...awardView(r), series: { id: s.id, name: s.name } });
    return rows.sort(byRank);
  }

  // One book's adaptations, and its series' (for the book page).
  function bookAdaptations(id) {
    const b = db.prepare('SELECT id, title, subtitle, first_published, year FROM books WHERE id = ?').get(id);
    if (!b) return null;
    const names = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.position`).all(id).map(r => r.name);
    const AI = adaptOf(), sn = new Set(names.map(surname));
    const rows = matchAdaptations(AI, b, names).map(r => adaptationView(r));
    for (const s of db.prepare('SELECT s.id, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').all(id))
      for (const r of AI.bySeries.get(seriesKey(s.name)) || [])
        if ([...r.surnames].some(n => sn.has(n)) && titleKey(r.book.title) !== titleKey(b.title) && !rows.some(x => x.wikidata === r.id)) rows.push({ ...adaptationView(r), series: { id: s.id, name: s.name } });
    return rows.sort(byNewest);
  }

  // The bundled table's last year per award (what the monthly check asks Wikidata to go beyond).
  const latestYears = () => { try { return loadTable(file).latest; } catch { return new Map(); } };
  // Every award row (with its award's name, short name and group), for Discover.
  const awardRows = () => tableOf().rows || [];
  return { page, bookAwards, bookAdaptations, latestYears, awardRows, matchBook: (b, a) => matchBook(tableOf(), b, a), version: () => tableOf().version };
}

function registerTopShelf({ app, db, requireAuth, requireAdmin = null, libOf, logger = null, file, now, adaptations = null, awardUpdates = null }) {
  const ts = createTopShelf({ db, logger, adaptations, awardUpdates, ...(file ? { file } : {}), ...(now ? { now } : {}) });
  app.get('/api/bookshelf/top-shelf', requireAuth, (req, res) => {
    try { res.json(ts.page(libOf(req), req.user?.sub || req.user?.id, String(req.query.edition || ''))); }
    catch (e) { logger?.error?.('books-topshelf', 'Top Shelf failed', { error: e.message }); res.status(500).json({ error: 'Top Shelf could not be built' }); }
  });
  app.get('/api/bookshelf/books/:id/awards', requireAuth, (req, res) => {
    const rows = ts.bookAwards(req.params.id);
    if (!rows) return res.status(404).json({ error: 'Book not found' });
    res.json({ awards: rows });
  });
  app.get('/api/bookshelf/books/:id/adaptations', requireAuth, (req, res) => {
    const rows = ts.bookAdaptations(req.params.id);
    if (!rows) return res.status(404).json({ error: 'Book not found' });
    res.json({ adaptations: rows });
  });
  if (requireAdmin && adaptations) {
    app.get('/api/admin/bookshelf/adaptations', requireAdmin, (req, res) => res.json(adaptations.status()));
    app.post('/api/admin/bookshelf/adaptations/refresh', requireAdmin, async (req, res) => res.json(await adaptations.refresh()));
  }
  if (requireAdmin && awardUpdates) {
    app.get('/api/admin/bookshelf/award-updates', requireAdmin, (req, res) => res.json({ ...awardUpdates.status(), rows: awardUpdates.current() }));
    app.post('/api/admin/bookshelf/award-updates/refresh', requireAdmin, async (req, res) => res.json(await awardUpdates.refresh()));
  }
  return ts;
}

module.exports = { registerTopShelf, createTopShelf, matchBook, loadTable, titleKey, surname, mainPart, seriesKey, indexAdaptations, matchAdaptations };
