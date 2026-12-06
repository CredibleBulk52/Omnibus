'use strict';
// Folders from Settings (storage.js and scripts/storage-compose.cjs, 2026-12-05).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const S = require('./storage');

test('host paths: a folder picked under /host, and the folders docker inspect reports', () => {
  assert.equal(S.hostPathOf('D:/', '/host/Comics'), 'D:/Comics');
  assert.equal(S.hostPathOf('D:\\', '/host/Media/Audio Books'), 'D:/Media/Audio Books');
  assert.equal(S.hostPathOf('D:/', '/comics'), null);
  assert.equal(S.hostPathOf('D:/', '/host/../etc'), null);
  assert.equal(S.hostFromInspect('/run/desktop/mnt/host/d/Comics'), 'D:/Comics');
  assert.equal(S.hostFromInspect('D:\\Books'), 'D:/Books');
  assert.equal(S.hostFromInspect('/mnt/comics'), '/mnt/comics');
});

test('the first deploy fills storage.json from the mounts in use (not the empty folders beside compose); the override mounts each folder where it was', () => {
  const mounts = [
    { Type: 'bind', Source: '/run/desktop/mnt/host/d/Comics', Destination: '/comics' },
    { Type: 'bind', Source: '/run/desktop/mnt/host/d/Books', Destination: '/books' },
    { Type: 'bind', Source: '/run/desktop/mnt/host/d/Docker/omnibus/audiobooks', Destination: '/audiobooks' },
    { Type: 'bind', Source: '/run/desktop/mnt/host/d/Downloads', Destination: '/downloads' },
    { Type: 'volume', Name: 'omnibus_omnibus-data', Destination: '/appdata' },
  ];
  const seeded = S.seedFromMounts(mounts, { repo: 'D:\\Docker\\omnibus' });
  assert.deepEqual(Object.fromEntries(Object.entries(seeded.folders).map(([k, v]) => [k, v.host])), { comics: 'D:/Comics', downloads: 'D:/Downloads', books: 'D:/Books' });
  const y = S.composeOverride({ folders: { ...seeded.folders, audiobooks: { host: 'D:/AudioBooks' } } });
  assert.match(y, /^services:\n  omnibus:\n    volumes:/m);
  assert.match(y, /- "D:\/Comics:\/comics"\n/);
  assert.match(y, /- "D:\/AudioBooks:\/audiobooks"\n/);   // writable: an audiobook can be deleted (2026-12-06)
  assert.equal(S.composeOverride({ folders: {} }), '');
});

test('the deploy script: seeds once from stdin, prints the override, marks it applied', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  const run = (args, input = '') => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'storage-compose.cjs'), ...args],
    { input, env: { ...process.env, DB_PATH: path.join(dir, 'omnibus.db') } }).toString();
  const out = run(['--seed', '--repo', 'D:/Docker/omnibus'], JSON.stringify([{ Type: 'bind', Source: 'D:\\Comics', Destination: '/comics' }]));
  assert.match(out, /"D:\/Comics:\/comics"/);
  // Seeded once: a second run ignores stdin.
  assert.match(run(['--seed'], JSON.stringify([{ Type: 'bind', Source: 'E:\\Other', Destination: '/comics' }])), /"D:\/Comics:\/comics"/);
  run(['--applied']);
  assert.ok(S.read(dir).applied);
});

test('Settings › Folders: a pick under /host is kept with its drive path; other paths are refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  const routes = {};
  const app = { get: (p, mw, fn) => { routes['GET ' + p] = fn; }, put: (p, mw, fn) => { routes['PUT ' + p] = fn; } };
  S.registerStorage({ app, requireAdmin: null, dataDir: dir, hostRoot: 'D:/' });
  const call = (k, body) => new Promise(resolve => { const res = { code: 200, status(c) { this.code = c; return this; }, json(v) { resolve({ code: this.code, body: v }); } }; routes[k]({ body }, res); });
  let r = await call('PUT /api/admin/storage', { folders: { comics: '/books' } });
  assert.equal(r.code, 400);
  r = await call('GET /api/admin/storage');
  assert.equal(r.body.roles.length, S.ROLES.length);
  assert.equal(r.body.roles.find(x => x.id === "book_qbt"), undefined);
});

test('the host folders shown in the app come from Settings when .env is gone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stor-'));
  S.write(dir, { version: 1, folders: { comics: { host: 'D:/Comics' }, books: { host: 'D:/Books' } } });
  const env = { BOOKS_SAB_HOST_DIR: 'D:/sab' };
  assert.deepEqual(S.hostEnvFromStorage(dir, env), ['COMICS_HOST_PATH', 'BOOKS_HOST_PATH']);
  assert.deepEqual(env, { BOOKS_SAB_HOST_DIR: 'D:/sab', COMICS_HOST_PATH: 'D:/Comics', BOOKS_HOST_PATH: 'D:/Books' });
  // The separate ebook download folders are chosen in Download folders now, not here (2026-12-06).
  assert.ok(!S.ROLES.some(r => r.target.startsWith('/book-downloads')));
});
