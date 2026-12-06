'use strict';
// Shelves (shelfRoutes.js, 2026-12-01; claude/BOOKS_SHELVES_PLAN.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerShelfRoutes } = require('./shelfRoutes');

function setup(t, { monitor = null, canDownload = () => false } = {}) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT);
    INSERT INTO users VALUES ('ann', 'ann', 'user'), ('bob', 'bob', 'user'), ('root', 'root', 'admin');
    CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, finished INTEGER, PRIMARY KEY (user_id, book_id));
    INSERT INTO books (id, title, sort_title, line, line_index) VALUES ('p1', 'Dragonflight', 'dragonflight', NULL, NULL), ('p2', 'Dragonquest', 'dragonquest', NULL, NULL),
      ('p3', 'The White Dragon', 'white dragon', NULL, NULL), ('k', 'Kant', 'kant', 'Very Short Introductions', '50'), ('h', 'Hume', 'hume', 'Very Short Introductions', '33'),
      ('solo', 'Dune', 'dune', NULL, NULL);
    INSERT INTO book_people (id, name) VALUES ('am', 'Anne McCaffrey'), ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('p1', 'am', 'author', 0), ('p2', 'am', 'author', 0), ('p3', 'am', 'author', 0), ('solo', 'fh', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s-pern', 'Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('p1', 's-pern', '1', 1), ('p2', 's-pern', '2', 2), ('p3', 's-pern', '3', 3);
    INSERT INTO book_reading (user_id, book_id, finished) VALUES ('ann', 'p1', 1), ('bob', 'p2', 1);`);
  const app = express(); app.use(express.json());
  const roles = { ann: 'user', bob: 'user', root: 'admin' };
  const requests = require('./bookRequests').registerBookRequests({ app, db, monitor, requireAuth: (req, res, next) => { req.user = { sub: req.headers['x-user'], role: roles[req.headers['x-user']] }; next(); },
    requireAdmin: (req, res, next) => { req.user = { sub: req.headers['x-user'], role: roles[req.headers['x-user']] }; return req.user.role === 'admin' ? next() : res.status(403).end(); } });
  registerShelfRoutes({ app, db, monitor, canDownload, requests, cardsFor: ids => ids.map(id => ({ id, title: db.prepare('SELECT title FROM books WHERE id = ?').get(id)?.title })).filter(c => c.title),
    requireAuth: (req, res, next) => { const u = req.headers['x-user']; if (!u) return res.status(401).end(); req.user = { sub: u, role: roles[u] }; next(); } });
  const server = app.listen(0); t.after(() => server.close());
  const call = async (user, url, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url.startsWith('/api/') ? '' : '/api/bookshelf'}${url}`, { method, headers: { 'x-user': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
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

test('missing books on a series shelf: numbered gaps when not followed; the downloader\'s list when it is (Get, Request); a Nightstand series is followed for new books', async t => {
  const fills = [], follows = [];
  const members = [{ work: 'w1', title: 'Dragonflight', position: 1, owned: 'p1' }, { work: 'w4', title: 'Moreta', position: 4, released: '1983-01-01', authors: ['Anne McCaffrey'] },
    { work: 'w9', title: 'Pern Boxed Set', position: null, extra: 'Box set or collection' }, { work: 'w30', title: 'Dragon\'s Code', position: 30, released: '2099-01-01', upcoming: true }];
  let followed = null;
  const monitor = {
    followOf: name => (followed && name === 'Pern' ? followed : null),
    membersOf: () => members,
    searchGroups: async () => [{ id: 'hc-pern', name: 'Pern', author: 'Anne McCaffrey', books: 24, owned: 3 }, { id: 'hc-other', name: 'Pern', author: 'Someone Else', books: 2, owned: 0 }],
    followHit: (kind, external) => { follows.push(external); followed = { id: 'f1', name: 'Pern', future: 1, checked: 1 }; return followed; },
    fillOne: (id, work) => fills.push([id, work]),
  };
  const { db, call } = setup(t, { monitor, canDownload: req => req.user.sub === 'root' });
  db.exec("DELETE FROM book_series_entries WHERE book_id = 'p2'; UPDATE book_series_entries SET position = '6' WHERE book_id = 'p3';");
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Pern' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'series', id: 's-pern' });
  let g = (await call('ann', `/shelves/${shelf.id}`)).body.groups[0];
  assert.deepEqual(g.missing.map(m => m.position), ['2', '3', '4', '5'], 'not followed: the gaps in its numbers');
  assert.equal(g.follow, null);
  // Ann may not download: her Nightstand series is not followed. Root's is.
  assert.equal((await call('ann', '/shelves/nightstand/items', 'POST', { type: 'series', id: 's-pern' })).body.follow, null);
  const r = (await call('root', '/shelves/nightstand/items', 'POST', { type: 'series', id: 's-pern' })).body.follow;
  assert.deepEqual(r, { status: 'followed', name: 'Pern' }); assert.deepEqual(follows, ['hc-pern'], 'the one by the same author');
  g = (await call('root', '/shelves/nightstand')).body.groups[0];
  assert.deepEqual(g.follow, { id: 'f1', name: 'Pern', future: true, checked: true, error: null });
  assert.deepEqual(g.missing.map(m => [m.title, m.upcoming]), [['Moreta', false], ['Dragon\'s Code', true]], 'owned and box sets left out');
  assert.equal((await call('ann', '/missing/get', 'POST', { followId: 'f1', work: 'w4' })).status, 403);
  await call('root', '/missing/get', 'POST', { followId: 'f1', work: 'w4' });
  assert.deepEqual(fills, [['f1', 'w4']]);
  // Ann requests Moreta; the placeholder says so; the admin gets it.
  await call('ann', '/requests', 'POST', { title: 'Moreta', series: 'Pern', followId: 'f1', work: 'w4' });
  assert.equal((await call('ann', '/requests', 'POST', { title: 'Moreta', series: 'Pern' })).body.already, true, 'one open request per book');
  assert.equal((await call('ann', `/shelves/${shelf.id}`)).body.groups[0].missing.find(m => m.title === 'Moreta').requested, true);
  const list = (await call('root', '/api/admin/bookshelf/requests')).body.requests;
  assert.deepEqual(list.map(x => [x.title, x.user, x.canGet]), [['Moreta', 'ann', true]]);
  await call('root', `/api/admin/bookshelf/requests/${list[0].id}/get`, 'POST');
  assert.deepEqual(fills.at(-1), ['f1', 'w4']);
  assert.equal((await call('ann', '/requests/mine')).body.requests[0].status, 'done');
});

test('New in your series: a book that joined a Nightstand series after it was added, not one made again, not one started', async t => {
  const { db, call } = setup(t);
  await call('ann', '/shelves/nightstand/items', 'POST', { type: 'series', id: 's-pern' });
  db.exec(`UPDATE book_shelf_items SET added_at = '2026-01-01 00:00:00';
    INSERT INTO books (id, title, sort_title, created_at) VALUES ('p4', 'Moreta', 'moreta', '2026-06-01 00:00:00'), ('p1b', 'Dragonflight', 'dragonflight', '2026-06-02 00:00:00'), ('p5', 'Nerilka', 'nerilka', '2026-06-03 00:00:00');
    INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('p4', 's-pern', '4', 4), ('p1b', 's-pern', '1', 1), ('p5', 's-pern', '5', 5);
    INSERT INTO book_reading (user_id, book_id, finished) VALUES ('ann', 'p5', 0);`);
  assert.deepEqual((await call('ann', '/shelves/nightstand/new')).body.books.map(b => [b.id, b.newIn]), [['p4', 'Pern']]);
  assert.deepEqual((await call('bob', '/shelves/nightstand/new')).body.books, []);
});

test('rule shelves (stage 3): fill themselves, per reader\'s own state; copy keeps the rules; library ones on Books Home', async t => {
  const { db, call } = setup(t);
  db.exec(`UPDATE books SET genres = '["Fantasy"]' WHERE id IN ('p1', 'p2', 'p3'); UPDATE books SET genres = '["Science Fiction"]', first_published = '1965' WHERE id = 'solo';`);
  const rules = { op: 'and', rules: [{ field: 'author', operator: 'is', value: 'anne mccaffrey' }, { field: 'status', operator: 'is_not', value: 'finished' }] };
  assert.equal((await call('ann', '/shelves', 'POST', { name: 'Empty', rules: { rules: [{ field: 'title', value: ' ' }] } })).status, 400, 'a rule shelf needs a rule');
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Pern to read', rules });
  assert.equal(shelf.ruled, true); assert.equal(shelf.books, 2);
  let r = await call('ann', `/shelves/${shelf.id}`);
  assert.deepEqual(r.body.books.map(b => b.id), ['p2', 'p3'], 'Ann finished Dragonflight');
  assert.equal(r.body.rules.rules[0].value, 'anne mccaffrey'); assert.equal(r.body.sort, 'author');
  await call('ann', `/shelves/${shelf.id}`, 'PUT', { visibility: 'shared' });
  assert.deepEqual((await call('bob', `/shelves/${shelf.id}`)).body.books.map(b => b.id), ['p1', 'p3'], 'Bob sees his own unfinished ones');
  await call('ann', `/shelves/${shelf.id}`, 'PUT', { rules: { op: 'or', rules: [{ field: 'genre', operator: 'is', value: 'Science Fiction' }, { field: 'year', operator: 'before', value: '1970' }] }, sort: 'title' });
  assert.deepEqual((await call('ann', `/shelves/${shelf.id}`)).body.books.map(b => b.id), ['solo']);
  const { body: { shelf: copy } } = await call('bob', `/shelves/${shelf.id}/copy`, 'POST');
  assert.equal(copy.ruled, true); assert.equal(copy.books, 1);
  const { body: { shelf: hand } } = await call('ann', '/shelves', 'POST', { name: 'Hand' });
  assert.equal((await call('ann', `/shelves/${hand.id}`, 'PUT', { rules })).status, 400, 'a hand-made shelf stays hand-made');
  assert.equal((await call('ann', `/shelves/${hand.id}`, 'PUT', { onHome: true })).status, 400, 'only library shelves go on Home');
  // Preview and options for the builder.
  r = await call('ann', '/rules/preview', 'POST', { rules });
  assert.equal(r.body.count, 2);
  r = await call('ann', '/rules/options');
  assert.deepEqual(r.body.values.author, ['Anne McCaffrey', 'Frank Herbert']); assert.deepEqual(r.body.values.genre, ['Fantasy', 'Science Fiction']);
  // Library shelves on Books Home, in the admin's order; empty ones are left out.
  const { body: { shelf: lib1 } } = await call('root', '/shelves', 'POST', { name: 'Fantasy', library: true, rules: { rules: [{ field: 'genre', operator: 'is', value: 'Fantasy' }] } });
  const { body: { shelf: lib2 } } = await call('root', '/shelves', 'POST', { name: 'Classics', library: true });
  await call('root', `/shelves/${lib2.id}/items`, 'POST', { type: 'book', id: 'solo' });
  const { body: { shelf: lib3 } } = await call('root', '/shelves', 'POST', { name: 'Nothing', library: true, rules: { rules: [{ field: 'tag', operator: 'is', value: 'None' }] } });
  for (const s of [lib1, lib2, lib3]) assert.equal((await call('root', `/shelves/${s.id}`, 'PUT', { onHome: true })).status, 200);
  assert.equal((await call('ann', `/shelves/${lib1.id}`, 'PUT', { onHome: false })).status, 403);
  await call('root', '/home/order', 'PUT', { ids: [lib2.id, lib1.id] });
  r = await call('ann', '/home');
  assert.deepEqual(r.body.shelves.map(s => [s.name, s.books.map(b => b.id)]), [['Classics', ['solo']], ['Fantasy', ['p1', 'p2', 'p3']]]);
  assert.equal(r.body.shelves[1].books[0].finished, true);
  assert.equal((await call('ann', '/home/order', 'PUT', { ids: [] })).status, 403);
});

// User, 2026-12-02: "personal shelves made with rules can also have books manually added to them. rules still apply
// for automated adding"; and a book the rules put there can be taken off and stays off.
test('a rule shelf takes books by hand and keeps them in its order; a book taken off stays off until put back', async t => {
  const { db, call } = setup(t);
  db.exec(`UPDATE books SET genres = '["Fantasy"]' WHERE id IN ('p1', 'p2', 'p3')`);
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Dragons', rules: { rules: [{ field: 'genre', operator: 'is', value: 'Fantasy' }] }, sort: 'title' });
  const books = async () => (await call('ann', `/shelves/${shelf.id}`)).body;
  assert.deepEqual((await books()).books.map(b => b.id), ['p1', 'p2', 'p3']);
  // Dune by hand: on the shelf with the rest, in the shelf's own order (by title), marked as added by hand.
  assert.equal((await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'solo' })).status, 200);
  let v = await books();
  assert.deepEqual(v.books.map(b => [b.id, !!b.byHand]), [['p1', false], ['p2', false], ['solo', true], ['p3', false]]);
  assert.equal((await call('ann', '/shelves')).body.mine.find(s => s.id === shelf.id).books, 4);
  // Offered in Add to a shelf, with what the shelf shows.
  let dialog = (await call('ann', '/books/p2/shelves')).body.shelves.find(s => s.id === shelf.id);
  assert.deepEqual([dialog.ruled, dialog.hasBook, dialog.onShelf], [true, true, true]);
  // Taking off a book the rules put there: it stays off, listed as taken off; the rules are unchanged.
  let r = await call('ann', `/shelves/${shelf.id}/items/book/p2`, 'DELETE');
  assert.deepEqual([r.body.removed, r.body.hidden], [true, true]);
  v = await books();
  assert.deepEqual(v.books.map(b => b.id), ['p1', 'solo', 'p3']);
  assert.deepEqual(v.hidden, [{ id: 'p2', title: 'Dragonquest' }]);
  assert.deepEqual((await call('ann', '/books/p2/shelves')).body.shelves.find(s => s.id === shelf.id).onShelf, false);
  // Put back from the shelf's page, or by adding it again.
  await call('ann', `/shelves/${shelf.id}/hidden/p2`, 'DELETE');
  assert.deepEqual((await books()).books.map(b => b.id), ['p1', 'p2', 'solo', 'p3']);
  await call('ann', `/shelves/${shelf.id}/items/book/p2`, 'DELETE');
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'p2' });
  assert.deepEqual((await books()).hidden, []);
  // Taking off a book only added by hand: just gone, nothing hidden.
  r = await call('ann', `/shelves/${shelf.id}/items/book/solo`, 'DELETE');
  assert.deepEqual([r.body.removed, r.body.hidden], [true, false]);
  assert.deepEqual((await books()).books.map(b => b.id), ['p1', 'p2', 'p3']);
  // Someone else's shelf cannot be changed; the hand order of a rule shelf stays its sort.
  assert.equal((await call('bob', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'solo' })).status, 404);
  assert.equal((await call('ann', `/shelves/${shelf.id}/order`, 'PUT', { items: [] })).status, 400);
});

test('what comes next: the series\' next number, in the library or as the downloader lists it; the Nightstand, by book or series', async t => {
  const monitor = { followOf: name => (name === 'Pern' ? { id: 'f1', name: 'Pern', checked: 1 } : null),
    membersOf: () => [{ title: 'Dragonsinger (extra)', position: 4, work: 'w-x', extra: 'Other edition or translation' }, { title: 'Dragonsong', position: 4, work: 'w4', status: null, released: '1976-03-01' }],
    fillOne() {}, searchGroups: async () => [] };
  const { call } = setup(t, { monitor, canDownload: () => true });
  let r = (await call('ann', '/books/p2/next')).body;
  assert.deepEqual([r.series.name, r.series.author, r.number, r.inLibrary], ['Pern', 'Anne McCaffrey', 3, { id: 'p3', title: 'The White Dragon' }]);
  r = (await call('ann', '/books/p3/next')).body;
  assert.deepEqual([r.number, r.inLibrary, r.followed, r.member], [4, null, true, { title: 'Dragonsong', work: 'w4', followId: 'f1', wanted: null, owned: null, released: '1976-03-01', upcoming: false }]);
  assert.deepEqual(r.nightstand, { book: false, series: false });
  await call('ann', '/shelves/nightstand/items', 'POST', { type: 'book', id: 'p3' });
  assert.deepEqual((await call('ann', '/books/p3/next')).body.nightstand, { book: true, series: false });
  // A book in no series, and a reader who may not download.
  assert.deepEqual((await call('ann', '/books/solo/next')).body, { series: null, nightstand: { book: false, series: false } });
  const plain = setup(t, { monitor, canDownload: () => false });
  r = (await plain.call('ann', '/books/p3/next')).body;
  assert.deepEqual([r.canDownload, r.followed, r.member], [false, false, null]);
  assert.equal((await call('ann', '/books/nope/next')).status, 404);
});

test('gaps: a book the library lacks is kept on a shelf with its card, and becomes the book when it arrives, in its place', async t => {
  const { db, call } = setup(t);
  const { body: { shelf } } = await call('ann', '/shelves', 'POST', { name: 'Rome' });
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'book', id: 'solo' });
  const r = await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'wanted', title: 'Imperium: A Novel of Ancient Rome', authors: ['Robert Harris'],
    book: { cover: 'https://img/imp.jpg', blurb: 'Cicero.', link: 'javascript:alert(1)', junk: 'x' } });
  assert.equal(r.body.added, true);
  let v = (await call('ann', `/shelves/${shelf.id}`)).body;
  assert.deepEqual(v.wanted, [{ key: 'w:imperium|robert harris', title: 'Imperium: A Novel of Ancient Rome', authors: ['Robert Harris'], cover: 'https://img/imp.jpg', blurb: 'Cicero.' }]);
  assert.deepEqual([v.books.map(b => b.id), v.groups.length, v.gone.length, v.shelf.wanted, v.shelf.groups], [['solo'], 0, 0, 1, 0]);
  // It arrives (a different edition's title): the gap becomes the book.
  db.exec(`INSERT INTO books (id, title, sort_title) VALUES ('imp', 'Imperium', 'imperium'); INSERT INTO book_people (id, name) VALUES ('rh', 'Robert Harris');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('imp', 'rh', 'author', 0);`);
  v = (await call('ann', `/shelves/${shelf.id}`)).body;
  assert.deepEqual([v.books.map(b => b.id), v.wanted], [['solo', 'imp'], []]);
  assert.equal(db.prepare("SELECT item_type FROM book_shelf_items WHERE shelf_id = ? AND item_id = 'imp'").get(shelf.id).item_type, 'book');
  // Removed like any item; rule shelves hold only the library's books.
  await call('ann', `/shelves/${shelf.id}/items`, 'POST', { type: 'wanted', title: 'Pompeii', authors: ['Robert Harris'] });
  assert.equal((await call('ann', `/shelves/${shelf.id}/items/wanted/${encodeURIComponent('w:pompeii|robert harris')}`, 'DELETE')).body.removed, true);
  const { body: ruled } = await call('ann', '/shelves', 'POST', { name: 'Ruled', rules: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'History' }] } });
  assert.equal((await call('ann', `/shelves/${ruled.shelf.id}/items`, 'POST', { type: 'wanted', title: 'Pompeii' })).status, 400);
});
