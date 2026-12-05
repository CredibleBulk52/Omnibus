'use strict';
// ─── Who sees what: a side of the app, and libraries (2026-12-05; claude/USER_ACCESS.md) ───
// User: limit a user to one side (Comics only or Books only), and to some libraries, for guests and friends ("show
// each person only what's relevant to them"; hiding is enough, a shared link may still open). Admins are never limited.
//
//   users.side           'both' (default) | 'comics' | 'books'. Enforced: the server refuses the other side's API
//                        (one check in the /api gate, auth.js), and the pages follow it.
//   users.limit_comics   0 (default): every Comics library, new ones too. 1: only the libraries ticked for the user
//   users.limit_books    (user_libraries), so a library added later stays closed until ticked (user's choice).
//
// The libraries are hidden, not locked: each request runs with its user's access in an async context (as aiInfo.js
// does for AI calls), and the shared list functions narrow to it (fetchAllSeries, search, Home, the libraries list,
// the assistants' library tools). A direct link still opens. Covers stay public (user's choice).
const { AsyncLocalStorage } = require('node:async_hooks');

const SIDES = ['both', 'comics', 'books'];
// The Books side's API; everything else is Comics, apart from what both sides use.
const BOOKS_API = /^\/(?:bookshelf|admin\/bookshelf|book-downloads|books-assistant)(?:\/|$)/i;
const SHARED_API = /^\/(?:auth|health|settings|users\/me|reports|branding|achievements)(?:\/|$)/i;
const sideOfPath = path => (SHARED_API.test(path) ? 'shared' : BOOKS_API.test(path) ? 'books' : 'comics');

// One context for the whole server (one app): the access of the request being served, or none (background work).
const store = new AsyncLocalStorage();
const current = () => store.getStore() || null;
// The libraries of a side this request may see: a Set, or null for all.
const allowed = side => current()?.[side] ?? null;
// Narrow rows to the request's libraries (rows carry library_id, or pick it with `key`).
function narrow(side, rows, key = r => r.library_id) {
  const set = allowed(side);
  return set ? rows.filter(r => set.has(String(key(r)))) : rows;
}
// Is a library open to this request (a picked ?library= the user may not see is none of theirs).
const opens = (side, id) => { const set = allowed(side); return !set || set.has(String(id)); };
// For SQL: " AND <column> IN (…)" and its arguments, or nothing for a user with every library.
function sqlIn(side, column) {
  const set = allowed(side);
  if (!set) return { sql: '', args: [] };
  if (!set.size) return { sql: ' AND 0', args: [] };
  return { sql: ` AND ${column} IN (${[...set].map(() => '?').join(',')})`, args: [...set] };
}
// A cache key part for results that depend on the libraries ('' for every library).
const accessKey = side => { const set = allowed(side); return set ? `lim:${[...set].sort().join(',')}` : ''; };

function createUserAccess({ db, ttlMs = 5000, now = () => Date.now() }) {
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
  if (!cols.has('side')) db.exec("ALTER TABLE users ADD COLUMN side TEXT NOT NULL DEFAULT 'both'");
  if (!cols.has('limit_comics')) db.exec('ALTER TABLE users ADD COLUMN limit_comics INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('limit_books')) db.exec('ALTER TABLE users ADD COLUMN limit_books INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS user_libraries (user_id TEXT NOT NULL, side TEXT NOT NULL, library_id TEXT NOT NULL,
    PRIMARY KEY (user_id, side, library_id))`);
  const cache = new Map();
  const userRow = db.prepare('SELECT id, role, side, limit_comics, limit_books FROM users WHERE id = ?');
  const libsOf = db.prepare('SELECT library_id FROM user_libraries WHERE user_id = ? AND side = ?');

  // A user's access: { admin, side, comics: Set | null, books: Set | null } (null: every library).
  function accessOf(userId) {
    const id = String(userId || '');
    const hit = cache.get(id);
    if (hit && now() - hit.at < ttlMs) return hit.access;
    const u = id ? userRow.get(id) : null;
    const admin = u?.role === 'admin';
    const access = !u || admin ? { admin, side: 'both', comics: null, books: null }
      : { admin: false, side: SIDES.includes(u.side) ? u.side : 'both',
        comics: u.limit_comics ? new Set(libsOf.all(id, 'comics').map(r => String(r.library_id))) : null,
        books: u.limit_books ? new Set(libsOf.all(id, 'books').map(r => String(r.library_id))) : null };
    cache.set(id, { at: now(), access });
    return access;
  }
  // The /api gate's step after sign-in: the other side refused; the rest of the request runs with the access.
  function scope(req, res, next) {
    const access = accessOf(req.user?.sub ?? req.user?.id);
    if (!access.admin && access.side !== 'both') {
      const side = sideOfPath(req.path);
      if (side !== 'shared' && side !== access.side) {
        return res.status(403).json({ error: access.side === 'books' ? 'This account is for Books only.' : 'This account is for Comics only.', side: access.side });
      }
    }
    store.run(access, next);
  }

  // For Settings › People and the user's own pages. → { side, comics: [ids] | null, books: [ids] | null }
  function view(userId) {
    const a = accessOf(userId);
    return { side: a.side, comics: a.comics ? [...a.comics] : null, books: a.books ? [...a.books] : null };
  }
  // An admin's change: { side?, comics?: [ids] | null, books?: [ids] | null } (null: every library).
  function set(userId, { side, comics, books } = {}) {
    const id = String(userId);
    if (side !== undefined && !SIDES.includes(side)) throw Object.assign(new Error('Both sides, Comics only or Books only.'), { status: 400 });
    for (const v of [comics, books]) if (v !== undefined && v !== null && !(Array.isArray(v) && v.every(x => typeof x === 'string' || typeof x === 'number'))) throw Object.assign(new Error('A list of libraries, or none for all.'), { status: 400 });
    db.transaction(() => {
      if (side !== undefined) db.prepare('UPDATE users SET side = ? WHERE id = ?').run(side, id);
      for (const [name, list] of [['comics', comics], ['books', books]]) {
        if (list === undefined) continue;
        db.prepare(`UPDATE users SET limit_${name} = ? WHERE id = ?`).run(list === null ? 0 : 1, id);
        db.prepare('DELETE FROM user_libraries WHERE user_id = ? AND side = ?').run(id, name);
        for (const lib of list || []) db.prepare('INSERT OR IGNORE INTO user_libraries (user_id, side, library_id) VALUES (?, ?, ?)').run(id, name, String(lib));
      }
    })();
    cache.delete(id);
    return view(id);
  }
  // Run fn with a user's access (tests, background work started for a user).
  const runAs = (userId, fn) => store.run(accessOf(userId), fn);
  const forget = userId => (userId ? cache.delete(String(userId)) : cache.clear());
  return { accessOf, scope, current, allowed, narrow, opens, sqlIn, accessKey, view, set, runAs, forget, sideOfPath };
}

module.exports = { createUserAccess, sideOfPath, SIDES, current, allowed, narrow, opens, sqlIn, accessKey };
