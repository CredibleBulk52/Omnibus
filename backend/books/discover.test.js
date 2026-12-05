'use strict';
// Discover (discover.js) and the best-seller parser (bestsellers.js), 2026-12-04.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createDiscover } = require('./discover');
const { parseYear } = require('./bestsellers');
const readsOf = (sections, id) => (sections.reads.find(r => r.id === id) || { items: [] }).items;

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
  assert.deepEqual([readsOf(all.sections, 'best-fiction')[0].weeks, readsOf(all.sections, 'best-nonfiction')[0].title], [5, 'Abundance']);
  assert.equal(all.pending, 5, 'nothing looked up yet');

  const fic = D.page('f', 'ann');
  assert.deepEqual(fic.sections.prizes.map(g => g.key), ['sf_fantasy']);
  assert.equal(readsOf(fic.sections, 'best-nonfiction').length, 0);
  const non = D.page('n', 'ann');
  assert.deepEqual(non.sections.prizes.map(g => g.key), ['nonfiction']);
  assert.equal(readsOf(non.sections, 'best-fiction').length, 0);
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
  assert.deepEqual([ne.cover, ne.blurb, ne.link, ne.linkSource], ['https://x/ne.jpg', 'Murderbot is back.', 'https://hardcover.app/books/network-effect', 'hardcover']);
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
  const all = () => { const p = D.page(null, 'ann').sections; return [...p.prizes.flatMap(g => g.items), ...p.screen, ...p.reads.flatMap(r => r.items)]; };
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

test('a series name finds the series\' most read book; Open Library and Google Books fill what Hardcover lacks or when it is out', async () => {
  const s = setup();
  // A book named after its series, as Wikidata has it.
  s.adaptations.current = () => [{ title: 'A Knight of the Seven Kingdoms', kind: 'tv', year: 2026, wikis: 30, book: { title: 'Tales of Dunk and Egg' }, authors: ['George R. R. Martin'] }];
  const calls = [];
  let down = false;
  const hardcover = {
    search: async ({ title }) => {
      calls.push(`hc:${title}`);
      if (down === 'busy') return [{ error: 'Hardcover answered 429: Too Many Requests' }];
      if (down) return [{ error: 'No Hardcover token saved (Settings › Connections)' }];
      if (title === 'Network Effect') return [{ title: 'Network Effect', authors: [{ name: 'Martha Wells' }], popularity: 5, coverUrl: null, description: null, url: 'https://hardcover.app/books/ne' }];
      return [];
    },
    findGroups: async (kind, q) => { calls.push(`series:${q}`); return [{ id: '7', name: 'Tales of Dunk and Egg', author: 'George R.R. Martin', readers: 900 }, { id: '8', name: 'Tales of Dunk and Egg', author: 'Someone Else', readers: 9000 }]; },
    groupBooks: async (kind, id) => { calls.push(`books:${id}`); return [
      { title: 'The Hedge Knight', authors: [{ name: 'George R. R. Martin' }], readers: 400, coverUrl: 'https://x/hk.jpg', description: 'Dunk.', url: 'https://hardcover.app/books/hk' },
      { title: 'A Knight of the Seven Kingdoms', authors: [{ name: 'George R. R. Martin' }], readers: 3000, coverUrl: 'https://x/k7.jpg', description: 'Dunk and Egg.', url: 'https://hardcover.app/books/k7' },
      { title: 'El caballero de los Siete Reinos', authors: [{ name: 'George R. R. Martin' }], readers: 9000, coverUrl: 'https://x/es.jpg', compilation: true }] },
  };
  const openlibrary = { search: async ({ title }) => { calls.push(`ol:${title}`); return title === 'Network Effect'
    ? [{ title: 'Network Effect', authors: [{ name: 'Martha Wells' }], coverUrl: 'https://covers.openlibrary.org/b/id/1-L.jpg', url: 'https://openlibrary.org/works/OL1W', popularity: 3 }] : []; },
    details: async h => ({ ...h, description: 'Murderbot again.' }) };
  const google = { search: async ({ title }) => { calls.push(`g:${title}`); return title === 'Onyx Storm'
    ? [{ title: 'Onyx Storm', authors: [{ name: 'Rebecca Yarros' }], coverUrl: 'https://books.google.com/x.jpg', description: 'Dragons.', url: 'https://books.google.com/books?id=1' }] : []; } };
  const D = createDiscover({ ...s, hardcover, openlibrary, google, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  const items = () => { const p = D.page(null, 'ann').sections; return [...p.prizes.flatMap(g => g.items), ...p.screen, ...p.reads.flatMap(r => r.items)]; };
  await D.ask(items());
  const sec = D.page(null, 'ann').sections;
  const dunk = sec.screen[0];
  assert.equal(dunk.title, 'Tales of Dunk and Egg');
  assert.deepEqual([dunk.cover, dunk.blurb, dunk.link], ['https://x/k7.jpg', 'Dunk and Egg.', 'https://hardcover.app/books/k7'], 'the series\' most read book, not a compilation or another author\'s series');
  assert.ok(calls.includes('books:7') && !calls.includes('books:8'));
  const ne = sec.prizes.find(g => g.key === 'sf_fantasy').items[0];
  assert.deepEqual([ne.cover, ne.blurb, ne.link, ne.linkSource], ['https://covers.openlibrary.org/b/id/1-L.jpg', 'Murderbot again.', 'https://hardcover.app/books/ne', 'hardcover'],
    'Hardcover\'s record, its cover and description from Open Library');
  const onyx = readsOf(sec, 'best-fiction')[0];
  assert.deepEqual([onyx.cover, onyx.link, onyx.linkSource], ['https://books.google.com/x.jpg', 'https://books.google.com/books?id=1', 'google']);

  // Hardcover out: Hardcover asked once, the rest from Open Library and Google; found nowhere → again tomorrow.
  s.db.exec("DELETE FROM book_discover_meta WHERE key NOT LIKE '#%'"); calls.length = 0; down = true;
  await D.ask(items());
  assert.equal(calls.filter(c => c.startsWith('hc:')).length, 1);
  assert.equal(readsOf(D.page(null, 'ann').sections, 'best-fiction')[0].cover, 'https://books.google.com/x.jpg');
  assert.equal(s.db.prepare('SELECT found FROM book_discover_meta WHERE key = ?').get(D.keyOf('Abundance', ['Ezra Klein'])).found, -1);
  // Hardcover refusing (429, 2026-12-05): the pass stops; nothing from Open Library or Google, nothing recorded.
  s.db.exec("DELETE FROM book_discover_meta WHERE key NOT LIKE '#%'"); calls.length = 0; down = 'busy';
  await D.ask(items());
  assert.deepEqual(calls, ['hc:' + calls[0]?.slice(3)], 'only the one Hardcover question');
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM book_discover_meta WHERE key NOT LIKE '#%'").get().n, 0);
});

test('books not found before the series and fallback steps are asked again once', () => {
  const s = setup();
  s.db.exec('CREATE TABLE book_discover_meta (key TEXT PRIMARY KEY, data TEXT, found INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL)');
  s.db.prepare('INSERT INTO book_discover_meta VALUES (?, NULL, 0, ?), (?, ?, 1, ?)').run('a|b', Date.now(), 'c|d', '{"cover":"https://x"}', Date.now());
  createDiscover({ ...s, auto: false });
  assert.deepEqual(s.db.prepare("SELECT key FROM book_discover_meta WHERE key NOT LIKE '#%'").all().map(r => r.key), ['c|d']);
  s.db.prepare('INSERT INTO book_discover_meta VALUES (?, NULL, 0, ?)').run('e|f', Date.now());
  createDiscover({ ...s, auto: false });
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM book_discover_meta WHERE key NOT LIKE '#%'").get().n, 2, 'once only');
});

test('series names match exactly, or when one is the other\'s start (long enough)', async () => {
  const s = setup();
  s.adaptations.current = () => [{ title: 'Enola Holmes 3', kind: 'film', year: 2026, wikis: 30, book: { title: 'The Enola Holmes Mysteries' }, authors: ['Nancy Springer'] },
    { title: 'X', kind: 'film', year: 2026, wikis: 20, book: { title: 'Dune Messiah' }, authors: ['Frank Herbert'] }];
  const hardcover = { search: async ({ title }) => (title === 'The Enola Holmes Mysteries'
    ? [{ title: 'The Case of the Missing Marquess', authors: [{ name: 'Nancy Springer' }], series: [{ name: 'Enola Holmes', position: '1' }], popularity: 50, coverUrl: 'https://x/e1.jpg' }]
    : title === 'Dune Messiah' ? [{ title: 'Dune', authors: [{ name: 'Frank Herbert' }], series: [{ name: 'Dune', position: '1' }], popularity: 99, coverUrl: 'https://x/d.jpg' }] : []) };
  const D = createDiscover({ ...s, hardcover, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  await D.ask(D.page(null, 'ann').sections.screen);
  const screen = D.page(null, 'ann').sections.screen;
  assert.equal(screen.find(i => i.title === 'The Enola Holmes Mysteries').cover, 'https://x/e1.jpg');
  assert.equal(screen.find(i => i.title === 'Dune Messiah').cover, null, 'Dune Messiah is not the series Dune');
});

test('a surname one letter off matches when the title is the same; unfinished works are not on screen', async () => {
  const { nearName } = require('./discover');
  assert.deepEqual([nearName('flanigan', 'flanagan'), nearName('flanigan', 'flanagann'), nearName('roper', 'ropers'), nearName('king', 'kong'), nearName('flanigan', 'finnegan')], [true, false, true, false, false], 'one letter, not two');
  const s = setup();
  s.adaptations.current = () => [
    { title: 'Deer', kind: 'film', year: 2026, wikis: 9, book: { title: 'Deer Season', types: ['Q7725634'] }, authors: ['Erin Flanigan'] },
    { title: 'La bola negra', kind: 'film', year: 2026, wikis: 25, book: { title: 'La bola negra', types: ['Q108419088'] }, authors: ['Federico García Lorca'] }];
  const hardcover = { search: async ({ title }) => (title === 'Deer Season'
    ? [{ title: 'Deer Season', authors: [{ name: 'Erin Flanagan' }], popularity: 40, coverUrl: 'https://x/deer.jpg' }, { title: 'Deer Season', authors: [{ name: 'Erin Finnegan' }], popularity: 400, coverUrl: 'https://x/other.jpg' }] : []) };
  const D = createDiscover({ ...s, hardcover, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  assert.deepEqual(D.page(null, 'ann').sections.screen.map(i => i.title), ['Deer Season']);
  await D.ask(D.page(null, 'ann').sections.screen);
  assert.equal(D.page(null, 'ann').sections.screen[0].cover, 'https://x/deer.jpg');
});

test('See all: a shelf in full with its filters and counts; Shuffle: a seeded draw, the same for the same seed', () => {
  const s = setup();
  const D = createDiscover({ ...s, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  const sf = D.shelf(null, 'ann', 'prize-sf_fantasy');
  assert.equal(sf.label, 'Science fiction & fantasy prize winners');
  assert.deepEqual(sf.items.map(i => i.title), ['Network Effect']);
  assert.deepEqual(sf.facets.awards.map(a => [a.label, a.n]), [['Hugo', 1], ['Nebula', 1]]);
  const short = D.shelf(null, 'ann', 'prize-sf_fantasy', { result: 'shortlisted' });
  assert.deepEqual([short.items.map(i => i.title), short.items[0].awards[0].result], [['Light from Uncommon Stars'], 'shortlisted']);
  assert.deepEqual(D.shelf(null, 'ann', 'prize-sf_fantasy', { result: 'all', award: 'nebula' }).items.map(i => [i.title, i.year]), [['Network Effect', 2020]]);
  assert.equal(D.shelf(null, 'ann', 'prize-sf_fantasy', { decade: '1960' }).total, 0, 'Dune is owned');
  const screen = D.shelf(null, 'ann', 'screen', { kind: 'tv' });
  assert.deepEqual([screen.items.map(i => i.title), screen.facets.kinds.map(k => k.value).sort()], [['Shōgun'], ['tv']]);
  assert.equal(D.shelf(null, 'ann', 'best-fiction', { year: '2024' }).total, 0);
  assert.equal(D.shelf(null, 'ann', 'nope'), null);
  assert.equal(D.page(null, 'ann').sections.prizes[0].id, 'prize-nonfiction');
  // A bigger shelf to shuffle.
  s.bestsellers.current = () => Array.from({ length: 50 }, (_, i) => ({ kind: 'fiction', title: `Book ${i}`, authors: [`Writer Number${i}`], firstWeek: `2025-01-${String(1 + (i % 28)).padStart(2, '0')}`, weeks: 1, year: 2025 }));
  const a = D.shelf(null, 'ann', 'best-fiction', { order: 'shuffle', seed: '7', limit: '24' }), b = D.shelf(null, 'ann', 'best-fiction', { order: 'shuffle', seed: '7', limit: '24' });
  const c = D.shelf(null, 'ann', 'best-fiction', { order: 'shuffle', seed: '8', limit: '24' });
  assert.deepEqual(a.items.map(i => i.title), b.items.map(i => i.title));
  assert.notDeepEqual(a.items.map(i => i.title), c.items.map(i => i.title));
  assert.equal(new Set(a.items.map(i => i.title)).size, 24);
  const next = D.shelf(null, 'ann', 'best-fiction', { order: 'shuffle', seed: '7', limit: '24', offset: '24' });
  assert.equal(next.items.filter(i => a.items.some(x => x.title === i.title)).length, 0, 'Load more continues the same draw');
});

test('widely read: number ones merged across years with a decade filter, Hardcover Most Read with its own data, Gutenberg Classics with the free copy', () => {
  const s = setup();
  s.bestsellers.current = () => [
    { kind: 'fiction', title: 'The Help', authors: ['Kathryn Stockett'], firstWeek: '2010-01-24', weeks: 13, year: 2010 },
    { kind: 'fiction', title: 'The Help', authors: ['Kathryn Stockett'], firstWeek: '2011-03-06', weeks: 4, year: 2011 },
    { kind: 'fiction', title: 'Hawaii', authors: ['James A. Michener'], firstWeek: '1960-01-03', weeks: 20, year: 1960 }];
  const mostRead = { current: () => [
    { id: '1', title: 'Dune', authors: ['Frank Herbert'], readers: 90000, genres: ['Science fiction'], moods: ['adventurous'] },
    { id: '2', title: 'Sapiens', authors: ['Yuval Noah Harari'], readers: 50000, cover: 'https://img/s.jpg', description: '<p>Humankind.</p>', url: 'https://hardcover.app/books/sapiens', genres: ['Nonfiction', 'History'], moods: ['informative'] },
    { id: '3', title: 'The Hobbit', authors: ['J. R. R. Tolkien'], readers: 80000, cover: 'https://img/h.jpg', url: 'https://hardcover.app/books/hobbit', genres: ['Fantasy', 'Fiction'], moods: ['adventurous', 'cozy'] }] };
  const gutenberg = { current: () => [{ id: 'Q1', title: 'Moby-Dick', authors: ['Herman Melville'], pg: '2701', wikis: 90 }, { id: 'Q2', title: 'Faust', authors: ['Johann Wolfgang von Goethe'], pg: null, search: true, wikis: 80 }] };
  const D = createDiscover({ ...s, mostRead, gutenberg, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  const p = D.page(null, 'ann');
  assert.deepEqual(p.sections.reads.map(r => r.label), ['NYT number ones · Fiction', 'Hardcover Most Read', 'Gutenberg Classics'], 'an empty shelf is left out');
  const help = readsOf(p.sections, 'best-fiction')[0];
  assert.deepEqual([help.title, help.weeks, help.firstWeek, help.years], ['The Help', 17, '2010-01-24', [2010, 2011]]);
  assert.deepEqual(readsOf(p.sections, 'hc-most-read').map(i => i.title), ['Sapiens', 'The Hobbit'], 'Dune is owned');
  const sap = readsOf(p.sections, 'hc-most-read')[0];
  assert.deepEqual([sap.cover, sap.blurb, sap.link, sap.readers, sap.moods], ['https://img/s.jpg', 'Humankind.', 'https://hardcover.app/books/sapiens', 50000, ['informative']]);
  const moby = readsOf(p.sections, 'gutenberg')[0];
  assert.deepEqual(moby.free, { url: 'https://www.gutenberg.org/ebooks/2701', search: false });
  assert.deepEqual(D.shelf(null, 'ann', 'best-fiction', { decade: '1960' }).items.map(i => i.title), ['Hawaii']);
  assert.deepEqual(D.shelf(null, 'ann', 'best-fiction').facets.decades.map(d => d.value), [2010, 1960]);
  assert.deepEqual(readsOf(D.page('n', 'ann').sections, 'hc-most-read').map(i => i.title), ['Sapiens'], 'the Non-fiction library: Hardcover\'s non-fiction');
  assert.ok(!D.waiting().some(i => i.title === 'Sapiens'), 'Hardcover Most Read is not looked up');
});

test('lookups keep Hardcover\'s genres, moods and tags; search finds by mood, genre, title or author, and suggests moods and genres', async () => {
  const s = setup();
  const hardcover = { search: async ({ title }) => (title === 'Network Effect'
    ? [{ title: 'Network Effect', authors: [{ name: 'Martha Wells' }], popularity: 500, coverUrl: 'https://x/ne.jpg', subjects: ['Science fiction'],
      raw: { search: { genres: ['Science fiction', 'Space Opera'], moods: ['funny', 'adventurous'], tags: ['Murderbot', 'to-read'] } } }]
    : title === 'Shōgun' ? [{ title: 'Shōgun', authors: [{ name: 'James Clavell' }], popularity: 90, coverUrl: 'https://x/sh.jpg', raw: { search: { genres: ['Historical Fiction'], moods: ['adventurous', 'tense'] } } }] : []) };
  const D = createDiscover({ ...s, hardcover, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  await D.ask(D.waiting());
  const ne = D.page(null, 'ann').sections.prizes.find(g => g.key === 'sf_fantasy').items[0];
  assert.deepEqual([ne.genres, ne.moods], [['Science fiction', 'Space Opera'], ['funny', 'adventurous']]);
  const adv = D.search(null, 'ann', 'adventurous');
  assert.deepEqual(adv.items.map(i => [i.title, i.matched]), [['Network Effect', ['Mood: adventurous']], ['Shōgun', ['Mood: adventurous']]]);
  assert.deepEqual(D.search(null, 'ann', 'space opera').items.map(i => i.title), ['Network Effect']);
  assert.deepEqual(D.search(null, 'ann', 'clavell').items.map(i => i.title), ['Shōgun']);
  assert.deepEqual(D.search(null, 'ann', 'funny tense').items, [], 'every word must match');
  assert.deepEqual(D.search(null, 'ann', 'mood:tense').items.map(i => [i.title, i.matched]), [['Shōgun', ['Mood: tense']]], 'a mood chip: that mood only');
  assert.deepEqual(D.search(null, 'ann', 'genre: Space Opera').items.map(i => i.title), ['Network Effect']);
  const empty = D.search(null, 'ann', '');
  assert.deepEqual([empty.total, empty.suggestions.moods[0]], [0, { value: 'adventurous', n: 2 }]);
});

test('a book found before genres were kept is looked up again once; nothing new keeps its cover', async () => {
  const s = setup();
  const D0 = createDiscover({ ...s, auto: false });
  const key = D0.keyOf('Network Effect', ['Martha Wells']);
  s.db.prepare('INSERT OR REPLACE INTO book_discover_meta VALUES (?, ?, 1, ?)').run(key, JSON.stringify({ cover: 'https://x/old.jpg', url: 'https://hardcover.app/books/ne' }), Date.now());
  const hardcover = { search: async () => [] };
  const D = createDiscover({ ...s, hardcover, auto: false, now: () => new Date('2026-12-04T00:00:00Z') });
  assert.ok(D.waiting().some(i => i.key === key), 'asked again for its genres');
  await D.ask(D.waiting());
  assert.equal(D.page(null, 'ann').sections.prizes.find(g => g.key === 'sf_fantasy').items[0].cover, 'https://x/old.jpg');
  assert.ok(!D.waiting().some(i => i.key === key), 'once');
});

test('a series entry: marked from Wikidata\'s kinds or the lookup; following it picks the clear record and wants its books out already', async () => {
  const s = setup();
  s.adaptations.current = () => [{ title: 'A Knight of the Seven Kingdoms', kind: 'tv', year: 2026, wikis: 30, book: { title: 'Tales of Dunk and Egg', types: ['Q1667921'] }, authors: ['George R. R. Martin'] }];
  const D = createDiscover({ ...s, auto: false, now: () => new Date('2026-12-05T00:00:00Z') });
  assert.deepEqual(D.page(null, 'ann').sections.screen[0].series, { name: 'Tales of Dunk and Egg' });

  const { followSeries } = require('./discover');
  const calls = [];
  const members = [{ work: 'w1', title: 'The Hedge Knight' }, { work: 'w2', title: 'The Sworn Sword', owned: 1 }, { work: 'w3', title: 'The Mystery Knight', status: 'wanted' },
    { work: 'w4', title: 'Next One', upcoming: true }, { work: 'w5', title: 'A Knight of the Seven Kingdoms', extra: 'compilation' }, { work: 'w6', title: 'Fourth' }];
  const monitor = {
    followOf: () => null,
    searchGroups: async () => [{ id: 7, name: 'Tales of Dunk and Egg', author: 'George R.R. Martin', books: 6, readers: 900 }, { id: 8, name: 'Tales of Dunk and Egg', author: 'Someone Else', books: 2, readers: 5 }],
    followHit: (kind, id) => { calls.push(['follow', kind, id]); return { id: 'f1', name: 'Tales of Dunk and Egg' }; },
    refresh: async id => { calls.push(['refresh', id]); },
    membersOf: () => members,
    fillOne: (id, work) => calls.push(['want', work]),
  };
  const r = await followSeries({ monitor, name: 'Tales of Dunk and Egg', author: 'George R. R. Martin' });
  assert.deepEqual(r, { status: 'followed', name: 'Tales of Dunk and Egg', follow: 'f1', wanted: 2 });
  assert.deepEqual(calls, [['follow', 'series', '7'], ['refresh', 'f1'], ['want', 'w1'], ['want', 'w6']]);

  monitor.searchGroups = async () => [{ id: 1, name: 'Enola Holmes', author: 'Nancy Springer', books: 8, readers: 100 }, { id: 2, name: 'Enola Holmes Mysteries', author: 'Nancy Springer', books: 6, readers: 90 }];
  const c = await followSeries({ monitor, name: 'The Enola Holmes Mysteries', author: 'Nancy Springer' });
  assert.deepEqual([c.status, c.choices.map(x => x.external)], ['choose', ['1', '2']]);
  monitor.followOf = () => ({ name: 'Harry Potter' });
  assert.deepEqual(await followSeries({ monitor, name: 'Harry Potter', author: 'J. K. Rowling' }), { status: 'following', name: 'Harry Potter' });
});
