'use strict';
// Folder picker for settings (folderBrowser.js, 2026-11-30).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFolderBrowser, rootsFromMountinfo } = require('./folderBrowser');

test('the shared folders are the container\'s mounts, minus the system, the app, its data and logs', () => {
  const info = [
    '1 0 0:1 / / rw,relatime - overlay overlay rw',
    '2 1 0:2 / /proc rw,nosuid - proc proc rw',
    '3 1 0:3 /x /etc/hosts rw,relatime - ext4 /dev/sda rw',
    '4 1 0:4 /data /appdata rw,relatime - ext4 /dev/sda rw',
    '5 1 0:5 /logs /logs rw,relatime - 9p drvfs rw',
    '6 1 0:6 /Comics /comics ro,relatime - 9p drvfs rw',
    '7 1 0:7 /Book /books rw,relatime - 9p drvfs rw',
    '8 1 0:8 /sab /book-downloads/sab ro,relatime - 9p drvfs rw',
    '9 1 0:9 /m /my\\040media rw,relatime - 9p drvfs rw',
  ].join('\n');
  assert.deepEqual(rootsFromMountinfo(info), [
    { path: '/book-downloads/sab', writable: false }, { path: '/books', writable: true }, { path: '/comics', writable: false }, { path: '/my media', writable: true }]);
});

test('browsing stays inside a shared folder: no parents, no other folders, no symlinks out; folders only', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'folders-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const media = path.join(tmp, 'media'), secret = path.join(tmp, 'private');
  for (const d of [path.join(media, 'Comics', 'DC'), path.join(media, 'Books'), path.join(media, '.hidden'), secret]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(media, 'notes.txt'), 'x');
  fs.symlinkSync(secret, path.join(media, 'escape'));
  const browser = createFolderBrowser({ mountinfo: () => '', fallback: [media, path.join(tmp, 'missing')] });
  assert.deepEqual(browser.browse('').roots.map(r => r.path), [media], 'only folders that exist');
  const top = browser.browse(media);
  assert.deepEqual(top.dirs.map(d => d.name), ['Books', 'Comics'], 'no files, hidden folders or symlinks');
  assert.equal(top.parent, null); assert.equal(top.root, media); assert.equal(top.writable, true);
  const dc = browser.browse(path.join(media, 'Comics'));
  assert.equal(dc.parent, media); assert.deepEqual(dc.dirs, [{ name: 'DC', path: path.join(media, 'Comics', 'DC') }]);
  for (const bad of [tmp, secret, path.join(media, '..', 'private'), path.join(media, 'escape')])
    assert.throws(() => browser.browse(bad), e => e.status === 403, bad);
  assert.throws(() => browser.browse(path.join(media, 'nope')), e => e.status === 404);
  assert.throws(() => browser.browse({ path: media }), e => e.status === 400);
});

test('the whole drive at /host (Settings › Folders) is not listed among the shared folders', () => {
  const dirs = { '/host': ['Comics'], '/media': [] };
  const fileSystem = { ...fs, statSync: p => { if (p in dirs) return { isDirectory: () => true }; throw new Error('missing'); } };
  const browser = createFolderBrowser({ fileSystem, mountinfo: () => '1 1 0:1 / /host ro,relatime - x x ro\n2 1 0:2 / /media rw,relatime - x x rw\n' });
  assert.deepEqual(browser.browse('').roots.map(r => r.path), ['/media']);
});
