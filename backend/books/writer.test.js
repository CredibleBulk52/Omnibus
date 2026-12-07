'use strict';
// Writing the standard record (writer.js): metadata.opf beside the book, inside the EPUB and the PDF, old
// Calibre / Audiobookshelf files deleted, and the scan reading it all back (2026-11-26).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ZipArchive = require('archiver').ZipArchive;
const yauzl = require('yauzl');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { readLibrary, applyCatalog } = require('./scanner');
const { createBookWriter, rewritePackage } = require('./writer');
const S = require('./sidecars');

const has = c => { try { execFileSync(c, ['-ver'], { stdio: 'ignore' }); return true; } catch (e) { return e.code !== 'ENOENT'; } };
async function epub(file, { title, author, extra = {} }) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const out = fs.createWriteStream(file), z = new ZipArchive();
  const done = new Promise((res, rej) => { out.on('close', res); z.on('error', rej); });
  z.pipe(out);
  z.append('application/epub+zip', { name: 'mimetype', store: true });
  z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="BookId" opf:scheme="uuid">urn:uuid:1234-abcd</dc:identifier><dc:title>${title}</dc:title><dc:creator opf:role="aut">${author}</dc:creator><dc:subject>junk tag</dc:subject><meta name="cover" content="cov"/></metadata>
    <manifest><item id="cov" href="images/front.jpg" media-type="image/jpeg"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`, { name: 'OEBPS/content.opf' });
  z.append('<html><body><p>Chapter one.</p></body></html>', { name: 'OEBPS/ch1.xhtml' });
  z.append(Buffer.alloc(300, 7), { name: 'OEBPS/images/front.jpg' });
  for (const [n, v] of Object.entries(extra)) z.append(v, { name: n });
  z.finalize(); await done;
}
const zipNames = file => new Promise((res, rej) => yauzl.open(file, { lazyEntries: true }, (e, z) => { if (e) return rej(e); const n = []; z.on('entry', x => { n.push(x); z.readEntry(); }); z.on('end', () => res(n)); z.readEntry(); }));
function pdfBytes(text) {
  const stream = `BT /F1 12 Tf 20 350 Td (${text}) Tj ET`;
  const objs = [null, '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n'; const offs = [];
  for (let i = 1; i < objs.length; i++) { offs[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const x = out.length;
  return out + `xref\n0 ${objs.length}\n0000000000 65535 f \n${offs.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}

test('write: sidecar, inside the EPUB and PDF, old files deleted, read back by the next scan', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-write-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cal = path.join(root, 'Adrian Tchaikovsky/Children of Memory (10)');
  await epub(path.join(cal, 'Children of Memory - Adrian Tchaikovsky.epub'), { title: 'Children of Memory (Children of Time 3)', author: 'Tchaikovsky, Adrian' });
  fs.writeFileSync(path.join(cal, 'metadata.opf'), '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Children of Memory</dc:title></metadata></package>');
  fs.writeFileSync(path.join(cal, 'metadata.json'), JSON.stringify({ title: 'Children of Memory', authors: ['Adrian Tchaikovsky'] }));
  fs.writeFileSync(path.join(cal, 'cover.jpg'), Buffer.alloc(100, 1));
  const shared = path.join(root, 'Papers');
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(path.join(shared, 'Armed Struggle - Richard English.pdf'), pdfBytes('Armed Struggle'));
  fs.writeFileSync(path.join(shared, 'Other Book - Some One.pdf'), pdfBytes('Other'));
  await epub(path.join(root, 'Locked/Locked Book - A Writer.epub'), { title: 'Locked Book', author: 'A Writer', extra: { 'META-INF/rights.xml': '<rights/>' } });

  const db = new Database(':memory:'); initBooksSchema(db);
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const id = title => db.prepare('SELECT id FROM books WHERE title = ?').get(title).id;
  // A settled record (as a lookup would leave it).
  const com = id('Children of Memory');
  db.prepare(`UPDATE books SET subtitle = 'A Novel of the Children of Time', first_published = 2022, publisher = 'Tor', language = 'en', genres = '["Space Opera","Science Fiction"]',
    kind = 'fiction', audience = 'adult', metadata_status = 'settled', isbn = '9781529087208', field_sources = json_set(field_sources, '$.subtitle', 'hardcover') WHERE id = ?`).run(com);
  db.prepare("INSERT INTO book_identifiers VALUES (?, 'isbn', '9781529087208'), (?, 'hardcover', '77')").run(com, com);
  db.prepare('INSERT INTO book_series (id, name) VALUES (?, ?)').run('s1', 'Children of Time');
  db.prepare("INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort) VALUES (?, 's1', '3', 3)").run(com);
  db.prepare("UPDATE book_series_entries SET series_id = 's1' WHERE book_id = ?").run(com);

  // Additional tags (2026-12-07, tagging v2): the classifier's are written; terms carried over from the scheme are not.
  const ET = require('./extraTags');
  ET.ensure(db);
  db.prepare("INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES (?, 'Uplift', 3, 'classifier'), (?, 'Spiders', 2, 'classifier'), (?, 'Adventure', 2, 'scheme')").run(com, com, com);
  const W = createBookWriter({ db, getRoot: () => root });
  const plan = W.plan(com);
  assert.match(plan.opf, /<meta name="omnibus:extra_tags" content="\[\{&quot;term&quot;:&quot;Uplift&quot;,&quot;weight&quot;:3\},\{&quot;term&quot;:&quot;Spiders&quot;,&quot;weight&quot;:2\}\]"\/>/);
  assert.equal(path.basename(plan.sidecar), 'metadata.opf'); assert.equal(plan.alone, true);
  assert.deepEqual(plan.delete.map(p => path.basename(p)), ['metadata.json']);   // metadata.opf is replaced, not deleted
  assert.match(plan.opf, /<meta name="omnibus:subtitle" content="A Novel of the Children of Time"\/>/);
  assert.match(plan.opf, /<reference type="cover" title="Cover" href="cover.jpg"\/>/);
  const res = await W.write(com);
  assert.deepEqual(res.errors, []);
  assert.ok(!fs.existsSync(path.join(cal, 'metadata.json')), 'Audiobookshelf file deleted');
  assert.ok(fs.existsSync(path.join(cal, 'cover.jpg')), 'cover kept');
  const side = await S.readSidecarOpf(path.join(cal, 'metadata.opf'));
  assert.deepEqual(side.extraTags, [{ term: 'Uplift', weight: 3 }, { term: 'Spiders', weight: 2 }]);
  assert.equal(side.title, 'Children of Memory'); assert.equal(side.subtitle, 'A Novel of the Children of Time'); assert.equal(side.series, 'Children of Time'); assert.equal(side.seriesIndex, '3');
  // Inside the EPUB: new metadata, the unique identifier kept, mimetype first and stored, nothing lost.
  const ep = path.join(cal, 'Children of Memory - Adrian Tchaikovsky.epub');
  const inner = await S.readEpub(ep);
  assert.equal(inner.title, 'Children of Memory'); assert.deepEqual(inner.authors.map(a => a.name), ['Adrian Tchaikovsky']); assert.equal(inner.coverEntry, 'OEBPS/images/front.jpg');
  const names = await zipNames(ep);
  assert.equal(names[0].fileName, 'mimetype'); assert.equal(names[0].compressionMethod, 0); assert.equal(names.length, 5);
  assert.ok(!fs.readdirSync(cal).some(n => /omnibus-tmp/.test(n)));

  // A book sharing its folder gets "<file>.opf"; the other book in the folder is untouched.
  const as = id('Armed Struggle');
  db.prepare("UPDATE books SET subtitle = 'The History of the IRA', metadata_status = 'settled' WHERE id = ?").run(as);
  const r2 = await W.write(as);
  assert.equal(path.basename(r2.sidecar), 'Armed Struggle - Richard English.opf');
  if (has('exiftool') && has('pdfinfo')) {
    assert.deepEqual(r2.errors, []);
    assert.match(execFileSync('pdfinfo', [path.join(shared, 'Armed Struggle - Richard English.pdf')]).toString(), /Title:\s+Armed Struggle: The History of the IRA/);
  } else t.diagnostic('exiftool/pdfinfo not installed: PDF writing not checked');
  assert.equal(fs.readFileSync(path.join(shared, 'Other Book - Some One.pdf'), 'utf8'), pdfBytes('Other'));

  // A protected EPUB is left as it is (sidecar only).
  const r3 = await W.write(id('Locked Book'));
  assert.deepEqual(r3.skipped, ['Locked Book - A Writer.epub: protected (DRM)']);

  // The next scan reads it all back: same ids, the written fields, the per-book .opf.
  applyCatalog(db, await readLibrary(root), { root, runId: 2 });
  const b = db.prepare('SELECT * FROM books WHERE id = ?').get(com);
  assert.equal(b.subtitle, 'A Novel of the Children of Time'); assert.equal(b.first_published, 2022); assert.equal(b.kind, 'fiction');
  assert.equal(db.prepare('SELECT subtitle FROM books WHERE id = ?').get(as).subtitle, 'The History of the IRA');
  assert.ok(db.prepare("SELECT 1 FROM book_identifiers WHERE book_id = ? AND scheme = 'hardcover'").get(com));
  // A fresh catalogue built from the files alone gets the record too.
  const db2 = new Database(':memory:'); initBooksSchema(db2); ET.ensure(db2);
  applyCatalog(db2, await readLibrary(root), { root, runId: 1 });
  const fresh = db2.prepare("SELECT * FROM books WHERE title = 'Children of Memory'").get();
  assert.deepEqual(ET.termsOf(db2, fresh.id).map(x => `${x.term}:${x.weight}:${x.source}`), ['Uplift:3:file', 'Spiders:2:file'], 'additional tags come back from the file');
  assert.equal(fresh.subtitle, 'A Novel of the Children of Time'); assert.equal(fresh.publisher, 'Tor');
  assert.deepEqual(db2.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').get(fresh.id), { name: 'Children of Time', position: '3' });
});

test('writer refuses paths outside the books folder; EPUB 3 packages get collection metadata', async t => {
  const pkg = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">urn:isbn:9780316129084</dc:identifier><meta refines="#pub-id" property="identifier-type">15</meta><dc:title>Old</dc:title><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta></metadata></package>`;
  const out = rewritePackage(pkg, { title: 'Leviathan Wakes', people: [{ name: 'James S. A. Corey', role: 'author' }], identifiers: [{ scheme: 'isbn', value: '9780316129084' }], genres: ['Space Opera'], tags: [],
    series: 'The Expanse', seriesIndex: '1', sources: {}, locked: [], sortTitle: 'leviathan wakes' });
  assert.match(out, /<dc:identifier id="pub-id">urn:isbn:9780316129084<\/dc:identifier>/);
  assert.equal((out.match(/9780316129084/g) || []).length, 1, 'the unique identifier is not repeated');
  assert.match(out, /<meta property="belongs-to-collection" id="omnibus-series">The Expanse<\/meta>/);
  assert.match(out, /property="group-position">1</); assert.ok(!/2020-01-01/.test(out), 'dcterms:modified updated');
  assert.equal((out.match(/dcterms:modified/g) || []).length, 1);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-root-')), elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-else-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(elsewhere, { recursive: true, force: true }); });
  const db = new Database(':memory:'); initBooksSchema(db);
  db.prepare("INSERT INTO books (id, title, genres) VALUES ('x', 'X', '[]')").run();
  fs.writeFileSync(path.join(elsewhere, 'X.pdf'), '%PDF');
  db.prepare("INSERT INTO book_copies (id, book_id, format, path) VALUES ('c', 'x', 'pdf', ?)").run(path.join(elsewhere, 'X.pdf'));
  await assert.rejects(createBookWriter({ db, getRoot: () => root }).write('x'), /outside the books folder/);
  assert.ok(!fs.existsSync(path.join(elsewhere, 'metadata.opf')));
});

test("a book alone in an author's folder gets <file>.opf, not metadata.opf; a title folder gets metadata.opf", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-side-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Neal Asher'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Neal Asher/Dark Agent.mobi'), 'mobi');
  fs.writeFileSync(path.join(root, 'Neal Asher/cover.jpg'), 'x');
  fs.mkdirSync(path.join(root, 'Mira Okafor/The Salt Archive (12)'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Mira Okafor/The Salt Archive (12)/The Salt Archive - Mira Okafor.mobi'), 'mobi');
  const db = new Database(':memory:'); initBooksSchema(db);
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const W = createBookWriter({ db, getRoot: () => root });
  const plan = title => W.plan(db.prepare('SELECT id FROM books WHERE title = ?').get(title).id);
  const da = plan('Dark Agent');
  assert.equal(path.basename(da.sidecar), 'Dark Agent.opf'); assert.equal(da.alone, false);
  assert.doesNotMatch(da.opf, /cover\.jpg/, "the author folder's cover.jpg is not this book's");
  assert.equal(path.basename(plan('The Salt Archive').sidecar), 'metadata.opf');
});

test('a write already going for a book is shared, not started twice (2026-11-27)', async t => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const Database = require('better-sqlite3');
  const { initBooksSchema } = require('./schema');
  const { readLibrary, applyCatalog } = require('./scanner');
  const { createBookWriter } = require('./writer');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-w2-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Ann Leckie')); fs.writeFileSync(path.join(root, 'Ann Leckie', 'Ancillary Justice.mobi'), 'not a real kindle file');
  const db = new Database(':memory:'); initBooksSchema(db);
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const id = db.prepare('SELECT id FROM books').get().id;
  let logged = 0;
  const W = createBookWriter({ db, getRoot: () => root, logger: { info: (a, m) => { if (/Metadata written/.test(m)) logged++; }, warn() {} } });
  const [a, b] = await Promise.all([W.write(id), W.write(id)]);
  assert.equal(a, b); assert.equal(logged, 1);
  await W.write(id);
  assert.equal(logged, 2, 'a later write is a new one');
});
