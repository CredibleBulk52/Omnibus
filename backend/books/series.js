'use strict';
// ─── Books: a book in more than one series (2026-11-27) ───
// Sources list several series for one book: Hardcover gives The White Dragon as Dragonriders of Pern #3, Pern #5
// and Pern (Chronological Order) #21. Each is a list with its own numbers. User (2026-11-27): show each series as
// its own shelf (a Pern shelf and a Dragonriders shelf; a Middle Earth shelf and a Lord of the Rings shelf), in
// publication order; reading-order variants ("… (Chronological Order)") are orders of another series, not shelves.
// Before this, the lookup kept the first series Hardcover listed (its order differs from book to book) and the AI
// review could pair one list's name with another list's number, so Pern was split over two shelves with gaps.
//
// A book has one main series (book_series_entries.main = 1): the one its files are filed under, written as the
// series in metadata.opf, shown on its card. The rest are "also in" (main = 0), each with its own number, and each
// a shelf of its own. The main series is the same for all of an author's books: the one of the book's series that
// most of the author's other books are in (the widest: Pern, Middle Earth), then the higher number (the longer
// list), then the shorter name.
const crypto = require('crypto');
const N = require('./names');
const STD = require('./standard');

const sha = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const seriesId = name => 'bs_' + sha(N.titleKey(name));
// "Pern (Chronological Order)", "Discworld - Reading Order", "Star Wars Legends (Publication Order)".
const ORDER_VARIANT = /\b(chronolog\w*|reading order|publication order|internal order|in order)\b/i;
const isOrderVariant = name => ORDER_VARIANT.test(String(name || ''));

// The story series in a source record's list: tidy names with their numbers, lines and order variants left out,
// the first of each name kept. → [{ name, position }]
// titles: the book's title(s). A "series" with no number named like the book itself is the book, not a series
// (2026-11-27, user: Unfinished Tales is one book, a collection; Hardcover lists an "Unfinished Tales" series).
// A numbered one stays (Dune is Dune #1).
function storySeries(list, titles = []) {
  const out = [], seen = new Set();
  const own = (Array.isArray(titles) ? titles : [titles]).map(t => N.titleKey(t)).filter(Boolean);
  const echoes = k => own.some(t => t === k || t.startsWith(k + ' '));
  for (const s of list || []) {
    if (!s?.name || isOrderVariant(s.name) || STD.isPublisherLine(s.name)) continue;
    const name = STD.seriesName(s.name);
    const k = N.titleKey(name);
    if (!name || !k || seen.has(k)) continue;
    if (STD.position(s.position) == null && echoes(k)) continue;
    seen.add(k);
    out.push({ name, position: STD.position(s.position) });
  }
  return out;
}

// How many of the author's other books are in each series (any entry, main or not). → Map titleKey → count, with
// .numbered: the series that give some book of the author a number.
function authorCounts(db, bookId, authorNames = null) {
  const counts = new Map();
  counts.numbered = new Set();
  try {
    let ids;
    if (authorNames?.length) {
      const people = authorNames.map(n => db.prepare('SELECT id FROM book_people WHERE name = ? COLLATE NOCASE').get(n)?.id).filter(Boolean);
      ids = people.slice(0, 1);
    } else ids = db.prepare("SELECT person_id FROM book_credits WHERE book_id = ? AND role = 'author' ORDER BY position LIMIT 1").all(bookId).map(r => r.person_id);
    if (!ids.length) return counts;
    const rows = db.prepare(`SELECT s.name, COUNT(DISTINCT e.book_id) AS n, MAX(e.position IS NOT NULL AND e.position <> '') AS numbered FROM book_series_entries e JOIN book_series s ON s.id = e.series_id
      JOIN book_credits c ON c.book_id = e.book_id AND c.role = 'author' AND c.position = 0
      WHERE c.person_id = ? AND e.book_id <> ? GROUP BY s.id`).all(ids[0], bookId);
    for (const r of rows) { counts.set(N.titleKey(r.name), r.n); if (r.numbered) counts.numbered.add(N.titleKey(r.name)); }
  } catch { /* no catalogue yet */ }
  return counts;
}

// The main series of a list. counts: Map titleKey → books of the author in it.
// A series that numbers the book comes first: an unnumbered place in a wide series is loose (2026-11-27: The Fall of
// Gondolin is in Middle Earth with no number; its own series is Tales of Middle Earth). Among numbered ones the widest
// (Pern, Middle Earth). When none numbers the book: the narrowest series that numbers none of the author's books
// (Tales of Middle Earth); a series that numbers the others but not this book is no main series (Unfinished Tales in
// Middle Earth): the book stands alone, on that shelf as well. → entry or null
function pickMain(list, counts = new Map()) {
  if (!list?.length) return null;
  const num = s => { const n = parseFloat(s.position); return Number.isFinite(n) ? n : -1; };
  const c = s => counts.get(N.titleKey(s.name)) || 0;
  const numbered = list.filter(s => num(s) >= 0);
  if (!numbered.length) {
    const loose = list.filter(s => !counts.numbered?.has(N.titleKey(s.name)));
    return [...loose].sort((a, b) => c(a) - c(b) || a.name.localeCompare(b.name))[0] || null;
  }
  return [...numbered].sort((a, b) => c(b) - c(a) || num(b) - num(a) || a.name.length - b.name.length || a.name.localeCompare(b.name))[0];
}

// Write a book's series. main: { name, position } or null (none). also: the other series, or null to keep the
// ones it has (an edit or an AI answer changes only the main series).
function writeSeries(db, bookId, main, also = null) {
  const keep = also === null ? db.prepare(`SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id
    WHERE e.book_id = ? AND e.main = 0`).all(bookId) : also;
  db.prepare('DELETE FROM book_series_entries WHERE book_id = ?').run(bookId);
  const put = (s, isMain) => {
    const sid = seriesId(s.name);
    db.prepare('INSERT INTO book_series (id, name) VALUES (?, ?) ON CONFLICT(id) DO NOTHING').run(sid, s.name);
    const n = parseFloat(s.position);
    db.prepare('INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort, main) VALUES (?, ?, ?, ?, ?)')
      .run(bookId, sid, s.position ?? null, Number.isFinite(n) ? n : null, isMain ? 1 : 0);
  };
  if (main?.name) put(main, true);
  const mainKey = main?.name ? N.titleKey(main.name) : null;
  for (const s of keep || []) if (s?.name && N.titleKey(s.name) !== mainKey) put(s, false);
}

// A book's other series. → [{ id, name, position }]
function alsoIn(db, bookId) {
  try {
    return db.prepare(`SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id
      WHERE e.book_id = ? AND e.main = 0 ORDER BY s.name`).all(bookId);
  } catch { return []; }
}

// Once (2026-11-27): every looked-up book's series rebuilt from its saved Hardcover record (the one it was matched
// to), so a book is in each of its series with that series' own number, and an author's books share a main series.
// Books whose series was edited or locked keep theirs (their other series are added). No requests, no AI.
// v3 (2026-11-27): unnumbered places no longer make the main series; old AI suggestions of a series dropped.
// v4: a one-book "series" named like the book is dropped, and a book no series numbers stands alone unless a series
// of unnumbered books takes it.
const ONCE = 'books_series_v4';
function applySeriesOnce(db, getSetting, setSetting, logger = null) {
  if (getSetting(ONCE)) return 0;
  const parse = (v, d) => { try { return JSON.parse(v || '') ?? d; } catch { return d; } };
  const books = db.prepare('SELECT id, title, locked, field_sources FROM books').all();
  const lists = new Map();
  for (const b of books) {
    const hcId = db.prepare("SELECT value FROM book_identifiers WHERE book_id = ? AND scheme = 'hardcover'").get(b.id)?.value;
    const rows = db.prepare("SELECT source_id, score, data FROM book_candidates WHERE book_id = ? AND source = 'hardcover' ORDER BY score DESC").all(b.id);
    const row = (hcId && rows.find(r => r.source_id === String(hcId))) || rows.find(r => r.score >= 0.9);
    if (!row) continue;
    const data = parse(row.data, {});
    lists.set(b.id, storySeries(data.series, [b.title, data.title]));
  }
  // The author's counts from the records themselves (the catalogue still has one series per book).
  const first = db.prepare("SELECT person_id FROM book_credits WHERE book_id = ? AND role = 'author' ORDER BY position LIMIT 1");
  const byAuthor = new Map();
  for (const [id, list] of lists) {
    const a = first.get(id)?.person_id; if (!a) continue;
    const m = byAuthor.get(a) || Object.assign(new Map(), { numbered: new Set() });
    for (const s of list) { m.set(N.titleKey(s.name), (m.get(N.titleKey(s.name)) || 0) + 1); if (s.position != null) m.numbered.add(N.titleKey(s.name)); }
    byAuthor.set(a, m);
  }
  let changed = 0;
  const current = db.prepare(`SELECT s.name, e.position, e.main FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC`);
  db.transaction(() => {
    for (const b of books) {
      const list = lists.get(b.id); if (!list) continue;
      const src = parse(b.field_sources, {}).series, locked = parse(b.locked, []).includes('series');
      // The record lists no story series: a series an earlier pass took from it goes (files', AI's and edits stay).
      if (!list.length && src !== 'hardcover') continue;
      const had = current.all(b.id);
      const before = JSON.stringify(had.map(h => [h.name, h.position, h.main]));
      if (locked || src === 'edit') {
        const main = had.find(h => h.main) || null;
        writeSeries(db, b.id, main, list);
      } else {
        const mine = byAuthor.get(first.get(b.id)?.person_id);
        const counts = Object.assign(new Map(mine || []), { numbered: mine?.numbered || new Set() });
        // Not counting the book itself.
        for (const s of list) counts.set(N.titleKey(s.name), (counts.get(N.titleKey(s.name)) || 1) - 1);
        const main = pickMain(list, counts);
        writeSeries(db, b.id, main, list);
        if (src !== 'hardcover') {
          const fs = parse(b.field_sources, {}); fs.series = 'hardcover';
          db.prepare('UPDATE books SET field_sources = ? WHERE id = ?').run(JSON.stringify(fs), b.id);
        }
      }
      if (JSON.stringify(current.all(b.id).map(h => [h.name, h.position, h.main])) !== before) {
        changed++;
        db.prepare("UPDATE books SET updated_at = datetime('now') WHERE id = ?").run(b.id);
      }
    }
    db.exec('DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries)');
    // AI suggestions of a series from before the pair rule (2026-11-27: "Dragonriders of Pern" for books Hardcover
    // numbers in Pern): dropped; the series now comes from the records.
    for (const a of db.prepare("SELECT id, suggestion FROM book_ai_answers WHERE suggestion LIKE '%\"series%'").all()) {
      const sug = parse(a.suggestion, null); if (!sug?.changes) continue;
      delete sug.changes.series; delete sug.changes.seriesIndex;
      if (!Object.keys(sug.changes).length) delete sug.changes;
      db.prepare('UPDATE book_ai_answers SET suggestion = ? WHERE id = ?').run(Object.keys(sug).length ? JSON.stringify(sug) : null, a.id);
    }
  })();
  setSetting(ONCE, new Date().toISOString());
  logger?.info?.('books-series', `Series rebuilt from the saved records: ${changed} book${changed === 1 ? '' : 's'} changed`, { books: lists.size });
  return changed;
}

module.exports = { storySeries, pickMain, authorCounts, writeSeries, alsoIn, applySeriesOnce, isOrderVariant, seriesId };
