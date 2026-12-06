'use strict';
// ─── Books: shelves (2026-12-01; claude/BOOKS_SHELVES_PLAN.md) ───
// One kind of shelf. A shelf holds single books and groups: a whole series or a publisher's line, each shown on the
// shelf's page as its own shelf in order. Every reader has My Nightstand (the Books side's My Pull Box), made on first
// use. A shelf is private, shared (others may follow it, a live link, or copy it) or a library shelf (made by an
// admin, seen by everyone). A book on its own that is also inside a series or line on the same shelf is shown once,
// in that group. Finished books are marked by the reader's own Mark as read / the reader (book_reading.finished).
//
// Links that outlive renames (a series' id is a hash of its name, so a rename or a merge makes a new series): a
// series item remembers its books (last_ids) and moves to the series that now holds most of them; a book item
// remembers its title and author and moves to the book that has them (a file renamed outside Omnibus comes back as
// a new book; a duplicate's record is forgotten). An item that cannot be found is listed as gone, never dropped.
//
// Rule shelves and the reader's hand (2026-12-02; user: "personal shelves made with rules can also have books manually
// added to them. rules still apply for automated adding"): a rule shelf also holds the books, series and lines added to
// it by hand, in its own order with the rest, and a book taken off it stays off though the rules match it (an item of
// type 'hidden'; put back from the shelf's page, or by adding the book again).
//
// Gaps (2026-12-05, user: the bookseller's proposed shelves keep the books the library lacks): an item of type 'wanted'
// is a book not in the library, kept with its title, author and Discover card; when a book with that title and author
// arrives, the item becomes that book, in its place on the shelf. Hand-made shelves only.
const crypto = require('crypto');
const N = require('./names');
const R = require('./shelfRules');

const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const TYPES = new Set(['book', 'series', 'line', 'wanted']);
const mainTitle = t => String(t || '').split(/\s*[:(]\s*/)[0];
// What a gap keeps of the book's card (Discover's item shape), small.
const PICK_FIELDS = ['cover', 'blurb', 'link', 'linkSource', 'year', 'readers', 'weeks', 'kind', 'genres', 'moods', 'awards', 'adaptations', 'free', 'series'];
function pickOf(p) {
  const out = {};
  for (const k of PICK_FIELDS) if (p?.[k] != null && p[k] !== '') out[k] = p[k];
  if (out.cover && !/^https:\/\//.test(String(out.cover))) delete out.cover;
  if (out.link && !/^https?:\/\//.test(String(out.link))) delete out.link;
  if (out.blurb) out.blurb = String(out.blurb).slice(0, 1200);
  const json = JSON.stringify(out);
  return json.length > 6000 ? { cover: out.cover, link: out.link, linkSource: out.linkSource, blurb: out.blurb?.slice(0, 600) } : out;
}
const NIGHTSTAND = 'My Nightstand';

function initShelvesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_shelves (
      id TEXT PRIMARY KEY, owner_id TEXT, name TEXT NOT NULL, description TEXT,
      kind TEXT NOT NULL DEFAULT 'shelf',            -- nightstand | shelf
      visibility TEXT NOT NULL DEFAULT 'private',    -- private | shared | library
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
    CREATE UNIQUE INDEX IF NOT EXISTS book_shelves_one_nightstand ON book_shelves(owner_id) WHERE kind = 'nightstand';
    CREATE TABLE IF NOT EXISTS book_shelf_items (
      shelf_id TEXT NOT NULL, item_type TEXT NOT NULL, item_id TEXT NOT NULL,
      label TEXT,          -- the name when added (and the author for a book): shown if the item is gone, used to find it again
      position REAL,       -- order on the shelf (single books are arranged by hand)
      snapshot TEXT,       -- JSON: a series' book titles when added (what counts as new); a book's title and author keys
      last_ids TEXT,       -- JSON: a series' or line's book ids last seen (to follow a rename)
      added_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (shelf_id, item_type, item_id));
    CREATE TABLE IF NOT EXISTS book_shelf_follows (user_id TEXT NOT NULL, shelf_id TEXT NOT NULL, followed_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, shelf_id));
  `);
  // Stage 3 (2026-12-01): rules (JSON: a rule shelf fills itself; shelfRules.js), sort (a rule shelf's order),
  // on_home / home_order (a library shelf shown as a row on Books Home, in that order).
  const cols = new Set(db.prepare('PRAGMA table_info(book_shelves)').all().map(c => c.name));
  for (const [c, type] of [['rules', 'TEXT'], ['sort', 'TEXT'], ['on_home', 'INTEGER NOT NULL DEFAULT 0'], ['home_order', 'REAL']]) {
    if (!cols.has(c)) db.exec(`ALTER TABLE book_shelves ADD COLUMN ${c} ${type}`);
  }
  renameRulesOnce(db);
}
// Once, at the scheme cutover (2026-12-02): rule shelves' old genre and tag names become today's ("Politics &
// Government" is Politics and Social Sciences, "Conflict & Peace" is Security & Conflict). → shelves changed, or null.
function renameRulesOnce(db) {
  const KEY = 'books_rules_scheme', VERSION = '2026-12-02';
  try { if (db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY)?.value === VERSION) return null; } catch { return null; }   // no settings table (tests)
  const G = require('./genres');
  const walk = g => ({ ...g, rules: g.rules.map(r => (r.rules ? walk(r) : (r.field === 'genre' || r.field === 'tag') && G.currentName(r.value, r.field) ? { ...r, value: G.currentName(r.value, r.field) } : r)) });
  let n = 0;
  db.transaction(() => {
    for (const s of db.prepare('SELECT id, rules FROM book_shelves WHERE rules IS NOT NULL').all()) {
      let g = null; try { g = JSON.parse(s.rules); } catch { continue; }
      if (!g || !Array.isArray(g.rules)) continue;
      const next = JSON.stringify(walk(g));
      if (next !== s.rules) { db.prepare('UPDATE book_shelves SET rules = ? WHERE id = ?').run(next, s.id); n++; }
    }
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(KEY, VERSION);
  })();
  return n;
}

// cardsFor(ids): the library's book cards in that order (routes.js listCards). monitor: the downloader's series
// follows (downloadMonitoring.js; null when downloads are not set up). canDownload(req): may this reader download.
// requests: bookRequests.js (a reader's open requests, for placeholders).
const flat = t => String(t || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\b(the|series|novels|saga|books?)\b/g, ' ').replace(/\s+/g, ' ').trim();
const lastName = n => String(n || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L} ]+/gu, ' ').trim().split(/\s+/).pop() || '';
const MAX_GAP = 60;   // numbered gaps shown for a series not followed (a series numbered past this is a line or an error)

function registerShelfRoutes({ app, db, requireAuth, cardsFor, logger = null, monitor = null, canDownload = () => false, requests = null }) {
  initShelvesSchema(db);
  const userOf = req => { const u = String(req.user?.sub || req.user?.id || ''); if (!u) throw fail('Sign in again.', 401); return u; };
  const isAdmin = req => req.user?.role === 'admin';
  const send = fn => async (req, res) => {
    try { const out = await fn(req, res); if (out !== undefined) res.set('Cache-Control', 'no-store').json(out); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The shelf could not be updated. Please try again.' }); if (!e.status) logger?.warn?.('books-shelves', e.message); }
  };
  const userName = id => { try { return db.prepare('SELECT username FROM users WHERE id = ?').get(id)?.username || null; } catch { return null; } };
  const userExists = id => { try { return !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id); } catch { return true; } };
  const finishedOf = (user, ids) => {
    if (!ids.length) return new Set();
    try { return new Set(db.prepare(`SELECT book_id FROM book_progress WHERE user_id = ? AND finished = 1 AND book_id IN (SELECT value FROM json_each(?))`).all(user, JSON.stringify(ids)).map(r => r.book_id)); }
    catch { return new Set(); }
  };

  // ── Rule shelves (stage 3) ──
  // The facts rules test, for every book, with this reader's own state (memo: one request's copy).
  const json = v => parse(v, []);
  function factsFor(user, memo) {
    if (memo.facts) return memo.facts;
    const authors = new Map(), series = new Map(), state = new Map();
    for (const r of db.prepare(`SELECT c.book_id, p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.role IN ('author', 'editor')
      ORDER BY c.book_id, c.role = 'editor', c.position`).iterate()) { if (!authors.has(r.book_id)) authors.set(r.book_id, []); authors.get(r.book_id).push(r.name); }
    for (const r of db.prepare('SELECT e.book_id, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id').iterate()) {
      if (!series.has(r.book_id)) series.set(r.book_id, []); series.get(r.book_id).push(r.name);
    }
    try { for (const r of db.prepare('SELECT book_id, finished FROM book_progress WHERE user_id = ?').iterate(user)) state.set(r.book_id, r.finished ? 'finished' : 'reading'); } catch { /* no reader yet */ }
    memo.facts = db.prepare('SELECT id, title, kind, genres, tags, publisher, line, first_published, year, library_id, created_at FROM books').all().map(b => ({
      id: b.id, title: b.title, kind: b.kind, genres: json(b.genres), tags: json(b.tags), publisher: b.publisher, line: b.line,
      year: parseInt(String(b.first_published || b.year || '').slice(0, 4), 10) || null, library: b.library_id, added: b.created_at,
      authors: authors.get(b.id) || [], series: series.get(b.id) || [], status: state.get(b.id) || 'unread' }));
    return memo.facts;
  }
  // Each series' lead author: the one with most books in it (then the one of its first book).
  function seriesLeads(memo) {
    if (!memo.leads) memo.leads = R.seriesLeads(db);
    return memo.leads;
  }
  // The library picker (?library=): rule shelves and Home rows show that library's books; hand-made shelves show all.
  // A user limited to some Books libraries (2026-12-05) gets theirs: one id or a list (libScope.js).
  const L = require('./libScope');
  const libraryOf = req => {
    const id = String(req.query?.library || '');
    let picked = null;
    if (id && id !== 'all') { try { picked = db.prepare('SELECT 1 FROM book_libraries WHERE id = ?').get(id) ? id : null; } catch { picked = null; } }
    return L.scoped(picked);
  };
  // A rule shelf's books, in its order. → { ids, cards() }
  function ruleMatch(rules, sort, user, memo, lib) {
    const facts = factsFor(user, memo);
    const ids = R.hasRule(rules) ? facts.filter(f => L.has(lib, f.library) && R.matches(f, rules)).map(f => f.id) : [];
    return { ids, cards: () => R.orderBooks(cardsFor(ids), R.SORTS.includes(sort) ? sort : 'author', { leads: seriesLeads(memo), added: new Map(facts.map(f => [f.id, f.added])) }) };
  }
  const rulesOf = s => (s?.rules ? R.normalizeRules(parse(s.rules, null)) : null);

  // ── Shelves ──
  const shelfRow = id => db.prepare('SELECT * FROM book_shelves WHERE id = ?').get(id);
  function nightstandOf(user, create = true) {
    let s = db.prepare("SELECT * FROM book_shelves WHERE owner_id = ? AND kind = 'nightstand'").get(user);
    if (!s && create) {
      db.prepare("INSERT OR IGNORE INTO book_shelves (id, owner_id, name, kind) VALUES (?, ?, ?, 'nightstand')").run('shn_' + crypto.randomUUID(), user, NIGHTSTAND);
      s = db.prepare("SELECT * FROM book_shelves WHERE owner_id = ? AND kind = 'nightstand'").get(user);
    }
    return s || null;
  }
  // 'nightstand' names the reader's own.
  const resolveId = (req, id) => (id === 'nightstand' ? nightstandOf(userOf(req)).id : id);
  const canSee = (s, user) => !!s && (s.owner_id === user || s.visibility === 'library' || (s.visibility === 'shared' && userExists(s.owner_id)));
  const canEdit = (s, user, admin) => !!s && (s.visibility === 'library' ? admin : s.owner_id === user);
  function shelfFor(req, id, { edit = false } = {}) {
    const user = userOf(req), s = shelfRow(resolveId(req, id));
    if (!canSee(s, user)) throw fail('Shelf not found', 404);
    if (edit && !canEdit(s, user, isAdmin(req))) throw fail('Only the shelf\'s owner can change it.', 403);
    return s;
  }
  const touch = id => db.prepare("UPDATE book_shelves SET updated_at = datetime('now') WHERE id = ?").run(id);

  // ── What an item holds (following renames) ──
  const seriesBooks = db.prepare(`SELECT e.book_id AS id, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id
    WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`);
  const seriesName = id => db.prepare('SELECT name FROM book_series WHERE id = ?').get(id)?.name || null;
  const lineBooks = key => db.prepare("SELECT id, line, line_index FROM books WHERE line IS NOT NULL AND line <> ''").all()
    .filter(b => N.titleKey(b.line) === key)
    .sort((a, b) => (parseFloat(a.line_index) || 1e9) - (parseFloat(b.line_index) || 1e9))
    .map(b => ({ id: b.id, position: b.line_index || null, name: b.line }));
  const bookKeys = id => {
    const b = db.prepare('SELECT title FROM books WHERE id = ?').get(id);
    if (!b) return null;
    const a = db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position LIMIT 1").get(id);
    return { t: N.titleKey(b.title), a: a ? N.personKey(a.name) : '', title: b.title, author: a?.name || null };
  };
  const move = (item, newId, label) => {
    const clash = db.prepare('SELECT 1 FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?').get(item.shelf_id, item.item_type, newId);
    if (clash) db.prepare('DELETE FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?').run(item.shelf_id, item.item_type, item.item_id);
    else db.prepare('UPDATE book_shelf_items SET item_id = ?, label = COALESCE(?, label) WHERE shelf_id = ? AND item_type = ? AND item_id = ?').run(newId, label, item.shelf_id, item.item_type, item.item_id);
    return { ...item, item_id: newId, label: label || item.label };
  };
  // → { item, books: [{ id, position }], name } or { item, gone: true } or { item, wanted: {...} } (a gap)
  function resolve(item) {
    if (item.item_type === 'wanted') {
      const k = parse(item.snapshot, {});
      const found = k.t ? db.prepare('SELECT id, title FROM books').all().filter(b => [N.titleKey(b.title), N.titleKey(mainTitle(b.title))].includes(k.t)).map(b => b.id)
        .find(id => !k.a || bookKeys(id)?.a === k.a) : null;
      if (!found) return { item, wanted: { key: item.item_id, title: k.title || item.label, authors: k.author ? [k.author] : [], ...(k.pick || {}) } };
      // It has arrived: the gap becomes the book, in its place.
      const b = bookKeys(found);
      const clash = db.prepare("SELECT 1 FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'book' AND item_id = ?").get(item.shelf_id, found);
      if (clash) db.prepare("DELETE FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'wanted' AND item_id = ?").run(item.shelf_id, item.item_id);
      else db.prepare("UPDATE book_shelf_items SET item_type = 'book', item_id = ?, label = ?, snapshot = ? WHERE shelf_id = ? AND item_type = 'wanted' AND item_id = ?")
        .run(found, b.author ? `${b.title} — ${b.author}` : b.title, JSON.stringify({ t: b.t, a: b.a }), item.shelf_id, item.item_id);
      logger?.info?.('books-shelves', 'A gap on a shelf is filled', { shelf: item.shelf_id, book: found });
      return { item: { ...item, item_type: 'book', item_id: found }, books: [{ id: found, position: null }] };
    }
    if (item.item_type === 'book') {
      if (db.prepare('SELECT 1 FROM books WHERE id = ?').get(item.item_id)) return { item, books: [{ id: item.item_id, position: null }] };
      const k = parse(item.snapshot, null);
      if (k?.t) {
        const found = db.prepare('SELECT id, title FROM books').all().filter(b => N.titleKey(b.title) === k.t).map(b => b.id)
          .find(id => !k.a || bookKeys(id)?.a === k.a);
        if (found) { const moved = move(item, found, null); logger?.info?.('books-shelves', 'A shelf\'s book followed its new record', { shelf: item.shelf_id, to: found }); return { item: moved, books: [{ id: found, position: null }] }; }
      }
      return { item, gone: true };
    }
    if (item.item_type === 'series') {
      let list = seriesBooks.all(item.item_id), name = seriesName(item.item_id);
      if (!list.length) {
        const last = parse(item.last_ids, []);
        const best = last.length ? db.prepare(`SELECT series_id, COUNT(*) AS n FROM book_series_entries WHERE book_id IN (SELECT value FROM json_each(?)) GROUP BY series_id ORDER BY n DESC LIMIT 1`).get(JSON.stringify(last)) : null;
        if (best && best.n >= Math.max(1, Math.ceil(last.length / 2))) {
          name = seriesName(best.series_id);
          item = move(item, best.series_id, name);
          list = seriesBooks.all(item.item_id);
          logger?.info?.('books-shelves', 'A shelf\'s series followed its rename', { shelf: item.shelf_id, to: name });
        }
      }
      if (!list.length) return { item, gone: true };
      const ids = list.map(b => b.id);
      if (JSON.stringify(ids) !== item.last_ids) db.prepare('UPDATE book_shelf_items SET last_ids = ? WHERE shelf_id = ? AND item_type = ? AND item_id = ?').run(JSON.stringify(ids), item.shelf_id, item.item_type, item.item_id);
      return { item, books: list, name };
    }
    const list = lineBooks(item.item_id);
    if (!list.length) return { item, gone: true };
    return { item, books: list.map(({ id, position }) => ({ id, position })), name: list[0].name };
  }
  const itemsOf = shelfId => db.prepare("SELECT * FROM book_shelf_items WHERE shelf_id = ? AND item_type <> 'hidden' ORDER BY position IS NULL, position, added_at").all(shelfId);
  const hiddenOf = shelfId => new Set(db.prepare("SELECT item_id FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'hidden'").all(shelfId).map(r => r.item_id));
  // A rule shelf's books: what its rules match, with what was added by hand, less what was taken off; in its order.
  // → { ids, byHand: Set, hidden: Set, cards() }
  function ruleBooks(s, user, memo, lib) {
    const m = ruleMatch(rulesOf(s), s.sort, user, memo, lib), hidden = hiddenOf(s.id), byHand = new Set();
    for (const it of itemsOf(s.id)) { const r = resolve(it); if (!r.gone) for (const b of r.books) byHand.add(b.id); }
    const inLib = lib != null ? new Set(factsFor(user, memo).filter(f => L.has(lib, f.library)).map(f => f.id)) : null;
    const ids = [...new Set([...m.ids, ...[...byHand].filter(id => !inLib || inLib.has(id))])].filter(id => !hidden.has(id));
    const facts = factsFor(user, memo);
    return { ids, byHand, hidden, matched: new Set(m.ids),
      cards: () => R.orderBooks(cardsFor(ids), R.SORTS.includes(s.sort) ? s.sort : 'author', { leads: seriesLeads(memo), added: new Map(facts.map(f => [f.id, f.added])) }) };
  }
  // Is this book on the shelf as the shelf's page shows it (by hand, inside a series or line, or by the rules)?
  function shelfHolds(s, bookId, user, memo) {
    if (s.rules) return ruleBooks(s, user, memo, null).ids.includes(bookId);
    return itemsOf(s.id).some(it => { const r = it.item_type === 'book' ? { books: [{ id: it.item_id }] } : resolve(it); return !r.gone && r.books.some(b => b.id === bookId); });
  }

  // The shelf as its page shows it: single books (not inside a group on the shelf), then each group in order.
  // A series' downloader follow, as the shelf shows it.
  const followView = name => {
    const f = monitor?.followOf(name);
    return f ? { id: f.id, name: f.name, future: !!f.future, checked: !!f.checked, error: f.error || null } : null;
  };
  // What a series on a shelf is missing (user: placeholders, like comics): from the downloader's list when the series is
  // followed (titles and dates), else the gaps in its numbers. → [{ missing: true, title, position, released, upcoming, ... }]
  function missingOf(group, books, follow, user) {
    const have = new Set(books.map(b => flat(b.title)));
    const open = requests?.mineOpen(user) || new Map();
    const requested = title => open.has(`${String(title || '').toLowerCase()}|${String(group.name || '').toLowerCase()}`);
    if (follow?.checked) {
      try {
        return monitor.membersOf(follow.id).filter(m => !m.extra && !m.owned && !have.has(flat(m.title)))
          .map(m => ({ missing: true, id: `missing:${m.work}`, title: m.title, authors: (m.authors || []).map(a => ({ name: typeof a === 'string' ? a : a.name })), position: m.position ?? null,
            released: m.released || null, upcoming: !!m.upcoming, work: m.work, followId: follow.id, wanted: m.status || null, requested: requested(m.title) }));
      } catch (e) { logger?.warn?.('books-shelves', 'Could not list a followed series', e.message); }
    }
    const nums = books.map(b => Number(b.position)).filter(n => Number.isInteger(n) && n > 0);
    if (!nums.length) return [];
    const max = Math.max(...nums);
    if (max > MAX_GAP) return [];
    const out = [];
    for (let n = 1; n <= max; n++) if (!nums.includes(n)) out.push({ missing: true, id: `missing:${group.id}:${n}`, title: null, position: String(n), requested: requested(`${group.name} #${n}`) });
    return out;
  }
  function view(s, user, admin, { mayDownload = false, lib = null } = {}) {
    if (s.rules) {
      const memo = {}, m = ruleBooks(s, user, memo, lib);
      const done = finishedOf(user, m.ids);
      // byHand: added by hand (and not matched by the rules); hidden: taken off though the rules match it.
      const hidden = [...m.hidden].map(id => db.prepare('SELECT id, title FROM books WHERE id = ?').get(id)).filter(Boolean);
      return { shelf: summary(s, user, admin, { memo, lib }), books: m.cards().map(c => ({ ...c, finished: done.has(c.id), ...(m.byHand.has(c.id) && !m.matched.has(c.id) ? { byHand: true } : {}) })),
        groups: [], canDownload: false, gone: [], rules: rulesOf(s), sort: s.sort || 'author', lib: lib != null, hidden };
    }
    const resolved = itemsOf(s.id).map(resolve);
    const inGroups = new Set(resolved.filter(r => !r.gone && !r.wanted && r.item.item_type !== 'book').flatMap(r => r.books.map(b => b.id)));
    const singles = resolved.filter(r => !r.gone && !r.wanted && r.item.item_type === 'book' && !inGroups.has(r.books[0].id));
    const groups = resolved.filter(r => !r.gone && !r.wanted && r.item.item_type !== 'book');
    const all = [...new Set([...singles.map(r => r.books[0].id), ...groups.flatMap(r => r.books.map(b => b.id))])];
    const done = finishedOf(user, all);
    const cards = new Map(cardsFor(all).map(c => [c.id, c]));
    // A hand-made shelf keeps every book; one outside the user's libraries is shown as unavailable (user, 2026-12-05).
    const mine = L.scoped(null), closed = new Set();
    if (mine != null && all.length) for (const r of db.prepare('SELECT id, library_id FROM books WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(all))) if (!L.has(mine, r.library_id)) closed.add(r.id);
    const card = (id, extra = {}) => cards.get(id) && { ...cards.get(id), finished: done.has(id), ...(closed.has(id) ? { unavailable: true } : {}), ...extra };
    return {
      shelf: summary(s, user, admin),
      books: singles.map(r => card(r.books[0].id)).filter(Boolean),
      groups: groups.map(r => {
        const books = r.books.map(b => card(b.id, { position: b.position ?? null })).filter(Boolean);
        const g = { type: r.item.item_type, id: r.item.item_id, name: r.name || r.item.label, books, total: books.length, finished: books.filter(b => b.finished).length, addedAt: r.item.added_at };
        if (g.type === 'series') { g.follow = followView(g.name); g.missing = missingOf(g, books, g.follow, user); }
        return g;
      }),
      canDownload: !!monitor && mayDownload,
      gone: resolved.filter(r => r.gone).map(r => ({ type: r.item.item_type, id: r.item.item_id, label: r.item.label })),
      // Books the library does not have yet, in the shelf's order (Discover's card: Want it, Request it).
      wanted: resolved.filter(r => r.wanted).map(r => r.wanted),
    };
  }
  // A shelf on a list: its name, who it is from, how many books (and finished), covers for the card.
  function summary(s, user, admin, { memo = {}, lib = null } = {}) {
    const items = s.rules ? [] : itemsOf(s.id);
    const ids = s.rules ? [...ruleBooks(s, user, memo, lib).ids] : [];
    for (const it of items) { const r = it.item_type === 'book' ? { books: [{ id: it.item_id }] } : resolve(it); for (const b of r.books || []) if (!ids.includes(b.id)) ids.push(b.id); }
    const existing = ids.length ? new Set(db.prepare('SELECT id FROM books WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)).map(r => r.id)) : new Set();
    const live = ids.filter(id => existing.has(id));
    const covers = live.length ? db.prepare(`SELECT id FROM books WHERE id IN (SELECT value FROM json_each(?)) AND (cover_copy_id IS NOT NULL OR cover_file IS NOT NULL)`).all(JSON.stringify(live)).map(r => r.id) : [];
    const following = !!db.prepare('SELECT 1 FROM book_shelf_follows WHERE user_id = ? AND shelf_id = ?').get(user, s.id);
    return { id: s.id, name: s.name, description: s.description || null, kind: s.kind, visibility: s.visibility,
      owner: s.visibility === 'library' ? null : { id: s.owner_id, name: userName(s.owner_id) }, mine: s.owner_id === user && s.visibility !== 'library',
      canEdit: canEdit(s, user, admin), following, books: live.length, finished: finishedOf(user, live).size, groups: items.filter(i => !['book', 'wanted'].includes(i.item_type)).length,
      wanted: items.filter(i => i.item_type === 'wanted').length,
      ...(s.kind === 'nightstand' ? { previewBooks: live.length ? cardsFor(live.slice(0, 4)).map(({ id, title, authors, hasCover }) => ({ id, title, authors, hasCover })) : [] } : {}),
      covers: live.filter(id => covers.includes(id)).slice(0, 4), followers: db.prepare('SELECT COUNT(*) AS n FROM book_shelf_follows WHERE shelf_id = ?').get(s.id).n,
      updatedAt: s.updated_at, ruled: !!s.rules, onHome: !!s.on_home };
  }

  // ── Routes ──
  // Every shelf the reader has or sees: the Nightstand, their own, the ones they follow, the library's.
  app.get('/api/bookshelf/shelves', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req);
    const ns = nightstandOf(user);
    const mine = db.prepare("SELECT * FROM book_shelves WHERE owner_id = ? AND kind = 'shelf' AND visibility <> 'library' ORDER BY updated_at DESC").all(user);
    const following = db.prepare(`SELECT s.* FROM book_shelf_follows f JOIN book_shelves s ON s.id = f.shelf_id WHERE f.user_id = ? AND s.visibility = 'shared' AND s.owner_id <> ? ORDER BY f.followed_at DESC`).all(user, user)
      .filter(s => userExists(s.owner_id));
    const library = db.prepare("SELECT * FROM book_shelves WHERE visibility = 'library' ORDER BY name COLLATE NOCASE").all();
    const shared = db.prepare("SELECT COUNT(*) AS n FROM book_shelves WHERE visibility = 'shared' AND owner_id <> ?").get(user).n;
    const o = { memo: {}, lib: libraryOf(req) }, sum = s => summary(s, user, admin, o);
    return { nightstand: sum(ns), mine: mine.map(sum), following: following.map(sum), library: library.map(sum), sharedCount: shared };
  }));
  // Shelves other readers share (Find shared shelves).
  app.get('/api/bookshelf/shelves/shared', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req);
    const o = { memo: {}, lib: libraryOf(req) };
    return { shelves: db.prepare("SELECT * FROM book_shelves WHERE visibility = 'shared' AND owner_id <> ? ORDER BY updated_at DESC").all(user)
      .filter(s => userExists(s.owner_id)).map(s => summary(s, user, admin, o)) };
  }));
  // A new shelf (admins may make a library shelf).
  app.post('/api/bookshelf/shelves', requireAuth, send(req => {
    const user = userOf(req), b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 120);
    if (!name) throw fail('Give the shelf a name.');
    const library = !!b.library;
    if (library && !isAdmin(req)) throw fail('Only an admin can make a library shelf.', 403);
    // A rule shelf (stage 3): it fills itself from its rules, in its sort order.
    const rules = b.rules !== undefined && b.rules !== null ? R.normalizeRules(b.rules) : null;
    if (b.rules && !R.hasRule(rules)) throw fail('Give the shelf at least one rule with a value.');
    const id = 'sh_' + crypto.randomUUID();
    db.prepare('INSERT INTO book_shelves (id, owner_id, name, description, visibility, rules, sort) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, user, name, String(b.description || '').trim().slice(0, 1000) || null, library ? 'library' : 'private',
        rules ? JSON.stringify(rules) : null, rules ? (R.SORTS.includes(b.sort) ? b.sort : 'author') : null);
    return { shelf: summary(shelfRow(id), user, isAdmin(req), { lib: libraryOf(req) }) };
  }));
  app.get('/api/bookshelf/shelves/:id', requireAuth, send(req => { const s = shelfFor(req, req.params.id); return view(s, userOf(req), isAdmin(req), { mayDownload: canDownload(req), lib: libraryOf(req) }); }));
  // Rename, describe, share or stop sharing. Stopping sharing ends every follow at once.
  app.put('/api/bookshelf/shelves/:id', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true }), b = req.body || {}, user = userOf(req);
    const name = b.name !== undefined ? String(b.name || '').trim().slice(0, 120) : s.name;
    if (!name) throw fail('Give the shelf a name.');
    if (s.kind === 'nightstand' && name !== s.name) throw fail('My Nightstand keeps its name.');
    let visibility = s.visibility;
    if (b.visibility !== undefined) {
      if (s.visibility === 'library' || b.visibility === 'library') throw fail('A library shelf stays a library shelf; make a new one instead.');
      if (!['private', 'shared'].includes(b.visibility)) throw fail('Private or shared.');
      visibility = b.visibility;
    }
    // A rule shelf's rules and order (a hand-made shelf stays hand-made); a library shelf on Books Home (admins).
    let rules = s.rules, sort = s.sort, onHome = s.on_home;
    if (b.rules !== undefined || b.sort !== undefined) {
      if (!s.rules) throw fail('This shelf is arranged by hand; make a new shelf to fill one from rules.');
      if (b.rules !== undefined) { const r = R.normalizeRules(b.rules); if (!R.hasRule(r)) throw fail('Give the shelf at least one rule with a value.'); rules = JSON.stringify(r); }
      if (b.sort !== undefined) sort = R.SORTS.includes(b.sort) ? b.sort : 'author';
    }
    if (b.onHome !== undefined) {
      if (s.visibility !== 'library') throw fail('Only a library shelf can be shown on Books Home.');
      onHome = b.onHome ? 1 : 0;
    }
    db.transaction(() => {
      db.prepare("UPDATE book_shelves SET name = ?, description = ?, visibility = ?, rules = ?, sort = ?, on_home = ?, updated_at = datetime('now') WHERE id = ?")
        .run(name, b.description !== undefined ? (String(b.description || '').trim().slice(0, 1000) || null) : s.description, visibility, rules, sort, onHome, s.id);
      if (visibility === 'private') db.prepare('DELETE FROM book_shelf_follows WHERE shelf_id = ?').run(s.id);
    })();
    return { shelf: summary(shelfRow(s.id), user, isAdmin(req), { lib: libraryOf(req) }) };
  }));
  app.delete('/api/bookshelf/shelves/:id', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true });
    if (s.kind === 'nightstand') throw fail('My Nightstand cannot be deleted; remove its books instead.');
    db.transaction(() => {
      db.prepare('DELETE FROM book_shelf_items WHERE shelf_id = ?').run(s.id);
      db.prepare('DELETE FROM book_shelf_follows WHERE shelf_id = ?').run(s.id);
      db.prepare('DELETE FROM book_shelves WHERE id = ?').run(s.id);
    })();
    return { ok: true };
  }));

  // Add a book, a whole series or a publisher's line (id: the book id, the series id, or the line's name).
  app.post('/api/bookshelf/shelves/:id/items', requireAuth, send(async req => {
    const s = shelfFor(req, req.params.id, { edit: true }), b = req.body || {};
    const type = String(b.type || '');
    if (!TYPES.has(type)) throw fail('A book, a series or a line.');
    let id = String(b.id || ''), label = null, snapshot = null, lastIds = null;
    if (type === 'wanted') {
      // A book the library lacks (the bookseller's shelves): kept by title and author until it arrives.
      if (s.rules) throw fail('A shelf filled by rules holds only the library\'s books.');
      const title = String(b.title || '').trim().slice(0, 300), author = String((Array.isArray(b.authors) ? b.authors[0] : b.author) || '').trim().slice(0, 200);
      if (!title) throw fail('Which book?');
      const t = N.titleKey(mainTitle(title)), a = author ? N.personKey(author) : '';
      id = `w:${t}|${a}`.slice(0, 300); label = author ? `${title} — ${author}` : title;
      snapshot = JSON.stringify({ t, a, title, author: author || null, pick: pickOf(b.book || b) });
    } else if (type === 'book') {
      const k = bookKeys(id);
      if (!k) throw fail('Book not found', 404);
      label = k.author ? `${k.title} — ${k.author}` : k.title; snapshot = JSON.stringify({ t: k.t, a: k.a });
    } else if (type === 'series') {
      const list = seriesBooks.all(id);
      if (!list.length) throw fail('Series not found', 404);
      label = seriesName(id); lastIds = JSON.stringify(list.map(x => x.id));
      snapshot = JSON.stringify(list.map(x => N.titleKey(db.prepare('SELECT title FROM books WHERE id = ?').get(x.id)?.title || '')));
    } else {
      const key = N.titleKey(id), list = lineBooks(key);
      if (!list.length) throw fail('No books in that line', 404);
      id = key; label = list[0].name; lastIds = JSON.stringify(list.map(x => x.id));
    }
    const pos = (db.prepare('SELECT MAX(position) AS p FROM book_shelf_items WHERE shelf_id = ?').get(s.id).p ?? 0) + 1;
    const added = db.prepare('INSERT OR IGNORE INTO book_shelf_items (shelf_id, item_type, item_id, label, position, snapshot, last_ids) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, type, id, label, pos, snapshot, lastIds).changes > 0;
    // Added by hand: a book taken off this shelf earlier comes back (the book, or the series' or line's books).
    const back = type === 'book' ? [id] : type === 'wanted' ? [] : parse(lastIds, []);
    if (back.length) db.prepare("DELETE FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'hidden' AND item_id IN (SELECT value FROM json_each(?))").run(s.id, JSON.stringify(back));
    touch(s.id);
    // A series put on the Nightstand by a reader who may download: the downloader follows it, new books only (user).
    const follow = added && type === 'series' && s.kind === 'nightstand' && monitor && canDownload(req) ? await followSeries(id) : null;
    return { ok: true, added, follow, shelf: summary(shelfRow(s.id), userOf(req), isAdmin(req)) };
  }));
  app.delete('/api/bookshelf/shelves/:id/items/:type/:itemId', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true });
    let n = db.prepare('DELETE FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?').run(s.id, req.params.type, req.params.itemId).changes;
    // A rule shelf: a book its rules (or a series added by hand) still put there is taken off and stays off.
    let hidden = false;
    if (s.rules && req.params.type === 'book' && shelfHolds(s, req.params.itemId, userOf(req), {})) {
      const b = db.prepare('SELECT title FROM books WHERE id = ?').get(req.params.itemId);
      if (b) { db.prepare("INSERT OR IGNORE INTO book_shelf_items (shelf_id, item_type, item_id, label) VALUES (?, 'hidden', ?, ?)").run(s.id, req.params.itemId, b.title); hidden = true; n = n || 1; }
    }
    if (n) touch(s.id);
    return { ok: true, removed: n > 0, hidden };
  }));
  // Put back a book taken off a rule shelf.
  app.delete('/api/bookshelf/shelves/:id/hidden/:bookId', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true });
    const n = db.prepare("DELETE FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'hidden' AND item_id = ?").run(s.id, req.params.bookId).changes;
    if (n) touch(s.id);
    return { ok: true, restored: n > 0 };
  }));
  // The order of the shelf's items (single books by hand; groups in the order given). items: [{ type, id }].
  app.put('/api/bookshelf/shelves/:id/order', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true });
    if (s.rules) throw fail('A rule shelf keeps its own order; choose how it is sorted instead.');
    const list = Array.isArray(req.body?.items) ? req.body.items : [];
    const set = db.prepare('UPDATE book_shelf_items SET position = ? WHERE shelf_id = ? AND item_type = ? AND item_id = ?');
    db.transaction(() => list.forEach((it, i) => set.run(i + 1, s.id, String(it.type), String(it.id))))();
    touch(s.id);
    return { ok: true };
  }));

  // Follow a shared shelf (a live link), stop following, or copy it into one's own shelves.
  app.post('/api/bookshelf/shelves/:id/follow', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id), user = userOf(req);
    if (s.visibility !== 'shared' || s.owner_id === user) throw fail('Only another reader\'s shared shelf can be followed.');
    db.prepare('INSERT OR IGNORE INTO book_shelf_follows (user_id, shelf_id) VALUES (?, ?)').run(user, s.id);
    return { ok: true, following: true };
  }));
  app.delete('/api/bookshelf/shelves/:id/follow', requireAuth, send(req => {
    db.prepare('DELETE FROM book_shelf_follows WHERE user_id = ? AND shelf_id = ?').run(userOf(req), resolveId(req, req.params.id));
    return { ok: true, following: false };
  }));
  app.post('/api/bookshelf/shelves/:id/copy', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id), user = userOf(req);
    const id = 'sh_' + crypto.randomUUID();
    const owner = s.visibility === 'library' ? null : userName(s.owner_id);
    const name = String(req.body?.name || '').trim().slice(0, 120) || (s.owner_id === user && s.visibility !== 'library' ? `${s.name} (copy)` : owner ? `${s.name} (from ${owner})` : s.name);
    db.transaction(() => {
      db.prepare('INSERT INTO book_shelves (id, owner_id, name, description, rules, sort) VALUES (?, ?, ?, ?, ?, ?)').run(id, user, name, s.description, s.rules || null, s.sort || null);
      db.prepare(`INSERT INTO book_shelf_items (shelf_id, item_type, item_id, label, position, snapshot, last_ids)
        SELECT ?, item_type, item_id, label, position, snapshot, last_ids FROM book_shelf_items WHERE shelf_id = ?`).run(id, s.id);
    })();
    return { shelf: summary(shelfRow(id), user, isAdmin(req)) };
  }));

  // For the Add to a shelf dialog: the book's series and line, and each shelf the reader can add to with what of
  // this book it already holds.
  app.get('/api/bookshelf/books/:id/shelves', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req), bookId = req.params.id;
    const book = db.prepare('SELECT id, title, line FROM books WHERE id = ?').get(bookId);
    if (!book) throw fail('Book not found', 404);
    const series = db.prepare(`SELECT s.id, s.name, e.position, e.main, (SELECT COUNT(*) FROM book_series_entries x WHERE x.series_id = s.id) AS books
      FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC, s.name`).all(bookId)
      .map(s => ({ id: s.id, name: s.name, position: s.position, main: !!s.main, books: s.books }));
    const line = book.line ? { id: N.titleKey(book.line), name: book.line } : null;
    nightstandOf(user);
    const shelves = db.prepare(`SELECT * FROM book_shelves WHERE ((owner_id = ? AND visibility <> 'library') ${admin ? "OR visibility = 'library'" : ''})
      ORDER BY kind = 'nightstand' DESC, visibility = 'library', updated_at DESC`).all(user);
    const has = db.prepare('SELECT 1 FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?');
    // onShelf: the book is on the shelf as its page shows it (by hand, in a series or line there, or by its rules).
    // A rule shelf's hasBook is onShelf, so Remove takes the book off even when its rules put it there.
    const memo = {};
    return { book: { id: book.id, title: book.title }, series, line,
      shelves: shelves.map(s => { const on = shelfHolds(s, bookId, user, memo); return { id: s.id, name: s.name, kind: s.kind, visibility: s.visibility, ruled: !!s.rules,
        hasBook: s.rules ? on : !!has.get(s.id, 'book', bookId), onShelf: on,
        series: series.filter(x => has.get(s.id, 'series', x.id)).map(x => x.id), hasLine: !!(line && has.get(s.id, 'line', line.id)) }; }) };
  }));
  // Which of a series' shelves hold it (the series page's button).
  app.get('/api/bookshelf/series/:id/shelves', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req);
    nightstandOf(user);
    const shelves = db.prepare(`SELECT * FROM book_shelves WHERE ((owner_id = ? AND visibility <> 'library') ${admin ? "OR visibility = 'library'" : ''})
      ORDER BY kind = 'nightstand' DESC, visibility = 'library', updated_at DESC`).all(user);
    const has = db.prepare("SELECT 1 FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'series' AND item_id = ?");
    return { series: { id: req.params.id, name: seriesName(req.params.id) }, shelves: shelves.map(s => ({ id: s.id, name: s.name, kind: s.kind, visibility: s.visibility, hasSeries: !!has.get(s.id, req.params.id) })) };
  }));
  // ── The downloader follows a series (new books only) ──
  // Hardcover's series of this name by this series' author: followed when one is clearly it; else the choices.
  // → { status: 'following' | 'followed' | 'choose' | 'none' | 'error', name?, choices?, message? }
  async function followSeries(seriesId) {
    const name = seriesName(seriesId);
    if (!name) return { status: 'none' };
    const had = monitor.followOf(name);
    if (had) return { status: 'following', name: had.name };
    const author = db.prepare(`SELECT p.name FROM book_series_entries e JOIN book_credits c ON c.book_id = e.book_id AND c.role = 'author' AND c.position = 0
      JOIN book_people p ON p.id = c.person_id WHERE e.series_id = ? GROUP BY p.id ORDER BY COUNT(*) DESC LIMIT 1`).get(seriesId)?.name || '';
    try {
      const hits = (await monitor.searchGroups('series', name)).filter(h => h.books > 0);
      const byAuthor = hits.filter(h => !author || !h.author || lastName(h.author) === lastName(author));
      const exact = byAuthor.filter(h => flat(h.name) === flat(name));
      if (exact.length === 1 || (exact.length > 1 && exact[0].owned > 0 && !exact.slice(1).some(h => h.owned > 0))) {
        const f = monitor.followHit('series', exact[0].id);
        logger?.info?.('books-shelves', `Following "${f.name}" for new books (added to a Nightstand)`, { series: name });
        return { status: 'followed', name: f.name };
      }
      const choices = (byAuthor.length ? byAuthor : hits).slice(0, 6).map(h => ({ external: String(h.id), name: h.name, author: h.author || null, books: h.books, owned: h.owned || 0 }));
      return choices.length ? { status: 'choose', name, choices } : { status: 'none', name };
    } catch (e) { return { status: 'error', message: e.message }; }
  }
  // Follow a series for its new books: the clear match, or the one the reader chose from the choices (external).
  app.post('/api/bookshelf/series/:id/follow', requireAuth, send(async req => {
    if (!monitor || !canDownload(req)) throw fail('Downloads are not available to you.', 403);
    if (!seriesName(req.params.id)) throw fail('Series not found', 404);
    const external = req.body?.external ? String(req.body.external) : null;
    if (!external) return followSeries(req.params.id);
    const f = monitor.followHit('series', external);
    return { status: 'followed', name: f.name };
  }));
  // What comes after this book (2026-12-02; the book page and the reader's end card): its main series' next number,
  // whether the library has it, and, when the downloader follows the series, that book as the downloader lists it
  // (to want it). Read locally only; nothing asks Hardcover here. Also whether the book is on the reader's
  // Nightstand, by itself or with its series.
  app.get('/api/bookshelf/books/:id/next', requireAuth, send(req => {
    const user = userOf(req), id = req.params.id;
    if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(id)) throw fail('Book not found', 404);
    const s = db.prepare('SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC, s.name LIMIT 1').get(id);
    const ns = nightstandOf(user, false), on = (type, item) => !!(ns && db.prepare('SELECT 1 FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?').get(ns.id, type, item));
    const nightstand = { book: on('book', id), series: !!s && on('series', s.id) };
    const pos = s && s.position != null && String(s.position).trim() !== '' ? Number(s.position) : NaN;
    if (!s || !Number.isFinite(pos)) return { series: s ? { id: s.id, name: s.name } : null, nightstand };
    const number = Math.floor(pos) + 1;
    const have = seriesBooks.all(s.id).find(b => b.position != null && String(b.position).trim() !== '' && Number(b.position) === number);
    const author = db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role = 'author' ORDER BY c.position LIMIT 1").get(id)?.name || null;
    const mayGet = !!monitor && canDownload(req);
    let followed = false, member = null;
    const f = mayGet ? monitor.followOf(s.name) : null;
    if (f?.checked) {
      followed = true;
      try {
        const m = monitor.membersOf(f.id).find(x => !x.extra && x.position != null && Number(x.position) === number);
        if (m) member = { title: m.title, work: m.work, followId: f.id, wanted: m.status || null, owned: m.owned || null, released: m.released || null, upcoming: !!m.upcoming };
      } catch (e) { logger?.warn?.('books-shelves', 'Could not list a followed series', e.message); }
    }
    return { series: { id: s.id, name: s.name, author }, number, inLibrary: have ? { id: have.id, title: db.prepare('SELECT title FROM books WHERE id = ?').get(have.id)?.title || null } : null,
      canDownload: mayGet, followed, member, nightstand };
  }));
  // Get one missing book of a followed series (it goes to Wanted).
  app.post('/api/bookshelf/missing/get', requireAuth, send(req => {
    if (!monitor || !canDownload(req)) throw fail('Downloads are not available to you.', 403);
    monitor.fillOne(String(req.body?.followId || ''), String(req.body?.work || ''));
    return { ok: true };
  }));
  // New in your series (Books Home): books that joined a Nightstand series after it was added, with a title the series
  // did not have then (a record made again is not new), not yet opened by this reader.
  app.get('/api/bookshelf/shelves/nightstand/new', requireAuth, send(req => {
    const user = userOf(req), ns = nightstandOf(user, false);
    if (!ns) return { books: [] };
    const out = [];
    for (const it of db.prepare("SELECT * FROM book_shelf_items WHERE shelf_id = ? AND item_type = 'series'").all(ns.id)) {
      const r = resolve(it);
      if (r.gone) continue;
      const known = new Set(parse(r.item.snapshot, []));
      for (const b of r.books) {
        const row = db.prepare('SELECT title, created_at FROM books WHERE id = ?').get(b.id);
        if (!row || known.has(N.titleKey(row.title)) || !(row.created_at > r.item.added_at)) continue;
        let opened = null; try { opened = db.prepare('SELECT 1 FROM book_progress WHERE user_id = ? AND book_id = ?').get(user, b.id); } catch { /* no reader yet */ }
        if (!opened) out.push({ id: b.id, position: b.position, series: r.name, at: row.created_at });
      }
    }
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const cards = new Map(cardsFor(out.map(x => x.id)).map(c => [c.id, c]));
    return { books: out.slice(0, 24).map(x => cards.get(x.id) && { ...cards.get(x.id), position: x.position, newIn: x.series }).filter(Boolean) };
  }));

  // ── Rule shelves: what the rule builder offers, and a preview while it is being made ──
  app.get('/api/bookshelf/rules/options', requireAuth, send(req => {
    const facts = factsFor(userOf(req), {});
    const lib = libraryOf(req), list = new Map(Object.keys(R.FIELDS).map(f => [f, new Map()]));
    for (const f of facts) {
      if (!L.has(lib, f.library)) continue;
      const add = (field, vals) => { for (const v of vals) { const t = String(v || '').trim(); if (t && !list.get(field).has(t.toLowerCase())) list.get(field).set(t.toLowerCase(), t); } };
      add('author', f.authors); add('series', f.series); add('genre', f.genres); add('tag', f.tags); add('publisher', [f.publisher]); add('line', [f.line]);
    }
    const sorted = m => [...m.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })).slice(0, 3000);
    return { fields: Object.fromEntries(Object.entries(R.FIELDS).map(([k, v]) => [k, { ops: v.ops, ...(v.values ? { values: v.values } : {}) }])), sorts: R.SORTS,
      values: { author: sorted(list.get('author')), series: sorted(list.get('series')), genre: sorted(list.get('genre')), tag: sorted(list.get('tag')),
        publisher: sorted(list.get('publisher')), line: sorted(list.get('line')) } };
  }));
  app.post('/api/bookshelf/rules/preview', requireAuth, send(req => {
    const user = userOf(req), rules = R.normalizeRules(req.body?.rules);
    const m = ruleMatch(rules, req.body?.sort, user, {}, libraryOf(req));
    const done = finishedOf(user, m.ids);
    return { count: m.ids.length, books: m.cards().slice(0, 16).map(c => ({ ...c, finished: done.has(c.id) })) };
  }));

  // ── Books Home: the library shelves an admin put there, each as a row (stage 3) ──
  const HOME_ROW = 20;
  app.get('/api/bookshelf/home', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req), lib = libraryOf(req), memo = {};
    const lw = L.where(lib, 'library_id', ' WHERE ');
    const inLib = lib != null ? new Set(db.prepare(`SELECT id FROM books${lw.sql}`).all(...lw.args).map(r => r.id)) : null;
    const out = [];
    for (const s of db.prepare("SELECT * FROM book_shelves WHERE visibility = 'library' AND on_home = 1 ORDER BY home_order IS NULL, home_order, name COLLATE NOCASE").all()) {
      let books;
      if (s.rules) books = ruleBooks(s, user, memo, lib).cards();
      else { const v = view(s, user, admin); books = [...v.books, ...v.groups.flatMap(g => g.books)].filter(b => !inLib || inLib.has(b.id)); }
      if (!books.length) continue;
      const done = finishedOf(user, books.map(b => b.id));
      out.push({ ...summary(s, user, admin, { memo, lib }), total: books.length, books: books.slice(0, HOME_ROW).map(b => ({ ...b, finished: done.has(b.id) })) });
    }
    return { shelves: out };
  }));
  // The order of the library shelves on Home (admins): ids, top first.
  app.put('/api/bookshelf/home/order', requireAuth, send(req => {
    if (!isAdmin(req)) throw fail('Only an admin arranges Books Home.', 403);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const set = db.prepare("UPDATE book_shelves SET home_order = ? WHERE id = ? AND visibility = 'library'");
    db.transaction(() => ids.forEach((id, i) => set.run(i + 1, id)))();
    return { ok: true };
  }));

  // The books this reader has finished (the ✓ on covers everywhere).
  app.get('/api/bookshelf/me/finished', requireAuth, send(req => {
    let ids = [];
    try { ids = db.prepare('SELECT book_id FROM book_progress WHERE user_id = ? AND finished = 1').all(userOf(req)).map(r => r.book_id); } catch { /* no reader yet */ }
    return { ids };
  }));

  return { nightstandOf, view, summary };
}

module.exports = { registerShelfRoutes, initShelvesSchema, renameRulesOnce };

