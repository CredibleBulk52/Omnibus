'use strict';
// The standard book record (standard.js), checked on shapes found in D:\Books on 2026-11-26.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./standard');

test('titles: subtitle out of the title, once; series and format tails dropped; capitals fixed', () => {
  const t = (title, opts) => S.normalizeTitle(title, opts);
  assert.deepEqual(t('Armed Struggle: The History of the IRA'), { title: 'Armed Struggle', subtitle: 'The History of the IRA' });
  // The VSI subtitle names the publisher's line (2026-11-26).
  assert.deepEqual(t('Public Administration: A Very Short Introduction: A Very Short Introduction'), { title: 'Public Administration', subtitle: null, line: 'Very Short Introductions' });
  assert.deepEqual(t('Kant: A Very Short Introduction (Very Short Introductions)', { series: 'Very Short Introductions' }), { title: 'Kant', subtitle: null, line: 'Very Short Introductions' });
  assert.deepEqual(t('Nationalism: a very short introduction'), { title: 'Nationalism', subtitle: null, line: 'Very Short Introductions' });
  assert.deepEqual(t('Science and Religion_A Very Short Introduction'), { title: 'Science and Religion', subtitle: null, line: 'Very Short Introductions' });
  assert.deepEqual(t('Leviathan Wakes (The Expanse Book 1)'), { title: 'Leviathan Wakes', subtitle: null });
  assert.deepEqual(t('PolUni09 - The Voyage of the Sable Keech (Spatterjay)', { series: 'Spatterjay' }), { title: 'The Voyage of the Sable Keech', subtitle: null });
  assert.deepEqual(t('OTA MEMORIAL MUSEUM OF ART'), { title: 'Ota Memorial Museum of Art', subtitle: null });
  // A short part after the colon is part of the title.
  assert.deepEqual(t('Star Wars: Thrawn'), { title: 'Star Wars: Thrawn', subtitle: null });
  // The source's own subtitle wins, and is not left at the end of the title.
  assert.deepEqual(t('Dune: House Atreides', { subtitle: 'House Atreides' }), { title: 'Dune', subtitle: 'House Atreides' });
  assert.deepEqual(t('Project Hail Mary', { subtitle: 'A Novel' }), { title: 'Project Hail Mary', subtitle: null });
});

test('junk titles are kept as they are and marked', () => {
  for (const j of ['admin', 'dokumen.pub the-globalization-of-world-politics-an-introduction-9780192898142', 'Soliman, Samer(Author)', 'Microsoft Word - draft.docx', '844941345-Sepulveda-Cesar-2009']) {
    assert.equal(S.isJunkTitle(j), true, j);
    assert.equal(S.normalizeTitle(j).title, j.trim());
  }
  assert.equal(S.isJunkTitle('Children of Memory'), false);
});

test('people: turned round, initials spaced, roles kept, duplicates gone', () => {
  assert.deepEqual(S.normalizePeople(['Soliman, Samer(Author)']), [{ name: 'Samer Soliman', role: 'author' }]);
  assert.deepEqual(S.normalizePeople(['J.R.R. Tolkien', 'TOLKIEN, J.R.R.']), [{ name: 'J. R. R. Tolkien', role: 'author' }]);
  assert.deepEqual(S.normalizePeople(['Smith, Jane (Editor)']), [{ name: 'Jane Smith', role: 'editor' }]);
  assert.deepEqual(S.normalizePeople(['Dodgson, Mark; Gann, David']).map(p => p.name), ['Mark Dodgson', 'David Gann']);
  assert.deepEqual(S.normalizePeople(['Unknown']), []);
});

test('ISBNs: converted to ISBN-13, checksums checked, found in text and file names', () => {
  assert.equal(S.isbn13('0-306-40615-2'), '9780306406157');
  assert.equal(S.isbn13('978-0-306-40615-7'), '9780306406157');
  assert.equal(S.isbn13('978-0-306-40615-8'), null);
  assert.deepEqual(S.isbnsInText('dokumen.pub the-globalization-9nbsped-9780192898142'), ['9780192898142']);
  assert.deepEqual(S.isbnsInText('Printed in 1999. ISBN 0-306-40615-2. Also 9780192898142.'), ['9780306406157', '9780192898142']);
});

test('languages, years, positions, series names, sort titles, descriptions', () => {
  assert.equal(S.language('eng'), 'en'); assert.equal(S.language('en-US'), 'en'); assert.equal(S.language('French'), 'fr'); assert.equal(S.language(''), null);
  assert.equal(S.validYear('2011-06-02'), 2011); assert.equal(S.validYear(101), null); assert.equal(S.validYear(0), null);
  assert.equal(S.position('1.0'), '1'); assert.equal(S.position('Book 3'), '3'); assert.equal(S.position('1.50'), '1.5'); assert.equal(S.position(null), null);
  assert.equal(S.seriesName('The Expanse Series'), 'The Expanse'); assert.equal(S.seriesName('Outlander (Book 12)'), 'Outlander'); assert.equal(S.seriesName('Discworld #3'), 'Discworld');
  assert.equal(S.sortTitle('The Salt Archive'), 'salt archive, the');
  const d = S.cleanDescription('<p>A ship finds a derelict.</p><p>Holden&rsquo;s crew &amp; friends.</p><h3>About the Author</h3><p>James S. A. Corey is…</p>');
  assert.equal(d, 'A ship finds a derelict.\n\nHolden’s crew & friends.');
});

test('publisher lines: known names, or many books by different first authors', () => {
  assert.equal(S.isPublisherLine('Very Short Introductions', { books: 1, firstAuthors: 1 }), true);
  assert.equal(S.isPublisherLine('Stanford Studies in Middle Eastern and Islamic Societies and Cultures', { books: 10, firstAuthors: 10 }), true);
  assert.equal(S.isPublisherLine('Some Press Monographs', { books: 6, firstAuthors: 5 }), true);
  assert.equal(S.isPublisherLine('The Expanse', { books: 9, firstAuthors: 1 }), false);
  assert.equal(S.isPublisherLine('Dragonriders of Pern', { books: 26, firstAuthors: 2 }), false);
});

test('2026-11-26 lookup fixes: subtitle repeated in the title, series tails, initials, publishers, dates, placeholders', () => {
  const S = require('./standard');
  assert.deepEqual(S.normalizeTitle('Crisis: The Anatomy of Two Major Foreign Policy Crises', { subtitle: 'The Anatomy of Two Major Foreign Policy Crises' }), { title: 'Crisis', subtitle: 'The Anatomy of Two Major Foreign Policy Crises' });
  assert.deepEqual(S.normalizeTitle('The Abrahamic Religions: A Very Short Introduction', { subtitle: 'A Very Short Introduction: A Very Short Introduction' }), { title: 'The Abrahamic Religions', subtitle: null, line: 'Very Short Introductions' });
  assert.deepEqual(S.normalizeTitle("Abaddon's Gate", { subtitle: 'Expanse, Book 3', series: 'The Expanse' }), { title: "Abaddon's Gate", subtitle: null });
  assert.deepEqual(S.normalizeTitle('Dune', { subtitle: 'Deluxe Edition', series: 'Dune' }), { title: 'Dune', subtitle: 'Deluxe Edition' });
  assert.equal(S.normalizePerson('Charles L Cohen').name, 'Charles L. Cohen'); assert.equal(S.normalizePerson('Malcolm X').name, 'Malcolm X');
  assert.equal(S.publisherName('Oxford University Press, Incorporated'), 'Oxford University Press');
  assert.equal(S.isoDate('April 18, 2005'), '2005-04-18'); assert.equal(S.isoDate('Sept 15, 2022'), '2022-09-15'); assert.equal(S.isoDate('2018'), '2018');
  assert.equal(S.isPlaceholderDescription('Publisher Description'), true); assert.equal(S.isPlaceholderDescription('A real description.'), false);
});
