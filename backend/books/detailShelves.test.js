'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createDetailShelves } = require('./detailShelves');

function catalog(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  initBooksSchema(db);
  const addBook = db.prepare('INSERT INTO books (id, title, tags, genres, line, line_index, library_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const addCredit = db.prepare('INSERT INTO book_credits (book_id, person_id, role) VALUES (?, ?, ?)');
  const addSeries = db.prepare('INSERT INTO book_series_entries (book_id, series_id) VALUES (?, ?)');
  const shelves = createDetailShelves(db, db.prepare('SELECT person_id AS id FROM book_credits WHERE book_id = ?'));
  function book(id, { tags = [], genres = [], line = null, number = null, library = 'local', authors = [], editors = [], series = [] } = {}) {
    addBook.run(id, id, JSON.stringify(tags), JSON.stringify(genres), line, number, library);
    for (const person of authors) addCredit.run(id, person, 'author');
    for (const person of editors) addCredit.run(id, person, 'editor');
    for (const group of series) addSeries.run(id, group);
  }
  function detail(library = null, id = 'source') {
    const source = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
    const hasSeries = !!db.prepare('SELECT 1 FROM book_series_entries WHERE book_id = ?').get(source.id);
    return shelves(source, hasSeries, library);
  }
  return { book, detail };
}

test('following a line volume can find genre matches when that volume has no author or tag matches', t => {
  const { book, detail } = catalog(t);
  book('source', { line: 'Guides', genres: ['History'] });
  book('volume', { line: 'Guides', genres: ['History', 'Art'], tags: ['Painting'] });
  book('art', { genres: ['Art'] });
  book('both', { genres: ['ART', 'History'] });
  book('elsewhere', { genres: ['Art'], library: 'away' });
  const next = detail('local').lineBooks[0].id;
  assert.deepEqual(detail('local', next).recommendations.map(b => [b.id, b.matchReason]),
    [['both', '2 shared genres'], ['art', 'Shared genre']]);
  book('tagged', { tags: ['Painting'] });
  assert.deepEqual(detail('local', next).recommendations.map(b => b.id), ['tagged']);
});

test('a standalone book shows its publishing line in volume order within the active library', t => {
  const { book, detail } = catalog(t);
  book('source', { line: 'Classics', authors: ['Lee'] });
  book('five', { line: ' CLASSICS ', number: '5', authors: ['Lee'], series: ['Trilogy'] });
  book('ten', { line: 'Classics', number: '10' });
  book('half', { line: 'Classics', number: '0.5' });
  book('appendix', { line: 'Classics' });
  book('elsewhere', { line: 'Classics', library: 'away' });
  book('another', { authors: ['Lee'] });
  assert.deepEqual(detail('local').lineBooks.map(b => [b.id, b.position]), [
    ['half', '0.5'], ['five', '5'], ['ten', '10'], ['appendix', null],
  ]);
  assert.deepEqual(detail('local').recommendations.map(b => b.id), ['another']);
  assert.equal(detail().lineBooks.length, 5);
});

test('recommendations rank authors before descending distinct tag overlap and exclude all shared series and lines', t => {
  const { book, detail } = catalog(t);
  book('source', { tags: ['Sea', 'sea', 'Ice', 'Wind'], authors: ['Jo', 'Lee'], editors: ['Ed'], series: ['A', 'B'], line: 'Classics' });
  book('coauthor', { authors: ['Lee'] });
  book('editor-only', { editors: ['Jo'] });
  book('source-editor', { authors: ['Ed'] });
  book('same-series', { authors: ['Jo'], series: ['A'] });
  book('secondary-series', { tags: ['Sea'], series: ['C', 'B'] });
  book('line-peer', { tags: ['Sea'], line: 'Classics' });
  book('full', { tags: ['ice', 'Wind', ' sea ', 'fire'] });
  book('two', { tags: ['WIND', 'Ice'] });
  book('one', { tags: ['Sea', 'SEA', 'sea'] });
  book('unrelated');
  assert.deepEqual(detail().lineBooks, []);
  assert.deepEqual(detail().recommendations.map(b => b.matchLabels), [[], ['Sea', 'Ice', 'Wind'], ['Ice', 'Wind'], ['Sea']]);
  assert.deepEqual(detail().recommendations.map(b => [b.id, b.matchReason]), [
    ['coauthor', 'Same author'], ['full', 'All 3 tags match'], ['two', '2 shared tags'], ['one', '1 shared tag'],
  ]);
});

test('recommendations cap at ten after library filtering, break ties by title and omit empty shelves', t => {
  const { book, detail } = catalog(t);
  book('source', { authors: ['Jo'] });
  book('A elsewhere', { authors: ['Jo'], library: 'away' });
  for (let i = 11; i >= 0; i--) book('Title ' + String(i).padStart(2, '0'), { authors: ['Jo'] });
  assert.deepEqual(detail('local').recommendations.map(b => b.id),
    Array.from({ length: 10 }, (_, i) => 'Title 0' + i));
  assert.deepEqual(detail('empty'), { lineBooks: [], recommendations: [] });
});
