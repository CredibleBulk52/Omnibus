'use strict';
// Rule shelves and the bookstore order (shelfRules.js, 2026-12-01).
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./shelfRules');

const book = (o = {}) => ({ id: 'x', title: 'X', authors: [], series: [], genres: [], tags: [], publisher: null, line: null, year: null, kind: 'fiction', status: 'unread', ...o });

test('rules: tidied, empty ones left out, and/or with one level of groups, the reader\'s own state', () => {
  const g = R.normalizeRules({ op: 'and', rules: [
    { field: 'genre', operator: 'is', value: ' Science  Fiction ' },
    { field: 'nonsense', operator: 'is', value: 'x' },
    { field: 'status', operator: 'is_not', value: 'Finished' },
    { field: 'kind', operator: 'is', value: 'poetry' },
    { op: 'or', rules: [{ field: 'tag', operator: 'is', value: 'Space Opera' }, { field: 'author', operator: 'contains', value: 'corey' },
      { op: 'and', rules: [{ field: 'title', value: 'too deep' }] }] },
  ] });
  assert.deepEqual(g, { op: 'and', rules: [
    { field: 'genre', operator: 'is', value: 'Science Fiction' },
    { field: 'status', operator: 'is_not', value: 'finished' },
    { field: 'kind', operator: 'is', value: '' },
    { op: 'or', rules: [{ field: 'tag', operator: 'is', value: 'Space Opera' }, { field: 'author', operator: 'contains', value: 'corey' }] },
  ] }, 'unknown fields and a third level go; a value not on the list is emptied');
  const expanse = book({ genres: ['Science Fiction'], authors: ['James S. A. Corey'] });
  assert.equal(R.matches(expanse, g), true);
  assert.equal(R.matches({ ...expanse, status: 'finished' }, g), false, 'finished books leave the shelf for this reader');
  assert.equal(R.matches({ ...expanse, authors: ['Ann Leckie'] }, g), false, 'neither the tag nor the author');
  assert.equal(R.matches({ ...expanse, authors: ['Ann Leckie'], tags: ['Space Opera'] }, g), true);
  assert.equal(R.hasRule(R.normalizeRules({ rules: [{ field: 'title', value: '' }] })), false, 'rules with no values say nothing');
  assert.equal(R.matches(expanse, { op: 'and', rules: [{ field: 'title', operator: 'is', value: '' }] }), false, 'and match nothing, not everything');
});

test('rules: years after, before and between; is not; title starts with', () => {
  const b = book({ title: 'The Dispossessed', year: 1974, publisher: 'Harper', series: ['Hainish Cycle'] });
  const one = r => R.matches(b, R.normalizeRules({ rules: [r] }));
  assert.equal(one({ field: 'year', operator: 'between', value: '1980', value2: '1970' }), true);
  assert.equal(one({ field: 'year', operator: 'after', value: '1974' }), false);
  assert.equal(one({ field: 'year', operator: 'before', value: '1975' }), true);
  assert.equal(one({ field: 'year', operator: 'is', value: 'in 1974' }), true);
  assert.equal(one({ field: 'series', operator: 'is_not', value: 'hainish cycle' }), false);
  assert.equal(one({ field: 'title', operator: 'starts_with', value: 'the disp' }), true);
  assert.equal(R.matches(book({ year: null }), R.normalizeRules({ rules: [{ field: 'year', operator: 'before', value: '2000' }] })), false, 'no year, no match');
});

test('the bookstore order: by surname; a series together under its lead author, in reading order; series and stand-alones alphabetised together', () => {
  const corey = { name: 'James S. A. Corey', sortName: 'Corey, James S. A.' };
  const anne = { name: 'Anne McCaffrey', sortName: 'McCaffrey, Anne' }, todd = { name: 'Todd McCaffrey', sortName: 'McCaffrey, Todd' };
  const cards = [
    { id: 'e2', title: 'Caliban\'s War', authors: [corey], series: { id: 'exp', name: 'The Expanse', position: '2' } },
    { id: 'pt', title: 'Dragonsblood', authors: [todd], series: { id: 'pern', name: 'Dragonriders of Pern', position: '18' } },
    { id: 'e1', title: 'Leviathan Wakes', authors: [corey], series: { id: 'exp', name: 'The Expanse', position: '1' } },
    { id: 'ex', title: 'The Vital Abyss', authors: [corey], series: { id: 'exp', name: 'The Expanse', position: null }, year: 2015 },
    { id: 'p1', title: 'Dragonflight', authors: [anne], series: { id: 'pern', name: 'Dragonriders of Pern', position: '1' } },
    { id: 'cr', title: 'Crystal Singer', authors: [anne] },
    { id: 'nn', title: 'Anonymous Tales', authors: [] },
    { id: 'td', title: 'A Todd Book', authors: [todd] },
    { id: 'ad', title: 'Atlas', authors: [{ name: 'Ann Dee' }] },
  ];
  const leads = new Map([['exp', corey], ['pern', anne]]);
  const out = R.orderBooks(cards, 'author', { leads });
  assert.deepEqual(out.map(b => b.id), ['e1', 'e2', 'ex', 'ad', 'cr', 'p1', 'pt', 'td', 'nn'],
    'Corey before Dee before McCaffrey; Todd\'s Pern book sits in Anne\'s Pern; the unnumbered Expanse book after the numbered; no author last');
  assert.deepEqual(out.map(b => b.letter), ['C', 'C', 'C', 'D', 'M', 'M', 'M', 'M', '#']);
  assert.deepEqual(R.orderBooks(cards, 'title').slice(0, 3).map(b => b.id), ['nn', 'ad', 'e2'], '"The"/"A" ignored');
  const added = new Map([['cr', '2026-11-30'], ['td', '2026-12-01']]);
  assert.deepEqual(R.orderBooks(cards, 'added', { added }).slice(0, 2).map(b => b.id), ['td', 'cr']);
});
