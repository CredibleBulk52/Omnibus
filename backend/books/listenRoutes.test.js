'use strict';
// The audiobook player's server side (listenRoutes.js, 2026-12-06): the place, the parts, and listening counting with
// reading (book_progress: the further of the two).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerReaderRoutes } = require('./readerRoutes');
const { registerListenRoutes } = require('./listenRoutes');

test('the player: the book and its parts, each listener\'s place, streaming, and the further of reading and listening', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'books-listen-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outside = path.join(os.tmpdir(), `outside-${process.pid}.mp3`); fs.writeFileSync(outside, 'secret'); t.after(() => fs.rmSync(outside, { force: true }));
  fs.mkdirSync(path.join(root, 'Andy Weir'));
  const p0 = path.join(root, 'Andy Weir', 'Project Hail Mary.mp3'), p1 = path.join(root, 'Andy Weir', 'Project Hail Mary_1.mp3');
  fs.writeFileSync(p0, Buffer.from('ID3-PART-ZERO-0123456789')); fs.writeFileSync(p1, 'PART-ONE');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title) VALUES ('b1', 'Project Hail Mary', 'project hail mary'), ('b2', 'Elsewhere', 'elsewhere');
    INSERT INTO book_people (id, name) VALUES ('p', 'Andy Weir'); INSERT INTO book_credits VALUES ('b1', 'p', 'author', 0);`);
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, size, kind) VALUES ('a1', 'b1', 'mp3', ?, 30, 'audio'), ('e1', 'b1', 'epub', '/x.epub', 9, 'ebook'), ('a2', 'b2', 'mp3', ?, 6, 'audio')").run(p0, outside);
  const ins = db.prepare('INSERT INTO book_audio (copy_id, folder, parts, duration, chapters, narrators) VALUES (?, ?, ?, ?, ?, ?)');
  ins.run('a1', path.dirname(p0), JSON.stringify([{ path: p0, size: 24, duration: 600, start: 0 }, { path: p1, size: 8, duration: 400, start: 600 }]), 1000,
    JSON.stringify([{ title: 'Chapter 1', start: 0, end: 500 }, { title: 'Chapter 2', start: 500, end: 1000 }]), JSON.stringify(['Ray Porter']));
  ins.run('a2', root, JSON.stringify([{ path: outside, size: 6, duration: 10, start: 0 }]), 10, '[]', '[]');
  const app = express(); app.use(express.json());
  const requireAuth = (req, res, next) => { req.user = { sub: req.headers['x-user'] }; req.headers['x-user'] ? next() : res.status(401).end(); };
  registerReaderRoutes({ app, db, getRoot: () => '/books', requireAuth });
  registerListenRoutes({ app, db, getAudioRoot: () => root, requireAuth });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/bookshelf`;
  const call = async (user, url, method = 'GET', body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'x-user': user, ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, body: type.includes('json') ? await r.json() : await r.text(), type, headers: r.headers };
  };

  // What the player opens with: the parts' lengths and starts, never their paths.
  let r = await call('ann', '/books/b1/listening');
  assert.equal(r.body.copy.id, 'a1'); assert.equal(r.body.copy.duration, 1000);
  assert.deepEqual(r.body.copy.parts, [{ index: 0, start: 0, duration: 600 }, { index: 1, start: 600, duration: 400 }]);
  assert.ok(!JSON.stringify(r.body).includes(root), 'no file paths');
  assert.deepEqual([r.body.book.authors, r.body.copy.narrators, r.body.readable, r.body.place, r.body.speed], [['Andy Weir'], ['Ray Porter'], true, null, 1]);
  assert.equal((await call('ann', '/books/b2/listening')).body.readable, false);

  // Streaming: a part by its number, Range requests, nothing outside the audiobooks folder.
  r = await call('ann', '/audio/a1/0', 'GET', null, { Range: 'bytes=0-2' });
  assert.equal(r.status, 206); assert.equal(r.body, 'ID3'); assert.match(r.type, /audio\/mpeg/);
  assert.equal((await call('ann', '/audio/a1/1')).body, 'PART-ONE');
  assert.equal((await call('ann', '/audio/a1/2')).status, 404);
  assert.equal((await call('ann', '/audio/a2/0')).status, 403, 'nothing outside the audiobooks folder');
  assert.equal((await call('ann', '/audio/e1/0')).status, 404, 'an ebook copy is no audiobook');

  // The place is each listener's own; Continue shows the further of reading and listening.
  await call('ann', '/books/b1/listening', 'PUT', { copyId: 'a1', position: 410, chapter: 'Chapter 1' });
  r = await call('ann', '/books/b1/listening');
  assert.deepEqual([r.body.place.position, r.body.place.fraction, r.body.place.chapter], [410, 0.41, 'Chapter 1']);
  assert.equal((await call('bob', '/books/b1/listening')).body.place, null);
  await call('ann', '/books/b1/reading', 'PUT', { fraction: 0.38, chapter: 'Seven' });
  let cont = (await call('ann', '/reading')).body.books;
  assert.deepEqual(cont.map(b => [b.id, b.fraction, b.listening, b.chapter, b.minutesLeft]), [['b1', 0.41, true, 'Chapter 1', 10]]);
  await call('ann', '/books/b1/reading', 'PUT', { fraction: 0.5 });
  cont = (await call('ann', '/reading')).body.books;
  assert.deepEqual(cont.map(b => [b.fraction, b.listening]), [[0.5, false]], 'reading further: the reader\'s place');
  assert.equal(db.prepare("SELECT fraction FROM book_progress WHERE user_id = 'ann' AND book_id = 'b1'").get().fraction, 0.5);
  assert.equal((await call('ann', '/books/b1/mine')).body.listening.position, 410, 'the book page sees the listening place');
  // Continue opens the format used last (2026-12-07): listened to later, at less than the reading place, opens the player;
  // the progress shown is still the further of the two.
  db.prepare("UPDATE book_reading SET updated_at = '2026-12-01 10:00:00' WHERE user_id = 'ann'").run();
  db.prepare("UPDATE book_listening SET updated_at = '2026-12-01 11:00:00' WHERE user_id = 'ann'").run();
  cont = (await call('ann', '/reading')).body.books;
  assert.deepEqual(cont.map(b => [b.fraction, b.listening, b.chapter]), [[0.5, true, 'Chapter 1']], 'listened last: the player');
  // The reader's place in its chapters (sync) is kept and given to the player with the reading place.
  await call('ann', '/books/b1/reading', 'PUT', { fraction: 0.5, chapter: 'Seven', sync: { label: 'Seven', index: 9, count: 30, within: 0.25, story: 0.52, storyIndex: 7, storyCount: 26, junk: 'x' } });
  r = await call('ann', '/books/b1/listening');
  assert.deepEqual(r.body.reading.sync, { label: 'Seven', index: 9, count: 30, within: 0.25, story: 0.52, storyIndex: 7, storyCount: 26 });
  assert.equal(r.body.reading.chapter, 'Seven');
  // And the reader gets the listening place with the audiobook's chapters.
  r = await call('ann', '/books/b1/reading');
  assert.equal(r.body.hasAudio, true); assert.equal(r.body.listening.position, 410); assert.ok(r.body.listening.chapters.length > 0);

  // Finished by listening: the book is finished (Continue leaves it); the first half minute starts it again.
  await call('ann', '/books/b1/listening', 'PUT', { position: 1000, finished: true });
  assert.deepEqual((await call('ann', '/reading')).body.books, []);
  assert.equal(db.prepare("SELECT finished FROM book_progress WHERE user_id = 'ann' AND book_id = 'b1'").get().finished, 1);
  await call('ann', '/books/b1/listening', 'PUT', { position: 5 });
  assert.equal((await call('ann', '/books/b1/listening')).body.place.finished, false);
  // Mark as unread starts both again.
  await call('ann', '/batch/mark-read', 'POST', { bookIds: ['b1'], read: false });
  assert.equal((await call('ann', '/books/b1/listening')).body.place, null);

  // The listener's speed is kept with the reader's settings.
  await call('ann', '/reader/prefs', 'PUT', { listenSpeed: 1.25 });
  assert.equal((await call('ann', '/books/b1/listening')).body.speed, 1.25);
  await call('ann', '/reader/prefs', 'PUT', { listenSpeed: 9 });
  assert.equal((await call('ann', '/books/b1/listening')).body.speed, 3, 'kept within 0.5–3');
});

test('start over, the notepad, and the sleep timer kept for every book', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec("INSERT INTO books (id, title, sort_title) VALUES ('b1', 'Dune', 'dune')");
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, kind) VALUES ('a1', 'b1', 'mp3', '/x/a.mp3', 'audio')").run();
  db.prepare("INSERT INTO book_audio (copy_id, parts, duration) VALUES ('a1', ?, 100)").run(JSON.stringify([{ path: '/x/a.mp3', duration: 100, start: 0 }]));
  const app = express(); app.use(express.json());
  const requireAuth = (req, res, next) => { req.user = { sub: req.headers['x-user'] }; next(); };
  registerReaderRoutes({ app, db, getRoot: () => '/books', requireAuth });
  registerListenRoutes({ app, db, getAudioRoot: () => '/x', requireAuth });
  const server = app.listen(0); t.after(() => server.close());
  const call = async (url, method = 'GET', body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/bookshelf${url}`, { method, headers: { 'x-user': 'ann', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  await call('/books/b1/listening', 'PUT', { position: 40 });
  await call('/books/b1/notes', 'PUT', { text: 'Paul and the box: chapter 1' });
  let r = await call('/books/b1/listening');
  assert.deepEqual([r.place.position, r.notes.text, r.sleep], [40, 'Paul and the box: chapter 1', '']);
  await call('/books/b1/listening', 'DELETE');
  r = await call('/books/b1/listening');
  assert.deepEqual([r.place, r.notes.text], [null, 'Paul and the box: chapter 1'], 'start over keeps the notes');
  await call('/reader/prefs', 'PUT', { listenSleep: '20' });
  assert.equal((await call('/books/b1/listening')).sleep, '20');
  await call('/reader/prefs', 'PUT', { listenSleep: '7' });
  assert.equal((await call('/books/b1/listening')).sleep, '20', 'only the offered choices');
});
