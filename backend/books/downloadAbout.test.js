'use strict';
// Covers, descriptions and author photos for followed series and authors; the seeders rule for automatic picks (2026-12-02).
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');
const { rankReleases } = require('./downloadClients');
const { createHardcover } = require('./sources/hardcover');

test('a followed author keeps a photo; the books carry a cover and a short plain description', async t => {
  const db = new Database(':memory:'); t.after(() => db.close()); initBooksSchema(db);
  const long = '<p>A lone astronaut must save the earth.</p><p>' + 'More of the story. '.repeat(120) + '</p>';
  let photo = null;
  const hardcover = {
    findGroups: async kind => [{ id: '9', name: kind === 'author' ? 'Ann Writer' : 'Tides', image: kind === 'author' ? 'https://assets.example/ann.jpg' : 'https://assets.example/series.jpg' },
      { id: '10', name: 'Ann Writer Jr', image: 'javascript:alert(1)' }],
    groupBooks: async () => [
      { sourceId: '1', title: 'First Light', authors: [{ role: 'author', name: 'Ann Writer' }], coverUrl: 'https://assets.example/1.jpg', description: long, releaseDate: '2011-01-01' },
      { sourceId: '2', title: 'Second Light', authors: [{ role: 'author', name: 'Ann Writer' }], description: 'No description available.', releaseDate: '2012-01-01' }],
    groupInfo: async () => (photo ? { image: photo } : {}),
    search: async () => [],
  };
  const app = express(); app.use(express.json());
  const worker = registerBookDownloads({ app, db, startWorker: false, metadata: { lookup: { sources: { hardcover } } },
    access: (req, res, next) => next(), logAccess: (req, res) => res.sendStatus(403), clients: {} });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (url, body) => (await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + url,
    { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();

  await call('/monitor/search?kind=author&q=Ann');
  const author = await call('/monitor', { kind: 'author', external: '9' });
  assert.equal(author.image, 'https://assets.example/ann.jpg');
  const unsafe = await call('/monitor', { kind: 'author', external: '10' });
  assert.equal(unsafe.image, null, 'only an https picture is kept');
  await call('/monitor/search?kind=series&q=Tides');
  const series = await call('/monitor', { kind: 'series', external: '9' });
  assert.equal(series.image, null, 'a series card has no photo');

  await worker.monitor.refresh(author.id);
  const books = await call('/monitor/' + author.id + '/books');
  const first = books.find(b => b.title === 'First Light');
  assert.equal(first.cover, 'https://assets.example/1.jpg');
  assert.match(first.description, /^A lone astronaut must save the earth\./);
  assert.ok(first.description.length <= 1200 && !/[<>]/.test(first.description));
  assert.equal(books.find(b => b.title === 'Second Light').description, undefined, 'a placeholder is not a description');

  // A follow from before photos were kept gets one at its next check; a later check without one keeps it.
  await worker.monitor.refresh(unsafe.id);
  assert.equal((await call('/monitor')).find(g => g.id === unsafe.id).image, null);
  photo = 'https://assets.example/jr.jpg';
  await worker.monitor.refresh(unsafe.id);
  assert.equal((await call('/monitor')).find(g => g.id === unsafe.id).image, photo);
  photo = null;
  await worker.monitor.refresh(unsafe.id);
  assert.equal((await call('/monitor')).find(g => g.id === unsafe.id).image, 'https://assets.example/jr.jpg');
});

test('follows made before photos were kept get the column and are checked again soon', t => {
  const db = new Database(':memory:'); t.after(() => db.close()); initBooksSchema(db);
  db.exec(`CREATE TABLE book_download_follows (id TEXT PRIMARY KEY, kind TEXT NOT NULL, external TEXT NOT NULL, name TEXT NOT NULL,
    future INTEGER NOT NULL DEFAULT 1, since TEXT NOT NULL, checked INTEGER, due INTEGER NOT NULL DEFAULT 0, error TEXT, UNIQUE(kind,external))`);
  db.prepare("INSERT INTO book_download_follows(id,kind,external,name,since,due) VALUES ('f','author','9','Ann Writer','2026-01-01',?)").run(Date.now() + 3600000);
  const app = express();
  registerBookDownloads({ app, db, startWorker: false, metadata: { lookup: { sources: { hardcover: {} } } }, access: (q, s, n) => n(), logAccess: (q, s) => s.sendStatus(403), clients: {} });
  const row = db.prepare("SELECT * FROM book_download_follows WHERE id='f'").get();
  assert.equal(row.image, null); assert.equal(row.due, 0);
});

test('Hardcover gives an author photo and never fails the check for it', async () => {
  let reply = { status: 200, body: { data: { authors: [{ image: { url: 'https://assets.hardcover.app/a.jpg' } }] } } };
  const source = createHardcover({ token: () => 'fixture', lane: { request: async (_, req) => { assert.match(JSON.parse(req.body).query, /authors\(where/); return reply; } } });
  assert.deepEqual(await source.groupInfo('author', '42'), { image: 'https://assets.hardcover.app/a.jpg' });
  assert.deepEqual(await source.groupInfo('series', '42'), {});
  reply = { status: 200, body: { errors: [{ message: 'field "image" not found' }] } };
  assert.deepEqual(await source.groupInfo('author', '42'), {});
  reply = { status: 200, body: { data: { authors: [{ image: null }] } } };
  assert.deepEqual(await source.groupInfo('author', '42'), {});
});

test('a torrent is picked on its own only with 5 or more reported seeders; Usenet is unaffected', () => {
  const book = { id: '15', title: 'Moon Library', authors: ['Alex Smith'], isbns: [] };
  const hit = (protocol, fields) => ({ title: 'Moon Library Alex Smith EPUB', indexer: 'Test', size: 123456, protocol, downloadUrl: 'https://example.invalid/release', ...fields });
  const one = (protocol, fields) => rankReleases(book, [hit(protocol, fields)])[0];
  assert.equal(one('torrent', { seeders: 5 }).confident, true);
  assert.equal(one('torrent', { seeders: 40 }).confident, true);
  assert.deepEqual([one('torrent', { seeders: 4 }).confident, one('torrent', { seeders: 4 }).doubts], [false, ['only 4 seeders']]);
  assert.deepEqual(one('torrent', { seeders: 1 }).doubts, ['only 1 seeder']);
  assert.deepEqual(one('torrent', { seeders: 0 }).doubts, ['no seeders']);
  assert.deepEqual([one('torrent', {}).confident, one('torrent', {}).doubts], [false, ['seeders not reported']]);
  // Releases hides a torrent with a count under five; one with no count, and Usenet, stay in view.
  assert.deepEqual([4, 0, 5, undefined].map(seeders => !!one('torrent', seeders === undefined ? {} : { seeders }).fewSeeders), [true, true, false, false]);
  assert.equal(one('usenet', {}).fewSeeders, undefined);
  assert.deepEqual(one('torrent', { seeders: '12' }).doubts, ['seeders not reported'], 'a count that is not a number is not trusted');
  assert.equal(one('usenet', {}).confident, true);
  // A well-seeded torrent and a thin one: the thin one still shows, after it.
  const rows = rankReleases(book, [{ ...hit('torrent', { seeders: 2 }), guid: 'a' }, { ...hit('torrent', { seeders: 9 }), guid: 'b' }]);
  assert.deepEqual(rows.map(r => [r.seeders, r.confident]), [[9, true], [2, false]]);
});

test('the wanted scan leaves a thin torrent for a person and sends a well-seeded one on its own', async t => {
  const db = new Database(':memory:'); t.after(() => db.close()); initBooksSchema(db);
  const book = { id: 'b1', title: 'Moon Library', authors: ['Alex Smith'], isbns: [] };
  let seeders = 2;
  const directRows = [];
  const sent = [];
  const worker = registerBookDownloads({ app: express(), db, startWorker: false, access: (q, s, n) => n(), metadata: { afterScan: () => 'started', lookup: { sources: {} } },
    direct: { enabled:['libgen'], search:async () => directRows, handles:p => p === 'libgen', reap:async () => {} },
    getSetting: () => null, clients: { prepare: async () => {}, submit: async release => { sent.push(release.seeders); return 'c1'; },
      search: async () => rankReleases(book, [{ title: 'Moon Library Alex Smith EPUB', indexer: 'Test', size: 123456, protocol: 'torrent', downloadUrl: 'https://example.invalid/r', seeders }]) } });
  db.prepare("INSERT INTO book_download_wanted (id,book,status,due,updated) VALUES ('b1',?,'wanted',0,0)").run(JSON.stringify(book));
  await worker.tick();
  let row = db.prepare("SELECT * FROM book_download_wanted WHERE id='b1'").get();
  assert.equal(row.status, 'review'); assert.match(row.message, /^Only torrents with few seeders so far\. Choose one in Releases, or wait\./);
  assert.deepEqual(sent, []);
  directRows.push({id:'direct',protocol:'libgen',title:'Moon Library',format:'epub',confident:false,titleEvidence:'ambiguous'});
  db.exec('UPDATE book_download_wanted SET due=0');
  await worker.tick();
  assert.match(db.prepare("SELECT message FROM book_download_wanted WHERE id='b1'").get().message,/Choose a release to confirm/);
  seeders = 6;
  db.exec('UPDATE book_download_wanted SET due=0'); await worker.tick();
  row = db.prepare("SELECT * FROM book_download_wanted WHERE id='b1'").get();
  assert.equal(row.status, 'tracking'); assert.deepEqual(sent, [6]);
});

test('Coming soon lists followed books not out yet, and just-released ones the library lacks, once each and soonest first', async t => {
  const db = new Database(':memory:'); t.after(() => db.close()); initBooksSchema(db);
  const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const hc = (id, title, releaseDate) => ({ sourceId: String(id), title, authors: [{ role: 'author', name: 'Ann Writer' }], releaseDate, coverUrl: 'https://assets.example/' + id + '.jpg' });
  const hardcover = {
    findGroups: async kind => [{ id: '9', name: kind === 'author' ? 'Ann Writer' : 'Tides' }],
    groupBooks: async () => [hc(1, 'Long Ago', day(-400)), hc(2, 'Last Month', day(-20)), hc(3, 'Next Spring', day(90)), hc(4, 'Next Week', day(7)),
      hc(5, 'Tides Box Set', day(30)), { ...hc(6, 'No Date Yet', null) }],
    search: async () => [],
  };
  const app = express(); app.use(express.json());
  const worker = registerBookDownloads({ app, db, startWorker: false, metadata: { lookup: { sources: { hardcover } } },
    access: (req, res, next) => next(), logAccess: (req, res) => res.sendStatus(403), clients: {} });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (url, body) => (await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + url,
    { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  for (const kind of ['series', 'author']) {       // the same books under a series and under their author
    await call('/monitor/search?kind=' + kind + '&q=Tides');
    const g = await call('/monitor', { kind, external: '9' });
    await worker.monitor.refresh(g.id);
  }
  const coming = await call('/monitor/coming');
  assert.deepEqual(coming.map(b => [b.title, b.upcoming, b.follow.kind]), [['Last Month', false, 'series'], ['Next Week', true, 'series'], ['Next Spring', true, 'series']]);
  assert.equal(coming[1].cover, 'https://assets.example/4.jpg'); assert.deepEqual(coming[1].authors, ['Ann Writer']);
  assert.deepEqual([coming[0].status, coming[0].owned], [null, null], 'out before the follow began: not wanted on its own, and not in the library');
});
