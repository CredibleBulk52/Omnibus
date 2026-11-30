'use strict';
// The one-time Books transfer from the test server to live (transfer.js, 2026-11-30).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { exportBooks, importBooks } = require('./transfer');

function omnibus(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new Database(path.join(dir, 'omnibus.db'));
  initBooksSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS book_download_wanted (id TEXT PRIMARY KEY, book TEXT, status TEXT, token TEXT)`);
  return db;
}

test('Books transfer: export from test, import into an unused live Books side', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-transfer-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // Test: two libraries, one book with a file and a cover, settings of every sort, a finished download.
  const testDir = path.join(tmp, 'test'), testRoot = path.join(tmp, 'test-books');
  const src = omnibus(testDir);
  src.exec(`INSERT INTO book_libraries (id, name, folder, kind) VALUES ('bl_t1', 'Fiction', 'Fiction', 'fiction'), ('bl_t2', 'Nonfiction', 'Nonfiction', 'nonfiction');
    INSERT INTO books (id, title, library_id, library_pin) VALUES ('bk_1', 'Red Dragon', 'bl_t1', 'bl_t1'), ('bk_2', 'Armed Struggle', 'bl_t2', NULL);
    INSERT INTO book_people (id, name) VALUES ('p_1', 'Thomas Harris');
    INSERT INTO book_credits (book_id, person_id, role) VALUES ('bk_1', 'p_1', 'author');`);
  src.prepare('INSERT INTO book_copies (id, book_id, format, path) VALUES (?, ?, ?, ?)').run('c_1', 'bk_1', 'epub', '/books/Fiction/Thomas Harris/Red Dragon (1981).epub');
  src.prepare('INSERT INTO book_copies (id, book_id, format, path) VALUES (?, ?, ?, ?)').run('c_2', 'bk_2', 'epub', '/books/Nonfiction/Richard English/Armed Struggle (2003).epub');
  const set = src.prepare('INSERT INTO settings VALUES (?, ?)');
  for (const [k, v] of [['books_series_v4', '1'], ['books_folder_series', '{author}/{series}'], ['books_auto_lookup', '1'], ['books_auto_write', '1'],
    ['books_sab_client_dir', '/downloads/shelfmark-book'], ['books_libgen_url', 'https://example.invalid'], ['books_api_key', 'x'], ['books_enricher_since', '2026-11-01 00:00:00'],
    ['hardcover_api_token', 'secret'], ['comics_thing', 'y']]) set.run(k, v);
  src.prepare('INSERT INTO book_download_wanted VALUES (?, ?, ?, ?)').run('hc_1', JSON.stringify({ title: 'Red Dragon' }), 'imported', 'omnibus-book-1');
  fs.mkdirSync(path.join(testDir, 'book-covers')); fs.writeFileSync(path.join(testDir, 'book-covers', 'bk_1-a.jpg'), 'jpg');

  // A download in progress stops the export.
  src.prepare('INSERT INTO book_download_wanted VALUES (?, ?, ?, ?)').run('hc_2', JSON.stringify({ title: 'Hannibal' }), 'tracking', 'omnibus-book-2');
  assert.throws(() => exportBooks(src, path.join(tmp, 'busy'), { dbDir: testDir, root: '/books' }), /Hannibal: tracking/);
  src.prepare("DELETE FROM book_download_wanted WHERE id='hc_2'").run();

  const out = path.join(tmp, 'transfer');
  const exported = exportBooks(src, out, { dbDir: testDir, root: '/books' });
  assert.equal(exported.counts.books, 2); assert.equal(exported.covers, 1);
  assert.deepEqual(exported.settings.sort(), ['books_folder_series', 'books_series_v4'], 'no keys, switches, client folders or direct sources');
  assert.throws(() => exportBooks(src, out, { dbDir: testDir }), /not empty/);

  // Live: libraries set up by hand (other ids), books folder mounted somewhere else, files copied.
  const liveDir = path.join(tmp, 'live'), liveRoot = path.join(tmp, 'live-books');
  const live = omnibus(liveDir);
  live.prepare("INSERT INTO settings VALUES ('books_auto_lookup', '0')").run();
  live.exec("INSERT INTO book_libraries (id, name, folder, kind) VALUES ('bl_L1', 'Fiction', 'fiction', 'fiction')");
  // Nonfiction has no library on live yet, and the files are not there yet.
  assert.throws(() => importBooks(live, out, { dbDir: liveDir, root: liveRoot }), e => /folder "Nonfiction"/.test(e.message) && /not there/.test(e.message));
  live.exec("INSERT INTO book_libraries (id, name, folder, kind) VALUES ('bl_L2', 'Nonfiction', 'Nonfiction', 'nonfiction')");
  for (const p of ['Fiction/Thomas Harris/Red Dragon (1981).epub', 'Nonfiction/Richard English/Armed Struggle (2003).epub']) {
    fs.mkdirSync(path.dirname(path.join(liveRoot, p)), { recursive: true }); fs.writeFileSync(path.join(liveRoot, p), 'epub');
  }
  // Dry run: the plan, nothing written.
  const plan = importBooks(live, out, { dbDir: liveDir, root: liveRoot });
  assert.equal(plan.tables.books, 2); assert.deepEqual(plan.missing, []);
  assert.equal(live.prepare('SELECT COUNT(*) AS n FROM books').get().n, 0);
  assert.equal(plan.switches.books_auto_lookup, '1');
  // Apply.
  const done = importBooks(live, out, { dbDir: liveDir, root: liveRoot, apply: true });
  assert.equal(done.applied, true); assert.equal(done.covers, 1);
  assert.deepEqual(live.prepare('SELECT id, library_id, library_pin FROM books ORDER BY id').all(),
    [{ id: 'bk_1', library_id: 'bl_L1', library_pin: 'bl_L1' }, { id: 'bk_2', library_id: 'bl_L2', library_pin: null }]);
  assert.equal(live.prepare("SELECT path FROM book_copies WHERE id='c_1'").get().path, liveRoot + '/Fiction/Thomas Harris/Red Dragon (1981).epub');
  assert.equal(live.prepare('SELECT COUNT(*) AS n FROM book_credits').get().n, 1);
  assert.equal(live.prepare("SELECT status FROM book_download_wanted WHERE id='hc_1'").get().status, 'imported');
  const settings = Object.fromEntries(live.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
  assert.equal(settings.books_series_v4, '1'); assert.equal(settings.books_folder_series, '{author}/{series}');
  assert.equal(settings.books_auto_lookup, '0', 'live switches kept');
  assert.equal(settings.hardcover_api_token, undefined); assert.equal(settings.books_sab_client_dir, undefined);
  assert.ok(settings.books_enricher_since > '2026-11-01 00:00:00', 'AI review of new imports counts from the transfer');
  assert.ok(fs.existsSync(path.join(liveDir, 'book-covers', 'bk_1-a.jpg')));
  // Once only.
  assert.throws(() => importBooks(live, out, { dbDir: liveDir, root: liveRoot, apply: true }), /already has books rows/);
  src.close(); live.close();
});
