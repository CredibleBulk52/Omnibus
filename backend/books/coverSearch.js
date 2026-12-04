'use strict';
// ─── Books: covers found apart from a lookup (2026-12-03) ───
// User: "can we change the cover picker to independently of lookup fetch cover? ... some of my new dune books are using
// one series of cover art and another group are using a different one." The picker asks the sources itself for every
// cover they have of the book: each Hardcover edition (with its publisher, date and format, so one printing's art can
// be matched across a series), Open Library's editions of the work, and Google Books' editions. And for a series, the
// same publisher's edition covers of the series' other books, to set them all alike.
//
// A cover an admin may choose must be one Omnibus found (the lookups' or these): `allowed` remembers what was offered
// for each book for an hour, so the server never fetches an address that came from the page. Only https addresses with
// a host name (not a bare IP or localhost) are offered; the fetch itself checks the address is public (urlSafety.js).
const S = require('./standard');
const { looksForeign } = require('./language');

const HOUR = 3600000;
const flat = v => String(v || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// "Ace Books", "ACE", "Ace Hardcover": one publisher. Words that do not tell publishers apart are left out.
const PUBLISHER_NOISE = /\b(books?|publishing|publishers?|publications?|press|inc|llc|ltd|limited|co|company|group|corporation|corp|usa|us|uk|paperbacks?|hardcovers?|trade|mass market|an imprint of.*|imprint)\b/g;
const publisherKey = p => flat(p).replace(PUBLISHER_NOISE, ' ').replace(/\s+/g, ' ').trim();
const yearOf = d => { const m = String(d || '').match(/\b(1[5-9]\d\d|20\d\d)\b/); return m ? Number(m[1]) : null; };
const safe = url => {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && /[a-z]/i.test(u.hostname) && !/^\[|^localhost$|\.local$|\.internal$/i.test(u.hostname) && !/^[\d.]+$/.test(u.hostname); }
  catch { return false; }
};

function createCoverSearch({ db, sources, logger = null, now = () => Date.now() }) {
  const offered = new Map();   // book id → Map(url → expiry)
  const remember = (bookId, urls) => {
    const m = offered.get(bookId) || new Map();
    for (const u of urls) if (safe(u)) m.set(u, now() + HOUR);
    offered.set(bookId, m);
    if (offered.size > 500) offered.delete(offered.keys().next().value);
  };
  const allowed = (bookId, url) => safe(url) && (offered.get(bookId)?.get(url) || 0) > now();

  const bookOf = id => {
    const b = db.prepare('SELECT id, title, language FROM books WHERE id = ?').get(id);
    if (!b) return null;
    const a = db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position LIMIT 1").get(id);
    return { ...b, author: a?.name || null, language: S.language(b.language) || 'en' };
  };
  // The book's record at a source: what the lookups matched, else the book's own id, else a search by title and author.
  async function hardcoverId(book) {
    const c = db.prepare("SELECT source_id FROM book_candidates WHERE book_id = ? AND source = 'hardcover' ORDER BY score DESC LIMIT 1").get(book.id)?.source_id;
    if (/^\d+$/.test(String(c || ''))) return c;
    let own = null;
    try { own = db.prepare("SELECT value FROM book_identifiers WHERE book_id = ? AND scheme = 'hardcover'").get(book.id)?.value; } catch { /* no table */ }
    if (/^\d+$/.test(String(own || ''))) return own;
    const hits = (await sources.hardcover.search({ title: book.title, author: book.author, limit: 5 })).filter(h => !h.error);
    return hits.find(h => flat(h.title) === flat(book.title))?.sourceId || null;
  }
  async function openLibraryWork(book) {
    const c = db.prepare("SELECT data FROM book_candidates WHERE book_id = ? AND source = 'openlibrary' ORDER BY score DESC LIMIT 1").get(book.id)?.data;
    try { const w = JSON.parse(c || '{}').identifiers?.openlibrary_work; if (w) return w; } catch { /* below */ }
    const hits = await sources.openlibrary.search({ title: book.title, author: book.author, limit: 3 });
    return hits.find(h => flat(h.title) === flat(book.title))?.identifiers?.openlibrary_work || null;
  }
  // other: in another language than the book's (by the edition's word, else by its title).
  const tag = (book, list, source) => list.map(c => {
    const lang = S.language(c.language);
    return { ...c, source, year: yearOf(c.date), other: lang ? lang !== book.language : book.language === 'en' && !!c.title && looksForeign(c.title) };
  });

  // Every cover the sources have of the book. → { covers: [{ url, source, edition, title, publisher, year, format, readers, other }], problems }
  async function find(bookId) {
    const book = bookOf(bookId);
    if (!book) throw Object.assign(new Error('Book not found'), { status: 404 });
    const problems = [];
    const ask = async (name, fn) => { try { return await fn(); } catch (e) { problems.push(`${name}: ${e.message}`); return []; } };
    const [hc, ol, gg] = await Promise.all([
      ask('Hardcover', async () => { const id = await hardcoverId(book); return id ? tag(book, await sources.hardcover.editionCovers(id), 'hardcover') : []; }),
      ask('Open Library', async () => { const w = await openLibraryWork(book); return w ? tag(book, await sources.openlibrary.editionCovers(w), 'openlibrary') : []; }),
      ask('Google Books', async () => tag(book, (await sources.google.search({ title: book.title, author: book.author, limit: 10 }))
        .filter(v => (v.coverUrls || [])[0]).map(v => ({ url: v.coverUrls[0], edition: v.sourceId, title: v.title, publisher: v.publisher, date: v.editionDate, language: v.language })), 'google')),
    ]);
    const seen = new Set(), covers = [];
    // Hardcover's most read editions first (a popular printing's art), then by year.
    const order = list => [...list].sort((a, b) => (b.readers ?? -1) - (a.readers ?? -1) || (a.year ?? 9999) - (b.year ?? 9999));
    for (const c of [...order(hc).slice(0, 80), ...ol.slice(0, 40), ...gg.slice(0, 10)]) if (safe(c.url) && !seen.has(c.url)) { seen.add(c.url); covers.push(c); }
    remember(bookId, covers.map(c => c.url));
    logger?.info?.('books-covers', `Found ${covers.length} covers`, { id: bookId, hardcover: hc.length, openlibrary: ol.length, google: gg.length });
    return { covers, problems };
  }

  // The series' other books, each with the cover of its edition by the same publisher (the nearest in format and
  // year). pick: { publisher, format, year } of the cover chosen. → { series, books: [{ id, title, position, cover }] }
  async function seriesMatch(bookId, pick) {
    const key = publisherKey(pick?.publisher);
    if (!key) throw Object.assign(new Error('Choose a cover that names its publisher first.'), { status: 400 });
    const main = db.prepare('SELECT s.id, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC, s.name LIMIT 1').get(bookId);
    if (!main) throw Object.assign(new Error('This book is in no series.'), { status: 400 });
    const others = db.prepare(`SELECT e.book_id AS id, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id
      WHERE e.series_id = ? AND e.book_id <> ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`).all(main.id, bookId).slice(0, 40);
    const out = [];
    for (const o of others) {
      const book = bookOf(o.id);
      let cover = null;
      try {
        const id = await hardcoverId(book);
        const list = id ? tag(book, await sources.hardcover.editionCovers(id), 'hardcover').filter(c => safe(c.url) && publisherKey(c.publisher) === key && !c.other) : [];
        cover = list.sort((a, b) => (b.format && b.format === pick.format) - (a.format && a.format === pick.format)
          || Math.abs((a.year ?? 9999) - (pick.year ?? 0)) - Math.abs((b.year ?? 9999) - (pick.year ?? 0)) || (b.readers ?? -1) - (a.readers ?? -1))[0] || null;
      } catch (e) { logger?.warn?.('books-covers', 'Series match: a book could not be asked', { id: o.id, error: e.message }); }
      if (cover) remember(o.id, [cover.url]);
      out.push({ id: o.id, title: book.title, position: o.position ?? null, cover });
    }
    return { series: main, publisher: pick.publisher, books: out };
  }
  return { find, seriesMatch, allowed, publisherKey, safe };
}

module.exports = { createCoverSearch, publisherKey, safe };
