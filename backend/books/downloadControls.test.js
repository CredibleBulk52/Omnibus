'use strict';
// The downloader's controls (2026-12-06, user: "manual selection without it being automatically swept"): You pick,
// Not this one, Search all now, and Releases searched with the person's own words.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');
const { rankReleases } = require('./downloadClients');

const hit = title => ({ title, indexer: 'Test', size: 2 * 1024 * 1024, protocol: 'usenet', downloadUrl: 'https://example.invalid/' + encodeURIComponent(title), guid: title });
async function setup(t, search) {
  const db = new Database(':memory:'); initBooksSchema(db);
  const app = express(); app.use(express.json());
  const submitted = [];
  const worker = registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { afterScan: () => 'started', lookup: { sources: {} } },
    getSetting: () => null, clients: { prepare: async () => {}, search, submit: async r => { submitted.push(r.title); return 'c1'; }, poll: async () => ({ progress: 0 }) } });
  const server = app.listen(0, '127.0.0.1'); t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const call = async (path, method = 'GET', body, status = 200) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/book-downloads${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    assert.equal(res.status, status, path); return res.json();
  };
  const put = id => db.prepare(`INSERT INTO book_download_wanted (id, book, status, due, updated) VALUES (?, ?, 'wanted', 0, 0)`)
    .run(id, JSON.stringify({ id, title: 'Moon Library', authors: ['Alex Smith'], isbns: [] }));
  return { db, worker, call, put, submitted, row: id => db.prepare('SELECT * FROM book_download_wanted WHERE id=?').get(id) };
}

test('You pick: searched, never grabbed on its own; turned back on, grabbed on the next turn', async t => {
  const s = await setup(t, async book => rankReleases(book, [hit('Moon Library Alex Smith EPUB')]));
  s.put('b1');
  await s.call('/b1/auto', 'POST', { enabled: false });
  await s.worker.tick();
  assert.equal(s.row('b1').status, 'review');
  assert.match(s.row('b1').message, /1 release found\. You pick/);
  assert.equal(s.submitted.length, 0);
  assert.equal((await s.call(''))[0].manual, true);
  await s.call('/b1/auto', 'POST', { enabled: true });
  await s.worker.tick();
  assert.deepEqual(s.submitted, ['Moon Library Alex Smith EPUB']);
  await s.call('/nope/auto', 'POST', { enabled: true }, 404);
});

test('Not this one: set aside, hidden from the list and the automatic pick, shown with details, put back', async t => {
  const s = await setup(t, async book => rankReleases(book, [hit('Moon Library Alex Smith EPUB'), hit('Moon Library Alex Smith retail EPUB')]));
  s.put('b2');
  const [first] = await s.call('/b2/releases');
  await s.call(`/b2/releases/${first.id}/aside`, 'POST');
  assert.deepEqual((await s.call('/b2/releases')).map(r => r.id).includes(first.id), false);
  assert.equal((await s.call('/b2/releases?details=1')).rows.find(r => r.id === first.id).previouslyTried, true);
  await s.worker.tick();
  assert.equal(s.submitted.length, 1); assert.notEqual(s.submitted[0], first.title);
  await s.call(`/b2/releases/${first.id}/aside`, 'DELETE');
  assert.equal((await s.call('/b2/releases')).some(r => r.id === first.id), true);
});

test('Wanted submits the recommended numbered audiobook and leaves the pack out of automatic selection', async t => {
  const { rankAudioReleases } = require('./audioReleases');
  const s = await setup(t, async book => rankAudioReleases(book, [
    'Full Eragon Series - Christopher Paolini [MP3]', 'Eragon Inheritance Cycle Book 1 (M4B)'
  ].map(title => ({...hit(title),protocol:'torrent',seeders:27,size:448*1024*1024}))));
  const book = {id:'b~audio',work:'b',format:'audio',title:'Eragon',authors:['Christopher Paolini'],isbns:[],
    series:['The Inheritance Cycle'],seriesPositions:{'The Inheritance Cycle':1}};
  s.db.prepare("INSERT INTO book_download_wanted(id,book,status,due,updated) VALUES (?,?,'wanted',0,0)").run(book.id,JSON.stringify(book));
  const {rows}=await s.call('/b~audio/releases?details=1');
  assert.equal(rows.find(r=>r.recommended).title,'Eragon Inheritance Cycle Book 1 (M4B)');
  assert.equal(rows.find(r=>r.title.startsWith('Full')).decision,'other');
  await s.worker.tick();
  assert.deepEqual(s.submitted,[rows.find(r=>r.recommended).title]);
});
test('Search all now: every book waiting for a release is due at once', async t => {
  const s = await setup(t, async () => []);
  s.put('b3'); s.put('b4');
  s.db.exec("UPDATE book_download_wanted SET due = 9e15, status = 'review' WHERE id = 'b4'");
  assert.deepEqual(await s.call('/search-all', 'POST'), { ok: true, searching: 2 });
  assert.equal(s.row('b4').due, 0);
});

test('Releases searched with the person\'s own words: the words are passed on; a release under another title is shown, doubted', async t => {
  const asked = [];
  const s = await setup(t, async (book, opts) => { asked.push(opts?.query || null); return rankReleases(book, [hit('Moon Libary Alex Smith EPUB')], { loose: !!opts?.query }); });
  s.put('b5');
  assert.equal((await s.call('/b5/releases')).length, 0);
  const rows = await s.call('/b5/releases?q=' + encodeURIComponent('Moon Libary Smith'));
  assert.deepEqual(asked, [null, 'Moon Libary Smith']);
  assert.equal(rows.length, 1); assert.equal(rows[0].confident, false); assert.ok(rows[0].doubts.includes('title differs'));
});
