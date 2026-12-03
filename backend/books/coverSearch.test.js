'use strict';
// Covers found apart from a lookup, and a series' covers matched by publisher (2026-12-03; user: Dune's books had two
// sets of cover art).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createCoverSearch, publisherKey, safe } = require('./coverSearch');

function setup() {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, language) VALUES ('d1', 'Dune', 'dune', 'en'), ('d2', 'Dune Messiah', 'dune messiah', 'en'), ('d3', 'Children of Dune', 'children of dune', 'en');
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d1', 'fh', 'author', 0), ('d2', 'fh', 'author', 0), ('d3', 'fh', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s', 'Dune');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('d1', 's', '1', 1, 1), ('d2', 's', '2', 2, 1), ('d3', 's', '3', 3, 1);
    INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES ('d1', 'hardcover', '101', 0.95, '{}'), ('d1', 'openlibrary', 'OL1W', 0.9, '{"identifiers":{"openlibrary_work":"OL1W"}}');`);
  const ed = (id, publisher, date, format, extra = {}) => ({ url: `https://assets.hardcover.app/e/${id}.jpg`, edition: String(id), title: extra.title || null, publisher, date, format, readers: extra.readers ?? 1, language: extra.language ?? 'en' });
  const editions = {
    101: [ed(1, 'Ace Books', '1990-09-01', 'Mass Market Paperback', { readers: 500 }), ed(2, 'Hodder & Stoughton', '2015-01-01', 'Paperback', { readers: 900 }),
      ed(3, 'Ediciones Debolsillo', '2003-01-01', 'Paperback', { title: 'Dune', language: 'es' }), { ...ed(4, 'X', '2000', null), url: 'http://plain/4.jpg' }],
    202: [ed(21, 'Hodder', '2015-02-01', 'Paperback'), ed(22, 'ACE', '1987-03-01', 'Hardcover'), ed(23, 'Ace', '1991-01-01', 'Mass Market Paperback')],
    303: [ed(31, 'Gollancz', '2001-01-01', 'Paperback')],
  };
  const searched = [];
  const sources = {
    hardcover: { editionCovers: async id => editions[id] || [], search: async ({ title }) => { searched.push(title); return title === 'Dune Messiah' ? [{ title: 'Dune Messiah', sourceId: '202' }] : title === 'Children of Dune' ? [{ title: 'Children of Dune', sourceId: '303' }] : []; } },
    openlibrary: { editionCovers: async w => (w === 'OL1W' ? [{ url: 'https://covers.openlibrary.org/b/id/9-L.jpg', edition: 'OL9M', publisher: 'Berkley', date: '1977', language: 'eng' }] : []), search: async () => [] },
    google: { search: async () => [{ sourceId: 'g1', title: 'Dune', publisher: 'Penguin', editionDate: '2005-08-02', language: 'en', coverUrls: ['https://books.google.com/books/content?id=g1&fife=w800'] }, { sourceId: 'g2', title: 'Dune', coverUrls: [] }] },
  };
  return { db, searched, C: createCoverSearch({ db, sources }) };
}

test('every edition\'s cover from the three sources, most read first, other languages marked, only safe addresses; and only those may be chosen', async () => {
  const { C } = setup();
  const { covers, problems } = await C.find('d1');
  assert.deepEqual(problems, []);
  assert.deepEqual(covers.map(c => [c.source, c.publisher, c.year, !!c.other]), [['hardcover', 'Hodder & Stoughton', 2015, false], ['hardcover', 'Ace Books', 1990, false],
    ['hardcover', 'Ediciones Debolsillo', 2003, true], ['openlibrary', 'Berkley', 1977, false], ['google', 'Penguin', 2005, false]]);
  assert.equal(C.allowed('d1', 'https://assets.hardcover.app/e/1.jpg'), true);
  assert.equal(C.allowed('d1', 'http://plain/4.jpg'), false, 'not offered (not https)');
  assert.equal(C.allowed('d2', 'https://assets.hardcover.app/e/1.jpg'), false, 'offered for another book');
  assert.equal(C.allowed('d1', 'https://evil.example/x.jpg'), false, 'never offered');
  await assert.rejects(C.find('nope'), /Book not found/);
});

test('match the series: each other book\'s edition by the same publisher, the nearest in format and year', async () => {
  const { C, searched } = setup();
  const r = await C.seriesMatch('d1', { publisher: 'Ace Books', format: 'Mass Market Paperback', year: 1990 });
  assert.equal(r.series.name, 'Dune');
  assert.deepEqual(r.books.map(b => [b.title, b.position, b.cover && b.cover.edition]), [['Dune Messiah', '2', '23'], ['Children of Dune', '3', null]]);
  assert.deepEqual(searched, ['Dune Messiah', 'Children of Dune'], 'books with no Hardcover match are found by title and author');
  assert.equal(C.allowed('d2', 'https://assets.hardcover.app/e/23.jpg'), true, 'the proposed cover may be chosen for that book');
  await assert.rejects(C.seriesMatch('d1', { publisher: '' }), /names its publisher/);
});

test('publisher names compared without their trade words; addresses that may be fetched', () => {
  assert.deepEqual(['Ace Books', 'ACE', 'Ace Hardcover', 'Hodder & Stoughton Ltd', 'Hodder & Stoughton'].map(publisherKey), ['ace', 'ace', 'ace', 'hodder and stoughton', 'hodder and stoughton']);
  assert.deepEqual(['https://assets.hardcover.app/a.jpg', 'http://a.com/x.jpg', 'https://127.0.0.1/x', 'https://localhost/x', 'https://u:p@a.com/x', 'notaurl'].map(safe), [true, false, false, false, false, false]);
});
