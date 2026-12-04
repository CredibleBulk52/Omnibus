'use strict';
// Discover's sources (2026-12-04): NYT number ones back to 1950 (both of Wikipedia's layouts), Hardcover Most Read,
// Gutenberg Classics from Wikidata.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseYear, createBestsellers } = require('./bestsellers');
const { createHardcoverPopular } = require('./hardcoverPopular');
const { fromBindings, bookUrl } = require('./gutenberg');

const OLD = `==Fiction==
{| class="wikitable sortable"
|-
!Date
!Book
!Author
|-
| January 6 || rowspan=2|''[[The Talisman (King and Straub novel)|The Talisman]]'' || rowspan=2|[[Stephen King]] and [[Peter Straub]]
|-
| January 13
|-
| January 20 || ''[[Iacocca]]'' || Lee Iacocca with [[William Novak]]
|-
||''[[Origin (Brown novel)|Origin]]''
|}
==Nonfiction==
===Hardcover nonfiction===
{| class="wikitable"
|-
| January 6 || ''Hardcover Only'' || A. Writer
|}
===Combined print and e-book nonfiction===
{| class="wikitable"
|-
| January 6 || ''Combined Book'' || B. Writer
|-
| January 13
|}`;

test('the older layout: inline cells and rowspans; a year\'s combined list over its hardcover one', () => {
  const rows = parseYear(OLD, 1985);
  const t = rows.find(r => r.title === 'The Talisman');
  assert.deepEqual([t.weeks, t.firstWeek, t.authors], [2, '1985-01-06', ['Stephen King', 'Peter Straub']]);
  assert.deepEqual(rows.find(r => r.title === 'Iacocca').authors, ['Lee Iacocca']);
  assert.deepEqual(rows.filter(r => r.kind === 'nonfiction').map(r => [r.title, r.weeks]), [['Combined Book', 2]]);
});

test('a book whose first weeks left out the author takes it from a later row', () => {
  const text = `==Fiction==
{| class="wikitable"
!scope=col|Issue date
!scope=col|Title
|-
!scope="row"|{{dts|February 9}}
|rowspan="1"|''[[Onyx Storm]]''
|align="center"|<ref>x</ref>
|-
!scope="row"|{{dts|March 23}}
|''[[Onyx Storm]]''
|[[Rebecca Yarros]]
|[[Red Tower Books]]
|}`;
  const [o] = parseYear(text, 2025);
  assert.deepEqual([o.weeks, o.firstWeek, o.authors, o.publisher], [2, '2025-02-09', ['Rebecca Yarros'], 'Red Tower Books']);
});

test('a refresh reads this year and last again, a missing past year once, and keeps the rest', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const starter = path.join(dir, 'starter.json');
  const row = (year, title) => ({ kind: 'fiction', title, authors: ['A Writer'], firstWeek: `${year}-01-05`, weeks: 1, year });
  const years = [];
  for (let y = 1950; y <= 2026; y++) if (y !== 1990) years.push(y);
  fs.writeFileSync(starter, JSON.stringify({ fetchedAt: '2026-12-01T00:00:00Z', years, rows: years.map(y => row(y, `Old ${y}`)) }));
  const asked = [];
  const page = y => `==Fiction==\n{| class="wikitable"\n|-\n| January 5 || ''New ${y}'' || A Writer\n|-\n| January 12 || ''Second ${y}'' || A Writer\n|-\n| January 19 || ''Third ${y}'' || A Writer\n|-\n| January 26 || ''Fourth ${y}'' || A Writer\n|-\n| February 2 || ''Fifth ${y}'' || A Writer\n|-\n| February 9 || ''Sixth ${y}'' || A Writer\n|}`;
  const fetchImpl = async url => { const y = Number(/books of (\d{4})/.exec(decodeURIComponent(url))[1]); asked.push(y); return { ok: true, status: 200, text: async () => page(y) }; };
  const B = createBestsellers({ dataDir: dir, starterFile: starter, fetchImpl, now: () => new Date('2026-12-05'), sleep: async () => {} });
  const s = await B.refresh();
  assert.equal(s.lastError, null);
  assert.deepEqual(asked, [2026, 2025, 1990]);
  const titles = B.current().map(r => r.title);
  assert.ok(titles.includes('New 2026') && titles.includes('New 1990') && titles.includes('Old 1975'));
  assert.ok(!titles.includes('Old 2026') && !titles.includes('Old 2025'), 'this year and last replaced');
  asked.length = 0;
  await createBestsellers({ dataDir: dir, starterFile: starter, fetchImpl, now: () => new Date('2026-12-05'), sleep: async () => {} }).refresh();
  assert.deepEqual(asked, [2026, 2025], 'no past year read twice');
});

test('Hardcover Most Read: 500 most read, no box sets, other-language records or authorless ones; a failure keeps the last', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let fail = false;
  const book = (i, extra = {}) => ({ sourceId: String(i), title: `Book ${i}`, authors: [{ name: 'Ann Writer', role: 'author' }], readers: 100000 - i, coverUrl: `https://img/${i}.jpg`,
    description: 'About it.', url: `https://hardcover.app/books/b${i}`, subjects: ['Fantasy', 'Fiction'], moods: ['adventurous'], firstPublished: 2001, ...extra });
  const hardcover = { mostRead: async ({ limit, offset }) => {
    if (fail) throw new Error('Hardcover answered 503');
    return offset >= 200 ? [] : Array.from({ length: limit }, (_, i) => book(offset + i, offset + i === 1 ? { compilation: true } : offset + i === 2 ? { title: 'Der Herr der Ringe und die Gefährten' } : offset + i === 3 ? { authors: [] } : {}));
  } };
  const P = createHardcoverPopular({ dataDir: dir, hardcover, now: () => new Date('2026-12-05') });
  assert.deepEqual(P.current(), []);
  let s = await P.refresh();
  assert.equal(s.lastError, null);
  assert.equal(P.current().length, 197);
  assert.deepEqual(P.current()[0], { id: '0', title: 'Book 0', authors: ['Ann Writer'], year: 2001, readers: 100000, cover: 'https://img/0.jpg', description: 'About it.',
    url: 'https://hardcover.app/books/b0', genres: ['Fantasy', 'Fiction'], moods: ['adventurous'], series: null });
  fail = true;
  s = await P.refresh();
  assert.match(s.lastError, /503/);
  assert.equal(createHardcoverPopular({ dataDir: dir, hardcover }).current().length, 197, 'the saved list stays');
});

test('Gutenberg Classics: an English edition\'s ebook; a work first written in another language with none → a search there', () => {
  const v = value => ({ value });
  const e = id => v(`http://www.wikidata.org/entity/${id}`);
  const rows = fromBindings([
    { work: e('Q1'), workLabel: v('Pride and Prejudice'), pg: v('1342'), authorLabel: v('Jane Austen'), links: v('100'), wlang: e('Q1860') },
    { work: e('Q2'), workLabel: v('Anna Karenina'), pg: v('1399'), authorLabel: v('Leo Tolstoy'), links: v('120'), lang: e('Q1860'), wlang: e('Q7737') },
    { work: e('Q2'), workLabel: v('Anna Karenina'), pg: v('9999'), authorLabel: v('Leo Tolstoy'), links: v('120'), lang: e('Q7737'), wlang: e('Q7737') },
    { work: e('Q3'), workLabel: v('Faust'), pg: v('2229'), authorLabel: v('Johann Wolfgang von Goethe'), links: v('90'), wlang: e('Q188') },
    { work: e('Q26193'), workLabel: v('A forgery'), pg: v('1'), authorLabel: v('Someone'), links: v('200') },
  ]);
  assert.deepEqual(rows.map(r => [r.title, r.pg, !!r.search]), [['Anna Karenina', '1399', false], ['Pride and Prejudice', '1342', false], ['Faust', null, true]]);
  assert.equal(bookUrl(rows[0]), 'https://www.gutenberg.org/ebooks/1399');
  assert.equal(bookUrl(rows[2]), 'https://www.gutenberg.org/ebooks/search/?query=Faust%20Johann%20Wolfgang%20von%20Goethe');
});
