'use strict';
// Shelves (shelfRoutes.js, 2026-12-01; claude/BOOKS_SHELVES_PLAN.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerShelfRoutes } = require('./shelfRoutes');

function setup(t) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT);
    INSERT INTO users VALUES ('ann', 'ann', 'user'), ('bob', 'bob', 'user'), ('root', 'root', 'admin');
    CREATE TABLE book_reading (user_id TEXT, book_id TEXT, finished INTEGER, PRIMARY KEY (user_id, book_id));
    INSERT INTO books (id, title, sort_title, line, line_index) VALUES ('p1', 'Dragonflight', 'dragonflight', NULL, NULL), ('p2', 'Dragonquest', 'dragonquest', NULL, NULL),
      ('p3', 'The White Dragon', 'white dragon', NULL, NULL), ('k', 'Kant', 'kant', 'Very Short Introductions', '50'), ('h', 'Hume', 'hume', 'Very Short Introductions', '33'),
      ('solo', 'Dune', 'dune', NULL, NULL);
    INSERT INTO book_people (id, name) VALUES ('am', 'Anne McCaffrey'), ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('p1', 'am', 'author', 0), ('p2', 'am', 'author', 0), ('p3', 'am', 'author', 0), ('solo', 'fh', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s-pern', 'Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('p1', 's-pern', '1', 1), ('p2', 's-pern', '2', 2), ('p3', 's-pern', '3', 3);
    INSERT INTO book_reading VALUES ('ann', 'p1', 1), ('bob', 'p2', 1);`);
  const app = express(); app.use(express.json());
  const roles = { ann: 'user', bob: 'user', root: 'admin' };
  registerShelfRoutes({ app, db, cardsFor: ids => ids.map(id => ({ id, title: db.prepare('SELECT title FROM books WHERE id = ?').get(id)?.title })).filter(c => c.title),
    requireAuth: (req, res, next) => { const u = req.headers['x-user']; if (!u) return res.status(401).end(); req.user = { sub: u, role: roles[u] }; next(); } });
  const server = app.listen(0); t.after(() => server.close());
  const call = async (user, url, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/bookshelf${url}`, { method, headers: { 'x-user': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { db, call };
}

test('My Nightstand: made on first use; books and whole series; a book inside a series on the shelf shows once, in the series; finished marks are the reader\'s own', async t => {
  const { call } = setup(t);
  let r = await call('ann', '/shelves');
  assert.equal(r.body.nightstand.name, 'My Nightstand'); assert.equal(r.body.nightstand.kind, 'nightstand');
  await call('ann', '/shelves/nightstand/items', 'POST', { type: 'book', id: 'p2' });
  await call('ann', '/shelves/nightstand/items', 'POST', { type: 'book', id: 'solo' });
  await call('ann', '/shelves/nightstand/items', 'POST', { type: 'series', id: 's-pern' });
  r = await call('ann', '/shelves/nightstand');
  assert.deepEqual(r.body.books.map(b => b.id), ['solo'], 'Dragonquest is shown inside Pern, not twice');
  assert.equal(r.body.groups[0].name, 'Pern');
  assert.deepEqual(r.body.groups[0].books.map(b => [b.id, b.position, b.finished]), [['p1', '1', true], ['p2', '2', false], ['p3', '3', false]]);
  assert.deepEqual([r.body.shelf.books, r.body.shelf.finished], [4, 1]);
  assert.equal((await call('ann', '/shelves/nightstand', 'DELETE')).status, 400, 'the Nightstand cannot be deleted');
  assert.equal((await call('ann', '/shelves/nightstand', 'PUT', { name: 'Other' })).status, 400, 'nor renamed');
  // Removing the series leaves Dragonquest on its own again.
  await call('ann', '/shelves/nightstand/items/series/s-pern', 'DELETE');
  assert.deepEqual((await call('ann', '/shelves/nightstand')).body.books.map(b => b.id), ['p2', 'solo']);
  assert.deepEqual((await call('ann', '/me/finished')).body.ids, ['p1']);
});

test('a publisher\'s line as a group, in its own order; shelves are kept in order by hand', async t => {
  const { call } = setup(t);
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Philosophy' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'line', id: 'Very Short Introductions' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'solo' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'p3' });
  let r = await call('ann', `/shelves/${shelf.id}`);
  assert.deepEqual(r.body.groups[0].books.map(b => b.id), ['h', 'k'], 'Hume #33 before Kant #50');
  assert.deepEqual(r.body.books.map(b => b.id), ['solo', 'p3']);
  await call('ann', `/shelves/${shelf.id}/order`, 'PUT', { items: [{ type: 'book', id: 'p3' }, { type: 'book', id: 'solo' }, { type: 'line', id: 'very short introductions' }] });
  r = await call('ann', `/shelves/${shelf.id}`);
  assert.deepEqual(r.body.books.map(b => b.id), ['p3', 'solo']);
});

test('renames and new records: a series follows its books to the new name; a book follows its title and author; what cannot be found is listed as gone', async t => {
  const { db, call } = setup(t);
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Fantasy' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'series', id: 's-pern' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'solo' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'k' });
  // A lookup renamed Pern; Dune's file was renamed outside Omnibus (a new record); Kant was deleted.
  db.exec(`INSERT INTO book_series (id, name) VALUES ('s-drag', 'Dragonriders of Pern'); UPDATE book_series_entries SET series_id = 's-drag'; DELETE FROM book_series WHERE id = 's-pern';
    INSERT INTO books (id, title, sort_title) VALUES ('solo2', 'Dune', 'dune'); INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('solo2', 'fh', 'author', 0);
    DELETE FROM book_credits WHERE book_id = 'solo'; DELETE FROM books WHERE id IN ('solo', 'k');`);
  const r = await call('ann', `/shelves/${shelf.id}`);
  assert.equal(r.body.groups[0].name, 'Dragonriders of Pern'); assert.equal(r.body.groups[0].id, 's-drag');
  assert.deepEqual(r.body.books.map(b => b.id), ['solo2']);
  assert.deepEqual(r.body.gone, [{ type: 'book', id: 'k', label: 'Kant' }]);
  assert.equal(db.prepare("SELECT item_id FROM book_shelf_items WHERE item_type = 'series'").get().item_id, 's-drag', 'the link itself moved');
});

test('sharing: private shelves are the owner\'s; a shared one can be followed and copied; unsharing ends follows; library shelves are an admin\'s, seen by all', async t => {
  const { call } = setup(t);
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Comfort reads' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'solo' });
  assert.equal((await call('bob', `/shelves/${shelf.id}`)).status, 404, 'private');
  assert.equal((await call('bob', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'p1' })).status, 404);
  await call('ann', `/shelves/${shelf.id}`, 'PUT', { visibility: 'shared' });
  assert.deepEqual((await call('bob', '/shelves/shared')).body.shelves.map(s => [s.name, s.owner.name]), [['Comfort reads', 'ann']]);
  assert.equal((await call('bob', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'p1' })).status, 403, 'others may look, not change');
  await call('bob', `/shelves/${shelf.id}/follow`, 'POST');
  assert.deepEqual((await call('bob', '/shelves')).body.following.map(s => s.name), ['Comfort reads']);
  const copy = (await call('bob', `/shelves/${shelf.id}/copy`, 'POST')).body.shelf;
  assert.equal(copy.name, 'Comfort reads (from ann)'); assert.equal(copy.books, 1); assert.equal(copy.mine, true);
  await call('ann', `/shelves/${shelf.id}`, 'PUT', { visibility: 'private' });
  assert.deepEqual((await call('bob', '/shelves')).body.following, [], 'unsharing ends the follow');
  assert.equal((await call('ann', '/shelves', 'POST', { name: 'Staff picks', library: true })).status, 403);
  const lib = (await call('root', '/shelves', 'POST', { name: 'Staff picks', library: true })).body.shelf;
  await call('root', `/shelves/${lib.id}/items`, 'POST', { type: 'book', id: 'p1' });
  const seen = (await call('bob', '/shelves')).body.library;
  assert.deepEqual(seen.map(s => [s.name, s.canEdit, s.finished]), [['Staff picks', false, 0]]);
  assert.equal((await call('bob', `/shelves/${lib.id}`)).body.books[0].id, 'p1');
});

test('the Add to a shelf dialog: the book\'s series and line, and what each shelf already holds', async t => {
  const { call } = setup(t);
  await call('ann', '/shelves/nightstand/items', 'POST', { type: 'series', id: 's-pern' });
  const r = (await call('ann', '/books/p2/shelves')).body;
  assert.deepEqual(r.series.map(s => [s.name, s.position, s.books]), [['Pern', '2', 3]]);
  assert.equal(r.line, null);
  assert.deepEqual(r.shelves.map(s => [s.name, s.hasBook, s.series]), [['My Nightstand', false, ['s-pern']]]);
  assert.deepEqual((await call('ann', '/books/k/shelves')).body.line, { id: 'very short introductions', name: 'Very Short Introductions' });
  assert.equal((await call('ann', '/series/s-pern/shelves')).body.shelves[0].hasSeries, true);
});
