'use strict';
// A follow's list changed by hand (2026-12-05, the bookseller's second opinion: put back, set aside, renumber): kept
// through the next check; nothing is wanted by it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');

test('put back, set aside and renumbered by hand, and still so after the next check', async t => {
  const db = new Database(':memory:'); t.after(() => db.close()); initBooksSchema(db);
  const book = (id, title, position) => ({ sourceId: id, title, position, authors: [{ role: 'author', name: 'Robert Jordan' }], releaseDate: '1990-01-01', readers: 1000 });
  const hardcover = {
    findGroups: async () => [{ id: '9', name: 'The Wheel of Time' }],
    groupBooks: async () => [book('1', 'The Eye of the World', 1), book('4', 'The Shadow Rising: Box Set Collection', 4), book('9', 'Snow', 0)],
    search: async () => [],
  };
  const app = express(); app.use(express.json());
  const worker = registerBookDownloads({ app, db, startWorker: false, metadata: { lookup: { sources: { hardcover } } },
    access: (req, res, next) => next(), logAccess: (req, res) => res.sendStatus(403), clients: { search: async book => [{ id:'fixture', title:book.title + ' - The Wheel of Time 4', score:1100, confident:true, protocol:'torrent' }] } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (url, body) => { const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + url,
    { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  await call('/monitor/search?kind=series&q=Wheel');
  const { body: follow } = await call('/monitor', { kind: 'series', external: '9' });
  await worker.monitor.refresh(follow.id);
  let books = (await call('/monitor/' + follow.id + '/books')).body;
  const id = t2 => books.find(b => b.title.startsWith(t2)).id;
  assert.ok(books.find(b => b.title.startsWith('The Shadow Rising')).extra, 'the box-set title is set aside by the check');
  assert.equal((await call(`/monitor/${follow.id}/members/${id('The Shadow Rising')}`, { extra: null })).status, 200);
  await call(`/monitor/${follow.id}/members/${id('Snow')}`, { extra: 'Prologue excerpt (by hand)' });
  await call(`/monitor/${follow.id}/members/${id('Snow')}`, { position: null });
  assert.equal((await call(`/monitor/${follow.id}/members/nope`, { extra: null })).status, 404);
  assert.equal((await call(`/monitor/${follow.id}/members/${id('Snow')}`, { position: 'x' })).status, 400);
  await worker.monitor.refresh(follow.id);
  books = (await call('/monitor/' + follow.id + '/books')).body;
  const by = t2 => books.find(b => b.title.startsWith(t2));
  assert.deepEqual([by('The Shadow Rising').extra, by('Snow').extra, by('Snow').position, by('The Eye of the World').position], [null, 'Prologue excerpt (by hand)', null, 1]);
  assert.match(db.prepare("SELECT message FROM book_download_events WHERE status = 'edited' ORDER BY seq DESC").get().message, /Snow: number none, by hand/);
  const work = id('The Eye of the World');
  for (const key of [work, work + '~audio']) {
    const [release] = (await call('/' + key + '/releases')).body;
    assert.equal(release.confident, false);
    assert.ok(release.doubts.includes('The Wheel of Time: release says 4, catalog says 1'));
  }
  await call('/monitor/' + follow.id + '/members/' + work, {position:4});
  const [corrected] = (await call('/' + work + '~audio/releases')).body;
  assert.equal(corrected.confident,true);
  assert.ok(corrected.why.includes('The Wheel of Time #4 matches'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_download_wanted').get().n, 0, 'nothing wanted');
});
