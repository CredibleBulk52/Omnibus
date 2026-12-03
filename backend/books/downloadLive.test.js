'use strict';
// Live progress and the step after the download (2026-12-03; user: smooth like comics, and "Importing" once finished
// instead of going back to an earlier step).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClients } = require('./downloadClients');

const config = { sabnzbd_url: 'http://sab', sabnzbd_api_key: 'example' };
function sabClients({ history = [], queue = [], kbpersec = '0' }) {
  const http = { async get(url, { params }) {
    if (params.mode === 'history') return { data: { history: { slots: history } } };
    if (params.mode === 'queue') return { data: { queue: { slots: queue, kbpersec } } };
    return { data: {} };
  }, create: () => ({}) };
  return createClients(k => config[k], async () => ({ url: 'http://qbt', qbtHeaders: {} }), http);
}
function qbtClients(torrent) {
  const http = { get: async () => ({ data: {} }), create: () => ({ get: async () => ({ data: [torrent] }) }) };
  return createClients(k => config[k], async () => ({ url: 'http://qbt', qbtHeaders: {} }), http);
}
const usenet = { protocol: 'usenet', client_id: 'SABnzbd_nzo_1', token: 'omnibus-book-1' };
const torrentJob = { protocol: 'torrent', token: 'omnibus-book-2' };

test('SABnzbd: downloading with speed and time left; downloaded and unpacking is a step of its own, not "no job"', async () => {
  let r = await sabClients({ queue: [{ nzo_id: 'SABnzbd_nzo_1', percentage: '42', status: 'Downloading', timeleft: '0:01:15' }], kbpersec: '2150.4' }).poll(usenet);
  assert.deepEqual(r, { progress: 42, id: 'SABnzbd_nzo_1', active: true, message: 'Downloading', speed: 2202010, eta: 75 });
  r = await sabClients({ queue: [{ nzo_id: 'SABnzbd_nzo_1', percentage: '10', status: 'Queued', timeleft: '0:00:00' }] }).poll(usenet);
  assert.deepEqual([r.speed, r.eta, r.active], [null, null, false]);
  for (const status of ['Verifying', 'Repairing', 'Extracting', 'Moving', 'Running', 'Queued']) {
    r = await sabClients({ history: [{ nzo_id: 'SABnzbd_nzo_1', status }] }).poll(usenet);
    assert.deepEqual(r, { progress: 100, id: 'SABnzbd_nzo_1', active: false, post: true, message: 'SABnzbd: ' + status }, status);
  }
  assert.deepEqual(await sabClients({ history: [{ nzo_id: 'SABnzbd_nzo_1', status: 'Completed', storage: '/books/x' }] }).poll(usenet), { file: '/books/x' });
  assert.deepEqual(await sabClients({ history: [{ nzo_id: 'SABnzbd_nzo_1', status: 'Failed' }] }).poll(usenet), { failed: true });
});

test('qBittorrent: speed and time left while downloading; all there and being checked or moved is downloaded', async () => {
  const t = extra => ({ tags: 'omnibus-book-2', hash: 'h', progress: 0.5, amount_left: 10, state: 'downloading', dlspeed: 3000, eta: 120, ...extra });
  let r = await qbtClients(t()).poll(torrentJob);
  assert.deepEqual([r.progress, r.speed, r.eta, r.post], [50, 3000, 120, undefined]);
  r = await qbtClients(t({ state: 'stalledDL', dlspeed: 0, eta: 8640000 })).poll(torrentJob);
  assert.deepEqual([r.speed, r.eta], [null, null]);
  r = await qbtClients(t({ progress: 1, amount_left: 0, state: 'checkingUP' })).poll(torrentJob);
  assert.deepEqual(r, { progress: 100, id: 'h', active: false, post: true, message: 'qBittorrent: Checking files' });
  r = await qbtClients(t({ progress: 1, amount_left: 0, state: 'moving' })).poll(torrentJob);
  assert.equal(r.message, 'qBittorrent: Moving files');
  assert.deepEqual(await qbtClients(t({ progress: 1, amount_left: 0, state: 'uploading', content_path: '/books/y' })).poll(torrentJob), { file: '/books/y' });
});

test('GET /live asks the clients now for each job they are downloading, and writes nothing', async t => {
  const express = require('express');
  const Database = require('better-sqlite3');
  const { initBooksSchema } = require('./schema');
  const { registerBookDownloads } = require('./downloadRoutes');
  const db = new Database(':memory:'); initBooksSchema(db);
  const polls = [];
  const app = express(); app.use(express.json());
  registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), metadata: { lookup: { sources: {} }, afterScan() {} }, getSetting: () => null,
    clients: { poll: async job => { polls.push(job.id); return job.id === 'a' ? { progress: 42.4, message: 'Downloading', speed: 1000, eta: 9 } : job.id === 'b' ? { progress: 100, post: true, message: 'SABnzbd: Extracting' } : { file: '/x' }; } } });
  const add = (id, status, protocol) => db.prepare("INSERT INTO book_download_wanted (id, book, status, protocol, progress, due, updated, message) VALUES (?, ?, ?, ?, 5, 0, 0, '')").run(id, JSON.stringify({ id, title: id, authors: [] }), status, protocol);
  add('a', 'tracking', 'usenet'); add('b', 'tracking', 'torrent'); add('c', 'tracking', 'usenet'); add('d', 'wanted', null); add('e', 'tracking', 'anna');
  const server = app.listen(0); t.after(() => server.close());
  const live = await (await fetch(`http://127.0.0.1:${server.address().port}/api/book-downloads/live`)).json();
  assert.deepEqual(live, [{ id: 'a', progress: 42.4, message: 'Downloading', post: false, speed: 1000, eta: 9 }, { id: 'b', progress: 100, message: 'SABnzbd: Extracting', post: true, speed: null, eta: null },
    { id: 'c', progress: 100, post: true, message: 'Downloaded' }]);
  assert.deepEqual(polls.sort(), ['a', 'b', 'c'], "only the clients' jobs (not the direct source's, not waiting ones)");
  assert.equal(db.prepare("SELECT progress FROM book_download_wanted WHERE id='a'").get().progress, 5, 'nothing written');
});
