'use strict';
// Discover (discover.js) and the best-seller parser (bestsellers.js), 2026-12-04.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createDiscover } = require('./discover');
const { parseYear } = require('./bestsellers');

function setup() {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO book_libraries (id, name, folder, kind) VALUES ('f', 'Fiction', 'Fiction', 'fiction'), ('n', 'Non-fiction', 'Nonfiction', 'nonfiction');
    INSERT INTO books (id, title, sort_title, library_id) VALUES ('d', 'Dune', 'dune', 'f');
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d', 'fh', 'author', 0);`);
  const rows = [
    { award: 'hugo', short: 'Hugo', name: 'Hugo Award', group: 'sf_fantasy', year: 1966, result: 'won', title: 'Dune', authors: ['Frank Herbert'] },
    { award: 'hugo', short: 'Hugo', name: 'Hugo Award', group: 'sf_fantasy', year: 2021, result: 'won', title: 'Network Effect', authors: ['Martha Wells'] },
    { award: 'nebula', short: 'Nebula', name: 'Nebula Award', group: 'sf_fantasy', year: 2020, result: 'won', title: 'Network Effect', authors: ['Martha Wells'] },
    { award: 'hugo', short: 'Hugo', name: 'Hugo Award', group: 'sf_fantasy', year: 2022, result: 'shortlisted', title: 'Light from Uncommon Stars', authors: ['Ryka Aoki'] },
    { award: 'hugo_series', short: 'Hugo', name: 'Hugo Series', group: 'sf_fantasy', names: 'series', year: 2021, result: 'won', title: 'The Murderbot Diaries', authors: ['Martha Wells'] },
    { award: 'pulitzer_gnf', short: 'Pulitzer', name: 'Pulitzer', group: 'nonfiction', year: 2023, result: 'won', title: 'His Name Is George Floyd: One Man\'s Life', authors: ['Robert Samuels'] },
  ];
  const topShelf = { awardRows: () => rows, page: () => ({ groups: [{ key: 'nonfiction', entries: [1, 2] }, { key: 'sf_fantasy', entries: [1] }] }) };
  const adaptations = { current: () => [
    { title: 'Dune: Part Two', kind: 'film', year: 2024, wikis: 60, book: { title: 'Dune' }, authors: ['Frank Herbert'] },
    { title: 'Shōgun', kind: 'tv', year: 2024, wikis: 40, book: { title: 'Shōgun' }, authors: ['James Clavell'] },
    { title: 'Shogun', kind: 'miniseries', year: 1980, wikis: 30, book: { title: 'Shōgun' }, authors: ['James Clavell'] },
  ] };
  const bestsellers = { current: () => [
    { kind: 'fiction', title: 'Onyx Storm', authors: ['Rebecca Yarros'], firstWeek: '2025-02-09', weeks: 5, year: 2025 },
    { kind: 'nonfiction', title: 'Abundance', authors: ['Ezra Klein', 'Derek Thompson'], firstWeek: '2025-04-06', weeks: 2, year: 2025 },
  ] };
  return { db, topShelf, adaptations, bestsellers };
}

test('Discover lists winners, screen books and best sellers that are not in the library, by library kind', () => {
  const s = setup();
  const D = createDiscover({ ...s, now: () => new Date('2026-12-04T00:00:00Z') });
  const all = D.page(null, 'ann');
  assert.deepEqual(all.sections.prizes.map(g => g.key), ['nonfiction', 'sf_fantasy'], 'the groups the library holds most winners of come first');
  const sf = all.sections.prizes.find(g => g.key === 'sf_fantasy').items;
  assert.deepEqual(sf.map(i => i.title), ['Network Effect'], 'owned, shortlisted and series awards are left out');
  assert.deepEqual(sf[0].awards.map(a => a.short).sort(), ['Hugo', 'Nebula'], 'a book\'s awards together');
  assert.deepEqual(all.sections.screen.map(i => i.title), ['Shōgun'], 'Dune is owned; the 1980 series is too old on its own');
  assert.deepEqual(all.sections.screen[0].adaptations.map(a => a.year), [2024], 'recent adaptations only');
  assert.deepEqual([all.sections.bestsellers.fiction[0].weeks, all.sections.bestsellers.nonfiction[0].title], [5, 'Abundance']);
  assert.equal(all.pending, 5, 'nothing looked up yet');

  const fic = D.page('f', 'ann');
  assert.deepEqual(fic.sections.prizes.map(g => g.key), ['sf_fantasy']);
  assert.equal(fic.sections.bestsellers.nonfiction.length, 0);
  const non = D.page('n', 'ann');
  assert.deepEqual(non.sections.prizes.map(g => g.key), ['nonfiction']);
  assert.equal(non.sections.bestsellers.fiction.length, 0);
});

test('covers and blurbs come from Hardcover once and are kept; a Hardcover error keeps nothing', async () => {
  const s = setup();
  const asked = [];
  let fail = true;
  const hardcover = { search: async ({ title }) => {
    asked.push(title);
    if (fail) return [{ error: 'No Hardcover token' }];
    if (title === 'Network Effect') return [
      { title: 'Network Effect', authors: [{ name: 'Someone Else' }], popularity: 900, coverUrl: 'https://x/wrong.jpg' },
      { title: 'Network Effect (The Murderbot Diaries, #5)', authors: [{ name: 'Martha Wells' }], popularity: 10, coverUrl: 'https://x/old.jpg', url: 'https://hardcover.app/books/a' },
      { title: 'Network Effect', authors: [{ name: 'Martha Wells' }], popularity: 500, coverUrl: 'https://x/ne.jpg', description: '<p>Murderbot is back.</p>', url: 'https://hardcover.app/books/network-effect' },
    ];
    return [];
  } };
  const D = createDiscover({ ...s, hardcover, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  const items = D.page(null, 'ann');
  await D.ask(items.sections.prizes.flatMap(g => g.items));
  assert.equal(asked.length, 1, 'stops at the first error');
  assert.equal(D.page(null, 'ann').pending, 5, 'and keeps nothing');
  fail = false;
  await D.ask(items.sections.prizes.flatMap(g => g.items));
  const ne = D.page(null, 'ann').sections.prizes.find(g => g.key === 'sf_fantasy').items[0];
  assert.deepEqual([ne.cover, ne.blurb, ne.hardcover], ['https://x/ne.jpg', 'Murderbot is back.', 'https://hardcover.app/books/network-effect']);
  const g = D.page(null, 'ann').sections.prizes.find(x => x.key === 'nonfiction').items[0];
  assert.equal(g.cover, null, 'not found: no cover');
  assert.equal(D.page(null, 'ann').pending, 3, 'both remembered, found or not');
});

test('a year of number ones: weeks counted, a returning book merged, authors split', () => {
  const text = `== Fiction ==
{| class="wikitable"
! Date !! Book !! Author !! Publisher
|-
! {{dts|January 5}}
| ''[[Onyx Storm]]''
| [[Rebecca Yarros]]
| Entangled
|-
! {{dts|January 12}}
|-
! {{dts|January 19}}
| ''The Women''
| Kristin Hannah
| St. Martin's
|-
! {{dts|January 26}}
| ''[[Onyx Storm]]''
| Rebecca Yarros
| Entangled
|}
== Nonfiction ==
{| class="wikitable"
|-
! {{dts|January 5}}
| ''Abundance''
| Ezra Klein and Derek Thompson
| Avid Reader
|}`;
  const rows = parseYear(text, 2025);
  const onyx = rows.find(r => r.title === 'Onyx Storm');
  assert.deepEqual([onyx.weeks, onyx.firstWeek, onyx.authors], [3, '2025-01-05', ['Rebecca Yarros']]);
  assert.deepEqual(rows.find(r => r.kind === 'nonfiction').authors, ['Ezra Klein', 'Derek Thompson']);
});

test('one book\'s failed search skips that book (asked again tomorrow) and the rest go on; three in a row stop', async () => {
  const s = setup();
  const asked = [];
  let failing = new Set(['Network Effect']);
  const hardcover = { search: async ({ title }) => { asked.push(title); return failing.has(title) || failing.has('*') ? [{ error: 'Search failed. Please try again.' }] : []; } };
  const D = createDiscover({ ...s, hardcover, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  const all = () => { const p = D.page(null, 'ann').sections; return [...p.prizes.flatMap(g => g.items), ...p.screen, ...p.bestsellers.fiction, ...p.bestsellers.nonfiction]; };
  await D.ask(all());
  assert.equal(asked.length, 5, 'the failed book did not stop the others');
  assert.equal(D.page(null, 'ann').pending, 0, 'all five remembered, the failed one for a day');
  const row = s.db.prepare('SELECT found FROM book_discover_meta WHERE key = ?').get(D.keyOf('Network Effect', ['Martha Wells']));
  assert.equal(row.found, -1);
  s.db.exec('DELETE FROM book_discover_meta'); asked.length = 0; failing = new Set(['*']);
  await D.ask(all());
  assert.equal(asked.length, 3, 'three failures in a row end the pass');
});

test('the lookup lane does not keep a Hardcover search that failed, and asks again over one it kept before', async () => {
  const { createLookupLane } = require('./sources/lane');
  const { createHardcover } = require('./sources/hardcover');
  const db = new Database(':memory:'); initBooksSchema(db);
  let calls = 0, fail = true;
  const fetchImpl = async () => { calls++; return { status: 200, headers: { get: () => null },
    text: async () => JSON.stringify(fail ? { data: { search: { error: 'Search failed. Please try again.' } } } : { data: { search: { results: { hits: [{ document: { id: 1, title: 'Network Effect', author_names: ['Martha Wells'] } }] } } } }) }; };
  const lane = createLookupLane({ db, fetchImpl, sleep: async () => {}, now: () => 0 });
  const H = createHardcover({ lane, token: () => 'x' });
  assert.match((await H.search({ title: 'Network Effect', author: 'Martha Wells' }))[0].error, /Search failed/);
  fail = false;
  assert.equal((await H.search({ title: 'Network Effect', author: 'Martha Wells' }))[0].title, 'Network Effect');
  assert.equal(calls, 2, 'asked again, not answered from the cache');
  await H.search({ title: 'Network Effect', author: 'Martha Wells' });
  assert.equal(calls, 2, 'a good answer is kept');
  // An old failed answer already in the cache (from before this fix) is asked again.
  db.prepare("UPDATE book_lookup_cache SET body = ? WHERE source = 'hardcover'").run(JSON.stringify({ data: { search: { error: 'Search failed. Please try again.' } } }));
  assert.equal((await H.search({ title: 'Network Effect', author: 'Martha Wells' }))[0].title, 'Network Effect');
  assert.equal(calls, 3);
});

test('Wikidata\'s note after a title is dropped; a real parenthesis stays', () => {
  const { plainTitle } = require('./discover');
  assert.equal(plainTitle('La bola negra (play)'), 'La bola negra');
  assert.equal(plainTitle('Dune (1965 novel)'), 'Dune');
  assert.equal(plainTitle('Shōgun'), 'Shōgun');
  assert.equal(plainTitle('Ender\'s Game (Ender Quintet)'), 'Ender\'s Game (Ender Quintet)');
});
