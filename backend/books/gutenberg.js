'use strict';
// ─── Books: Gutenberg Classics, for Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// Well-known books with a free Project Gutenberg ebook. Project Gutenberg's site is for people only (its robot policy:
// automated access gets an address blocked; its OPDS search is closed to robots) and its catalog files carry no
// popularity, so the list comes from Wikidata (CC0): works with a Project Gutenberg ebook ID (P2034, on the work or on
// an edition of it), ranked by how many Wikipedias have a page on the work. An edition in another language than
// English is not taken. Pulled once a month in two small queries; a starter list ships in data/book_gutenberg.json and
// the latest pull is kept in <data>/book-gutenberg.json. Omnibus never fetches from gutenberg.org: the card links to
// the book's page there for the reader to download.
const fs = require('fs');
const path = require('path');
const { askWikidata, qid, isQid } = require('./wikidata');
const { BOOK_TYPES } = require('./adaptations');

const MONTH = 30 * 86400000;
const MIN_WIKIS = 20;
const ENGLISH = 'Q1860';
// Not offered as a classic (checked on the 2026-12-04 list): a forgery written to spread hatred (The Protocols of the
// Elders of Zion); a novel sexualising a child (Josephine Mutzenbacher); scripture and catechism (Gospel of Luke, Book
// of Mormon, Luther's Large Catechism) and a constitution, which are not what a shelf of novels and classics is for.
const SKIP = new Set(['Q26193', 'Q255423', 'Q39939', 'Q459842', 'Q1194041', 'Q11698']);

// Books only (novels, plays, poems, stories, non-fiction works…: adaptations.js BOOK_TYPES), not charters or
// declarations. ?wlang: the work's own language; ?lang: an edition's.
const select = `?work ?workLabel ?pg ?authorLabel ?links ?lang ?wlang`;
const kinds = () => [...BOOK_TYPES].map(t => `wd:${t}`).join(' ');
const QUERIES = [
  ['works', () => `SELECT ${select} WHERE { VALUES ?t { ${kinds()} } ?work wdt:P2034 ?pg ; wdt:P31 ?t ; wikibase:sitelinks ?links ; wdt:P50 ?author .
    FILTER(?links >= ${MIN_WIKIS}) OPTIONAL { ?work wdt:P407 ?wlang } SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". } }`],
  ['editions', () => `SELECT ${select} WHERE { VALUES ?t { ${kinds()} } ?ed wdt:P2034 ?pg ; wdt:P629 ?work . ?work wdt:P31 ?t ; wikibase:sitelinks ?links ; wdt:P50 ?author .
    FILTER(?links >= ${MIN_WIKIS}) OPTIONAL { ?ed wdt:P407 ?lang } OPTIONAL { ?work wdt:P407 ?wlang } SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". } }`],
];

// Wikidata's answers → [{ id, title, authors, pg, wikis }], one per work, most wikis first. A work's ebook: an English
// edition's, else one with no language given; only other-language editions → left out.
function fromBindings(bindings) {
  const by = new Map();
  for (const b of bindings) {
    const id = qid(b.work?.value), title = b.workLabel?.value, pg = String(b.pg?.value || '').trim();
    if (!id || SKIP.has(id) || !title || isQid(title) || !/^\d+$/.test(pg)) continue;
    const w = by.get(id) || by.set(id, { id, title, authors: [], wikis: Number(b.links?.value) || 0, english: null, other: null, langs: new Set() }).get(id);
    const lang = qid(b.lang?.value), wlang = qid(b.wlang?.value);
    if (wlang) w.langs.add(wlang);
    // An English edition's ebook; a work written in English (or of no stated language) is its own text.
    if (lang === ENGLISH) w.english = w.english && Number(w.english) < Number(pg) ? w.english : pg;
    else if (!lang && !b.lang) w.other = w.other && Number(w.other) < Number(pg) ? w.other : pg;
    const a = b.authorLabel?.value;
    if (a && !isQid(a) && !w.authors.includes(a)) w.authors.push(a);
  }
  // A work first written in another language with no English edition known: its ebook may be the original text, so
  // the card searches Project Gutenberg for it instead (pg null, search true).
  return [...by.values()].map(w => {
    const englishWork = !w.langs.size || w.langs.has(ENGLISH);
    const pg = w.english || (englishWork ? w.other : null);
    return { id: w.id, title: w.title, authors: w.authors, pg, ...(pg ? {} : { search: true }), wikis: w.wikis };
  }).filter(w => (w.pg || w.search) && w.authors.length).sort((a, b) => b.wikis - a.wikis || a.title.localeCompare(b.title));
}

function createGutenberg({ dataDir, logger = null, getSetting = () => null, fetchImpl = (...a) => fetch(...a), now = () => new Date(), sleep = ms => new Promise(r => setTimeout(r, ms)), starterFile = path.join(__dirname, '..', 'data', 'book_gutenberg.json') }) {
  const saved = dataDir ? path.join(dataDir, 'book-gutenberg.json') : null;
  let list = null, status = { fetchedAt: null, count: 0, lastError: null, running: false };
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  function current() {
    if (list) return list;
    const a = saved && read(saved), b = read(starterFile);
    const pick = a && (!b || (a.fetchedAt || '') >= (b.fetchedAt || '')) ? a : b;
    list = pick?.rows || [];
    status = { ...status, fetchedAt: pick?.fetchedAt || null, count: list.length };
    return list;
  }
  async function refresh() {
    if (status.running) return status;
    const old = current();
    status = { ...status, running: true };
    try {
      const bindings = [];
      for (const [i, [what, q]] of QUERIES.entries()) { if (i) await sleep(5000); bindings.push(...await askWikidata(fetchImpl, q(), `Gutenberg ${what}`)); }
      const rows = fromBindings(bindings);
      if (rows.length < Math.max(50, old.length * 0.7)) throw new Error(`Only ${rows.length} classics came back (had ${old.length}); the last list is kept`);
      const doc = { about: 'Well-known works with a Project Gutenberg ebook, from Wikidata (CC0), pulled by Omnibus.', fetchedAt: now().toISOString(), rows };
      if (saved) { const tmp = `${saved}.tmp`; fs.writeFileSync(tmp, JSON.stringify(doc)); fs.renameSync(tmp, saved); }
      list = rows;
      status = { fetchedAt: doc.fetchedAt, count: rows.length, lastError: null, running: false };
      logger?.info?.('books-gutenberg', `Gutenberg classics refreshed: ${rows.length}`, {});
    } catch (e) {
      status = { ...status, lastError: e.message, running: false };
      logger?.warn?.('books-gutenberg', 'Gutenberg classics refresh failed', { error: e.message });
    }
    return status;
  }
  const due = () => getSetting('books_gutenberg_refresh') !== '0' && (current(), !status.fetchedAt || now() - new Date(status.fetchedAt) >= MONTH);
  function startTimer() {
    const check = () => { if (due()) refresh(); };
    const first = setTimeout(check, 9 * 60 * 1000); first.unref?.();
    const t = setInterval(check, 6 * 3600 * 1000); t.unref?.();
  }
  return { current, refresh, status: () => (current(), status), startTimer, due };
}

// The book's page at Project Gutenberg, or a search there by title and author.
const bookUrl = row => (row.pg ? `https://www.gutenberg.org/ebooks/${encodeURIComponent(row.pg)}`
  : `https://www.gutenberg.org/ebooks/search/?query=${encodeURIComponent(`${row.title} ${(row.authors || [])[0] || ''}`.trim())}`);

module.exports = { createGutenberg, fromBindings, QUERIES, bookUrl };
