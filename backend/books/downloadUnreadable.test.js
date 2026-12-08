'use strict';
// A completed ebook whose own title and author cannot be read (2026-12-02; user: the right release, "book.epub has
// insufficient readable metadata", and nothing to confirm): kept for a person to confirm, and imported once confirmed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const ZipArchive = require('archiver').ZipArchive;
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createBookScanner } = require('./scanner');
const { importBook, reviewDirectory } = require('./downloadImport');

const book = { id: 'hardcover:1', title: 'Last Christmas: A Shadow of Fire Holiday Novella', authors: ['Sherrilyn Kenyon'], isbns: [], series: ['Shadows of Fire'], position: 1.5 };

const has = tool => { try { require('node:child_process').execFileSync(tool, ['-v'], { stdio: 'ignore' }); return true; } catch (e) { return e.code !== 'ENOENT'; } };
// A one-page PDF with a title and author in its info (as books.test.js builds one).
function pdfBytes(text, info = {}) {
  const stream = `BT /F1 12 Tf 20 350 Td (${text}) Tj ET`;
  const objs = [null, '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< ${info.title ? `/Title (${info.title}) ` : ''}${info.author ? `/Author (${info.author})` : ''} >>`];
  let out = '%PDF-1.4\n'; const offs = [];
  for (let i = 1; i < objs.length; i++) { offs[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const x = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offs.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return out;
}

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-unreadable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const library = path.join(root, 'library'), received = path.join(root, 'received');
  fs.mkdirSync(library); fs.mkdirSync(received);
  const db = new Database(path.join(root, 'test.db')); t.after(() => db.close()); initBooksSchema(db);
  const scanner = createBookScanner({ db, getRoot: () => library });
  const reviewDir = reviewDirectory(path.join(root, 'review'), book.id);
  const run = extra => importBook({ book, completed: received, getRoot: () => library, db, scanner, evidence: { selection: 'automatic' }, reviewDir, ...extra });
  return { root, library, received, db, reviewDir, run };
}
// An EPUB (a zip) whose package file is not well-formed: an "&" in the title, as careless EPUBs have.
async function brokenEpub(file) {
  const out = fs.createWriteStream(file), done = once(out, 'close'), zip = new ZipArchive();
  zip.pipe(out);
  zip.append('<container><rootfiles><rootfile full-path="meta.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  zip.append('<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fire & Ice</dc:title></metadata>', { name: 'meta.opf' });
  zip.append('<html><body><p>Chapter one.</p></body></html>', { name: 'chapter1.xhtml' });
  await zip.finalize(); await done;
}

test('an EPUB whose own title and author cannot be read is kept for a person, and imports once confirmed', async t => {
  const { library, received, db, reviewDir, run } = await setup(t);
  await brokenEpub(path.join(received, 'book.epub'));
  const refused = await run().then(() => null, e => e);
  assert.match(refused.message, /Could not verify “Last Christmas: A Shadow of Fire Holiday Novella” by Sherrilyn Kenyon\. book\.epub has no title or author that can be read\. Review the retained file before importing\./);
  assert.equal(refused.options.length, 1);
  const [file] = refused.options;
  assert.deepEqual({ filename: file.filename, title: file.title, authors: file.authors, format: file.format, unreadable: file.unreadable },
    { filename: 'book.epub', title: null, authors: [], format: 'epub', unreadable: true });
  assert.deepEqual(fs.readdirSync(library), [], 'nothing reaches the library before a person confirms');
  // Confirmed: the kept copy is imported under the wanted book's title and author.
  const id = await run({ completed: path.join(reviewDir, file.key), confirmed: file.key });
  const row = db.prepare('SELECT title, subtitle FROM books WHERE id=?').get(id);
  assert.equal([row.title, row.subtitle].filter(Boolean).join(': '), book.title);   // (the scanner keeps a subtitle apart)
  const copy = db.prepare('SELECT path FROM book_copies WHERE book_id=?').get(id);
  assert.match(path.basename(copy.path), /^Last Christmas\s+A Shadow of Fire Holiday Novella - Sherrilyn Kenyon\.epub$/);
  // A kept copy that changed since it was confirmed is refused.
  fs.appendFileSync(path.join(reviewDir, file.key), 'x');
  await assert.rejects(run({ completed: path.join(reviewDir, file.key), confirmed: file.key }), /The retained ebook has changed/);
});

test('a file that is not an ebook at all is not offered: a text file named .epub, a Kindle name without a Kindle header', async t => {
  const { received, run } = await setup(t);
  fs.writeFileSync(path.join(received, 'book.epub'), 'This is not a zip file. '.repeat(20));
  fs.writeFileSync(path.join(received, 'book.mobi'), Buffer.alloc(200, 1));
  const refused = await run().then(() => null, e => e);
  assert.equal(refused.options.length, 0);
  assert.match(refused.message, /book\.epub is not an EPUB: it is not a kind of file Omnibus knows \(480 bytes\) \(2 ebook files checked\)\. Nothing here can be imported: reject this release to try another, or inspect the completed download\./);
});

// User, 2026-12-02: "book.epub has no title or author that can be read. Inspect the completed download.", with nothing
// to confirm or turn down. A file is read as what it is, and the message says what it is when it is no ebook.
test('a PDF named book.epub is read as a PDF: verified by its own title, or kept for a person, and imported as a PDF', async t => {
  const { library, received, db, reviewDir, run } = await setup(t);
  if (!has('pdfinfo')) return t.skip('poppler (pdfinfo) is not installed here');
  const pdf = async (title, author) => pdfBytes('Page one.', { title, author });
  // Its own title and author are the wanted book's: imported at once, with the right ending.
  fs.writeFileSync(path.join(received, 'book.epub'), await pdf(book.title, 'Sherrilyn Kenyon'));
  const id = await run();
  assert.match(path.basename(db.prepare('SELECT path FROM book_copies WHERE book_id=?').get(id).path), /\.pdf$/);
  // Another title: kept for a person as a PDF, said to be named .epub; confirmed, it imports as a PDF.
  const other = await setup(t);
  fs.writeFileSync(path.join(other.received, 'book.epub'), await pdf('Scan 0042', ''));
  const refused = await other.run().then(() => null, e => e);
  assert.match(refused.message, /book\.epub is a PDF, named as an EPUB, and identifies itself as “Scan 0042”\. Review the retained file before importing\./);
  const [file] = refused.options;
  assert.deepEqual([file.filename, file.format, file.misnamed, /\.pdf$/.test(file.key)], ['book.epub', 'pdf', 'epub', true]);
  const second = await other.run({ completed: path.join(other.reviewDir, file.key), confirmed: file.key });
  assert.match(path.basename(other.db.prepare('SELECT path FROM book_copies WHERE book_id=?').get(second).path), /\.pdf$/);
});

test('what a file is that is no ebook is said: an error page, an archive', async t => {
  const page = await setup(t);
  fs.writeFileSync(path.join(page.received, 'book.epub'), '<!DOCTYPE html><html><body>404 Not Found</body></html>');
  const one = await page.run().then(() => null, e => e);
  assert.match(one.message, /book\.epub is not an EPUB: it is a web page, not a book \(often an error page from the source\) \(54 bytes\)\. Nothing here can be imported: reject this release/);
  assert.equal(one.options.length, 0);
  const rar = await setup(t);
  fs.writeFileSync(path.join(rar.received, 'book.mobi'), Buffer.concat([Buffer.from('Rar!\x1a\x07\x00'), Buffer.alloc(3000)]));
  assert.match((await rar.run().then(() => null, e => e)).message, /book\.mobi is not a Kindle file: it is a RAR archive \(2\.9 kB\)|book\.mobi is not a Kindle file: it is a RAR archive \(3 kB\)/);
});

// The release waiting at the import can be turned down (POST /:id/reject): not tried again, its job out of the
// client, kept copies gone, and the next release looked for.
test('rejecting the release waiting at the import marks it bad, clears it away and looks for another', async t => {
  const express = require('express');
  const { rankReleases } = require('./downloadClients');
  const { registerBookDownloads } = require('./downloadRoutes');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-reject-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const library = path.join(root, 'library'), received = path.join(root, 'received'), reviewRoot = path.join(root, 'review');
  fs.mkdirSync(library); fs.mkdirSync(received);
  fs.writeFileSync(path.join(received, 'book.epub'), '<!DOCTYPE html><html><body>404 Not Found</body></html>');
  const db = new Database(path.join(root, 'test.db')); t.after(() => db.close()); initBooksSchema(db);
  const moon = { id: '15', title: 'Moon Library', authors: ['Alex Smith'], isbns: [] };
  const hit = title => ({ title, indexer: 'Test', size: 123456, protocol: 'usenet', downloadUrl: 'https://example.invalid/' + encodeURIComponent(title) });
  let removed = 0, searches = 0;
  const app = express(); app.use(express.json());
  const worker = registerBookDownloads({ app, db, reviewRoot, startWorker: false, access: (req, res, next) => next(),
    metadata: { lookup: { sources: { hardcover: { search: async () => [{ ...moon, sourceId: moon.id, authors: [{ name: 'Alex Smith', role: 'author' }] }] } } }, afterScan() {} },
    scanner: createBookScanner({ db, getRoot: () => library }), getRoot: () => library, resolvePath: async () => received,
    clients: { search: async () => { searches++; return rankReleases(moon, [hit('Moon Library Alex Smith EPUB'), hit('Moon Library Alex Smith EPUB retail')]); }, prepare: async () => {},
      submit: async () => 'job-1', poll: async () => ({ file: '/client/books/received' }), remove: async () => { removed++; return true; } } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (suffix, method = 'GET', data, expected = 200) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + suffix, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data && JSON.stringify(data) });
    assert.equal(res.status, expected, suffix); return res.json();
  };
  const tick = async () => { db.exec('UPDATE book_download_wanted SET due=0'); await worker.tick(); };
  const [{ id }] = await call('/find?q=Moon');
  await call('/' + id + '/want', 'POST');
  for (let i = 0; i < 4 && (await call(''))[0].status !== 'import-review'; i++) await tick();
  const [waiting] = await call('');
  assert.equal(waiting.status, 'import-review');
  assert.match(waiting.message, /book\.epub is not an EPUB: it is a web page, not a book .* reject this release to try another/);
  const first = waiting.release_id;
  // A stale or missing release id is refused; the right one is accepted.
  await call('/' + id + '/reject', 'POST', { release: 'stale' }, 409);
  const done = await call('/' + id + '/reject', 'POST', { release: first });
  assert.equal(done.status, 'wanted');
  const [after] = await call('');
  assert.match(after.message, /You rejected this release\. Removed the job from SABnzbd\. Looking for another release\./);
  assert.equal(removed, 1);
  assert.deepEqual(db.prepare('SELECT release_id FROM book_download_bad WHERE wanted=?').all(id).map(r => r.release_id), [first]);
  assert.ok(!fs.existsSync(reviewRoot) || fs.readdirSync(reviewRoot).length === 0, 'no kept copies remain');
  // The next search takes the other release.
  await tick();
  const [next] = await call('');
  assert.notEqual(next.release_id, first);
  assert.ok(next.release_id);
  // Only a release waiting at the import can be rejected.
  await call('/' + id + '/reject', 'POST', { release: next.release_id }, 409);
  // The rejection outlasts the book leaving Wanted (2026-12-08), and the same release name from another indexer is
  // kept out too: the release list shows it set aside.
  assert.deepEqual(db.prepare('SELECT release_id, title_key FROM book_download_rejected WHERE wanted=?').all(id).map(r => r.release_id), [first]);
  db.exec("UPDATE book_download_wanted SET status='wanted'"); await call('/' + id, 'DELETE');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_download_bad WHERE wanted=?').get(id).n, 0);
  await call('/' + id + '/want', 'POST');
  const listed = await call('/' + id + '/releases?details=1');
  const shown = listed.rows.find(r => r.id === first);
  assert.ok(shown && shown.previouslyTried, 'the rejected release stays set aside');
  assert.ok(listed.rows.some(r => r.id !== first && !r.previouslyTried), 'other releases are still offered');
});

// User, 2026-12-02 (later): the file is a PDF that opens on disk, but the import could not read it, so nothing was kept.
test('a PDF whose pages cannot be counted is kept for a person, with why, and imports as a PDF once confirmed', async t => {
  for (const name of ['book.epub', 'book.pdf']) {
    const { library, received, db, reviewDir, run } = await setup(t);
    // It begins as a PDF and has nothing a PDF needs after that: poppler cannot read it.
    fs.writeFileSync(path.join(received, name), Buffer.concat([Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1'), Buffer.alloc(4000, 0x20)]));
    const refused = await run().then(() => null, e => e);
    assert.match(refused.message, name === 'book.epub'
      ? /book\.epub is a PDF, named as an EPUB, and could not be read as a PDF \(.+\)\. Review the retained file before importing\./
      : /book\.pdf could not be read as a PDF \(.+\)\. Review the retained file before importing\./, refused.message);
    const [file] = refused.options;
    assert.deepEqual([file.filename, file.format, file.unreadable, file.misnamed], [name, 'pdf', true, name === 'book.epub' ? 'epub' : undefined]);
    assert.deepEqual(fs.readdirSync(library), []);
    const id = await run({ completed: path.join(reviewDir, file.key), confirmed: file.key });
    assert.match(path.basename(db.prepare('SELECT path FROM book_copies WHERE book_id=?').get(id).path), /^Last Christmas.* - Sherrilyn Kenyon\.pdf$/);
    assert.equal(db.prepare('SELECT title FROM books WHERE id=?').get(id).title, 'Last Christmas');
  }
  // Named .pdf and not a PDF at all: still not offered.
  const { received, run } = await setup(t);
  fs.writeFileSync(path.join(received, 'book.pdf'), 'plain text, no PDF here. '.repeat(10));
  const none = await run().then(() => null, e => e);
  assert.equal(none.options.length, 0);
  assert.match(none.message, /book\.pdf is not a PDF: it is not a kind of file Omnibus knows/);
});
