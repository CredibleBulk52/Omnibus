'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createDownloadAccess } = require('./downloadAccess');

function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT NOT NULL DEFAULT 'user')");
  const add = db.prepare('INSERT INTO users (id, username, role) VALUES (?, ?, ?)');
  add.run('a', 'admin', 'admin'); add.run('d', 'downloader', 'user'); add.run('r', 'reader', 'user');
  const settings = {};
  const access = createDownloadAccess({ db, getSetting: k => settings[k] });
  db.prepare('UPDATE users SET can_download = 1 WHERE id = ?').run('d');
  return { db, settings, ...access };
}
const admin = { sub: 'a', role: 'admin' }, downloader = { sub: 'd', role: 'user' }, reader = { sub: 'r', role: 'user' };

test('while downloads are open to all, every user may download, marked or not', t => {
  const { settings, mayDownload } = fixture(t);
  for (const value of [undefined, 'false']) {
    settings.download_manager_admin_only = value;
    assert.deepEqual([admin, downloader, reader].map(mayDownload), [true, true, true]);
  }
});

test('while downloads are limited, admins and the users an admin marked may download; other users may not', t => {
  const { db, settings, mayDownload } = fixture(t);
  settings.download_manager_admin_only = 'true';
  assert.deepEqual([admin, downloader, reader].map(mayDownload), [true, true, false]);
  // The mark is read each time: taking it away, or giving it, needs no new sign-in.
  db.prepare('UPDATE users SET can_download = 0 WHERE id = ?').run('d');
  db.prepare('UPDATE users SET can_download = 1 WHERE id = ?').run('r');
  assert.deepEqual([downloader, reader].map(mayDownload), [false, true]);
});

test('no user, an unknown user and a role claimed without an account get nothing while downloads are limited', t => {
  const { settings, mayDownload } = fixture(t);
  settings.download_manager_admin_only = 'true';
  assert.deepEqual([null, undefined, {}, { sub: 'gone', role: 'user' }, { role: 'user' }].map(mayDownload), [false, false, false, false, false]);
});

test('the mark is added to an existing users table once, off for everyone already there', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT NOT NULL DEFAULT 'user'); INSERT INTO users (id, username) VALUES ('u', 'someone')");
  createDownloadAccess({ db, getSetting: () => 'true' });
  const again = createDownloadAccess({ db, getSetting: () => 'true' });   // a second start changes nothing
  assert.equal(db.prepare('SELECT can_download FROM users').get().can_download, 0);
  assert.equal(again.mayDownload({ sub: 'u', role: 'user' }), false);
});
