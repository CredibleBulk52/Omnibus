'use strict';
// The Books libraries a request may see (libScope.js, 2026-12-05): a pick, a limited user's libraries, or every book.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const UA = require('../userAccess');
const L = require('./libScope');

test('one library, several, none, or every book', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT NOT NULL DEFAULT 'user'); INSERT INTO users (id, username) VALUES ('ann', 'ann'), ('bob', 'bob');
    CREATE TABLE books (id TEXT, library_id TEXT); INSERT INTO books VALUES ('x', 'fic'), ('y', 'non'), ('z', 'new');`);
  const ua = UA.createUserAccess({ db });
  assert.equal(L.scoped(null), null, 'no request: every book');
  assert.equal(L.scoped('fic'), 'fic');
  ua.set('ann', { books: ['fic', 'non'] });
  ua.runAs('ann', () => {
    assert.deepEqual(L.scoped(null), ['fic', 'non']);
    assert.equal(L.scoped('non'), 'non');
    assert.deepEqual(L.scoped('new'), ['fic', 'non'], 'a library not theirs: all of theirs');
    const w = L.where(L.scoped(null), 'library_id', ' WHERE ');
    assert.deepEqual(db.prepare(`SELECT id FROM books${w.sql} ORDER BY id`).all(...w.args).map(r => r.id), ['x', 'y']);
    assert.equal(L.sees(db, 'z'), false);
    assert.equal(L.sees(db, 'x'), true);
  });
  ua.set('bob', { books: ['fic'] });
  ua.runAs('bob', () => assert.equal(L.scoped(null), 'fic', 'one library: as if picked'));
  ua.set('bob', { books: [] });
  ua.runAs('bob', () => { const w = L.where(L.scoped(null), 'library_id'); assert.equal(w.sql, ' AND 0'); });
  assert.equal(L.has(['a'], 'a'), true); assert.equal(L.has('a', 'b'), false); assert.equal(L.has(null, 'q'), true);
  assert.equal(L.one(['a', 'b']), null); assert.equal(L.key(['b', 'a']), '[a,b]');
});
