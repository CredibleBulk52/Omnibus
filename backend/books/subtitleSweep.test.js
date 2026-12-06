'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { sweepSubtitles } = require('./subtitleSweep');
const STD = require('./standard');

test('junk subtitles: another language, the series, a number, a review; real ones stay (2026-12-06)', () => {
  const j = (s, o = {}) => STD.junkSubtitle(s, { language: 'en', ...o });
  assert.equal(j('Señores De Roma I', { title: 'The First Man in Rome' }), 'another language');
  assert.equal(j('5'), 'a number, not a subtitle');
  assert.match(j('a sweet and sweeping story of the ancient roman conflict betwee…'), /review/);
  assert.equal(j('Masters of Rome, Book 1', { series: 'Masters of Rome' }), 'the series again');
  assert.equal(j('Book One of the Wheel of Time'), 'the series again');
  assert.equal(j('An Inspector Rebus Novel'), 'only says what kind of book it is');
  // Real ones the first rules took (2026-12-06, a library's 44): catalogue subtitles in small letters, a long old one,
  // a series' namesake.
  assert.equal(j('fiscal crisis and political change in Egypt under Mubarak'), null);
  assert.equal(j('From the Autobiography of Tiberius Claudius, Emperor of the Romans, Born BC 10, Murdered and Deified Ad 54', { series: 'Claudius' }), null);
  assert.equal(j('Dragonlady of Pern', { series: 'Pern' }), null);
  assert.equal(j('An Expanse Novella', { series: 'The Expanse' }), 'the series again');
  assert.equal(j('Being the Second Part of The Lord of the Rings', { series: 'The Lord of the Rings' }), 'the series again');
  assert.match(j('An Unforgettable Middle-earth Legend of Love and War'), /review/);
  for (const ok of ['The Rise and Fall of the Roman Republic', 'A Novel of Ancient Rome', 'How the Mind Works', 'Unlocking the Power of Sleep and Dreams', 'The History of the IRA'])
    assert.equal(j(ok), null, ok);
  // Another language is judged only when the book's language is known (normalizeTitle has none).
  assert.equal(STD.junkSubtitle('Le Serpent d\'Alexandrie'), null);
  assert.equal(STD.normalizeTitle('Dune', { subtitle: '5' }).subtitle, null);
  assert.equal(STD.normalizeTitle('Why We Sleep', { subtitle: 'Unlocking the Power of Sleep and Dreams' }).subtitle, 'Unlocking the Power of Sleep and Dreams');
});

test('the library is swept once; typed subtitles stay; what goes is kept', () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, subtitle, language, locked) VALUES
    ('a', 'The First Man in Rome', 'x', 'Señores De Roma I', 'en', NULL), ('b', 'Why We Sleep', 'x', 'Unlocking the Power of Sleep and Dreams', 'en', NULL),
    ('c', 'Rubicon', 'x', '5', 'en', '["subtitle"]'), ('d', 'SPQR', 'x', 'a sweeping, brilliant history of ancient Rome that', 'en', NULL)`);
  const settings = new Map();
  const r = sweepSubtitles(db, { getSetting: k => settings.get(k), setSetting: (k, v) => settings.set(k, v) });
  assert.deepEqual(r.removed.map(x => x.id).sort(), ['a', 'd']);
  assert.deepEqual(db.prepare('SELECT id, subtitle FROM books ORDER BY id').all().map(x => x.subtitle), [null, 'Unlocking the Power of Sleep and Dreams', '5', null]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_subtitles_removed').get().n, 2);
  assert.equal(sweepSubtitles(db, { getSetting: k => settings.get(k), setSetting: (k, v) => settings.set(k, v) }).skipped, true, 'once');
});
