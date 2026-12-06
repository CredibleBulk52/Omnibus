'use strict';
// Top Shelf (topShelf.js, 2026-12-03; claude/BOOKS_TOP_SHELF.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerTopShelf, titleKey, surname, loadTable } = require('./topShelf');

const AWARDS = {
  hugo_novel: { name: 'Hugo Award for Best Novel', short: 'Hugo', group: 'sf_fantasy' },
  nebula_novel: { name: 'Nebula Award for Best Novel', short: 'Nebula', group: 'sf_fantasy' },
  locus_sf: { name: 'Locus Award for Best Science Fiction Novel', short: 'Locus', group: 'sf_fantasy' },
  hugo_series: { name: 'Hugo Award for Best Series', short: 'Hugo (Series)', group: 'sf_fantasy', names: 'series' },
  stoker_novel: { name: 'Bram Stoker Award for Novel', short: 'Stoker', group: 'horror' },
  wolfson: { name: 'Wolfson History Prize', short: 'Wolfson', group: 'nonfiction' },
};
const row = (award, year, result, title, authors, extra = {}) => ({ award, year, result, title, authors, source: 'https://en.wikipedia.org/wiki/x', ...extra });
const ROWS = [
  row('hugo_novel', 1966, 'won', 'Dune', ['Frank Herbert']),
  row('nebula_novel', 1965, 'won', 'Dune', ['Frank Herbert']),
  row('hugo_novel', 1970, 'shortlisted', 'Dune Messiah', ['Frank Herbert']),     // not a real finalist: test data
  row('hugo_novel', 2012, 'shortlisted', 'Leviathan Wakes', ['James S. A. Corey', 'Daniel Abraham', 'Ty Franck']),
  row('locus_sf', 2014, 'won', "Abaddon's Gate", ['James S. A. Corey']),
  row('hugo_series', 2020, 'won', 'The Expanse', ['James S. A. Corey']),
  row('hugo_novel', 1987, 'won', 'Speaker for the Dead', ['Orson Scott Card'], { alt_titles: ['Speaker'] }),
  row('hugo_novel', 1990, 'won', 'Hyperion', ['Dan Simmons']),
  row('hugo_novel', 1980, 'won', 'Stalingrad', ['Someone Else']),                  // same title, another author: no match
  row('stoker_novel', 1988, 'won', 'The Silence of the Lambs', ['Thomas Harris']),
  row('wolfson', 1999, 'won', 'Stalingrad', ['Antony Beevor']),
];

function setup(t, rows = ROWS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-'));
  const file = path.join(dir, 'book_awards.json');
  fs.writeFileSync(file, JSON.stringify({ version: 'test.1', awards: AWARDS, rows }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, finished INTEGER, PRIMARY KEY (user_id, book_id));
    CREATE TABLE IF NOT EXISTS book_libraries (id TEXT PRIMARY KEY, name TEXT, folder TEXT, kind TEXT, position INTEGER);
    INSERT OR IGNORE INTO book_libraries (id, name, folder, kind, position) VALUES ('fic', 'Fiction', 'Fiction', 'fiction', 0), ('non', 'Nonfiction', 'Nonfiction', 'nonfiction', 1);
    INSERT INTO books (id, title, sort_title, first_published, library_id, cover_file) VALUES
      ('d1', 'Dune', 'dune', 1965, 'fic', 'x.jpg'), ('d2', 'Dune Messiah', 'dune messiah', 1969, 'fic', NULL), ('d3', 'Children of Dune', 'children of dune', 1976, 'fic', NULL),
      ('e1', 'Leviathan Wakes', 'leviathan wakes', 2011, 'fic', NULL), ('e3', 'Abaddon''s Gate', 'abaddons gate', 2013, 'fic', NULL),
      ('sp', 'Speaker', 'speaker', 1986, 'fic', NULL), ('hy', 'Hyperion', 'hyperion', 2011, 'fic', NULL),
      ('sl', 'The Silence of the Lambs', 'silence of the lambs', 1988, 'fic', NULL),
      ('st', 'Stalingrad', 'stalingrad', 1998, 'non', NULL), ('lone', 'Unrelated', 'unrelated', 2000, 'fic', NULL);
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert'), ('jc', 'James S. A. Corey'), ('oc', 'Orson Scott Card'), ('ds', 'Dan Simmons'), ('th', 'Thomas Harris'), ('ab', 'Antony Beevor');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d1', 'fh', 'author', 0), ('d2', 'fh', 'author', 0), ('d3', 'fh', 'author', 0),
      ('e1', 'jc', 'author', 0), ('e3', 'jc', 'author', 0), ('sp', 'oc', 'author', 0), ('hy', 'ds', 'author', 0), ('sl', 'th', 'author', 0), ('st', 'ab', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s-dune', 'Dune'), ('s-exp', 'The Expanse');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('d1', 's-dune', '1', 1, 1), ('d2', 's-dune', '2', 2, 1), ('d3', 's-dune', '3', 3, 1),
      ('e1', 's-exp', '1', 1, 1), ('e3', 's-exp', '3', 3, 1);
    INSERT INTO book_reading (user_id, book_id, finished) VALUES ('ann', 'd1', 1), ('ann', 'd2', 1), ('bob', 'e1', 1);`);
  const app = express();
  const libOf = req => (['fic', 'non'].includes(req.query.library) ? req.query.library : null);
  registerTopShelf({ app, db, libOf, file, now: () => new Date('2026-12-03T12:00:00Z'),
    requireAuth: (req, res, next) => { req.user = { sub: req.headers['x-user'] || 'ann' }; next(); } });
  const server = app.listen(0); t.after(() => server.close());
  const get = async (url, user = 'ann') => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { headers: { 'x-user': user } });
    return { status: r.status, body: await r.json() };
  };
  return { db, get };
}

test('titles and surnames are compared loosely', () => {
  assert.equal(titleKey("The Hitchhiker's Guide (UK edition)"), 'hitchhikers guide');
  assert.equal(titleKey('Nettle & Bone'), 'nettle and bone');
  assert.equal(surname('Eddie S. Glaude, Jr.'), 'glaude');
  assert.equal(surname('Ursula K. Le Guin'), 'guin');
});

test('a series with two or more books is one entry with its books\' awards and its own; single books stand alone; small groups are gathered into More Prize Winners', async t => {
  const { get } = setup(t);
  const { status, body } = await get('/api/bookshelf/top-shelf?library=fic');
  assert.equal(status, 200);
  assert.equal(body.library.name, 'Fiction');
  // Science fiction has 3 entries; horror has one and is gathered into More Prize Winners.
  assert.deepEqual(body.groups.map(g => [g.key, g.entries.length]), [['sf_fantasy', 3], ['other', 1]]);
  const sf = body.groups[0].entries;
  const dune = sf.find(e => e.key === 'series:s-dune');
  assert.equal(dune.type, 'series');
  assert.equal(dune.series.count, 3);
  assert.equal(dune.series.read, 2, 'Ann finished two of the three');
  assert.equal(dune.series.coverBook.id, 'd1');
  assert.equal(dune.series.coverBook.hasCover, true);
  assert.deepEqual(dune.series.stack.map(b => b.id), ['d2', 'd3']);
  assert.equal(dune.wins, 2);
  assert.deepEqual(dune.awards.map(a => `${a.short} ${a.year} ${a.result} ${a.book?.position}`), ['Hugo 1966 won 1', 'Nebula 1965 won 1', 'Hugo 1970 shortlisted 2']);
  const exp = sf.find(e => e.key === 'series:s-exp');
  assert.deepEqual(exp.awards.map(a => [a.short, a.year, a.book ? a.book.title : 'whole series']),
    [['Hugo (Series)', 2020, 'whole series'], ['Locus', 2014, "Abaddon's Gate"], ['Hugo', 2012, 'Leviathan Wakes']]);
  // An alternative title in the table matches; the author's surname must agree.
  const sp = sf.find(e => e.key === 'book:sp');
  assert.equal(sp.book.title, 'Speaker'); assert.equal(sp.book.finished, false);
  // An award given more than two years before the book was first published is for another book (Hyperion: 1990 vs 2011).
  assert.equal(sf.some(e => e.key === 'book:hy'), false);
  assert.equal(body.groups[1].entries[0].awards[0].short, 'Stoker');
  assert.deepEqual(body.stats, { winners: 4, shortlisted: 2, awards: 5 });
  assert.ok(body.featured && body.featured.wins >= 1, 'the featured entry is a winner');
  assert.deepEqual(body.adapted, { entries: [], coming: [] });
  assert.equal(body.acclaimed, undefined, 'Critically acclaimed was dropped');
  // Acclaimed authors: two wins, or three awards.
  assert.deepEqual(body.authors.map(a => [a.name, a.wins, a.shortlisted]), [['Frank Herbert', 2, 1]]);
});

test('the library choice narrows it; a same-titled book by another author does not match; read marks are the reader\'s own', async t => {
  const { get } = setup(t);
  let r = await get('/api/bookshelf/top-shelf?library=non');
  assert.deepEqual(r.body.groups.map(g => g.key), ['nonfiction']);
  assert.deepEqual(r.body.groups[0].entries[0].awards.map(a => a.short), ['Wolfson']);
  r = await get('/api/bookshelf/top-shelf', 'bob');
  assert.equal(r.body.library, null);
  const exp = r.body.groups.flatMap(g => g.entries).find(e => e.key === 'series:s-exp');
  assert.equal(exp.series.read, 1);
  // All libraries: SF 3, horror 1, non-fiction 1 → the two small groups gather into one.
  assert.deepEqual(r.body.groups.map(g => [g.key, g.entries.length]), [['sf_fantasy', 3], ['other', 2]]);
});

test('a book page gets its awards and its series\' awards', async t => {
  const { get } = setup(t);
  let r = await get('/api/bookshelf/books/e3/awards');
  assert.deepEqual(r.body.awards.map(a => [a.short, a.year, a.series?.name || null]), [['Hugo (Series)', 2020, 'The Expanse'], ['Locus', 2014, null]]);
  r = await get('/api/bookshelf/books/lone/awards');
  assert.deepEqual(r.body.awards, []);
  r = await get('/api/bookshelf/books/nope/awards');
  assert.equal(r.status, 404);
});

test('an empty or missing table gives an empty page, not an error', async t => {
  const { get } = setup(t, []);
  const r = await get('/api/bookshelf/top-shelf');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.groups, []);
  assert.equal(r.body.featured, null);
});

test('the bundled table loads and every row names a known award', () => {
  const file = path.join(__dirname, '..', 'data', 'book_awards.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(data.rows.length > 6000);
  for (const r of data.rows) {
    assert.ok(data.awards[r.award], r.award);
    assert.ok(['won', 'shortlisted', 'longlisted'].includes(r.result));
    assert.ok(r.title && Array.isArray(r.authors) && /^https:\/\//.test(r.source), JSON.stringify(r));
  }
  const T = loadTable(file);
  assert.ok(T.byTitle.get('dune').some(r => r.award === 'hugo_novel' && r.year === 1966 && r.result === 'won'));
  assert.ok(T.bySeries.get('expanse').some(r => r.year === 2020 && r.result === 'won'));
});

test('Audiobooks only: the books with an audiobook (2026-12-06, ?edition=audiobook)', async t => {
  const { get, db } = setup(t);
  db.exec(`INSERT INTO book_copies (id, book_id, format, path, kind) VALUES ('a-sp', 'sp', 'm4b', '/a/sp.m4b', 'audio'), ('a-sl', 'sl', 'mp3', '/a/sl.mp3', 'audio'),
    ('e-d1', 'd1', 'epub', '/b/d1.epub', 'ebook'), ('e-sp', 'sp', 'epub', '/b/sp.epub', 'ebook')`);
  const keys = body => body.groups.flatMap(g => g.entries.map(e => e.key));
  let r = await get('/api/bookshelf/top-shelf?edition=audiobook');
  assert.ok(keys(r.body).includes('book:sp') && keys(r.body).includes('book:sl'));
  assert.ok(!keys(r.body).some(k => k.includes('dune')), 'no Dune: no audiobook');
  r = await get('/api/bookshelf/top-shelf?edition=ebook');
  assert.ok(!keys(r.body).includes('book:sl'), 'The Silence of the Lambs is only an audiobook');
  r = await get('/api/bookshelf/top-shelf');
  assert.ok(keys(r.body).includes('series:s-dune'), 'all books: as before');
});
