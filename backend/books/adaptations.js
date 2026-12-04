'use strict';
// ─── Books: films and TV based on books, for Top Shelf's Adapted to screen (2026-12-03; claude/BOOKS_TOP_SHELF.md) ───
// Source: Wikidata (CC0), the "based on" (P144) links from films and TV to a book or book series that has an author.
// Checked 2026-12-03: 40 of 42 well-known adaptations 1986–2026 present and linked to the right book; 30 random links
// all correct. No AI (user: coverage is good enough; Coming soon dropped).
//
// The list is pulled again once a week (books_adaptations_refresh, on unless '0') in six small queries, one per kind
// of item — one large query ran into Wikidata's time limit and came back cut short without an error, so each answer
// must parse as complete JSON. Titles are asked in English, else Wikidata's language-neutral "mul" label (asking for
// English only hid Dune, Oppenheimer and The Martian). Kept: items with a page on 5+ Wikipedias, a real title, not a
// documentary or fan film, not dated in the future. Year: a film's release (P577), else a series' start (P580). A failed or much smaller pull keeps the last good list. A starter list ships
// in data/book_adaptations.json; the latest pull is saved in <data>/book-adaptations.json.
// Discover (2026-12-04) shows recent adaptations of books the library lacks, and "based on" also links to comics, manga,
// games and internet legends. So the books behind the last few years' adaptations get their Wikidata kinds (P31) as
// book.types, and isBook() says which are books (a novel, a series of novels, non-fiction…) and which are not.
const fs = require('fs');
const path = require('path');

const KINDS = [['Q11424', 'film'], ['Q506240', 'film'], ['Q202866', 'film'], ['Q5398426', 'tv'], ['Q1259759', 'tv'], ['Q581714', 'tv']];
const MIN_WIKIS = 5;
const WEEK = 7 * 86400000;
const { askWikidata, qid, isQid } = require('./wikidata');
const TYPED_YEARS = 6, TYPE_BATCH = 300;

// Kinds of item that are books (plays, editions and audiobooks too), and kinds that are not (comics of every sort,
// manga and webtoons, games, toys, films, internet legends), which win over them. Checked on the 2022–2026 list: 530 books, 72 not.
const BOOK_TYPES = new Set(['Q7725634', 'Q47461344', 'Q8261', 'Q571', 'Q1667921', 'Q277759', 'Q13593966', 'Q47068459', 'Q614101', 'Q52269333',
  'Q2617970', 'Q867335', 'Q1347298', 'Q27888335', 'Q254554', 'Q20540385', 'Q3056541', 'Q20669574', 'Q21615367', 'Q108419088', 'Q149537',
  'Q49084', 'Q1279564', 'Q699', 'Q1521512', 'Q37484', 'Q5185279', 'Q7725310', 'Q116476516', 'Q25379', 'Q3331189', 'Q106833']);
const NOT_BOOK_TYPES = new Set(['Q1004', 'Q14406742', 'Q1760610', 'Q725377', 'Q2831984', 'Q56855534', 'Q213369', 'Q7978994', 'Q838795', 'Q21191134',
  'Q8274', 'Q21198342', 'Q21202185', 'Q74262765', 'Q562214', 'Q754669', 'Q137637896', 'Q11424', 'Q5398426', 'Q7889', 'Q7058673', 'Q1643932',
  'Q57663626', 'Q2927074', 'Q189349', 'Q115470079']);
// true: a book; false: not a book; null: not known (not typed).
function isBook(types) {
  if (!Array.isArray(types) || !types.length) return null;
  if (types.some(t => NOT_BOOK_TYPES.has(t))) return false;
  return types.some(t => BOOK_TYPES.has(t));
}
const typesQuery = ids => `SELECT ?book ?t WHERE { VALUES ?book { ${ids.map(i => `wd:${i}`).join(' ')} } ?book wdt:P31 ?t . }`;

const query = type => `SELECT ?a ?aLabel ?date ?start ?book ?bookLabel ?authorLabel ?links WHERE {
  ?a wdt:P31 wd:${type} ; wdt:P144 ?book ; wikibase:sitelinks ?links .
  FILTER(?links >= ${MIN_WIKIS})
  ?book wdt:P50 ?author .
  OPTIONAL { ?a wdt:P577 ?date }
  OPTIONAL { ?a wdt:P580 ?start }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". } }`;
// Documentaries and fan films based on a book: left out (asked apart; inside the main queries it made them too slow).
const SKIP = `SELECT DISTINCT ?a WHERE { VALUES ?genre { wd:Q93204 wd:Q336144 } ?a wdt:P136 ?genre ; wdt:P144 ?book . ?book wdt:P50 ?author . }`;


// Wikidata's answers → [{ id, title, kind, year, wikis, book: { id, title }, authors: [] }], one per item and book.
function fromBindings(kind, bindings, now = new Date()) {
  const thisYear = now.getUTCFullYear();
  const by = new Map();
  for (const b of bindings) {
    const v = k => b[k]?.value;
    const id = qid(v('a')), book = qid(v('book')), title = v('aLabel'), bookTitle = v('bookLabel');
    if (!id || !book || !title || isQid(title) || !bookTitle || isQid(bookTitle)) continue;
    const key = `${id}|${book}`;
    const row = by.get(key) || by.set(key, { id, title, kind, year: null, wikis: Number(v('links')) || 0, book: { id: book, title: bookTitle }, authors: [] }).get(key);
    const date = v('date') || v('start');   // a film's release; a series' first airing
    const y = date ? Number(date.slice(0, 4)) : null;
    if (y && (!row.year || y < row.year)) row.year = y;   // first release (festival or premiere)
    const a = v('authorLabel');
    if (a && !isQid(a) && !row.authors.includes(a)) row.authors.push(a);
  }
  return [...by.values()].filter(r => !r.year || r.year <= thisYear);
}

function createAdaptations({ dataDir, getSetting = () => null, logger = null, fetchImpl = (...a) => fetch(...a), now = () => new Date(), starterFile = path.join(__dirname, '..', 'data', 'book_adaptations.json') }) {
  const saved = dataDir ? path.join(dataDir, 'book-adaptations.json') : null;
  let list = null, status = { source: null, fetchedAt: null, count: 0, lastError: null, running: false };
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  function current() {
    if (list) return list;
    const a = saved && read(saved), b = read(starterFile);
    const pick = a && (!b || (a.fetchedAt || '') >= (b.fetchedAt || '')) ? a : b;
    list = pick?.rows || [];
    status = { ...status, source: pick === a && a ? 'refresh' : pick ? 'starter' : null, fetchedAt: pick?.fetchedAt || null, count: list.length };
    return list;
  }

  const ask = (sparql, what) => askWikidata(fetchImpl, sparql, what);
  async function pull() {
    const skip = new Set((await ask(SKIP, 'documentaries')).map(b => qid(b.a?.value)));
    const rows = [];
    for (const [type, kind] of KINDS) rows.push(...fromBindings(kind, await ask(query(type), type), now()).filter(r => !skip.has(r.id)));
    // The recent books' kinds, for Discover; when this fails the list is kept without them.
    try { await typeBooks(rows); } catch (e) { logger?.warn?.('books-adaptations', 'The books\' kinds could not be asked', { error: e.message }); }
    return rows;
  }
  async function typeBooks(rows) {
    const since = now().getUTCFullYear() - TYPED_YEARS;
    const ids = [...new Set(rows.filter(r => r.year && r.year >= since).map(r => r.book.id))].filter(isQid);
    const types = new Map();
    for (let i = 0; i < ids.length; i += TYPE_BATCH) {
      for (const b of await ask(typesQuery(ids.slice(i, i + TYPE_BATCH)), 'book kinds')) {
        const book = qid(b.book?.value), t = qid(b.t?.value);
        if (isQid(book) && isQid(t)) (types.get(book) || types.set(book, new Set()).get(book)).add(t);
      }
    }
    for (const r of rows) { const t = types.get(r.book.id); if (t) r.book.types = [...t]; }
  }

  // Pull now; keep the old list when the new one fails or is much smaller (a partial answer).
  async function refresh() {
    if (status.running) return status;
    status = { ...status, running: true };
    try {
      const old = current();
      const rows = await pull();
      if (rows.length < Math.max(100, old.length * 0.7)) throw new Error(`Only ${rows.length} adaptations came back (had ${old.length}); the last list is kept`);
      const doc = { about: 'Films and TV based on books, from Wikidata (CC0), pulled by Omnibus.', fetchedAt: now().toISOString(), rows };
      if (saved) { const tmp = `${saved}.tmp`; fs.writeFileSync(tmp, JSON.stringify(doc)); fs.renameSync(tmp, saved); }
      list = rows;
      status = { source: 'refresh', fetchedAt: doc.fetchedAt, count: rows.length, lastError: null, running: false };
      logger?.info?.('books-adaptations', `Adaptations refreshed: ${rows.length}`, {});
    } catch (e) {
      status = { ...status, lastError: e.message, running: false };
      logger?.warn?.('books-adaptations', 'Adaptations refresh failed', { error: e.message });
    }
    return status;
  }
  const due = () => getSetting('books_adaptations_refresh') !== '0' && (!status.fetchedAt || now() - new Date(status.fetchedAt) >= WEEK);
  function startTimer() {
    current();
    const check = () => { if (due()) refresh(); };
    const first = setTimeout(check, 5 * 60 * 1000); first.unref?.();
    const t = setInterval(check, 6 * 3600 * 1000); t.unref?.();
  }
  return { current, refresh, status: () => (current(), status), startTimer, due };
}

module.exports = { createAdaptations, fromBindings, query, KINDS, isBook, typesQuery, TYPED_YEARS, BOOK_TYPES };
