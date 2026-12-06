'use strict';
// Delete a book's files (careRoutes.js, 2026-12-06): permanently, the ebook and the audiobook each on its own, the record
// with the last of them; only inside the folders Omnibus looks after.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerCareRoutes } = require('./careRoutes');

test('delete the ebook, then the audiobook: files gone for good, folders tidied, the record with the last', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-del-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const books = path.join(tmp, 'books'), audio = path.join(tmp, 'audio'), outside = path.join(tmp, 'elsewhere');
  const w = (p, s = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); return p; };
  const epub = w(path.join(books, 'Fiction', 'Weir', 'Artemis', 'Artemis.epub'));
  w(path.join(books, 'Fiction', 'Weir', 'Artemis', 'Artemis.opf')); w(path.join(books, 'Fiction', 'Weir', 'Artemis', 'cover.jpg'));
  const other = w(path.join(books, 'Fiction', 'Weir', 'The Martian.epub'));
  const p0 = w(path.join(audio, 'Andy Weir', 'Artemis', 'Artemis.mp3')), p1 = w(path.join(audio, 'Andy Weir', 'Artemis', 'Artemis_1.mp3'));
  w(path.join(audio, 'Andy Weir', 'Artemis', 'metadata.json'));
  const far = w(path.join(outside, 'Kept.epub'));
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec("INSERT INTO books (id, title, sort_title) VALUES ('b1', 'Artemis', 'artemis'), ('b2', 'Kept', 'kept'), ('b3', 'The Martian', 'martian')");
  const ins = db.prepare('INSERT INTO book_copies (id, book_id, format, path, kind) VALUES (?, ?, ?, ?, ?)');
  ins.run('e1', 'b1', 'epub', epub, 'ebook'); ins.run('a1', 'b1', 'mp3', p0, 'audio'); ins.run('e2', 'b2', 'epub', far, 'ebook'); ins.run('e3', 'b3', 'epub', other, 'ebook');
  db.prepare('INSERT INTO book_audio (copy_id, folder, parts, duration) VALUES (?, ?, ?, 10)').run('a1', path.dirname(p0), JSON.stringify([{ path: p0 }, { path: p1 }]));
  const app = express(); app.use(express.json());
  registerCareRoutes({ app, db, requireAdmin: (q, s, n) => n(), enricher: {}, getRoot: () => books, getAudioRoot: () => audio });
  const server = app.listen(0); t.after(() => server.close());
  const del = async (id, kind) => (await fetch(`http://127.0.0.1:${server.address().port}/api/admin/bookshelf/books/${id}${kind ? '?kind=' + kind : ''}`, { method: 'DELETE' })).json();

  let r = await del('b1', 'ebook');
  assert.deepEqual([r.removed, r.deleted], [false, 2], 'the epub and its own .opf; the book stays as an audiobook');
  assert.ok(!fs.existsSync(path.dirname(epub)), 'its folder held only its metadata and cover: gone');
  assert.ok(fs.existsSync(other), 'another book in the author folder is untouched');
  assert.deepEqual(db.prepare("SELECT id FROM book_copies WHERE book_id = 'b1'").all().map(x => x.id), ['a1']);
  r = await del('b1', 'audio');
  assert.deepEqual([r.removed, r.deleted], [true, 2], 'both parts; the last copy: the record goes');
  assert.ok(!fs.existsSync(path.dirname(p0)));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM books WHERE id = 'b1'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_audio WHERE copy_id = 'a1'").get().n, 0);
  // Outside the books folder: left as it is, and the record kept.
  r = await del('b2');
  assert.deepEqual([r.removed, r.deleted, r.kept.length], [false, 0, 1]);
  assert.ok(fs.existsSync(far));
});
