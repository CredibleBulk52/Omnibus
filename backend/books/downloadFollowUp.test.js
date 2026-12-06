'use strict';
// After a download is imported (2026-11-30): the books pipeline is started, or queued behind a run already going, and
// each later step (lookup, AI review, filing, writing) is reported in the downloader's log and the main log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const express = require('express');
const ZipArchive = require('archiver').ZipArchive;
const { initBooksSchema } = require('./schema');
const { createBookScanner } = require('./scanner');
const { registerMetadataRoutes } = require('./metadataRoutes');
const { registerBookDownloads } = require('./downloadRoutes');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-follow-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const library = path.join(root, 'lib'), received = path.join(root, 'rx'); fs.mkdirSync(library); fs.mkdirSync(received);
  const db = new Database(':memory:'); initBooksSchema(db); db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const set = (k, v) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(k, v), get = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? null;
  set('books_enricher_since', '2020-01-01 00:00:00'); set('books_auto_write', '1');
  const lines = [];
  const logger = { info: (tag, msg) => lines.push(`${tag}: ${msg}`), warn: (tag, msg) => lines.push(`WARN ${tag}: ${msg}`), debug() {} };
  const scanner = createBookScanner({ db, logger, getRoot: () => library });
  const metadata = registerMetadataRoutes({ app: express(), db, dbDir: root, getSetting: get, setSetting: set, logger, requireAdmin: (q, s, n) => n(), getRoot: () => library, version: 't',
    rescan: () => scanner.scan(), rescanFolders: d => scanner.scanFolders(d), timers: false });
  return { db, library, received, logger, lines, scanner, metadata, get };
}
async function epub(dir, title) {
  const out = fs.createWriteStream(path.join(dir, 'b.epub')), z = new ZipArchive(); z.pipe(out);
  z.append('<container><rootfiles><rootfile full-path="meta.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  z.append(`<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>Alex Smith</dc:creator></metadata></package>`, { name: 'meta.opf' });
  await z.finalize(); await new Promise(r => out.on('close', r));
}

test('a new book that arrives during a metadata run is looked up when that run ends', async t => {
  const { library, lines, scanner, metadata } = setup(t);
  fs.writeFileSync(path.join(library, 'Moon Library - Alex Smith.epub'), 'x');
  await scanner.scan();
  const run = metadata.runFlow({ lookup: true, write: false, reason: 'manual' });
  assert.equal(metadata.afterScan(), 'queued');
  await run;
  for (let i = 0; i < 50 && lines.filter(l => l === 'books-metadata: Metadata run finished').length < 2; i++) await new Promise(r => setTimeout(r, 100));
  assert.ok(lines.includes('books-metadata: Looking up the new books that arrived during that run'), lines.join('\n'));
  assert.equal(lines.filter(l => l === 'books-metadata: Metadata run finished').length, 2);
});

test('an imported download reports the pipeline\'s steps in its log and the main log, then stops following', async t => {
  const { db, library, received, logger, lines, scanner, metadata, get } = setup(t);
  await epub(received, 'Moon Library');
  const book = { id: 'w1', title: 'Moon Library', authors: ['Alex Smith'], isbns: [], ids: { hardcover: '1' } };
  const w = registerBookDownloads({ app: express(), db, metadata, scanner, logger, getRoot: () => library, getSetting: get, access: (q, s, n) => n(), startWorker: false,
    resolvePath: async () => received, clients: { search: async () => [], prepare: async () => {}, submit: async () => 'x', poll: async () => ({ file: '/c/rx' }) } });
  db.prepare("INSERT INTO book_download_wanted (id,book,status,due,updated,protocol,token,submitted) VALUES ('w1',?,'tracking',0,0,'usenet','omnibus-book-x',?)").run(JSON.stringify(book), Date.now() - 1000);
  await w.tick();
  const id = db.prepare('SELECT book_id FROM book_download_wanted').get().book_id;
  assert.ok(id);
  // What a real run would do next (the sources are offline in tests).
  await new Promise(r => setTimeout(r, 300));
  db.prepare("UPDATE books SET looked_up_at=datetime('now'), metadata_status='settled', ai_enriched_at=datetime('now'), written_at=datetime('now') WHERE id=?").run(id);
  db.prepare("INSERT INTO book_ai_answers (book_id, kind, status, applied) VALUES (?, 'enrich', 'applied', '[\"year\",\"tags\"]')").run(id);
  db.prepare('UPDATE book_copies SET path=? WHERE book_id=?').run(path.join(library, 'Fiction/Alex Smith/Moon Library (2001).epub'), id);
  await w.tick(); await w.tick();
  const events = db.prepare('SELECT message FROM book_download_events ORDER BY seq').all().map(e => e.message);
  assert.deepEqual(events.slice(-6), ['Imported into your library.', 'Imported. Looking it up now.', 'Looked up: matched.', 'Reviewed by the AI: year, tags.',
    'Renamed and filed as ' + path.join('Fiction', 'Alex Smith', 'Moon Library (2001).epub') + '.', 'Metadata written into the files.']);
  assert.ok(lines.includes('books-download: Moon Library: Metadata written into the files.'));
  assert.equal(db.prepare('SELECT follow_until FROM book_download_wanted').get().follow_until, 0, 'no longer followed');
});
