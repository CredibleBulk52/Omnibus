'use strict';
// Hover cards: word counts and the card data (wordCount.js, bookCards.js, 2026-12-04).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ZipArchive = require('archiver').ZipArchive;
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { epubWordCount } = require('./sidecars');
const { createWordCounter, minutesFor } = require('./wordCount');
const { registerBookCards, synopsisOf } = require('./bookCards');

async function epub(file, chapters) {
  const out = fs.createWriteStream(file), z = new ZipArchive();
  const done = new Promise((res, rej) => { out.on('close', res); z.on('error', rej); });
  z.pipe(out);
  z.append('application/epub+zip', { name: 'mimetype', store: true });
  z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest>${chapters.map((_, i) => `<item id="c${i}" href="text/c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
    <spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`, { name: 'OEBPS/content.opf' });
  chapters.forEach((html, i) => z.append(`<html><head><style>p { color: red }</style></head><body>${html}</body></html>`, { name: `OEBPS/text/c${i}.xhtml` }));
  z.finalize(); await done;
}

test('an EPUB\'s words are counted in reading order, without markup or styles', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'b.epub');
  await epub(file, ['<h1>Chapter One</h1><p>It was a bright cold day in April.</p>', '<p>Don’t panic &mdash; well-read readers, 42 times.</p>']);
  assert.equal(await epubWordCount(file), 2 + 8 + 6);   // Don’t · panic · well-read · readers · 42 · times
  assert.equal(minutesFor(25000), 100);
  assert.equal(minutesFor(0), null);
});

test('the counter takes the EPUB over the PDF, remembers a failure, and counts again when the file changes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title) VALUES ('a', 'A', 'a'), ('b', 'B', 'b'), ('c', 'C', 'c');
    INSERT INTO book_copies (id, book_id, format, path, mtime) VALUES ('a1', 'a', 'pdf', '${dir}/a.pdf', 1), ('a2', 'a', 'epub', '${dir}/a.epub', 1),
      ('b1', 'b', 'pdf', '${dir}/b.pdf', 1), ('c1', 'c', 'epub', '/elsewhere/c.epub', 1);`);
  const asked = [];
  const W = createWordCounter({ db, getRoot: () => dir, counters: {
    epub: async f => { asked.push(path.basename(f)); return 90000; },
    pdf: async f => { asked.push(path.basename(f)); throw new Error('unreadable'); } } });
  assert.deepEqual(W.due(10).sort(), ['a', 'b', 'c']);
  assert.equal(await W.pass(10), 3);
  assert.deepEqual(asked.sort(), ['a.epub', 'b.pdf']);
  const row = id => db.prepare('SELECT word_count, word_count_of FROM books WHERE id = ?').get(id);
  assert.deepEqual(row('a'), { word_count: 90000, word_count_of: 'a2:1' });
  assert.equal(row('b').word_count, -1, 'a failure is remembered');
  assert.equal(row('c').word_count, null, 'a file outside the books folder is not opened');
  assert.deepEqual(W.due(10), [], 'nothing left to count, nor tried again');
  db.prepare("UPDATE book_copies SET mtime = 2 WHERE id = 'a2'").run();
  assert.deepEqual(W.due(10), ['a'], 'a changed file is counted again');
});

test('a card: synopsis, series, reading time from words else pages, the reader\'s progress, awards and adaptations', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, fraction REAL, finished INTEGER, PRIMARY KEY (user_id, book_id));
    INSERT INTO books (id, title, sort_title, description, pages) VALUES ('d', 'Dune', 'dune', '<p>Set on the desert planet Arrakis, <b>Dune</b> is the story of Paul Atreides.</p>', 600),
      ('p', 'Paper Only', 'paper only', NULL, 200);
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d', 'fh', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s', 'Dune');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('d', 's', '1', 1, 1);
    INSERT INTO book_copies (id, book_id, format, path) VALUES ('d1', 'd', 'epub', '/books/d.epub');
    INSERT INTO book_reading (user_id, book_id, fraction, finished) VALUES ('ann', 'd', 0.25, 0);`);
  createWordCounter({ db });
  db.prepare("UPDATE books SET word_count = 188000 WHERE id = 'd'").run();
  const topShelf = { bookAwards: id => (id === 'd' ? [{ short: 'Hugo', name: 'Hugo Award for Best Novel', year: 1966, result: 'won' }, { short: 'Nebula', name: 'Nebula Award for Best Novel', year: 1965, result: 'won' }] : []),
    bookAdaptations: id => (id === 'd' ? [{ title: 'Dune', kind: 'film', year: 2021 }, { title: 'Dune', kind: 'film', year: 1984 }] : []) };
  const app = express();
  registerBookCards({ app, db, topShelf, requireAuth: (req, res, next) => { req.user = { sub: 'ann' }; next(); } });
  const server = app.listen(0); t.after(() => server.close());
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/bookshelf/cards?ids=d,p,nope`);
  const { cards } = await r.json();
  assert.deepEqual(Object.keys(cards).sort(), ['d', 'p']);
  const d = cards.d;
  assert.equal(d.synopsis, 'Set on the desert planet Arrakis, Dune is the story of Paul Atreides.');
  assert.deepEqual(d.series, { id: 's', name: 'Dune', position: '1' });
  assert.deepEqual([d.words, d.minutes, d.estimate, d.readable], [188000, 752, 'words', true]);
  assert.deepEqual(d.progress, { fraction: 0.25, finished: false, minutesLeft: 564 });
  assert.deepEqual([d.awards.total, d.awards.won, d.awards.list[0].short], [2, 2, 'Hugo']);
  assert.deepEqual(d.adaptations, { total: 2, list: [{ title: 'Dune', kind: 'film', year: 2021 }, { title: 'Dune', kind: 'film', year: 1984 }] });
  const p = cards.p;
  assert.deepEqual([p.minutes, p.estimate, p.readable, p.progress, p.synopsis], [220, 'pages', false, null, null]);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/bookshelf/cards`)).status, 400);
});

test('a long synopsis ends at a sentence', () => {
  const long = 'First sentence is here. ' + 'Words go on and on. '.repeat(40);
  const s = synopsisOf(long, 120);
  assert.ok(s.length <= 120 && s.endsWith('.'));
});
