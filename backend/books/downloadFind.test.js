'use strict';
// Find a book, advanced (2026-11-30): title, author, ISBN, series, publisher, years, language, hide owned/wanted.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');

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
