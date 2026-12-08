'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('./genres');
const { shelve, sameShelves } = require('./shelving');

const pr = shelf => ({ subject: 'Philosophy and Religion', shelf });
test('shelving by code from labels (tagging v2 step 2): every shelf named under a subject the book has, up to 3; History by period or Surveys; regions; fiction by genre', () => {
  G.setTaxonomy(null);
  // Christian Ethics on Ethics and Christianity alike; a shelf of a subject the book lacks counts for nothing.
  assert.deepEqual(shelve({ kind: 'nonfiction', genres: ['Philosophy and Religion'], tags: ['Ethics', 'Christianity', 'International Relations'] }).shelves, [pr('Ethics'), pr('Christianity')]);
  // At most three, in the labels' order.
  assert.deepEqual(shelve({ kind: 'nonfiction', genres: '["Philosophy and Religion"]', tags: '["Comparative Religion","Islam","Christianity","Judaism"]' }).shelves,
    [pr('Comparative Religion'), pr('Islam'), pr('Christianity')]);
  // A subject with shelves but none named: its General shelf; a subject without shelves: one shelf.
  assert.deepEqual(shelve({ kind: 'nonfiction', genres: ['Politics and Social Sciences', 'Memoir'], tags: [] }).shelves,
    [{ subject: 'Politics and Social Sciences', shelf: null }, { subject: 'Memoir', shelf: null }]);
  // History: one or two periods are their shelves; three or more, or Surveys, are Surveys.
  const h = tags => shelve({ kind: 'nonfiction', genres: ['History'], tags });
  assert.deepEqual(h(['20th century', 'Middle East & North Africa']).shelves, [{ subject: 'History', shelf: '20th century' }]);
  assert.deepEqual(h(['19th century', '20th century']).shelves.map(s => s.shelf), ['19th century', '20th century']);
  assert.deepEqual(h(['Early modern', '19th century', '20th century']).shelves.map(s => s.shelf), ['Surveys']);
  assert.deepEqual(h(['Surveys', 'Medieval']).shelves.map(s => s.shelf), ['Surveys']);
  assert.deepEqual(h(['Early modern', '19th century', '20th century']).periods, ['Early modern', '19th century', '20th century']);
  // Regions: a region named, and a country's region; none for fiction.
  assert.deepEqual(h(['20th century', 'Iraq']).regions, ['Middle East & North Africa']);
  assert.deepEqual(shelve({ kind: 'fiction', genres: ['Historical Fiction', 'Romance', 'Politics and Social Sciences'], tags: ['Early modern', 'Europe', 'Love Story'] }),
    { subjects: ['Historical Fiction', 'Romance'], shelves: [{ subject: 'Historical Fiction', shelf: null }, { subject: 'Romance', shelf: null }], periods: ['Early modern'], regions: [], over: [] });
  // No kind, no shelves; names are matched without case.
  assert.deepEqual(shelve({ kind: null, genres: ['History'], tags: [] }).shelves, []);
  assert.deepEqual(shelve({ kind: 'nonfiction', genres: ['history'], tags: ['ancient'] }).shelves, [{ subject: 'History', shelf: 'Ancient' }]);
  assert.ok(sameShelves([pr('Islam'), pr('Christianity')], [pr('Christianity'), pr('Islam')]));
  assert.ok(!sameShelves([pr('Islam')], [pr('Islam'), pr('Christianity')]));
});

test('a book changed by hand stands on every shelf its labels name (2026-12-08, user: no limit by hand); others stop at three and say which were left', () => {
  const book = { kind: 'nonfiction', genres: ['Philosophy and Religion'], tags: ['Comparative Religion', 'Judaism', 'Christianity', 'Islam'] };
  const capped = shelve(book), hand = shelve({ ...book, locked: '["tags"]' });
  assert.deepEqual([capped.shelves.map(x => x.shelf), capped.over.map(x => x.shelf)], [['Comparative Religion', 'Judaism', 'Christianity'], ['Islam']]);
  assert.deepEqual([hand.shelves.map(x => x.shelf), hand.over], [['Comparative Religion', 'Judaism', 'Christianity', 'Islam'], []]);
  assert.equal(shelve({ kind: 'fiction', genres: ['Fantasy', 'Romance', 'Horror', 'Thriller'], tags: [], locked: ['genres'] }).shelves.length, 4);
});
