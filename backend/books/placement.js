'use strict';
// RETIRED (2026-12-02, cutover step 2): the library pages and the book page read book_class (classifier.js). Only
// parseLcc and callNumbersOf are still used (by the classifier); the shelving panel and its routes go in step 4.
// ─── Books: where a non-fiction book is shelved (2026-12-01; claude/BOOKS_CLASSIFICATION_PLAN.md, phase 2) ───
// Like a library's call number: every non-fiction book has one home, a section and a shelf, and the reason it is there.
// The scheme the user chose (option 1, library style):
//   History & World Regions  a place's history and politics together (call numbers D, E, F; JK, JN, JQ…), one shelf per
//                            region, plus Global & comparative, War & Military History, Empire & Revolution, World History
//   Politics & Government    Political Theory & Ideologies, International Relations, Security & Conflict, Political
//                            Economy & Development, Human Rights, General
//   Religion                 Islam, Christianity, Judaism, Other traditions, General
//   every other subject      one shelf (Philosophy, Economics & Business, Law…); the browse page puts a section of
//                            fewer than 5 books on Other subjects (user, 2026-12-01)
// Where the home comes from, first found wins:
//   1. a Library of Congress call number, from Open Library's records already saved by lookups (no new requests);
//   2. the book's genres and tags (its first genre as the subject; region and country tags for the place);
//   3. an admin's choice, which stays (locked) until the admin clears it.
// The AI (on a click) is to come for books the rules place badly. Nothing is written until an admin applies a dry run.
const G = require('./genres');

const HISTORY = 'History & World Regions', POLITICS = 'Politics & Government', RELIGION = 'Religion', OTHER = 'Other subjects', GLOBAL = 'Global & comparative';
const REGIONS = ['Middle East & North Africa', 'Europe', 'Russia & Eurasia', 'Asia & Pacific', 'Africa', 'United States & Canada', 'Latin America'];
const SHELVES = {
  [HISTORY]: [...REGIONS, GLOBAL, 'War & Military History', 'Empire & Revolution', 'World History'],
  [POLITICS]: ['Political Theory & Ideologies', 'International Relations', 'Security & Conflict', 'Political Economy & Development', 'Human Rights', 'General'],
  [RELIGION]: ['Islam', 'Christianity', 'Judaism', 'Other traditions', 'General'],
};
// Our region tags → the region shelves (Asia is one shelf until it has enough books to split).
const TAG_REGION = { 'East Asia': 'Asia & Pacific', 'South Asia': 'Asia & Pacific', 'Southeast Asia': 'Asia & Pacific', 'North America': 'United States & Canada' };

// ── Call numbers ──
// "DS63.18 .I57 2009" → { text, cls: 'DS', num: 63.18 }. Not Library of Congress: MLC/MLCS stand-ins, fiction (P…).
function parseLcc(text) {
  const t = String(text || '').trim();
  const m = t.replace(/\s+/g, '').match(/^([A-Z]{1,3})(\d+(?:\.\d+)?)/);
  if (!m || /^MLC/.test(m[1])) return null;
  return { text: t, cls: m[1], num: parseFloat(m[2]) };
}
const inRange = (c, cls, lo, hi) => c && c.cls === cls && c.num >= lo && c.num <= hi;
function lccSection(c) {
  if (!c) return null;
  const a = c.cls, f = a[0];
  if (a === 'BF') return 'Psychology';
  if (inRange(c, 'BJ', 1188, 1295)) return RELIGION;                           // religious ethics
  if (['B', 'BC', 'BD', 'BH', 'BJ'].includes(a)) return 'Philosophy';
  if (f === 'B') return RELIGION;                                              // BL–BX
  if (f === 'C' || f === 'D' || f === 'E' || f === 'F') return HISTORY;
  if (f === 'J' || a === 'HX' || a === 'U' || a === 'V' || inRange(c, 'HV', 6430, 6433.9)) return POLITICS;   // HV6431: terrorism
  if (['HB', 'HC', 'HD', 'HE', 'HF', 'HG', 'HJ'].includes(a)) return 'Economics & Business';
  if (f === 'H' || a === 'GN' || a === 'GT') return 'Society & Culture';
  if (f === 'K') return 'Law';
  if (f === 'Q' || f === 'R' || a === 'GB' || a === 'GE') return 'Science';
  if (f === 'T') return 'Technology';
  if (f === 'N') return 'Art & Design';
  return null;   // A, G, L, M, P, S, Z: left to the genres
}
// The place a call number is about (the classes that file by place).
function lccRegion(c) {
  if (!c) return null;
  const { cls: a, num: n } = c;
  if (a === 'DS') return n < 35 || n >= 330 ? 'Asia & Pacific' : 'Middle East & North Africa';
  if (a === 'DK') return 'Russia & Eurasia';
  if (a === 'DT') return n >= 43 && n <= 346 ? 'Middle East & North Africa' : 'Africa';
  if (a === 'DR') return n >= 401 && n <= 741 ? 'Middle East & North Africa' : 'Europe';   // Turkey
  if (['DA', 'DB', 'DC', 'DD', 'DE', 'DF', 'DG', 'DH', 'DJ', 'DL', 'DN', 'DP', 'DQ', 'JN'].includes(a)) return 'Europe';
  if (a === 'D' && n >= 901 && n <= 1075) return 'Europe';
  if (a === 'DU') return 'Asia & Pacific';
  if (a === 'E' || a === 'JK' || a === 'KF' || (a === 'F' && n < 1201)) return 'United States & Canada';
  if (a === 'F') return 'Latin America';
  if (a === 'JL') return n < 500 ? 'United States & Canada' : 'Latin America';
  if (a === 'JQ') return n < 1758 ? 'Asia & Pacific' : n < 1870 ? 'Middle East & North Africa' : n < 4000 ? 'Africa' : 'Asia & Pacific';
  return null;
}
const THEORY = new Set(['JA', 'JC', 'JF', 'HX']), INTERNATIONAL = new Set(['JZ', 'JX']);

// ── Tags ──
// The regions a book's tags name (a country brings its region): one is the book's place; several make it comparative.
function tagRegions(tags) {
  const T = G.taxonomy(), out = new Set();
  for (const name of tags || []) {
    const t = T.tagOf.get(String(name).toLowerCase());
    if (!t) continue;
    const region = t.group === 'Region' ? t.name : t.group === 'Country' ? t.within : null;
    if (region) out.add(TAG_REGION[region] || region);
  }
  return [...out];
}
const has = (tags, ...names) => names.some(n => (tags || []).includes(n));

// One book's home. book: { genres, tags }, callNumbers: [text], mainPlace: the classifier's main place (a region or
// country tag) when it named one (2026-12-01, metadata plan). → { section, shelf, source, reason, callNumber }
function placeBook(book, callNumbers = [], { mainPlace = null } = {}) {
  const T = G.taxonomy();
  const c = callNumbers.map(parseLcc).find(Boolean) || null;
  const tags = book.tags || [];
  const first = (book.genres || []).find(g => T.genreOf.get(String(g).toLowerCase())?.kind === 'nonfiction') || null;
  let section = lccSection(c), source = section ? 'lcc' : 'tags';
  if (!section) section = first === 'History' ? HISTORY : first === 'Politics & Government' ? POLITICS : first || OTHER;
  // D on its own is world history (wars, world politics): it files by period, not place, so tags give it no region. A
  // politics book there (Mearsheimer's Tragedy of Great Power Politics, D397) stands with politics, as a bookstore has it.
  const world = !!c && c.cls === 'D' && !lccRegion(c);
  if (world && first === 'Politics & Government') section = POLITICS;
  const fromTags = world ? [] : tagRegions(tags);
  const main = !world && mainPlace ? tagRegions([mainPlace])[0] || null : null;
  const region = lccRegion(c) || main || (fromTags.length === 1 ? fromTags[0] : fromTags.length > 1 ? GLOBAL : null);
  const why = [c ? `LC ${c.text}` : first ? `Genre: ${first}` : 'No subject', ...(region && !lccRegion(c) && main ? [`Main place: ${mainPlace}`] : region && !lccRegion(c) && fromTags.length ? [`Tags: ${fromTags.join(', ')}`] : [])];
  // A place's politics stands with its history (library style), unless the call number makes it theory or international relations.
  if (section === POLITICS && region && region !== GLOBAL && !(c && (THEORY.has(c.cls) || INTERNATIONAL.has(c.cls)))) section = HISTORY;
  let shelf = 'General';
  if (section === HISTORY) {
    shelf = region || (c && (inRange(c, 'D', 501, 680) || inRange(c, 'D', 731, 838) || c.cls === 'U') || has(tags, 'Military History', 'Cold War') ? 'War & Military History'
      : has(tags, 'Colonialism & Empire', 'Revolutions') ? 'Empire & Revolution' : 'World History');
  } else if (section === POLITICS) {
    shelf = c && THEORY.has(c.cls) ? 'Political Theory & Ideologies' : c && INTERNATIONAL.has(c.cls) ? 'International Relations'
      : c && (c.cls === 'U' || c.cls === 'V' || c.cls === 'HV') ? 'Security & Conflict' : world ? 'International Relations'
      // International relations before theory: most books with both tags are about world politics (World Order, The Grand Chessboard).
      : has(tags, 'International Relations') || region === GLOBAL ? 'International Relations' : has(tags, 'Political Theory') ? 'Political Theory & Ideologies'
      : has(tags, 'Security & Terrorism', 'Conflict & Peace') ? 'Security & Conflict' : has(tags, 'Political Economy', 'Development') ? 'Political Economy & Development'
      : has(tags, 'Human Rights') ? 'Human Rights' : 'General';
  } else if (section === RELIGION) {
    shelf = c?.cls === 'BP' ? 'Islam' : c?.cls === 'BM' ? 'Judaism' : c && (['BR', 'BS', 'BT', 'BV', 'BX'].includes(c.cls) || inRange(c, 'BJ', 1188, 1295)) ? 'Christianity'
      : c && (c.cls === 'BQ' || inRange(c, 'BL', 1100, 2790)) ? 'Other traditions'
      : has(tags, 'Islam') ? 'Islam' : has(tags, 'Christianity') ? 'Christianity' : has(tags, 'Judaism') ? 'Judaism' : has(tags, 'Buddhism', 'Hinduism') ? 'Other traditions' : 'General';
  }
  return { section, shelf, source, reason: why.join(' · '), callNumber: c?.text || null };
}

// ── Stored homes ──
function initPlacementSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_placement (
    book_id TEXT PRIMARY KEY, section TEXT NOT NULL, shelf TEXT NOT NULL,
    source TEXT NOT NULL,          -- lcc | tags | admin
    reason TEXT, call_number TEXT, -- why it is there; the call number used (kept: lookups' saved records can be refreshed)
    locked INTEGER NOT NULL DEFAULT 0, updated_at TEXT DEFAULT (datetime('now')))`);
}

function createPlacement(db) {
  initPlacementSchema(db);
  const json = v => { try { return JSON.parse(v || '[]'); } catch { return []; } };
  // A book's call numbers: the one kept with its home, then Open Library's saved edition and work records.
  const ids = db.prepare("SELECT scheme, value FROM book_identifiers WHERE book_id = ? AND scheme IN ('isbn', 'openlibrary_work', 'openlibrary_edition')");
  const cached = db.prepare("SELECT body FROM book_lookup_cache WHERE source = 'openlibrary' AND query = ?");
  function callNumbersOf(book, stored) {
    const out = [];
    const take = q => { try { const o = JSON.parse(cached.get(q)?.body || 'null'); for (const x of o?.lc_classifications || []) if (x && !out.includes(x)) out.push(x); } catch { /* not JSON */ } };
    for (const r of ids.all(book.id)) take(r.scheme === 'isbn' ? `/isbn/${r.value}.json` : r.scheme === 'openlibrary_work' ? `/works/${r.value}.json` : `/books/${r.value}.json`);
    if (book.isbn) take(`/isbn/${book.isbn}.json`);
    if (stored?.call_number && !out.includes(stored.call_number)) out.unshift(stored.call_number);
    return out;
  }
  const nonfiction = () => db.prepare("SELECT id, title, isbn, genres, tags, library_id FROM books WHERE kind = 'nonfiction' ORDER BY sort_title").all();
  const stored = () => new Map(db.prepare('SELECT * FROM book_placement').all().map(r => [r.book_id, r]));
  // Every non-fiction book: its home now and the one the rules give. A locked (admin) home is kept.
  function preview() {
    const have = stored();
    return nonfiction().map(b => {
      const s = have.get(b.id) || null;
      const p = placeBook({ genres: json(b.genres), tags: json(b.tags) }, callNumbersOf(b, s));
      const next = s?.locked ? { section: s.section, shelf: s.shelf, source: 'admin', reason: s.reason, callNumber: s.call_number } : p;
      return { id: b.id, title: b.title, library: b.library_id, now: s ? { section: s.section, shelf: s.shelf, source: s.source } : null, next, rules: p,
        locked: !!s?.locked, changed: !s || s.section !== next.section || s.shelf !== next.shelf };
    });
  }
  const upsert = db.prepare(`INSERT INTO book_placement (book_id, section, shelf, source, reason, call_number, locked, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(book_id) DO UPDATE SET section = excluded.section, shelf = excluded.shelf, source = excluded.source, reason = excluded.reason,
      call_number = COALESCE(excluded.call_number, call_number), locked = excluded.locked, updated_at = excluded.updated_at`);
  // Write the rules' homes (locked ones stay); homes of books no longer non-fiction go.
  function apply() {
    const rows = preview();
    let written = 0;
    db.transaction(() => {
      for (const r of rows) if (!r.locked && (r.changed || !r.now)) { upsert.run(r.id, r.next.section, r.next.shelf, r.next.source, r.next.reason, r.next.callNumber, 0); written++; }
      db.prepare("DELETE FROM book_placement WHERE book_id NOT IN (SELECT id FROM books WHERE kind = 'nonfiction')").run();
    })();
    return { written, books: rows.length };
  }
  // An admin's choice for one book (kept until cleared), or back to the rules.
  function choose(bookId, { section, shelf }) {
    const b = db.prepare("SELECT id, isbn, genres, tags, kind FROM books WHERE id = ?").get(bookId);
    if (!b) throw Object.assign(new Error('Book not found'), { status: 404 });
    if (b.kind !== 'nonfiction') throw Object.assign(new Error('Only non-fiction books are shelved by subject.'), { status: 400 });
    const sec = String(section || '').trim().slice(0, 80), sh = String(shelf || '').trim().slice(0, 80) || 'General';
    if (!sec) throw Object.assign(new Error('Choose a section.'), { status: 400 });
    upsert.run(b.id, sec, sh, 'admin', 'Chosen by an admin', null, 1);
    return homeOf(b.id);
  }
  function clear(bookId) {
    db.prepare('DELETE FROM book_placement WHERE book_id = ?').run(bookId);
    const b = db.prepare("SELECT id, isbn, genres, tags, kind FROM books WHERE id = ?").get(bookId);
    if (b?.kind === 'nonfiction') { const p = placeBook({ genres: json(b.genres), tags: json(b.tags) }, callNumbersOf(b, null)); upsert.run(b.id, p.section, p.shelf, p.source, p.reason, p.callNumber, 0); }
    return homeOf(bookId);
  }
  // A book's home for its page: stored, else what the rules would give (not saved).
  function homeOf(bookId) {
    const s = db.prepare('SELECT * FROM book_placement WHERE book_id = ?').get(bookId);
    if (s) return { section: s.section, shelf: s.shelf, source: s.source, reason: s.reason, callNumber: s.call_number, locked: !!s.locked, saved: true };
    const b = db.prepare("SELECT id, isbn, genres, tags, kind FROM books WHERE id = ?").get(bookId);
    if (b?.kind !== 'nonfiction') return null;
    return { ...placeBook({ genres: json(b.genres), tags: json(b.tags) }, callNumbersOf(b, null)), locked: false, saved: false };
  }
  return { preview, apply, choose, clear, homeOf, callNumbersOf };
}

// The sections and shelves an admin can choose from: the three divided sections, then every non-fiction genre as a
// one-shelf section, then Other subjects.
function scheme() {
  const T = G.taxonomy();
  const rest = T.genres.filter(g => g.kind === 'nonfiction' && !['History', 'Politics & Government', 'Religion'].includes(g.name)).map(g => ({ name: g.name, shelves: ['General'] }));
  return { sections: [{ name: HISTORY, shelves: SHELVES[HISTORY] }, { name: POLITICS, shelves: SHELVES[POLITICS] }, { name: RELIGION, shelves: SHELVES[RELIGION] }, ...rest, { name: OTHER, shelves: ['General'] }] };
}

// Routes: the dry run and Apply (Manage library), an admin's choice for one book (its page).
function registerPlacementRoutes({ app, db, requireAdmin, logger = null }) {
  const P = createPlacement(db);
  const send = fn => (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(fn(req)); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Shelving failed. Please try again.' }); if (!e.status) logger?.warn?.('books-placement', e.message); }
  };
  app.get('/api/admin/bookshelf/placement', requireAdmin, send(() => {
    const rows = P.preview();
    return { scheme: scheme(), rows, books: rows.length, placed: rows.filter(r => r.now).length, changes: rows.filter(r => r.changed).length,
      locked: rows.filter(r => r.locked).length, fromCallNumbers: rows.filter(r => r.next.source === 'lcc').length };
  }));
  app.post('/api/admin/bookshelf/placement/apply', requireAdmin, send(() => {
    const r = P.apply();
    logger?.info?.('books-placement', `Non-fiction shelved: ${r.written} of ${r.books} books placed or moved`);
    return r;
  }));
  app.get('/api/admin/bookshelf/placement/scheme', requireAdmin, send(() => scheme()));
  app.put('/api/admin/bookshelf/books/:id/placement', requireAdmin, send(req => ({ placement: P.choose(req.params.id, req.body || {}) })));
  app.delete('/api/admin/bookshelf/books/:id/placement', requireAdmin, send(req => ({ placement: P.clear(req.params.id) })));
  return P;
}

module.exports = { placeBook, scheme, registerPlacementRoutes, parseLcc, lccSection, lccRegion, tagRegions, createPlacement, initPlacementSchema, SHELVES, REGIONS, HISTORY, POLITICS, RELIGION, OTHER, GLOBAL };
