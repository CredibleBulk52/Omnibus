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
const crypto = require('crypto');
const N = require('./names');

const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const TYPES = new Set(['book', 'series', 'line']);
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
    try { return new Set(db.prepare(`SELECT book_id FROM book_reading WHERE user_id = ? AND finished = 1 AND book_id IN (SELECT value FROM json_each(?))`).all(user, JSON.stringify(ids)).map(r => r.book_id)); }
    catch { return new Set(); }
  };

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
    WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, b.sort_title`);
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
  // → { item, books: [{ id, position }], name } or { item, gone: true }
  function resolve(item) {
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
  const itemsOf = shelfId => db.prepare('SELECT * FROM book_shelf_items WHERE shelf_id = ? ORDER BY position IS NULL, position, added_at').all(shelfId);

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
  function view(s, user, admin, { mayDownload = false } = {}) {
    const resolved = itemsOf(s.id).map(resolve);
    const inGroups = new Set(resolved.filter(r => !r.gone && r.item.item_type !== 'book').flatMap(r => r.books.map(b => b.id)));
    const singles = resolved.filter(r => !r.gone && r.item.item_type === 'book' && !inGroups.has(r.books[0].id));
    const groups = resolved.filter(r => !r.gone && r.item.item_type !== 'book');
    const all = [...new Set([...singles.map(r => r.books[0].id), ...groups.flatMap(r => r.books.map(b => b.id))])];
    const done = finishedOf(user, all);
    const cards = new Map(cardsFor(all).map(c => [c.id, c]));
    const card = (id, extra = {}) => cards.get(id) && { ...cards.get(id), finished: done.has(id), ...extra };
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
    };
  }
  // A shelf on a list: its name, who it is from, how many books (and finished), covers for the card.
  function summary(s, user, admin) {
    const items = itemsOf(s.id);
    const ids = [];
    for (const it of items) { const r = it.item_type === 'book' ? { books: [{ id: it.item_id }] } : resolve(it); for (const b of r.books || []) if (!ids.includes(b.id)) ids.push(b.id); }
    const existing = ids.length ? new Set(db.prepare('SELECT id FROM books WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)).map(r => r.id)) : new Set();
    const live = ids.filter(id => existing.has(id));
    const covers = live.length ? db.prepare(`SELECT id FROM books WHERE id IN (SELECT value FROM json_each(?)) AND (cover_copy_id IS NOT NULL OR cover_file IS NOT NULL)`).all(JSON.stringify(live)).map(r => r.id) : [];
    const following = !!db.prepare('SELECT 1 FROM book_shelf_follows WHERE user_id = ? AND shelf_id = ?').get(user, s.id);
    return { id: s.id, name: s.name, description: s.description || null, kind: s.kind, visibility: s.visibility,
      owner: s.visibility === 'library' ? null : { id: s.owner_id, name: userName(s.owner_id) }, mine: s.owner_id === user && s.visibility !== 'library',
      canEdit: canEdit(s, user, admin), following, books: live.length, finished: finishedOf(user, live).size, groups: items.filter(i => i.item_type !== 'book').length,
      covers: live.filter(id => covers.includes(id)).slice(0, 4), followers: db.prepare('SELECT COUNT(*) AS n FROM book_shelf_follows WHERE shelf_id = ?').get(s.id).n,
      updatedAt: s.updated_at };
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
    return { nightstand: summary(ns, user, admin), mine: mine.map(s => summary(s, user, admin)), following: following.map(s => summary(s, user, admin)),
      library: library.map(s => summary(s, user, admin)), sharedCount: shared };
  }));
  // Shelves other readers share (Find shared shelves).
  app.get('/api/bookshelf/shelves/shared', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req);
    return { shelves: db.prepare("SELECT * FROM book_shelves WHERE visibility = 'shared' AND owner_id <> ? ORDER BY updated_at DESC").all(user)
      .filter(s => userExists(s.owner_id)).map(s => summary(s, user, admin)) };
  }));
  // A new shelf (admins may make a library shelf).
  app.post('/api/bookshelf/shelves', requireAuth, send(req => {
    const user = userOf(req), b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 120);
    if (!name) throw fail('Give the shelf a name.');
    const library = !!b.library;
    if (library && !isAdmin(req)) throw fail('Only an admin can make a library shelf.', 403);
    const id = 'sh_' + crypto.randomUUID();
    db.prepare('INSERT INTO book_shelves (id, owner_id, name, description, visibility) VALUES (?, ?, ?, ?, ?)')
      .run(id, user, name, String(b.description || '').trim().slice(0, 1000) || null, library ? 'library' : 'private');
    return { shelf: summary(shelfRow(id), user, isAdmin(req)) };
  }));
  app.get('/api/bookshelf/shelves/:id', requireAuth, send(req => { const s = shelfFor(req, req.params.id); return view(s, userOf(req), isAdmin(req), { mayDownload: canDownload(req) }); }));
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
    db.transaction(() => {
      db.prepare("UPDATE book_shelves SET name = ?, description = ?, visibility = ?, updated_at = datetime('now') WHERE id = ?")
        .run(name, b.description !== undefined ? (String(b.description || '').trim().slice(0, 1000) || null) : s.description, visibility, s.id);
      if (visibility === 'private') db.prepare('DELETE FROM book_shelf_follows WHERE shelf_id = ?').run(s.id);
    })();
    return { shelf: summary(shelfRow(s.id), user, isAdmin(req)) };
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
    if (type === 'book') {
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
    touch(s.id);
    // A series put on the Nightstand by a reader who may download: the downloader follows it, new books only (user).
    const follow = added && type === 'series' && s.kind === 'nightstand' && monitor && canDownload(req) ? await followSeries(id) : null;
    return { ok: true, added, follow, shelf: summary(shelfRow(s.id), userOf(req), isAdmin(req)) };
  }));
  app.delete('/api/bookshelf/shelves/:id/items/:type/:itemId', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true });
    const n = db.prepare('DELETE FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?').run(s.id, req.params.type, req.params.itemId).changes;
    if (n) touch(s.id);
    return { ok: true, removed: n > 0 };
  }));
  // The order of the shelf's items (single books by hand; groups in the order given). items: [{ type, id }].
  app.put('/api/bookshelf/shelves/:id/order', requireAuth, send(req => {
    const s = shelfFor(req, req.params.id, { edit: true });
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
      db.prepare('INSERT INTO book_shelves (id, owner_id, name, description) VALUES (?, ?, ?, ?)').run(id, user, name, s.description);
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
    const shelves = db.prepare(`SELECT * FROM book_shelves WHERE (owner_id = ? AND visibility <> 'library') ${admin ? "OR visibility = 'library'" : ''}
      ORDER BY kind = 'nightstand' DESC, visibility = 'library', updated_at DESC`).all(user);
    const has = db.prepare('SELECT 1 FROM book_shelf_items WHERE shelf_id = ? AND item_type = ? AND item_id = ?');
    return { book: { id: book.id, title: book.title }, series, line,
      shelves: shelves.map(s => ({ id: s.id, name: s.name, kind: s.kind, visibility: s.visibility, hasBook: !!has.get(s.id, 'book', bookId),
        series: series.filter(x => has.get(s.id, 'series', x.id)).map(x => x.id), hasLine: !!(line && has.get(s.id, 'line', line.id)) })) };
  }));
  // Which of a series' shelves hold it (the series page's button).
  app.get('/api/bookshelf/series/:id/shelves', requireAuth, send(req => {
    const user = userOf(req), admin = isAdmin(req);
    nightstandOf(user);
    const shelves = db.prepare(`SELECT * FROM book_shelves WHERE (owner_id = ? AND visibility <> 'library') ${admin ? "OR visibility = 'library'" : ''}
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
        let opened = null; try { opened = db.prepare('SELECT 1 FROM book_reading WHERE user_id = ? AND book_id = ?').get(user, b.id); } catch { /* no reader yet */ }
        if (!opened) out.push({ id: b.id, position: b.position, series: r.name, at: row.created_at });
      }
    }
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const cards = new Map(cardsFor(out.map(x => x.id)).map(c => [c.id, c]));
    return { books: out.slice(0, 24).map(x => cards.get(x.id) && { ...cards.get(x.id), position: x.position, newIn: x.series }).filter(Boolean) };
  }));

  // The books this reader has finished (the ✓ on covers everywhere).
  app.get('/api/bookshelf/me/finished', requireAuth, send(req => {
    let ids = [];
    try { ids = db.prepare('SELECT book_id FROM book_reading WHERE user_id = ? AND finished = 1').all(userOf(req)).map(r => r.book_id); } catch { /* no reader yet */ }
    return { ids };
  }));

  return { nightstandOf, view, summary };
}

module.exports = { registerShelfRoutes, initShelvesSchema };
