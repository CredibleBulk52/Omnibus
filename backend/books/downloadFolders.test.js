'use strict';
// Where Omnibus reads a client's finished downloads (2026-12-02; user: browse for it instead of a new Docker mount).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { bookMapping, validateSetting } = require('./downloadSettings');
const { completedPath } = require('./downloadImport');

test('a download folder chosen in the app: inside /downloads or /book-downloads only; it replaces the Docker mount; the client path maps under it', async t => {
  assert.equal(validateSetting('books_sab_local_dir', '/downloads/shelfmark-book/'), '/downloads/shelfmark-book');
  assert.equal(validateSetting('books_qbt_local_dir', ''), '', 'empty: back to the Docker mount');
  for (const bad of ['/appdata', 'downloads/x', '/downloads/../appdata', '/book-downloadsX']) assert.throws(() => validateSetting('books_sab_local_dir', bad), /inside \/downloads/);
  const none = bookMapping('usenet', () => null, { BOOKS_SAB_HOST_DIR: 'D:/x' });
  assert.deepEqual([none.mount, none.host, none.chosen], ['/book-downloads/sab', 'D:/x', false]);
  // A chosen folder (a temporary one stands in for /downloads/Complete/shelfmark): a qBittorrent path on Windows maps under it.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bk-dl-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'Thomas Harris - Red Dragon'));
  await fs.writeFile(path.join(root, 'Thomas Harris - Red Dragon', 'Red Dragon.epub'), 'x');
  const settings = { books_qbt_local_dir: root, books_qbt_client_dir: 'D:\\Downloads\\Complete\\shelfmark' };
  const get = k => settings[k] || null;
  const m = bookMapping('torrent', get, {});
  assert.deepEqual([m.mount, m.host, m.chosen], [root, '', true]);
  const file = await completedPath('torrent', 'D:\\Downloads\\Complete\\shelfmark\\Thomas Harris - Red Dragon\\Red Dragon.epub', {}, get);
  assert.equal(file, await fs.realpath(path.join(root, 'Thomas Harris - Red Dragon', 'Red Dragon.epub')));
  await assert.rejects(completedPath('torrent', 'D:\\Downloads\\Complete\\other\\x.epub', {}, get), /outside its configured/);
});
