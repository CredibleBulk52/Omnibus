'use strict';
// Who sees what (userAccess.js, 2026-12-05; claude/USER_ACCESS.md): a user's side of the app and Comics libraries;
// the other side refused, other libraries hidden for that request only, a new library closed until ticked.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');
const UA = require('./userAccess');

function setup() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT NOT NULL DEFAULT 'user');
    INSERT INTO users (id, username, role) VALUES ('root', 'root', 'admin'), ('ann', 'ann', 'user'), ('bob', 'bob', 'user');`);
  return { db, ua: UA.createUserAccess({ db }) };
}

test('paths: each belongs to a side, or both', () => {
  assert.equal(UA.sideOfPath('/bookshelf/books'), 'books');
  assert.equal(UA.sideOfPath('/admin/bookshelf/books/1'), 'books');
  assert.equal(UA.sideOfPath('/book-downloads/monitor'), 'books');
  assert.equal(UA.sideOfPath('/books-assistant/chat'), 'books');
  assert.equal(UA.sideOfPath('/books/12/thumbnail'), 'comics', 'comics issues are /books/:id');
  assert.equal(UA.sideOfPath('/bookshelf/club/summary'), 'shared', 'the book club spans both sides');
  assert.equal(UA.sideOfPath('/bookshelf/clubs'), 'books');
  assert.equal(UA.sideOfPath('/series'), 'comics');
  for (const p of ['/settings', '/auth/me', '/users/me/appearance', '/reports/count', '/achievements/unseen', '/branding', '/health']) assert.equal(UA.sideOfPath(p), 'shared', p);
});

test('a user: every library by default; set and view; admins never limited; bad input refused', () => {
  const { ua } = setup();
  assert.deepEqual(ua.view('ann'), { side: 'both', comics: null, books: null });
  assert.deepEqual(ua.set('ann', { side: 'comics', comics: ['1', 3] }), { side: 'comics', comics: ['1', '3'], books: null });
  assert.deepEqual(ua.set('ann', { comics: [] }).comics, [], 'none ticked is not every library');
  assert.deepEqual(ua.set('ann', { comics: null }).comics, null);
  ua.set('root', { side: 'books', comics: ['1'] });
  assert.deepEqual(ua.view('root'), { side: 'both', comics: null, books: null });
  assert.throws(() => ua.set('ann', { side: 'manga' }), e => e.status === 400);
  assert.throws(() => ua.set('ann', { comics: 'all' }), e => e.status === 400);
});

test('the libraries: narrowed only inside a request for a limited user; a new library closed until ticked', () => {
  const { ua } = setup();
  ua.set('ann', { comics: ['1', '2'] });
  const rows = [{ library_id: 1 }, { library_id: '2' }, { library_id: 3 }, { library_id: 99 }];
  assert.equal(UA.narrow('comics', rows).length, 4, 'no request: background work sees everything');
  assert.deepEqual(UA.sqlIn('comics', 'x'), { sql: '', args: [] });
  ua.runAs('ann', () => {
    assert.deepEqual(UA.narrow('comics', rows).map(r => String(r.library_id)), ['1', '2']);
    assert.equal(UA.opens('comics', 99), false, 'library 99 added later: not ticked');
    assert.deepEqual(UA.sqlIn('comics', 'ss.library_id'), { sql: ' AND ss.library_id IN (?,?)', args: ['1', '2'] });
    assert.equal(UA.allowed('books'), null, 'books not limited');
    assert.equal(UA.accessKey('comics'), 'lim:1,2');
  });
  ua.runAs('bob', () => assert.equal(UA.narrow('comics', rows).length, 4));
  ua.set('bob', { comics: [] });
  ua.runAs('bob', () => assert.deepEqual(UA.sqlIn('comics', 'c'), { sql: ' AND 0', args: [] }));
});

async function serve(ua, userId) {
  const app = express();
  app.use(express.json());
  app.use('/api', (req, res, next) => { req.user = { sub: userId }; ua.scope(req, res, next); });
  // Async work, then a body: the request's access is still there.
  const libs = [{ library_id: 1 }, { library_id: 2 }];
  app.post('/api/series', async (req, res) => { await new Promise(r => setTimeout(r, 5)); res.json({ got: req.body.x, libs: UA.narrow('comics', libs) }); });
  app.get('/api/bookshelf/books', (req, res) => res.json({ ok: true }));
  app.get('/api/settings', (req, res) => res.json({ ok: true }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const go = (path, body) => fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { go, close: () => new Promise(r => server.close(r)) };
}

test('the /api gate: the other side refused; shared routes and the user\'s own side open; the access follows the request', async () => {
  const { ua } = setup();
  ua.set('ann', { side: 'comics', comics: ['2'] });
  ua.set('bob', { side: 'books' });
  const a = await serve(ua, 'ann');
  try {
    const r = await a.go('/api/series', { x: 7 });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { got: 7, libs: [{ library_id: 2 }] });
    const b = await a.go('/api/bookshelf/books');
    assert.equal(b.status, 403);
    assert.deepEqual(await b.json(), { error: 'This account is for Comics only.', side: 'comics' });
    assert.equal((await a.go('/api/settings')).status, 200);
  } finally { await a.close(); }
  const b = await serve(ua, 'bob');
  try {
    assert.equal((await b.go('/api/series', { x: 1 })).status, 403);
    assert.equal((await b.go('/api/bookshelf/books')).status, 200);
  } finally { await b.close(); }
  const root = await serve(ua, 'root');
  try {
    assert.equal((await root.go('/api/bookshelf/books')).status, 200);
    assert.equal((await (await root.go('/api/series', { x: 1 })).json()).libs.length, 2);
  } finally { await root.close(); }
});

test('shared lists: an issue from another library is kept, marked unavailable, and cannot be opened', () => {
  const { db, ua } = setup();
  db.exec(`CREATE TABLE scanned_series (id TEXT, library_id TEXT); CREATE TABLE scanned_books (id TEXT, series_id TEXT);
    INSERT INTO scanned_series VALUES ('s1', '1'), ('s2', '2'); INSERT INTO scanned_books VALUES ('b1', 's1'), ('b2', 's2');`);
  const body = () => ({ issues: [{ id: 1, scanned_book_id: 'b1' }, { id: 2, scanned_book_id: 'b2' }, { id: 3, scanned_book_id: null }],
    entries: [{ issues: [{ book_id: 'b2', owned: true, completed: 0 }, { book_id: 'b1', owned: true }] }] });
  const out = ua.closeIssues(body(), new Set(['1']));
  assert.deepEqual(out.issues, [{ id: 1, scanned_book_id: 'b1' }, { id: 2, scanned_book_id: null, unavailable: true }, { id: 3, scanned_book_id: null }]);
  assert.deepEqual(out.entries[0].issues, [{ book_id: null, owned: false, completed: 0, unavailable: true }, { book_id: 'b1', owned: true }]);
  // Only GET of a shared list, and only for a limited user.
  ua.set('ann', { comics: ['1'] });
  const run = (userId, url, method = 'GET') => {
    let sent; const res = { statusCode: 200, json: b => { sent = b; return res; } };
    ua.runAs(userId, () => ua.closedItems({ method, originalUrl: url }, res, () => res.json(body())));
    return sent;
  };
  assert.equal(run('ann', '/api/events/7').issues[1].unavailable, true);
  assert.equal(run('ann', '/api/reading-lists/7?x=1').entries[0].issues[0].unavailable, true);
  assert.equal(run('ann', '/api/series/7').issues[1].unavailable, undefined, 'not a shared list');
  assert.equal(run('bob', '/api/events/7').issues[1].unavailable, undefined, 'every library');
  assert.equal(run('root', '/api/canon/runs/7').issues[1].unavailable, undefined, 'admin');
});
