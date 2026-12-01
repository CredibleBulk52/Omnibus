'use strict';
// The Books reader's server side (readerRoutes.js, 2026-12-01).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerReaderRoutes, cleanPrefs } = require('./readerRoutes');

test('the reader: the file, each reader\'s own place, notes and settings, Continue Reading, the dictionary', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'books-read-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outside = path.join(os.tmpdir(), `outside-${process.pid}.epub`); fs.writeFileSync(outside, 'secret'); t.after(() => fs.rmSync(outside, { force: true }));
  fs.mkdirSync(path.join(root, 'Fiction'));
  fs.writeFileSync(path.join(root, 'Fiction', 'Dune (1965).epub'), 'EPUB-BYTES');
  fs.writeFileSync(path.join(root, 'Fiction', 'Dune (1965).pdf'), 'PDF-BYTES');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title) VALUES ('b1', 'Dune', 'dune'), ('b2', 'Notes', 'notes');
    INSERT INTO book_series (id, name) VALUES ('s', 'Dune'); INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('b1', 's', '1', 1), ('b2', 's', '2', 2);
    INSERT INTO book_people (id, name) VALUES ('p', 'Frank Herbert'); INSERT INTO book_credits VALUES ('b1', 'p', 'author', 0);`);
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, size) VALUES ('c-pdf', 'b1', 'pdf', ?, 9), ('c-epub', 'b1', 'epub', ?, 10), ('c-out', 'b2', 'epub', ?, 6)")
    .run(path.join(root, 'Fiction', 'Dune (1965).pdf'), path.join(root, 'Fiction', 'Dune (1965).epub'), outside);
  const asked = [];
  const http = { get: async url => { asked.push(url); if (url.endsWith('/Sietch')) throw Object.assign(Error('nf'), { response: { status: 404 } });
    return { data: { en: [{ partOfSpeech: 'Noun', definitions: [{ definition: 'A <a href="x">community</a> of Fremen &amp; others.' }] }] } }; } };
  const app = express(); app.use(express.json());
  registerReaderRoutes({ app, db, getRoot: () => root, http,
    requireAuth: (req, res, next) => { req.user = { sub: req.headers['x-user'] }; req.headers['x-user'] ? next() : res.status(401).end(); } });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/bookshelf`;
  const call = async (user, url, method = 'GET', body) => {
    const r = await fetch(base + url, { method, headers: { 'x-user': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, body: type.includes('json') ? await r.json() : await r.text(), type };
  };

  let r = await call('ann', '/books/b1/reading');
  assert.equal(r.body.copy.format, 'epub', 'EPUB before PDF');
  assert.deepEqual(r.body.copies.map(c => c.format), ['epub', 'pdf']);
  assert.deepEqual(r.body.book.authors, ['Frank Herbert']);
  assert.deepEqual(r.body.book.next, { id: 'b2', title: 'Notes', position: '2', series: 'Dune', hasCover: false, readable: true }, 'the next in its series, for the end card');
  r = await call('ann', '/copies/c-epub/file');
  assert.equal(r.body, 'EPUB-BYTES'); assert.match(r.type, /application\/epub\+zip/);
  assert.equal((await call('ann', '/copies/c-out/file')).status, 403, 'nothing outside the books folder');
  assert.equal((await call('', '/books/b1/reading')).status, 401);

  // The place is each reader's own; a chosen format is remembered.
  await call('ann', '/books/b1/reading', 'PUT', { cfi: 'epubcfi(/6/8!/4/2)', fraction: 0.25, format: 'pdf', chapter: 'Book One' });
  r = await call('ann', '/books/b1/reading');
  assert.equal(r.body.copy.format, 'pdf'); assert.equal(r.body.place.fraction, 0.25);
  assert.equal((await call('bob', '/books/b1/reading')).body.place, null);
  assert.deepEqual((await call('ann', '/reading')).body.books.map(b => [b.id, b.fraction, b.chapter]), [['b1', 0.25, 'Book One']]);
  await call('ann', '/books/b1/reading', 'PUT', { fraction: 1, finished: true });
  assert.deepEqual((await call('ann', '/reading')).body.books, [], 'finished books leave Continue Reading');
  assert.equal((await call('ann', '/books/b1/reading')).body.place.cfi, 'epubcfi(/6/8!/4/2)', 'a place without a cfi keeps the last one');

  // Notes: one's own only; an offline note sent twice is kept once.
  r = await call('ann', '/books/b1/annotations', 'POST', { id: 'an_offline-0001', kind: 'highlight', cfi: 'epubcfi(/6/8!/4/2,/1:0,/1:5)', text: 'Fear', color: 'green', note: 'mind-killer' });
  await call('ann', '/books/b1/annotations', 'POST', { id: 'an_offline-0001', kind: 'highlight', cfi: 'epubcfi(/6/8!/4/2,/1:0,/1:5)', text: 'Fear' });
  await call('ann', '/books/b1/annotations', 'POST', { kind: 'bookmark', cfi: 'epubcfi(/6/10!/4)', color: 'green' });
  let list = (await call('ann', '/books/b1/reading')).body.annotations;
  assert.deepEqual(list.map(a => [a.kind, a.color]), [['highlight', 'green'], ['bookmark', null]]);
  assert.equal((await call('bob', '/books/b1/reading')).body.annotations.length, 0);
  assert.equal((await call('bob', '/annotations/an_offline-0001', 'DELETE')).status, 404);
  assert.equal((await call('bob', '/books/b1/annotations', 'POST', { id: 'an_offline-0001', kind: 'bookmark', cfi: 'x' })).status, 403, 'another reader cannot claim the id');
  await call('ann', '/annotations/an_offline-0001', 'PUT', { note: 'changed', color: 'pink' });
  assert.deepEqual((await call('ann', '/books/b1/reading')).body.annotations[0].note, 'changed');
  await call('ann', '/annotations/an_offline-0001', 'DELETE');
  assert.equal((await call('ann', '/books/b1/reading')).body.annotations.length, 1);

  // Mark as read and unread (the book page): read keeps the place; unread clears it, notes stay; each reader's own.
  r = await call('ann', '/books/b1/mine');
  assert.deepEqual([r.body.place.finished, r.body.bookmarks, r.body.highlights, r.body.notes], [true, 1, 0, 0]);
  assert.equal((await call('ann', '/batch/mark-read', 'POST', { bookIds: ['b1'] })).status, 400, 'read must be true or false');
  assert.equal((await call('ann', '/batch/mark-read', 'POST', { bookIds: ['b1', 'nope'], read: false })).body.updated, 1);
  assert.equal((await call('ann', '/books/b1/mine')).body.place, null, 'unread: starts again');
  assert.equal((await call('ann', '/books/b1/mine')).body.bookmarks, 1, 'bookmarks stay');
  await call('ann', '/books/b1/reading', 'PUT', { cfi: 'epubcfi(/6/12!/4)', fraction: 0.4, format: 'epub' });
  await call('ann', '/batch/mark-read', 'POST', { bookIds: ['b1', 'b2'], read: true });
  r = await call('ann', '/books/b1/reading');
  assert.deepEqual([r.body.place.finished, r.body.place.fraction, r.body.place.cfi], [true, 1, 'epubcfi(/6/12!/4)'], 'read: finished, place kept');
  assert.ok((await call('ann', '/books/b1/mine')).body.place.finishedAt);
  assert.equal((await call('bob', '/books/b2/mine')).body.place, null);
  assert.equal((await call('ann', '/books/zz/mine')).status, 404);

  // Settings: only known ones, within limits.
  assert.deepEqual(cleanPrefs({ theme: 'sepia', size: 500, font: 'comic', flow: 'scrolled', evil: 1 }), { theme: 'sepia', size: 200, flow: 'scrolled' });
  await call('ann', '/reader/prefs', 'PUT', { theme: 'dark', size: 120 });
  assert.deepEqual((await call('ann', '/reader/prefs')).body.prefs, { theme: 'dark', size: 120 });
  assert.deepEqual((await call('bob', '/reader/prefs')).body.prefs, {});

  // The dictionary: plain text, cached; a capitalised word tries its lower case; one word only.
  r = await call('ann', '/define?word=Sietch');
  assert.deepEqual(r.body.entries, [{ partOfSpeech: 'Noun', definitions: ['A community of Fremen & others.'] }]);
  await call('ann', '/define?word=sietch');
  assert.equal(asked.length, 2, 'the second ask came from the cache');
  assert.equal((await call('ann', '/define?word=two%20words')).status, 400);
});
