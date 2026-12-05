'use strict';
// ─── The Books libraries a request may see (2026-12-05; claude/USER_ACCESS.md stage 2) ───
// The browse routes take a library value, `lib`:
//   null         every book (no library picked; a user with every library)
//   'id'         one library (picked with ?library=, or a limited user's only one)
//   ['a', 'b']   a limited user's libraries (Settings › People), nothing picked; [] sees nothing
// The user's libraries come from the request's access (../userAccess.js); background work sees everything.
const access = require('../userAccess');

// The library value for a request: the picked one when the user may see it, else the user's libraries, else null.
function scoped(picked) {
  const set = access.allowed('books');
  if (picked && (!set || set.has(String(picked)))) return String(picked);
  if (!set) return null;
  return set.size === 1 ? [...set][0] : [...set];
}
// SQL for a column: { sql: ' AND col …' (or ''), args }. `join` is the word before it (' AND ' or ' WHERE ').
function where(lib, col, join = ' AND ') {
  if (lib == null) return { sql: '', args: [] };
  if (!Array.isArray(lib)) return { sql: `${join}${col} = ?`, args: [lib] };
  if (!lib.length) return { sql: `${join}0`, args: [] };
  return { sql: `${join}${col} IN (${lib.map(() => '?').join(',')})`, args: lib.map(String) };
}
// Is a book's library inside it.
const has = (lib, id) => lib == null || (Array.isArray(lib) ? lib.includes(String(id)) : String(lib) === String(id));
// One library, for the page's name and kind; null for every book or several.
const one = lib => (typeof lib === 'string' ? lib : null);
// For cache keys.
const key = lib => (lib == null ? '' : Array.isArray(lib) ? `[${[...lib].sort().join(',')}]` : String(lib));
// Is a book open to this request (its library is one of the user's). Unknown books: true (the caller 404s).
function sees(db, bookId) {
  const set = access.allowed('books');
  if (!set) return true;
  const b = db.prepare('SELECT library_id FROM books WHERE id = ?').get(String(bookId));
  return !b || set.has(String(b.library_id));
}

module.exports = { scoped, where, has, one, key, sees };
