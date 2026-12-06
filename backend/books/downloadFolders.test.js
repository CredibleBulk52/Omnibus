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

// No folder chosen (2026-12-06): worked out from where the client saves, when Omnibus can see it there.
test('with no folder chosen, the client\'s own folder is found under /downloads', () => {
  const { autoLocal } = require('./downloadSettings');
  assert.equal(autoLocal('/downloads/shelfmark-book', {}), '/downloads/shelfmark-book', 'a client in Docker with the same /downloads');
  assert.equal(autoLocal('D:\\Downloads\\Complete\\shelfmark', { DOWNLOADS_HOST_PATH: 'D:/Downloads' }), '/downloads/Complete/shelfmark', 'qBittorrent on Windows');
  assert.equal(autoLocal('d:/downloads/x', { DOWNLOADS_HOST_PATH: 'D:\\Downloads\\' }), '/downloads/x');
  assert.equal(autoLocal('E:\\Torrents\\books', { DOWNLOADS_HOST_PATH: 'D:/Downloads' }), null, 'outside Downloads: not guessed');
  assert.equal(autoLocal('/data/books', {}), null);
  assert.equal(autoLocal('/downloads/../etc', {}), null);
  // A guess Omnibus cannot see is not used; a separate .env mount comes first.
  const none = bookMapping('torrent', () => null, { DOWNLOADS_HOST_PATH: 'D:/Downloads', BOOKS_QBT_CLIENT_DIR: 'D:\\Downloads\\nowhere-' + process.pid });
  assert.deepEqual([none.mount, none.auto], ['/book-downloads/qbt', false]);
  const sep = bookMapping('usenet', () => null, { BOOKS_SAB_HOST_DIR: 'D:/sab' });
  assert.deepEqual([sep.mount, sep.host, sep.auto], ['/book-downloads/sab', 'D:/sab', false]);
});
