'use strict';
// Find a book, advanced (2026-11-30): title, author, ISBN, series, publisher, years, language, hide owned/wanted.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');
const { createHardcover } = require('./sources/hardcover');
const { looksForeign } = require('./language');

const hc = (id, title, author, extra = {}) => ({ source: 'hardcover', sourceId: String(id), title, authors: [{ name: author, role: 'author' }], isbns: [], firstPublished: extra.year || null, ...extra });
const gg = (id, title, author, extra = {}) => ({ source: 'google', sourceId: id, title, authors: [{ name: author, role: 'author' }], publisher: extra.publisher || null, language: extra.language || null,
  editionDate: extra.date || null, isbn13: extra.isbn || null });

test('advanced Find a book: fields reach the sources, filters and series order apply', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const asked = [];
  const hardcover = {
    search: async ({ title, author }) => { asked.push(['hc', title, author]); return [hc(1, 'Red Dragon', 'Thomas Harris', { year: 1981 }), hc(2, 'Red Dragon Rising', 'Edwin Black', { year: 1999 })]; },
    byIsbn: async isbn => { asked.push(['hc-isbn', isbn]); return hc(1, 'Red Dragon', 'Thomas Harris', { year: 1981 }); },
    findGroups: async (kind, q) => { asked.push(['groups', kind, q]); return [{ id: '77', name: 'Hannibal Lecter' }]; },
    groupBooks: async (kind, id) => [hc(3, 'Hannibal', 'Thomas Harris', { position: '3' }), hc(1, 'Red Dragon', 'Thomas Harris', { position: '1' }), hc(4, 'The Silence of the Lambs', 'Thomas Harris', { position: '2' })]
      .map(h => ({ ...h, position: h.position })),
  };
  const google = { discover: async (q, isbn) => { asked.push(['g', q, isbn]); return [gg('g1', 'Red Dragon', 'Thomas Harris', { publisher: 'Dell', language: 'en', date: '1990' }), gg('g2', 'Dragon rouge', 'Thomas Harris', { publisher: 'Albin Michel', language: 'fr', date: '1983' })]; } };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover, google } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const find = async qs => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/book-downloads/find?details=1&${qs}`); return { status: r.status, body: await r.json() }; };

  let r = await find('title=Red%20Dragon&author=Thomas%20Harris');
  assert.equal(r.status, 200);
  assert.deepEqual(asked.slice(-2), [['hc', 'Red Dragon', 'Thomas Harris'], ['g', 'intitle:"Red Dragon" inauthor:"Thomas Harris"', undefined]]);
  assert.ok(!r.body.books.some(b => b.title === 'Red Dragon Rising'), 'author filter');
  assert.equal(r.body.books[0].title, 'Red Dragon', 'exact title first');

  r = await find('title=Red%20Dragon&language=fr');
  assert.ok(r.body.books.some(b => b.title === 'Dragon rouge'));
  assert.ok(!r.body.books.some(b => b.language === 'en'), 'a stated other language is left out; unknown stays');

  r = await find('author=Thomas%20Harris&publisher=Dell&yearTo=1995');
  assert.ok(r.body.books.every(b => !b.publisher || /dell/i.test(b.publisher)));
  assert.ok(r.body.books.every(b => !b.year || Number(String(b.year).slice(0, 4)) <= 1995));

  r = await find('isbn=978-0-547-92822-7');
  assert.equal(r.status, 200);
  assert.equal(asked.find(a => a[0] === 'hc-isbn')[1], '9780547928227');
  assert.equal((await find('isbn=12345')).status, 400);

  r = await find('series=Hannibal');
  assert.equal(r.body.series, 'Hannibal Lecter');
  assert.deepEqual(r.body.books.map(b => [b.position, b.title]), [[1, 'Red Dragon'], [2, 'The Silence of the Lambs'], [3, 'Hannibal']]);

  // Hide wanted.
  const red = r.body.books[0];
  await fetch(`http://127.0.0.1:${server.address().port}/api/book-downloads/${red.id}/want`, { method: 'POST' });
  r = await find('series=Hannibal&hideWanted=1');
  assert.ok(!r.body.books.some(b => b.id === red.id));

  assert.equal((await find('yearFrom=1990')).status, 400, 'a filter alone is not a search');
});

test('Follow search: matches ranked by name, the library and readers, with what tells them apart', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  // In the library: Red Dragon by Thomas Harris, in the Hannibal Lecter series.
  db.prepare("INSERT INTO books (id, title, sort_title, genres) VALUES ('rd', 'Red Dragon', 'red dragon', '[]')").run();
  db.prepare("INSERT INTO book_people (id, name) VALUES ('p_th', 'Thomas Harris')").run();
  db.prepare("INSERT INTO book_credits VALUES ('rd', 'p_th', 'author', 0)").run();
  db.prepare("INSERT INTO book_series (id, name) VALUES ('s_hl', 'Hannibal Lecter')").run();
  db.prepare("INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('rd', 's_hl', '1', 1)").run();
  const hardcover = { findGroups: async kind => kind === 'series' ? [
    { id: '8637', name: 'Hannibal', author: 'Ben Kane', books: 3, listed: 12, readers: 16, titles: ['Hannibal'] },
    { id: '238117', name: 'Hannibal', author: 'Thomas Harris', books: 0, listed: 0, readers: 0, titles: [] },
    { id: '5525', name: 'Hannibal Lecter', author: 'Thomas Harris', books: 4, listed: 30, readers: 900, titles: ['Red Dragon'] }]
    : [{ id: '185460', name: 'Thomas Harris', books: 1, titles: [] }, { id: '255684', name: 'Thomas Harris', personal: 'William Thomas Harris III', books: 7, titles: ['Red Dragon'] }] };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const get = async qs => (await fetch(`http://127.0.0.1:${server.address().port}/api/book-downloads/monitor/search?${qs}`)).json();
  const series = await get('kind=series&q=hannibal');
  assert.deepEqual(series.map(s => [s.id, s.owned, s.exact]), [['8637', 0, true], ['5525', 1, false]]);
  assert.deepEqual(series[1].also.map(a => a.id), ['238117'], 'the empty record of the same series is grouped under it');
  const lecter = await get('kind=series&q=hannibal%20lecter');
  assert.equal(lecter[0].id, '5525');
  const authors = await get('kind=author&q=thomas%20harris');
  assert.deepEqual(authors.map(a => [a.id, a.owned, a.also.map(x => x.id)]), [['255684', 1, ['185460']]], 'one author, the fuller record first');
});

test('a followed author: box sets, companions, other-language titles, duplicates and little-read records are extras, never wanted on their own', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const past = '2001-01-01';
  const book = (id, title, extra = {}) => ({ source: 'hardcover', sourceId: String(id), title, authors: [{ name: 'Thomas Harris', role: 'author' }], isbns: [], releaseDate: past, readers: 500, ...extra });
  const hardcover = {
    findGroups: async () => [{ id: '255684', name: 'Thomas Harris', books: 7, titles: [] }],
    groupBooks: async () => [book(1, 'Red Dragon', { readers: 9000 }), book(2, 'The Silence of the Lambs', { readers: 20000 }), book(3, 'Hannibal', { readers: 6000 }),
      book(4, 'Hannibal Lecter Box Set'), book(5, 'Red Dragon / The Silence of the Lambs'), book(6, 'The Hannibal Lecter Trilogy'), book(7, 'Ганнибал'),
      book(8, 'Red Dragon (copy)', { duplicateOf: 1 }), book(9, 'Hannibal Rising', { readers: 3000 }), book(10, 'A Study Guide to Red Dragon'), book(11, 'Dragão vermelho', { readers: 0 }),
      book(12, 'Cari Mora', { readers: 800, releaseDate: '2099-01-01' })],
  };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/book-downloads`;
  const call = async (u, body) => (await fetch(base + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  await call('/monitor/search?kind=author&q=thomas%20harris');
  const follow = await call('/monitor', { kind: 'author', external: '255684' });
  await call('/monitor/' + follow.id + '/refresh', {});
  const books = await call('/monitor/' + follow.id + '/books');
  const extra = Object.fromEntries(books.map(b => [b.title, b.extra]));
  assert.deepEqual(Object.keys(extra).filter(k => !extra[k]).sort(), ['Cari Mora', 'Hannibal', 'Hannibal Rising', 'Red Dragon', 'The Silence of the Lambs']);
  assert.equal(extra['Hannibal Lecter Box Set'], 'Box set or collection');
  assert.equal(extra['Red Dragon / The Silence of the Lambs'], 'Box set or collection');
  assert.equal(extra['The Hannibal Lecter Trilogy'], 'Box set or collection');
  assert.equal(extra['Ганнибал'], 'Other-language title');
  assert.equal(extra['Red Dragon (copy)'], 'Duplicate record');
  assert.equal(extra['A Study Guide to Red Dragon'], 'Companion or guide');
  assert.equal(extra['Dragão vermelho'], 'Other-language title');
  await call('/monitor/' + follow.id + '/fill', { ids: 'all' });
  const wanted = (await call('')).map(w => w.book.title).sort();
  assert.deepEqual(wanted, ['Hannibal', 'Hannibal Rising', 'Red Dragon', 'The Silence of the Lambs'], 'Fill missing: released, not extras');
});

// The Hollows (user, 2026-12-02; followEditions.js): a followed series listed translations, a library edition, a
// selling-line title and another author's book beside the series' own, each with the series number.
test('a followed series: one record a number; translations, other editions and another author\'s book are extras, never wanted on their own', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  let n = 1;
  const book = (title, position, readers, extra = {}) => ({ source: 'hardcover', sourceId: String(n++), title, position, readers, authors: [{ name: 'Kim Harrison', role: 'author' }], isbns: [], releaseDate: '2005-01-01', ...extra });
  const long = 'The Witch with No Name: A Witchy Urban Fantasy with a Twist of Mystery, Perfect for Fall Spooky Season 2024';
  const hardcover = {
    findGroups: async () => [{ id: '4242', name: 'The Hollows', books: 5, titles: [] }],
    groupBooks: async () => [book('Dead Witch Walking', 1, 9000), book('Bruja mala nunca muere', 1, 6), book('Il bacio di mezzanotte', 1, 4),
      book('Bruxa e Detetive', 2, 3), book('The Good, the Bad, and the Undead', 2, 6000), book('Gnade Deiner Seele', 2, 40, { authors: [{ name: 'Lisa Unger', role: 'author' }] }),
      book('Every Which Way But Dead', 3, 5000), book('Blutmagie', 0.5, 2, { releaseDate: null, firstPublished: 2010 }), book('The Winds of Winter', 6, 50000, { releaseDate: null }),
      book('White Witch, Black Curse', 7, 3800), book('White Witch, Black Curse: Library Edition', 7, 5),
      book('The Witch With No Name', 13, 2500), book(long, 13, 30)],
  };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/book-downloads`;
  const call = async (u, body) => (await fetch(base + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  await call('/monitor/search?kind=series&q=the%20hollows');
  const follow = await call('/monitor', { kind: 'series', external: '4242' });
  await call('/monitor/' + follow.id + '/refresh', {});
  const extra = Object.fromEntries((await call('/monitor/' + follow.id + '/books')).map(b => [b.title, b.extra]));
  assert.deepEqual(Object.keys(extra).filter(k => !extra[k]).sort(), ['Dead Witch Walking', 'Every Which Way But Dead', 'The Good, the Bad, and the Undead', 'The Witch With No Name', 'White Witch, Black Curse']);
  assert.equal(extra['Bruja mala nunca muere'], 'Other-language title');
  assert.equal(extra['Il bacio di mezzanotte'], 'Other-language title');
  assert.equal(extra['Bruxa e Detetive'], 'Other edition or translation');
  assert.equal(extra['Gnade Deiner Seele'], 'Not by the series’ author');
  assert.equal(extra.Blutmagie, 'Little-read record');
  assert.equal(extra['The Winds of Winter'], 'Not published yet', 'no date and no year: not out, never wanted (2026-12-06)');
  assert.equal(extra['White Witch, Black Curse: Library Edition'], 'Another edition');
  assert.equal(extra[long], 'Another edition');
  await call('/monitor/' + follow.id + '/fill', { ids: 'all' });
  const wanted = (await call('')).map(w => w.book.title).sort();
  assert.deepEqual(wanted, ['Dead Witch Walking', 'Every Which Way But Dead', 'The Good, the Bad, and the Undead', 'The Witch With No Name', 'White Witch, Black Curse'], 'Fill missing: the series\' own books only');
  // A followed series' book knows its series and number (for the import: a file titled "The Hollows 07 - White Witch, Black Curse").
  const seventh = (await call('')).find(w => w.book.title === 'White Witch, Black Curse').book;
  assert.deepEqual([seventh.series, seventh.seriesPositions], [['The Hollows'], { 'The Hollows': 7 }]);
});

test('one series under two Hardcover records (Aubrey-Maturin): one result, followed together, each book once', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const b = (id, title, position) => ({ source: 'hardcover', sourceId: String(id), title, authors: [{ name: "Patrick O'Brian", role: 'author' }], isbns: [], position, releaseDate: '1990-01-01', readers: 100 });
  const hardcover = {
    findGroups: async () => [
      { id: '1', name: 'Aubrey Maturin Novels', author: "O'Brian", books: 17, readers: 11, titles: ['The Thirteen-Gun Salute', 'The Mauritius Command'] },
      { id: '2', name: 'Aubrey & Maturin series', author: "Patrick O'Brian", books: 18, readers: 8, titles: ['The Thirteen-Gun Salute: A Classic Historical Adventure', 'The Yellow Admiral: An immersive novel'] },
      { id: '3', name: 'Aubrey', author: 'Someone Else', books: 2, readers: 1, titles: [] }],
    groupBooks: async (kind, id) => id === '1' ? [b(11, 'Master and Commander', null), b(12, 'The Mauritius Command', '4'), b(13, 'The Thirteen-Gun Salute', '13')]
      : [b(21, 'Master and Commander: The First Aubrey-Maturin Novel', '1'), b(22, 'The Thirteen-Gun Salute: A Classic Historical Adventure', '13'), b(23, 'The Yellow Admiral: An immersive novel', '18')],
  };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/book-downloads`;
  const call = async (u, body) => (await fetch(base + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  const hits = await call('/monitor/search?kind=series&q=aubrey%20maturin');
  assert.deepEqual(hits.map(h => [h.id, h.also.map(a => a.id)]), [['1', ['2']], ['3', []]], "a different author's 'Aubrey' stays apart");
  const follow = await call('/monitor', { kind: 'series', external: '1' });
  await call('/monitor/' + follow.id + '/refresh', {});
  const books = await call('/monitor/' + follow.id + '/books');
  assert.deepEqual(books.map(x => [x.position, x.title]), [[1, 'Master and Commander'], [4, 'The Mauritius Command'], [13, 'The Thirteen-Gun Salute'], [18, 'The Yellow Admiral: An immersive novel']]);
  const list = await call('/monitor');
  assert.deepEqual(list[0].aliases, ['Aubrey & Maturin series']);
});

// User, 2026-12-02: following Dune joined "Dune Universe (Publication Order)" and "The Dune Sequence" into it, mixed
// their numbers, and set aside nearly every book.
test('a reading order or a universe is a list of its own: not joined to the series it shares titles with, and let go by an old follow', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const fh = [{ name: 'Frank Herbert', role: 'author' }], bk = [{ name: 'Brian Herbert', role: 'author' }, { name: 'Kevin J. Anderson', role: 'author' }];
  const b = (id, title, position, authors = fh, readers = 5000) => ({ source: 'hardcover', sourceId: String(id), title, authors, isbns: [], position, releaseDate: '1990-01-01', readers });
  const records = {
    '1': [b(1, 'Dune', 1), b(2, 'Dune Messiah', 2), b(3, 'Children of Dune', 3), b(4, 'God Emperor of Dune', 4), b(5, 'Heretics of Dune', 5), b(6, 'Chapterhouse: Dune', 6),
      b(7, 'Hunters of Dune', null, bk, 900), { ...b(70, 'Łowcy Diuny', 7, bk, 3), duplicateOf: 7 }, { ...b(71, 'Hunters Of Dune', 7, bk, 2), duplicateOf: 7 }, b(8, 'Sandworms of Dune', 8, bk, 800), b(9, 'Dune: A Graphic Novel', 3, [{ name: 'Raúl Allén', role: 'author' }], 40)],
    '2': [b(1, 'Dune', 1), b(10, 'Dune: House Atreides', 7, bk), b(11, 'Dune: House Harkonnen', 8, bk), b(12, 'Dune: House Corrino', 9, bk)],
    '3': [b(1, 'Dune', 1), b(2, 'Dune Messiah', 2)],
  };
  const hardcover = {
    findGroups: async () => [
      { id: '1', name: 'Dune', author: 'Frank Herbert', books: 8, readers: 900, titles: ['Dune', 'Dune Messiah'] },
      { id: '2', name: 'Dune Universe (Publication Order)', author: 'Frank Herbert', books: 30, readers: 50, titles: ['Dune', 'Dune: House Atreides'] },
      { id: '3', name: 'The Dune Sequence', author: 'Frank Herbert', books: 6, readers: 20, titles: ['Dune', 'Dune Messiah'] }],
    groupBooks: async (kind, id) => records[id],
  };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/book-downloads`;
  const call = async (u, body) => (await fetch(base + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  const hits = await call('/monitor/search?kind=series&q=dune');
  assert.deepEqual(hits.map(h => [h.name, h.also.map(a => a.name)]), [['Dune', ['The Dune Sequence']], ['Dune Universe (Publication Order)', []]]);
  const follow = await call('/monitor', { kind: 'series', external: '1' });
  await call('/monitor/' + follow.id + '/refresh', {});
  let books = await call('/monitor/' + follow.id + '/books');
  // Brian Herbert and Kevin J. Anderson's sequels stay; a stray by another author at a Frank Herbert number does not.
  assert.deepEqual(books.filter(x => !x.extra).map(x => `${x.position} ${x.title}`), ['1 Dune', '2 Dune Messiah', '3 Children of Dune', '4 God Emperor of Dune', '5 Heretics of Dune', '6 Chapterhouse: Dune', '7 Hunters of Dune', '8 Sandworms of Dune']);
  assert.equal(books.find(x => x.title === 'Dune: A Graphic Novel').extra, 'Not by the series’ author');
  // (the unnumbered main record of a book takes the number its duplicates carry: below, Hunters of Dune)
  // A follow made before this change, with the publication order joined to it: let go at the next check, its books gone.
  db.prepare('INSERT INTO book_download_follow_aliases VALUES (?,?,?)').run(follow.id, '2', 'Dune Universe (Publication Order)');
  await call('/monitor/' + follow.id + '/refresh', {});
  books = await call('/monitor/' + follow.id + '/books');
  assert.equal(books.some(x => x.title.startsWith('Dune: House')), false);
  assert.deepEqual((await call('/monitor'))[0].aliases, ['The Dune Sequence']);
  assert.ok((await call('/activity')).some(e => /No longer following “Dune Universe \(Publication Order\)” with Dune: it is a list of its own\./.test(e.message)));
});

test('translations on Hardcover (J.R.R. Tolkien): left out of the samples, ranked after, and extras when little read', async t => {
  for (const title of ['Pán prstenů', 'Il Signore degli Anelli', 'O Senhor dos Anéis', 'Der Herr der Ringe', 'Sagan om ringen', 'In de ban van de ring', 'Властелин колец'])
    assert.equal(looksForeign(title), true, title);
  for (const title of ['The Lord of the Rings', 'Beren and Lúthien', 'The Fall of Númenor', 'As You Like It', 'Peter Pan', 'Dune', 'Hobit'])
    assert.equal(looksForeign(title), false, title);
  // The search document's samples: other-language series and titles dropped; a series record in another language marked.
  const docs = { Author: [{ id: 656, name: 'J.R.R. Tolkien', name_personal: 'John Ronald Reuel Tolkien', books_count: 326,
      series_names: ['Pán prstenů', 'Il Signore degli Anelli', 'O Senhor dos Anéis', 'The Lord of the Rings', 'Middle-earth Universe'],
      books: ['The Hobbit, or There and Back Again', 'O Hobbit', 'The Fellowship of the Ring'] }],
    Series: [{ id: 7, name: 'Il Signore degli Anelli', author_name: 'J.R.R. Tolkien', books_count: 3 }, { id: 8, name: 'The Lord of the Rings', author_name: 'J.R.R. Tolkien', books_count: 3 }] };
  const lane = { request: async (_, request) => { const { variables } = JSON.parse(request.body);
    return { status: 200, body: { data: { search: { results: { hits: docs[variables.t].map(document => ({ document })) } } } } }; } };
  const source = createHardcover({ token: () => 'fixture', lane });
  const [author] = await source.findGroups('author', 'tolkien');
  assert.deepEqual([author.series, author.titles, author.books], [['The Lord of the Rings', 'Middle-earth Universe'], ['The Hobbit, or There and Back Again', 'The Fellowship of the Ring'], 326]);
  assert.deepEqual((await source.findGroups('series', 'lord of the rings')).map(g => [g.name, !!g.foreign]), [['Il Signore degli Anelli', true], ['The Lord of the Rings', false]]);

  const db = new Database(':memory:'); initBooksSchema(db);
  const book = (id, title, readers) => ({ source: 'hardcover', sourceId: String(id), title, authors: [{ name: 'J.R.R. Tolkien', role: 'author' }], isbns: [], releaseDate: '1960-01-01', readers });
  const hardcover = {
    findGroups: async kind => kind === 'series' ? [{ id: '7', name: 'Il Signore degli Anelli', author: 'J.R.R. Tolkien', books: 3, readers: 40, foreign: true },
      { id: '8', name: 'The Lord of the Rings', author: 'J.R.R. Tolkien', books: 3, readers: 30 }] : [{ id: '656', name: 'J.R.R. Tolkien', books: 326 }],
    groupBooks: async () => [book(1, 'The Hobbit', 9000), book(2, 'The Fellowship of the Ring', 8000), book(3, 'The Silmarillion', 3000), book(4, 'Il Signore degli Anelli', 12),
      book(5, 'Pán prstenů', null), book(6, 'Sagan om ringen', 3), book(7, 'Le Morte d\'Arthur', 2500)],
  };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/book-downloads`;
  const call = async (u, body) => (await fetch(base + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  assert.deepEqual((await call('/monitor/search?kind=series&q=lord%20of%20the%20rings')).map(h => h.id), ['8', '7'], 'the English record first');
  await call('/monitor/search?kind=author&q=tolkien');
  const follow = await call('/monitor', { kind: 'author', external: '656' });
  await call('/monitor/' + follow.id + '/refresh', {});
  const extra = Object.fromEntries((await call('/monitor/' + follow.id + '/books')).map(b => [b.title, b.extra]));
  assert.deepEqual(extra, { 'The Hobbit': null, 'The Fellowship of the Ring': null, 'The Silmarillion': null, 'Il Signore degli Anelli': 'Other-language title',
    'Pán prstenů': 'Other-language title', 'Sagan om ringen': 'Other-language title', "Le Morte d'Arthur": null }, 'a well-read book under its own title stays in');
});

test('a record whose every edition is in another language is an extra; one with an English edition, an untagged one, or many readers stays', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const b = (id, title, position, readers, langs) => ({ source: 'hardcover', sourceId: String(id), title, authors: [{ name: 'Robert Jordan', role: 'author' }], isbns: [], position,
    releaseDate: '2010-01-01', readers, editionLanguages: langs });
  const hardcover = {
    findGroups: async () => [{ id: '9', name: 'The Wheel of Time', books: 6, titles: [] }],
    groupBooks: async () => [b(1, 'The Eye of the World', '1', 90000, ['en', 'en', 'fi', 'de']), b(2, 'The Great Hunt', '2', 60000, ['en', null]),
      b(3, 'The Dragon Reborn', '3', 50000, ['fi']), b(4, 'Keulakuva', '4', 2, ['fi', 'fi']), b(5, 'Tikaripolku', '5', 1, ['fi', null]), b(6, 'Lord of Chaos', '6', 38000, undefined)],
  };
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: { hardcover } }, afterScan() {} }, clients: {}, getSetting: () => null });
  const server = app.listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/book-downloads`;
  const call = async (u, body) => (await fetch(base + u, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  await call('/monitor/search?kind=series&q=wheel');
  const follow = await call('/monitor', { kind: 'series', external: '9' });
  await call('/monitor/' + follow.id + '/refresh', {});
  const extra = Object.fromEntries((await call('/monitor/' + follow.id + '/books')).map(x => [x.title, x.extra]));
  assert.equal(extra.Keulakuva, 'Other-language edition');
  assert.equal(extra['The Dragon Reborn'], null, 'a well-read record stays even when its only tagged edition is Finnish');
  assert.equal(extra.Tikaripolku, 'Little-read record', 'an edition without a language does not decide it; the list\'s rules still do');
  for (const t of ['The Eye of the World', 'The Great Hunt', 'Lord of Chaos']) assert.equal(extra[t], null, t);
});

