'use strict';
// The shelves under a book (2026-12-08, tagging v2 step 6 part 2): the publishing line; More from the author when there
// are more than four; More like this by shared shelves, labels and additional tags (rarer and stronger count more).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createDetailShelves } = require('./detailShelves');
const ET = require('./extraTags');

function catalog(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  initBooksSchema(db); ET.ensure(db);
  const addBook = db.prepare('INSERT INTO books (id, title, kind, tags, genres, line, line_index, library_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const addCredit = db.prepare('INSERT INTO book_credits (book_id, person_id, role) VALUES (?, ?, ?)');
  const addSeries = db.prepare('INSERT INTO book_series_entries (book_id, series_id, sort, main) VALUES (?, ?, ?, 1)');
  const addExtra = db.prepare("INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, ?, 'classifier')");
  db.exec("INSERT INTO book_people (id, name) VALUES ('Jo', 'Jo Writer'), ('Lee', 'Lee Other')");
  const shelves = createDetailShelves(db, db.prepare('SELECT person_id AS id FROM book_credits WHERE book_id = ?'));
  function book(id, { kind = 'nonfiction', tags = [], genres = [], line = null, number = null, library = 'local', authors = [], series = null, sort = null, extra = [] } = {}) {
    addBook.run(id, id, kind, JSON.stringify(tags), JSON.stringify(genres), line, number, library);
    for (const person of authors) addCredit.run(id, person, 'author');
    if (series) addSeries.run(id, series, sort);
    for (const [term, w = 2] of extra) addExtra.run(id, term, w);
  }
  function detail(library = null, id = 'source') {
    const source = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
    const hasSeries = !!db.prepare('SELECT 1 FROM book_series_entries WHERE book_id = ?').get(source.id);
    return shelves(source, hasSeries, library);
  }
  return { book, detail };
}

test('a standalone book shows its publishing line in volume order within the active library', t => {
  const { book, detail } = catalog(t);
  book('source', { line: 'Classics' });
  book('five', { line: ' CLASSICS ', number: '5' });
  book('ten', { line: 'Classics', number: '10' });
  book('half', { line: 'Classics', number: '0.5' });
  book('appendix', { line: 'Classics' });
  book('elsewhere', { line: 'Classics', library: 'away' });
  assert.deepEqual(detail('local').lineBooks.map(b => [b.id, b.position]), [['half', '0.5'], ['five', '5'], ['ten', '10'], ['appendix', null]]);
  assert.equal(detail().lineBooks.length, 5);
});

test('the author: four or fewer other books lead More like this; more than four get their own shelf, in publication order', t => {
  const { book, detail } = catalog(t);
  book('source', { authors: ['Jo'], series: 'S', sort: 1 });
  book('same-series', { authors: ['Jo'], series: 'S', sort: 2 });
  for (const i of [1, 2, 3]) book(`jo${i}`, { authors: ['Jo'] });
  let d = detail();
  assert.deepEqual([d.authorBooks, d.recommendations.map(b => [b.id, b.matchReason])], [[], [['jo1', 'Same author'], ['jo2', 'Same author'], ['jo3', 'Same author']]]);
  book('jo4', { authors: ['Jo'] }); book('jo5', { authors: ['Jo'] });
  d = detail();
  assert.deepEqual([d.authorName, d.authorBooks.map(b => b.id), d.recommendations], ['Jo Writer', ['jo1', 'jo2', 'jo3', 'jo4', 'jo5'], []], 'not the same series');
});

test('More like this: shared shelves and rare, strong tags first; a series once, by its first book; the other kind counts less; nothing weak', t => {
  const { book, detail } = catalog(t);
  const rome = [['Imperial Rome', 3], ['Roman Army', 2]];
  book('source', { genres: ['History'], tags: ['Ancient'], extra: [...rome, ['War', 2]] });
  book('twin', { genres: ['History'], tags: ['Ancient'], extra: rome });
  book('same-shelf', { genres: ['History'], tags: ['Ancient'] });
  book('war-only', { genres: ['History'], tags: ['Medieval'], extra: [['War', 2]] });
  for (let i = 0; i < 8; i++) book(`filler${i}`, { genres: ['Business and Economics'], extra: [['War', 2]] });
  for (let i = 0; i < 40; i++) book(`other${i}`, { genres: ['Business and Economics'], extra: [[`Topic ${i}`, 2]] });   // a library of some size
  book('novel-2', { kind: 'fiction', genres: ['Historical Fiction'], series: 'R', sort: 2, extra: rome });
  book('novel-1', { kind: 'fiction', genres: ['Historical Fiction'], series: 'R', sort: 1, extra: [['Imperial Rome', 1]] });
  const recs = detail().recommendations;
  assert.deepEqual(recs.map(b => b.id), ['twin', 'novel-1', 'same-shelf'], 'War on many books is too common to recommend on its own; the series is shown by its first book');
  assert.equal(recs[0].matchReason, 'Ancient · Imperial Rome');
});
