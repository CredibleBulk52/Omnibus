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

// ─── What each series is (2026-11-27, user: "yes" to deciding once per series, not book by book) ───
// The per-book rules above kept meeting new cases (Pern split, then The Fall of Gondolin filed with The Lord of the
// Rings, then Unfinished Tales, one book, taken for a series). What a name is has one answer for every book in it, so
// each series gets a kind, kept in book_series_rules (by its id, so a decision outlives the series row):
//   series  a story read in order: its own shelf in its own numbers (The Lord of the Rings, Dragonriders of Pern)
//   world   a series that holds other series (Pern, Middle Earth): a shelf in its numbers, with the series inside it
//   line    a publisher's line (Very Short Introductions): the book's line, not a series
//   none    not a series (Unfinished Tales, one collection; "Brzezinski", an author's name)
// Omnibus sets the kind for the plain cases and flags the rest (sure = 0: Needs you › Series to check); an admin's
// choice (by 'admin', on the series page) is never changed. A book's main series (its folder and the series in its
// files) follows from the kinds: the world that numbers it, else its numbered series, else a series of unnumbered
// books, else none (it stands alone, still on its shelves). Books whose series an admin edited keep theirs.
const LINE_WORDS = /\b(series|classics|studies|library|histories|introductions?|monographs?|readers?|guides|essentials|perspectives|initiative|masterworks)\b/i;
const LOOKED_UP = new Set(['hardcover', 'openlibrary', 'google', 'review', 'edit']);
const parseJ = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const num = p => { const n = parseFloat(p); return Number.isFinite(n) ? n : null; };

function rules(db) {
  try { return new Map(db.prepare('SELECT * FROM book_series_rules').all().map(r => [r.id, r])); } catch { return new Map(); }
}
const putRule = (db, r) => db.prepare(`INSERT INTO book_series_rules (id, name, kind, parent_id, display, by, sure, why, removed, at)
  VALUES (@id, @name, @kind, @parent_id, @display, @by, @sure, @why, @removed, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, parent_id = excluded.parent_id, display = excluded.display, by = excluded.by,
    sure = excluded.sure, why = excluded.why, removed = excluded.removed, at = CASE WHEN book_series_rules.kind IS excluded.kind AND book_series_rules.sure IS excluded.sure THEN book_series_rules.at ELSE excluded.at END`)
  .run({ display: null, removed: null, parent_id: null, why: null, ...r });

// The series in the catalogue with what is known of their books.
function gather(db) {
  const rows = db.prepare(`SELECT e.series_id AS sid, s.name, e.book_id, e.position, b.title, b.field_sources,
      (SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = e.book_id AND c.role = 'author' ORDER BY c.position LIMIT 1) AS author
    FROM book_series_entries e JOIN book_series s ON s.id = e.series_id JOIN books b ON b.id = e.book_id`).all();
  const all = db.prepare(`SELECT c.book_id, p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.role IN ('author', 'editor')`).all();
  const peopleOf = new Map(); for (const r of all) (peopleOf.get(r.book_id) || peopleOf.set(r.book_id, []).get(r.book_id)).push(r.name);
  const S = new Map();
  for (const r of rows) {
    const x = S.get(r.sid) || S.set(r.sid, { id: r.sid, name: r.name, books: new Map() }).get(r.sid);
    x.books.set(r.book_id, { position: r.position, title: r.title, src: parseJ(r.field_sources, {}).series, author: r.author, people: peopleOf.get(r.book_id) || [] });
  }
  return S;
}

// Omnibus's view of each series (an admin's decisions and earlier set-asides stay). → number of kinds changed
function classify(db) {
  const R = rules(db), S = gather(db);
  const list = [...S.values()];
  let changed = 0;
  const sub = (a, b) => a.books.size < b.books.size && [...a.books.keys()].every(k => b.books.has(k));
  const same = (a, b) => a.books.size === b.books.size && a.books.size > 1 && [...a.books.keys()].every(k => b.books.has(k));
  const decided = new Map();
  for (const x of list) {
    const r = R.get(x.id);
    if (r && (r.by === 'admin' || ['line', 'none'].includes(r.kind))) { decided.set(x.id, r.kind); continue; }
    const books = [...x.books.values()], n = books.length, k = N.titleKey(x.name);
    const firstAuthors = new Set(books.map(b => N.personKey(b.author || ''))).size;
    const positions = books.map(b => STD.position(b.position)).filter(p => p != null);
    const numbered = positions.length > 0, dup = new Set(positions).size < positions.length;
    const fromFilesOnly = books.every(b => !LOOKED_UP.has(b.src));
    const echoes = books.every(b => { const t = N.titleKey(b.title); return t === k || t.startsWith(k + ' '); });
    const authorName = books.every(b => b.people.some(p => { const pk = N.personKey(p); return pk === N.personKey(x.name) || pk.split(' ').pop() === k; }));
    let kind = 'series', sure = 1, why = null;
    if (STD.isPublisherLine(x.name, { books: n, firstAuthors })) { kind = 'line'; why = 'a publisher\'s line'; }
    else if (authorName) { kind = 'none'; why = 'the author\'s own name, not a series'; }
    else if (n === 1 && !numbered && echoes) { kind = 'none'; why = 'one book named like the series: the book itself'; }
    else if (list.some(o => o !== x && sub(o, x) && !['line', 'none'].includes(decided.get(o.id)))) { kind = 'world'; why = `holds ${list.filter(o => o !== x && sub(o, x)).map(o => o.name).join(', ')}`; }
    else if (fromFilesOnly && (n === 1 || dup)) {
      sure = 0;
      if (LINE_WORDS.test(x.name)) { kind = 'line'; why = 'only the files or the AI name it, and it reads like a publisher\'s line'; }
      else if (n === 1 && echoes) { kind = 'none'; why = 'only the files name it, and it is the book\'s own title'; }
      else why = dup ? 'only the files name it, and its books share one number' : 'only the files or the AI name it; no book source lists it';
    }
    // A name an admin put on a book by hand is a series (or a world), never set aside or flagged.
    if (books.some(b => b.src === 'edit') && (kind === 'line' || kind === 'none' || !sure)) { kind = 'series'; sure = 1; why = 'put on a book by you'; }
    const twin = list.find(o => o !== x && same(o, x));
    if (twin && kind !== 'line' && kind !== 'none' && why !== 'put on a book by you') { sure = 0; why = `the same books as ${twin.name}: one of the two may be the better name`; }
    decided.set(x.id, kind);
    if (!r || r.kind !== kind || r.sure !== sure || r.why !== why) changed++;
    putRule(db, { id: x.id, name: x.name, kind, parent_id: null, display: r?.display || null, by: 'auto', sure, why, removed: r?.removed || null });
  }
  // Parents: the smallest world holding all of a series' books (an admin's parent stays).
  const R2 = rules(db);
  for (const x of list) {
    const r = R2.get(x.id); if (!r || ['line', 'none'].includes(r.kind) || (r.by === 'admin')) continue;
    const holders = list.filter(o => o !== x && R2.get(o.id)?.kind === 'world' && sub(x, o)).sort((a, b) => a.books.size - b.books.size);
    const parent = holders[0]?.id || null;
    if (r.parent_id !== parent) db.prepare('UPDATE book_series_rules SET parent_id = ? WHERE id = ?').run(parent, x.id);
  }
  return changed;
}

// Books' series by the kinds: set-aside names taken off (a line goes to the book's line), main series chosen.
// → number of books changed
function settle(db, ids = null) {
  const R = rules(db);
  if (!R.size) return 0;
  const size = new Map(db.prepare('SELECT series_id, COUNT(*) AS n FROM book_series_entries GROUP BY series_id').all().map(r => [r.series_id, r.n]));
  const bookIds = ids || db.prepare('SELECT DISTINCT book_id FROM book_series_entries').all().map(r => r.book_id);
  const entriesOf = db.prepare('SELECT e.series_id, e.position, e.main, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?');
  const bookOf = db.prepare('SELECT id, line, line_index, field_sources, locked FROM books WHERE id = ?');
  let changed = 0;
  db.transaction(() => {
    for (const id of bookIds) {
      const b = bookOf.get(id); if (!b) continue;
      let entries = entriesOf.all(id);
      const before = JSON.stringify(entries.map(e => [e.series_id, e.main]));
      for (const e of entries.filter(x => ['line', 'none'].includes(R.get(x.series_id)?.kind))) {
        const r = R.get(e.series_id);
        const removed = parseJ(r.removed, []); if (!removed.some(x => x.book === id)) removed.push({ book: id, position: e.position, main: e.main });
        r.removed = JSON.stringify(removed);
        db.prepare('UPDATE book_series_rules SET removed = ? WHERE id = ?').run(r.removed, r.id);
        db.prepare('DELETE FROM book_series_entries WHERE book_id = ? AND series_id = ?').run(id, e.series_id);
        if (r.kind === 'line' && !b.line) {
          const fs = parseJ(b.field_sources, {}); fs.line = fs.line || fs.series || 'file';
          db.prepare('UPDATE books SET line = ?, line_index = ?, field_sources = ? WHERE id = ?').run(r.display || e.name, STD.position(e.position), JSON.stringify(fs), id);
          b.line = r.display || e.name;
        }
      }
      entries = entriesOf.all(id);
      const src = parseJ(b.field_sources, {}).series, locked = parseJ(b.locked, []).includes('series');
      let main = null;
      if ((src === 'edit' || locked) && entries.some(e => e.main)) main = entries.find(e => e.main);
      else {
        const kindOf = e => R.get(e.series_id)?.kind || 'series';
        const rank = (a, c) => (size.get(c.series_id) || 0) - (size.get(a.series_id) || 0) || (num(c.position) ?? -1) - (num(a.position) ?? -1) || a.name.length - c.name.length;
        const worlds = entries.filter(e => kindOf(e) === 'world' && num(e.position) != null);
        const numbered = entries.filter(e => kindOf(e) === 'series' && num(e.position) != null);
        const loose = entries.filter(e => kindOf(e) === 'series' && num(e.position) == null && !(size.get(e.series_id) > 1 && db.prepare("SELECT 1 FROM book_series_entries WHERE series_id = ? AND position IS NOT NULL AND position <> '' LIMIT 1").get(e.series_id)));
        main = worlds.sort(rank)[0] || numbered.sort(rank)[0] || loose.sort((a, c) => (size.get(a.series_id) || 0) - (size.get(c.series_id) || 0) || a.name.localeCompare(c.name))[0] || null;
      }
      for (const e of entries) {
        const m = main && e.series_id === main.series_id ? 1 : 0;
        if (e.main !== m) db.prepare('UPDATE book_series_entries SET main = ? WHERE book_id = ? AND series_id = ?').run(m, id, e.series_id);
      }
      if (JSON.stringify(entriesOf.all(id).map(e => [e.series_id, e.main])) !== before) {
        changed++;
        db.prepare("UPDATE books SET updated_at = datetime('now') WHERE id = ?").run(id);
      }
    }
    // Names an admin gave.
    for (const r of R.values()) if (r.display) db.prepare('UPDATE book_series SET name = ? WHERE id = ? AND name <> ?').run(r.display, r.id, r.display);
  })();
  return changed;
}

// Both, for the whole catalogue (at start, after scans and runs, after an admin's change). → books changed
function refresh(db, logger = null) {
  try {
    const kinds = classify(db), books = settle(db);
    if (kinds || books) logger?.info?.('books-series', `Series checked: ${kinds} series decided, ${books} book${books === 1 ? '' : 's'} changed`);
    return books;
  } catch (e) { logger?.warn?.('books-series', 'Series check failed', { error: e.message }); return 0; }
}

// An admin's decision on a series (the series page). kind: series | world | line | none; parentId: a world or null;
// name: shown for it; confirm: Omnibus's choice is right.
function decide(db, id, { kind, parentId, name, confirm } = {}) {
  const r = rules(db).get(id);
  const row = db.prepare('SELECT name FROM book_series WHERE id = ?').get(id);
  if (!r && !row) throw new Error('Series not found');
  const next = { id, name: r?.name || row.name, kind: r?.kind || 'series', parent_id: r?.parent_id || null, display: r?.display || null, by: 'admin', sure: 1, why: r?.why || null, removed: r?.removed || null };
  if (kind !== undefined) {
    if (!['series', 'world', 'line', 'none'].includes(kind)) throw new Error('Kind is series, world, line or none');
    next.kind = kind;
  }
  if (parentId !== undefined) {
    if (parentId && (parentId === id || !rules(db).get(parentId) && !db.prepare('SELECT 1 FROM book_series WHERE id = ?').get(parentId))) throw new Error('That series is not there');
    next.parent_id = parentId || null;
    if (parentId) { const p = rules(db).get(parentId); if (p && p.kind !== 'world') putRule(db, { ...p, kind: 'world', by: 'admin', sure: 1 }); }
  }
  if (name !== undefined) { const t = N.tidy(String(name || '')); next.display = t && t !== next.name ? t : null; if (!next.display && row) db.prepare('UPDATE book_series SET name = ? WHERE id = ?').run(next.name, id); }
  if (!confirm && kind === undefined && parentId === undefined && name === undefined) throw new Error('Nothing to change');
  // Back from a line or not-a-series: the books it was taken off get it again.
  if (['series', 'world'].includes(next.kind) && ['line', 'none'].includes(r?.kind)) {
    db.prepare('INSERT INTO book_series (id, name) VALUES (?, ?) ON CONFLICT(id) DO NOTHING').run(id, next.display || next.name);
    for (const x of parseJ(r.removed, [])) {
      if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(x.book)) continue;
      db.prepare('INSERT OR IGNORE INTO book_series_entries (book_id, series_id, position, sort, main) VALUES (?, ?, ?, ?, 0)').run(x.book, id, x.position ?? null, num(x.position));
      // A line it had been made: back off the book's line when it is that name.
      if (r.kind === 'line') db.prepare('UPDATE books SET line = NULL, line_index = NULL WHERE id = ? AND line = ?').run(x.book, next.display || next.name);
    }
    next.removed = null;
  }
  putRule(db, next);
  settle(db);
  return rules(db).get(id);
}

// For the series page and Needs you. → { kind, by, sure, why, parent, children, worlds }
function view(db, id) {
  const R = rules(db), r = R.get(id) || null;
  const nameOf = sid => db.prepare('SELECT name FROM book_series WHERE id = ?').get(sid)?.name || R.get(sid)?.display || R.get(sid)?.name || null;
  const children = [...R.values()].filter(x => x.parent_id === id && !['line', 'none'].includes(x.kind)).map(x => ({ id: x.id, name: nameOf(x.id),
    books: db.prepare('SELECT COUNT(*) AS n FROM book_series_entries WHERE series_id = ?').get(x.id).n })).filter(x => x.books > 0);
  return { kind: r?.kind || 'series', by: r?.by || null, sure: r ? !!r.sure : true, why: r?.why || null,
    parent: r?.parent_id ? { id: r.parent_id, name: nameOf(r.parent_id) } : null, children };
}
// Series waiting for an admin, and the ones set aside. → { check: [{id, name, kind, why}], aside: [...] }
function pending(db) {
  const R = [...rules(db).values()];
  const one = r => ({ id: r.id, name: r.display || r.name, kind: r.kind, why: r.why });
  return { check: R.filter(r => r.by === 'auto' && !r.sure).sort((a, b) => a.name.localeCompare(b.name)).map(one),
    aside: R.filter(r => ['line', 'none'].includes(r.kind)).sort((a, b) => a.name.localeCompare(b.name)).map(one) };
}

module.exports = { storySeries, pickMain, authorCounts, writeSeries, alsoIn, applySeriesOnce, isOrderVariant, seriesId, classify, settle, refresh, decide, view, pending, rules };
