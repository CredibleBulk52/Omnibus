'use strict';
// Books search suggestions (bookSearch.js, 2026-12-01): forgiving matching like the comics' search.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { suggestBooks } = require('./bookSearch');

test('suggestions: books, series, authors and genres, matched the forgiving way', () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, year, isbn, genres, library_id, cover_file) VALUES
      ('d1', 'Dune', 'dune', 1965, '9780441013593', '["Science Fiction"]', 'fic', 'x.jpg'),
      ('d2', 'Dune Messiah', 'dune messiah', 1969, NULL, '["Science Fiction"]', 'fic', NULL),
      ('w3', 'The Dragon Reborn', 'dragon reborn', 1991, NULL, '["Fantasy"]', 'fic', NULL),
      ('w1', 'The Eye of the World', 'eye of the world', 1990, NULL, '["Fantasy"]', 'fic', NULL),
      ('n1', 'Spider-Man and Philosophy', 'spider-man and philosophy', 2012, NULL, '["Philosophy"]', 'non', NULL);
    INSERT INTO book_people (id, name, sort_name) VALUES ('fh', 'Frank Herbert', 'Herbert, Frank'), ('rj', 'Robert Jordan', 'Jordan, Robert');
    INSERT INTO book_credits VALUES ('d1', 'fh', 'author', 0), ('d2', 'fh', 'author', 0), ('w1', 'rj', 'author', 0), ('w3', 'rj', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s-dune', 'Dune'), ('s-wot', 'The Wheel of Time');
    INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('d1', 's-dune', '1', 1), ('d2', 's-dune', '2', 2), ('w1', 's-wot', '1', 1), ('w3', 's-wot', '3', 3);
    INSERT INTO book_identifiers VALUES ('d2', 'isbn', '978-0-441-17269-7');`);
  const top = q => suggestBooks(db, q)[0];
  const kinds = q => suggestBooks(db, q).map(r => `${r.type}:${r.id}`);

  assert.deepEqual([top('dune').type, top('dune').id], ['book', 'd1'], 'an exact title first');
  assert.ok(kinds('dune').includes('series:s-dune') && kinds('dune').includes('book:d2'));
  assert.equal(top('wheeloftime').id, 's-wot', 'without spaces');
  assert.equal(top('wheel of time').id, 's-wot', 'without "The"');
  assert.equal(top('wheel of time 3').id, 'w3', 'a series and a number: that book');
  assert.equal(top('herbert').id, 'fh', 'a last name');
  assert.equal(top('Herbert, Frank').id, 'fh', 'the sort name');
  assert.ok(kinds('dune herbert').slice(0, 2).includes('book:d1'), 'title and author in one query');
  assert.equal(top('spiderman').id, 'n1', 'punctuation and spaces do not matter');
  assert.equal(top('9780441172697').id, 'd2', 'an ISBN, dashes or not');
  assert.equal(top('978-0441013593').id, 'd1');
  assert.ok(kinds('fantasy').includes('genre:Fantasy'));
  assert.equal(top('dune').url, '/books/book/d1');
  assert.equal(top('dune').thumb, '/api/bookshelf/covers/d1');
  assert.match(top('dune').sub, /Frank Herbert · Dune #1 · 1965/);
  assert.deepEqual(suggestBooks(db, 'd'), [], 'two letters at least');
  assert.deepEqual(suggestBooks(db, 'philosophy', { library: 'fic' }).filter(r => r.type === 'book'), [], 'the chosen library only');
});

test('suggestions: tags, the scheme\'s and the additional ones, once 2 books share them (2026-12-08)', () => {
  const db = new Database(':memory:'); initBooksSchema(db); require('./extraTags').ensure(db);
  db.exec(`INSERT INTO books (id, title, sort_title, tags) VALUES ('a', 'Diplomacy', 'diplomacy', '["Space Opera"]'), ('b', 'White House Years', 'white house years', '["Space Opera"]'),
      ('c', 'Years of Upheaval', 'years of upheaval', '[]');
    INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES ('a', 'Cold War', 3, 'classifier'), ('b', 'Cold War', 2, 'classifier'), ('c', 'Détente', 2, 'classifier')`);
  const tags = q => suggestBooks(db, q).filter(r => r.type === 'tag').map(r => `${r.label}|${r.sub}|${r.url}`);
  assert.deepEqual(tags('cold war'), ['Cold War|2 books · Tag|/books/tag/Cold%20War']);
  assert.deepEqual(tags('space opera'), ['Space Opera|2 books · Tag|/books/tag/Space%20Opera']);
  assert.deepEqual(tags('detente'), [], 'one book: not offered');
});
