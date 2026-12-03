'use strict';
// A completed ebook whose own title and author cannot be read (2026-12-02; user: the right release, "book.epub has
// insufficient readable metadata", and nothing to confirm): kept for a person to confirm, and imported once confirmed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const archiver = require('archiver');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createBookScanner } = require('./scanner');
const { importBook, reviewDirectory } = require('./downloadImport');

const book = { id: 'hardcover:1', title: 'Last Christmas: A Shadow of Fire Holiday Novella', authors: ['Sherrilyn Kenyon'], isbns: [], series: ['Shadows of Fire'], position: 1.5 };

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
  const out = fs.createWriteStream(file), done = once(out, 'close'), zip = archiver('zip');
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
  assert.match(refused.message, /has no title or author that can be read \(2 ebook files checked\)\. Inspect the completed download\./);
});
