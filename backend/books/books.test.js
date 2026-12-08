'use strict';
// Books side, phase 1a (2026-11-25): names, sidecars, EPUB metadata, the scan and the routes, on a small
// library laid out like D:\Books (claude/BOOKS_DESIGN.md "Survey of the current folders").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const ZipArchive = require('archiver').ZipArchive;
const sharp = require('sharp');
const Database = require('better-sqlite3');
const express = require('express');
const N = require('./names');
const S = require('./sidecars');
const { readLibrary, applyCatalog, createBookScanner, bookIdFor } = require('./scanner');
const { initBooksSchema } = require('./schema');

// The user's own metadata.opf for Children of Memory (Calibre 8.16.2), trimmed.
const OPF = `<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier opf:scheme="calibre" id="calibre_id">10</dc:identifier>
    <dc:identifier opf:scheme="uuid" id="uuid_id">f9334123-11b7-4646-9f09-5d2f4e425acd</dc:identifier>
    <dc:title>Children of Memory</dc:title>
    <dc:creator opf:file-as="Tchaikovsky, Adrian" opf:role="aut">Adrian Tchaikovsky</dc:creator>
    <dc:contributor opf:file-as="calibre" opf:role="bkp">calibre (8.16.2) [https://calibre-ebook.com]</dc:contributor>
    <dc:date>2023-01-30T00:00:00+00:00</dc:date>
    <dc:description>&lt;B&gt;The modern classic of space opera that began with&amp;#160;&lt;I&gt;Children of Time &lt;/I&gt;continues.&lt;/B&gt;&lt;BR /&gt; Earth failed.</dc:description>
    <dc:publisher>Orbit</dc:publisher>
    <dc:language>eng</dc:language>
    <meta name="calibre:series" content="Children of Time"/>
    <meta name="calibre:series_index" content="3"/>
  </metadata>
  <guide><reference type="cover" title="Cover" href="cover.jpg"/></guide>
</package>`;
const JSON_SIDE = { title: 'Children of Memory', authors: ['Adrian Tchaikovsky'], narrators: [], series: ['Children of Time #3'], genres: ['Space Opera', 'Science Fiction'],
  publishedYear: '2023', publisher: 'Orbit', description: 'The modern classic…', isbn: '9781529087208', asin: null, language: 'eng' };

test('names: titles, authors, years and positions from file and folder names', () => {
  assert.deepEqual(N.parseFileName('Children of Memory - Adrian Tchaikovsky.epub'), { title: 'Children of Memory', author: 'Adrian Tchaikovsky', year: null, position: null });
  assert.deepEqual(N.parseFileName('12. A Fugitive Green - Diana Gabaldon (2022).epub'), { title: 'A Fugitive Green', author: 'Diana Gabaldon', year: 2022, position: '12' });
  assert.deepEqual(N.parseFileName('Refugees of the Revolution - Allan, Diana; (2013).epub'), { title: 'Refugees of the Revolution', author: 'Diana Allan', year: 2013, position: null });
  assert.deepEqual(N.parseFileName('Elder Race.mobi'), { title: 'Elder Race', author: null, year: null, position: null });
  assert.deepEqual(N.parseCalibreFolder('Islamic History_ A Very Short Introduction (70)'), { title: 'Islamic History: A Very Short Introduction', calibreId: '70' });
  assert.equal(N.sameTitle('Children of Memory', 'children of memory: a novel'), true);
  assert.equal(N.sameTitle('Children of Memory', 'Children of Ruin'), false);
  assert.equal(N.sortName('Adrian Tchaikovsky'), 'Tchaikovsky, Adrian');
  // Seen in the first probe of D:\Books (2026-11-25).
  assert.deepEqual(N.splitPeople('Dodgson, Mark; Gann, David;'), ['Mark Dodgson', 'David Gann']);
  assert.deepEqual(N.splitPeople('Joel Beinin, Bassam Haddad, and Sherene Seikaly'), ['Joel Beinin', 'Bassam Haddad', 'Sherene Seikaly']);
  assert.deepEqual(N.splitPeople('Brzezinski, Zbigniew, 1928-'), ['Zbigniew Brzezinski']);
  assert.deepEqual(N.splitPeople('Dixon, Martin, MA'), ['Martin Dixon']);
  assert.deepEqual(N.splitPeople('Niall Ferguson, David Li, Fareed Zakaria, Henry Kissinger'), ['Niall Ferguson', 'David Li', 'Fareed Zakaria', 'Henry Kissinger']);
  assert.equal(N.personKey('J.R.R. Tolkien'), N.personKey('J. R. R. Tolkien'));
  assert.deepEqual(N.parseFileName("Guoqi Xu - China and the Great War: China's Pursuit of a New National Identity (2005) (2021).pdf"),
    { title: "China and the Great War: China's Pursuit of a New National Identity", author: 'Guoqi Xu', year: 2005, position: null }, 'author first, title second');
  assert.equal(N.parseFileName('Hamas Contained - Tareq Baconi (2018).epub').author, 'Tareq Baconi', 'the usual order is left alone');
});

test('sidecars: Calibre metadata.opf and Audiobookshelf metadata.json', async () => {
  const o = await S.parseOpf(OPF);
  assert.equal(o.title, 'Children of Memory');
  assert.deepEqual(o.authors, [{ name: 'Adrian Tchaikovsky', sort: 'Tchaikovsky, Adrian' }]);   // the Calibre contributor is not an author
  assert.equal(o.series, 'Children of Time'); assert.equal(o.seriesIndex, '3');
  assert.equal(o.year, 2023); assert.equal(o.publisher, 'Orbit'); assert.equal(o.calibreId, '10');
  assert.match(o.description, /^The modern classic of space opera that began with Children of Time continues\.\s+Earth failed\.$/);
  assert.equal(o.coverHref, 'cover.jpg');
  const j = S.fromMetadataJson(JSON_SIDE);
  assert.equal(j.series, 'Children of Time'); assert.equal(j.seriesIndex, '3'); assert.equal(j.isbn, '9781529087208');
  assert.deepEqual(j.subjects, ['Space Opera', 'Science Fiction']);
  // EPUB 3 collections.
  const e3 = await S.parseOpf(`<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Oathbringer</dc:title><dc:creator>Brandon Sanderson</dc:creator><dc:identifier>urn:isbn:978-0-7653-2637-9</dc:identifier>
    <meta property="belongs-to-collection" id="c01">The Stormlight Archive</meta><meta refines="#c01" property="group-position">3.0</meta></metadata>
    <manifest><item id="img" href="images/cover%20art.jpg" media-type="image/jpeg" properties="cover-image"/></manifest></package>`);
  assert.deepEqual([e3.series, e3.seriesIndex, e3.isbn, e3.coverHref], ['The Stormlight Archive', '3', '9780765326379', 'images/cover art.jpg']);
});

// ─── A small library like D:\Books ─────────────────────────────────
async function epub(file, { title, author, series, index, cover = true }) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const out = fs.createWriteStream(file), z = new ZipArchive();
  const done = new Promise((res, rej) => { out.on('close', res); z.on('error', rej); });
  z.pipe(out);
  z.append('application/epub+zip', { name: 'mimetype', store: true });
  z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>${title}</dc:title>${author ? `<dc:creator opf:role="aut">${author}</dc:creator>` : ''}${series ? `<meta name="calibre:series" content="${series}"/><meta name="calibre:series_index" content="${index}"/>` : ''}
    ${cover ? '<meta name="cover" content="cov"/>' : ''}</metadata><manifest>${cover ? '<item id="cov" href="images/front.jpg" media-type="image/jpeg"/>' : ''}</manifest></package>`, { name: 'OEBPS/content.opf' });
  if (cover) z.append(await sharp({ create: { width: 60, height: 90, channels: 3, background: '#a33' } }).jpeg().toBuffer(), { name: 'OEBPS/images/front.jpg' });
  z.finalize(); await done;
}
async function library() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'books-'));
  const L = path.join(root, 'CalibreLibrary');
  const put = async (rel, text) => { const f = path.join(L, rel); await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.writeFile(f, text); };
  // 1. Calibre book folder with both sidecars and a cover beside it; the EPUB itself has an odd title.
  await epub(path.join(L, 'Adrian Tchaikovsky/Children of Memory (10)/Children of Memory - Adrian Tchaikovsky.epub'), { title: 'Children of Memory (Children of Time 3)', author: 'Adrian Tchaikovsky', cover: false });
  await put('Adrian Tchaikovsky/Children of Memory (10)/metadata.opf', OPF);
  await put('Adrian Tchaikovsky/Children of Memory (10)/metadata.json', JSON.stringify(JSON_SIDE));
  await fs.promises.writeFile(path.join(L, 'Adrian Tchaikovsky/Children of Memory (10)/cover.jpg'), await sharp({ create: { width: 200, height: 300, channels: 3, background: '#135' } }).jpeg().toBuffer());
  // 2. An author folder with two loose books and one shared metadata.json describing only one of them, plus a PDF copy.
  await epub(path.join(L, 'Andy Weir/Project Hail Mary - Andy Weir (2021).epub'), { title: 'Project Hail Mary', author: 'Andy Weir' });
  await put('Andy Weir/Project Hail Mary - Andy Weir (2021).pdf', '%PDF-1.4 stand-in');
  await epub(path.join(L, 'Andy Weir/The Martian - Andy Weir (2014).epub'), { title: 'The Martian', author: 'Andy Weir', cover: false });
  await put('Andy Weir/metadata.json', JSON.stringify({ title: 'Project Hail Mary', authors: ['Andy Weir'], isbn: '9780593135204', genres: ['Science Fiction'] }));
  // 3. A numbered series folder under its author.
  await epub(path.join(L, 'Diana Gabaldon/Outlander/12. A Fugitive Green - Diana Gabaldon (2022).epub'), { title: 'A Fugitive Green', author: 'Diana Gabaldon' });
  await epub(path.join(L, 'Diana Gabaldon/Outlander/1. Outlander - Diana Gabaldon (1992).epub'), { title: 'Outlander', author: 'Diana Gabaldon' });
  // 4. A MOBI with nothing but its name, in its author's folder; a file in the library root; a broken EPUB; a non-book.
  await put('Adrian Tchaikovsky/Elder Race.mobi', 'mobi');
  await put('Crisis.pdf', '%PDF');
  await put('Malcolm David Evans/Malcolm David Evans - International Law (2014).pdf', '%PDF');   // author first, a short title
  await put('Untitled.pdf', '%PDF a'); await put('admin/Untitled.pdf', '%PDF b');   // two unrelated PDFs with no author: not one book
  await put('Broken - Some One.epub', 'not a zip');
  await put('Andy Weir/notes.txt.bak', 'x');
  await put('.caltrash/b/old.epub', 'hidden');
  return { root, L };
}

test('scan: sidecars first, shared metadata.json only for its own book, series folders, copies, notes', async t => {
  const { root } = await library(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const r = await readLibrary(root);
  const byTitle = Object.fromEntries([...r.books.values()].map(b => [b.fields.title, b]));
  assert.deepEqual(Object.keys(byTitle).sort(), ['A Fugitive Green', 'Broken', 'Children of Memory', 'Crisis', 'Elder Race', 'International Law', 'Outlander', 'Project Hail Mary', 'The Martian', 'Untitled']);
  assert.equal([...r.books.values()].filter(b => b.fields.title === 'Untitled').length, 2, 'two unrelated Untitled PDFs stay two books');
  assert.ok([...r.books.values()].filter(b => b.fields.title === 'Untitled').every(b => !b.fields.authors.length), '"admin" is not an author');
  const com = byTitle['Children of Memory'].fields;
  assert.equal(com.identifiedBy, 'metadata.opf'); assert.equal(com.series, 'Children of Time'); assert.equal(com.seriesIndex, '3');
  assert.equal(com.isbn, '9781529087208', 'ISBN from metadata.json fills what metadata.opf lacks');
  assert.deepEqual(com.authors.map(a => a.name), ['Adrian Tchaikovsky']);
  assert.equal(byTitle['Children of Memory'].copies[0].coverPath.endsWith('cover.jpg'), true);
  assert.equal(byTitle['Children of Memory'].copies[0].calibreId, '10');
  // Shared metadata.json: Project Hail Mary gets its ISBN; The Martian does not.
  assert.equal(byTitle['Project Hail Mary'].fields.isbn, '9780593135204');
  assert.equal(byTitle['Project Hail Mary'].fields.identifiedBy, 'metadata.json');
  assert.deepEqual(byTitle['Project Hail Mary'].copies.map(c => c.format).sort(), ['epub', 'pdf'], 'EPUB and PDF of one book are two copies');
  assert.equal(byTitle['The Martian'].fields.isbn, null); assert.equal(byTitle['The Martian'].fields.identifiedBy, 'epub');
  // Series folder with numbered files.
  assert.deepEqual([byTitle['A Fugitive Green'].fields.series, byTitle['A Fugitive Green'].fields.seriesIndex], ['Outlander', '12']);
  assert.equal(byTitle['A Fugitive Green'].fields.year, 2022);
  // Names only: the author folder gives the author; the root file has none.
  assert.deepEqual(byTitle['Elder Race'].fields.authors.map(a => a.name), ['Adrian Tchaikovsky']);
  assert.equal(byTitle['Elder Race'].fields.identifiedBy, 'file name');
  assert.deepEqual(byTitle['Crisis'].fields.authors, []);
  assert.deepEqual(byTitle['International Law'].fields.authors.map(a => a.name), ['Malcolm David Evans'], 'the folder shows which side of the dash is the author');
  assert.ok(byTitle['Crisis'].fields.notes.includes('no author found'));
  // Notes for the report.
  const msgs = r.notes.map(n => `${n.level}: ${n.path}: ${n.message}`);
  assert.ok(msgs.some(m => /^error: CalibreLibrary\/Broken - Some One\.epub: EPUB could not be read/.test(m)), msgs.join('\n'));
  assert.ok(msgs.some(m => /^warning: CalibreLibrary\/Andy Weir: metadata\.json here describes "Project Hail Mary" and was used for that book only/.test(m)));
  assert.ok(msgs.some(m => /^skipped: CalibreLibrary\/Andy Weir\/notes\.txt\.bak/.test(m)));
  assert.ok(!msgs.some(m => /caltrash/.test(m)), 'hidden Calibre folders are skipped');
  assert.equal(r.stats.multiBookFolders, 3);   // Andy Weir, Outlander, and the library root (Crisis, Broken)
  assert.equal(r.stats.files, 12);
});

test('catalogue: written, ids stable, removed files leave, the routes answer', async t => {
  const { root, L } = await library(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = new Database(':memory:'); initBooksSchema(db);
  let res = await readLibrary(root); let stats = applyCatalog(db, res, { root, runId: 1 });
  assert.equal(stats.books, 11); assert.equal(stats.people, 5);   // Tchaikovsky, Weir, Gabaldon, "Some One" (Broken's file name)
  assert.equal(stats.series, 2);
  const com = bookIdFor('Children of Memory', 'Adrian Tchaikovsky');
  assert.equal(db.prepare('SELECT title FROM books WHERE id = ?').get(com).title, 'Children of Memory');
  // A second scan changes no ids; deleting a file removes its copy, and the book once it has none.
  res = await readLibrary(root); applyCatalog(db, res, { root, runId: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 11);
  fs.rmSync(path.join(L, 'Andy Weir/Project Hail Mary - Andy Weir (2021).pdf'));
  fs.rmSync(path.join(L, 'Adrian Tchaikovsky/Elder Race.mobi'));
  res = await readLibrary(root); applyCatalog(db, res, { root, runId: 3 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 10);
  assert.deepEqual(db.prepare("SELECT format FROM book_copies WHERE book_id = ?").all(bookIdFor('Project Hail Mary', 'Andy Weir')).map(r => r.format), ['epub']);

  // Routes, as server.js registers them.
  const app = express(); app.use(express.json());
  const as = role => (req, res, next) => { req.user = { sub: 'u', role }; next(); };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookdata-')); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  require('./routes').registerBookRoutes({ app, db, dbDir: dataDir, getSetting: k => (k === 'books_path' ? root : null), logger: { info() {}, warn() {} },
    requireAdmin: (req, res, next) => req.headers['x-test-role'] === 'reader' ? res.sendStatus(403) : as('admin')(req, res, next), requireAuth: as('admin'), sharp });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); }); t.after(() => server.close());
  const get = async (u, m = 'GET') => { const r = await fetch(`http://127.0.0.1:${server.address().port}${u}`, { method: m }); return { status: r.status, type: r.headers.get('content-type'), body: /json/.test(r.headers.get('content-type') || '') ? await r.json() : await r.arrayBuffer() }; };
  const sum = (await get('/api/bookshelf/summary')).body;
  assert.deepEqual([sum.books, sum.authors, sum.series, sum.rootFound], [10, 5, 2, true]);
  const list = (await get('/api/bookshelf/books?sort=author')).body.books;
  const member = list.find(b => b.id === com);
  const seriesCards = (await get(`/api/bookshelf/series/${member.series.id}`)).body.books;
  const { position, ...individualCard } = seriesCards.find(b => b.id === com);
  assert.deepEqual(member, individualCard, 'bulk loading preserves authors, series, formats and all card fields');
  db.prepare("INSERT INTO book_libraries (id, folder, name) VALUES ('scope-test', 'scope-test', 'Test')").run();
  db.prepare("UPDATE books SET library_id = 'scope-test' WHERE id = ?").run(com);
  assert.deepEqual((await get('/api/bookshelf/books?library=scope-test')).body.books, [member]);
  assert.deepEqual(list.map(b => b.authors[0]?.name ?? null), ['Malcolm David Evans', 'Diana Gabaldon', 'Diana Gabaldon', 'Some One', 'Adrian Tchaikovsky', 'Andy Weir', 'Andy Weir', null, null, null], 'by sort name, no author last');
  assert.deepEqual((await get('/api/bookshelf/books?q=outlander')).body.books.map(b => b.title).sort(), ['A Fugitive Green', 'Outlander']);
  // The bookstore order and department scopes (2026-12-01, the Fiction Library).
  const shelf = (await get('/api/bookshelf/books?sort=shelf&meta=1')).body;
  assert.deepEqual(shelf.books.filter(b => b.series?.name === 'Outlander').map(b => b.title), ['Outlander', 'A Fugitive Green'], 'a series together, in reading order');
  assert.ok(shelf.books.every(b => typeof b.letter === 'string'));
  assert.ok(shelf.taxonomy.genres.some(g => g.name === 'Science Fiction' && g.kind === 'fiction'));
  assert.ok(shelf.taxonomy.tags.some(t => t.name === 'Space Opera' && t.genre === 'Science Fiction'));
  assert.ok(shelf.taxonomy.scheme.subjects.some(s => s.name === 'History' && s.shelves.includes('20th century')), 'the Omnibus scheme comes with the lists (2026-12-02)');
  // No book is classified yet, but books labelled with the scheme's genres are shelved by them (2026-12-07, tagging v2 step 2).
  const placed = shelf.books.filter(b => b.cls);
  assert.ok(placed.length > 0 && placed.every(b => b.cls.shelves.length > 0 && b.cls.shelves.every(x => b.genres.some(g => g.toLowerCase() === x.subject.toLowerCase()))), 'shelved by their genres');
  // ?kind= scopes Authors and Series to a department: only Children of Memory and Project Hail Mary are fiction here.
  assert.deepEqual((await get('/api/bookshelf/authors?kind=fiction')).body.authors.map(a => [a.name, a.books]), [['Adrian Tchaikovsky', 1], ['Andy Weir', 1]]);
  assert.deepEqual((await get('/api/bookshelf/series?kind=fiction')).body.series.map(s => [s.name, s.books]), [['Children of Time', 1]], 'Outlander has no fiction books here');
  assert.ok((await get('/api/bookshelf/authors?kind=unclassified')).body.authors.some(a => a.name === 'Diana Gabaldon'));
  const book = (await get(`/api/bookshelf/books/${com}`)).body;
  assert.equal(list.find(b => b.id === com).kind, 'fiction');
  assert.equal(book.kind, 'fiction');
  db.prepare('UPDATE books SET kind = NULL WHERE id = ?').run(com);
  assert.equal((await get(`/api/bookshelf/books/${com}`)).body.kind, 'fiction', 'legacy genre-only record');
  db.prepare("UPDATE books SET locked = '[\"kind\"]' WHERE id = ?").run(com);
  assert.equal((await get(`/api/bookshelf/books/${com}`)).body.kind, null, 'an explicitly cleared shelf stays unclassified');
  assert.equal(book.series[0].name, 'Children of Time'); assert.equal(book.series[0].position, '3');
  assert.equal(book.copies[0].folder, path.join('CalibreLibrary', 'Adrian Tchaikovsky', 'Children of Memory (10)'));
  const outlander = (await get('/api/bookshelf/series')).body.series.find(s => s.name === 'Outlander');
  assert.deepEqual((await get(`/api/bookshelf/series/${outlander.id}`)).body.books.map(b => [b.position, b.title]), [['1', 'Outlander'], ['12', 'A Fugitive Green']]);
  assert.deepEqual(outlander.entries.map(e => [e.position, e.title]), [['1', 'Outlander'], ['12', 'A Fugitive Green']]);
  // Books the series does not number come after its numbers, in publication order, not by title (2026-12-04).
  db.exec(`INSERT INTO books (id, title, sort_title, first_published) VALUES ('un-late', 'Alpha Late', 'alpha late', 2010), ('un-early', 'Zeta Early', 'zeta early', 1990);
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('un-late', '${outlander.id}', NULL, NULL, 0), ('un-early', '${outlander.id}', NULL, NULL, 0)`);
  assert.deepEqual((await get(`/api/bookshelf/series/${outlander.id}`)).body.books.map(b => b.title), ['Outlander', 'A Fugitive Green', 'Zeta Early', 'Alpha Late']);
  db.exec("DELETE FROM book_series_entries WHERE book_id IN ('un-late', 'un-early'); DELETE FROM books WHERE id IN ('un-late', 'un-early')");
  assert.ok(Array.isArray((await get('/api/bookshelf/authors')).body.authors[0].covers));
  const weir = (await get('/api/bookshelf/authors')).body.authors.find(a => a.name === 'Andy Weir');
  assert.equal((await get(`/api/bookshelf/authors/${weir.id}`)).body.books.length, 2);
  // Genres and tags (2026-11-27): the sidecar's "Space Opera, Science Fiction" is one genre and one tag; each has a page.
  assert.deepEqual([book.genres, book.tags], [['Science Fiction'], ['Space Opera']]);
  const sf = (await get('/api/bookshelf/genres/science%20fiction')).body;
  assert.equal(sf.name, 'Science Fiction'); assert.ok(sf.books.some(b => b.id === com)); assert.deepEqual(sf.tags.find(x => x.name === 'Space Opera')?.books >= 1, true);
  const so = (await get('/api/bookshelf/tags/Space%20Opera')).body;
  assert.equal(so.genre, 'Science Fiction'); assert.ok(so.books.some(b => b.id === com));
  assert.equal((await get('/api/bookshelf/tags/Nope')).status, 404);
  // Additional tags (tagging v2 step 6, 2026-12-08): on the cards, the book page (with how many books share each) and
  // a tag's page, through the aliases; a term on one book is still found.
  const phm = bookIdFor('Project Hail Mary', 'Andy Weir');
  db.exec(`INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES ('${com}', 'First Contact', 3, 'classifier'), ('${com}', 'Uplift', 1, 'classifier'),
      ('${phm}', 'First Contact', 2, 'classifier'); INSERT INTO book_extra_tag_aliases (alias, term) VALUES ('Alien Contact', 'First Contact')`);
  assert.deepEqual((await get('/api/bookshelf/books')).body.books.find(b => b.id === com).extra, ['First Contact', 'Uplift']);
  assert.deepEqual((await get(`/api/bookshelf/books/${com}`)).body.extra, [{ term: 'First Contact', weight: 3, books: 2 }, { term: 'Uplift', weight: 1, books: 1 }]);
  const fc = (await get('/api/bookshelf/tags/first%20contact')).body;
  assert.deepEqual([fc.name, fc.additional, fc.books.map(b => b.id).sort()], ['First Contact', true, [com, phm].sort()]);
  assert.deepEqual((await get('/api/bookshelf/tags/Alien%20Contact')).body.books.length, 2);
  assert.equal((await get('/api/bookshelf/tags/Uplift')).body.books.length, 1);
  assert.equal(so.additional, false);
  // A broader tag (2026-12-08): Uplift under Evolution; the broader tag's page and the book page; the results page.
  require('./extraTags').group(db, 'Uplift', 'Evolution');
  const ev = (await get('/api/bookshelf/tags/Evolution')).body;
  assert.deepEqual([ev.name, ev.includes, ev.books.map(b => b.id)], ['Evolution', ['Uplift'], [com]]);
  assert.equal((await get('/api/bookshelf/tags/Uplift')).body.broader, 'Evolution');
  assert.deepEqual((await get(`/api/bookshelf/books/${com}`)).body.extra.at(-1), { term: 'Evolution', weight: 1, books: 1, broader: true });
  assert.deepEqual((await get('/api/bookshelf/books')).body.books.find(b => b.id === com).extra, ['First Contact', 'Uplift', 'Evolution']);
  const found = (await get('/api/bookshelf/search?q=evolution')).body;
  assert.deepEqual([found.tags.map(t => t.name), found.tagged.map(b => b.id)], [['Evolution'], [com]]);
  assert.ok((await get('/api/bookshelf/search?q=children%20of%20memory')).body.books.some(b => b.id === com));
  db.exec('DELETE FROM book_extra_tags; DELETE FROM book_extra_tag_aliases; DELETE FROM book_extra_tag_parents');
  // Covers: cover.jpg beside the book (200×300 → kept small), and an EPUB's own cover.
  for (const id of [com, bookIdFor('Project Hail Mary', 'Andy Weir')]) {
    const c = await get(`/api/bookshelf/covers/${id}`);
    assert.equal(c.status, 200); assert.match(c.type, /jpeg/);
    const meta = await sharp(Buffer.from(c.body)).metadata(); assert.ok(meta.height <= 720);
  }
  assert.equal((await get(`/api/bookshelf/covers/${bookIdFor('The Martian', 'Andy Weir')}`)).status, 404, 'no cover');
  // Scan through the route: runs and leaves a report.
  assert.equal((await get('/api/admin/bookshelf/scan', 'POST')).body.started, true);
  for (let i = 0; i < 50 && (await get('/api/admin/bookshelf/scan')).body.running; i++) await new Promise(r => setTimeout(r, 50));
  const report = (await get('/api/admin/bookshelf/scan')).body;
  assert.equal(report.run.stats.books, 10); assert.ok(report.notes.error.length >= 1);
  const copies = db.prepare('SELECT path FROM book_copies WHERE book_id = ?').all(com);
  const pendingScan = await readLibrary(root);
  const deletion = `/api/admin/bookshelf/books/${com}`;
  const denied = await fetch(`http://127.0.0.1:${server.address().port}${deletion}`, { method: 'DELETE', headers: { 'x-test-role': 'reader' } });
  assert.equal(denied.status, 403);
  assert.equal((await get(deletion, 'DELETE')).status, 200);
  assert.equal((await get(deletion, 'DELETE')).status, 404);
  // Delete takes the files with it, for good (2026-12-06); a scan read before the delete brings nothing back.
  for (const copy of copies) assert.ok(!fs.existsSync(copy.path));
  applyCatalog(db, pendingScan, { root, runId: 4 });
  const only = [...new Set(copies.map(copy => path.dirname(copy.path)))];
  applyCatalog(db, await readLibrary(root, { only }), { root, only });
  assert.equal((await get(`/api/bookshelf/books/${com}`)).status, 404);
  assert.equal((await get('/api/bookshelf/summary')).body.books, 9);
});

test('a missing books folder is reported, not thrown', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const s = createBookScanner({ db, logger: null, getRoot: () => '/nope/books' });
  const r = await s.scan();
  assert.match(r.error, /is not there/);
  assert.match(db.prepare('SELECT error FROM book_scan_runs').get().error, /is not there/);
});

// ─── The standard record in the scan (2026-11-26; design doc "Metadata standard") ───
// A small PDF with an info title/author and one line of text (poppler reads it like a real one).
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

test('standard record: titles tidied, publisher lines apart, PDFs read, edits and lookups survive rescans, ids follow the files', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'books-std-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vsi = [['Kant', 'Roger Scruton'], ['Humanism', 'Stephen Law'], ['Nationalism', 'Steven Grosby'], ['Peace', 'Oliver Richmond']];
  for (const [i, [name, who]] of vsi.entries()) {
    await epub(path.join(root, `VSI/${name}/${name} - ${who}.epub`), { title: `${name}: A Very Short Introduction (Very Short Introductions)`, author: who, series: 'Very Short Introductions', index: 100 + i });
  }
  await epub(path.join(root, 'James S. A. Corey/Leviathan Wakes/Leviathan Wakes - James S. A. Corey.epub'), { title: 'Leviathan Wakes (The Expanse Book 1)', author: 'James S. A. Corey', series: 'The Expanse', index: '1.0' });
  const pdfTools = await require('./pdf').available();
  await fs.promises.mkdir(path.join(root, 'Papers'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Papers/Microsoft Word - final.pdf'), pdfBytes('Copyright 1999. ISBN 0-306-40615-2', { title: 'Microsoft Word - final.docx', author: 'admin' }));
  fs.writeFileSync(path.join(root, 'Papers/dokumen.pub the-globalization-of-world-politics-9780192898142.pdf'), pdfBytes('Chapter one'));

  const db = new Database(':memory:'); initBooksSchema(db);
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const row = title => db.prepare('SELECT * FROM books WHERE title = ?').get(title);
  // Titles: subtitle apart; series tail gone; the series position as a plain number.
  const kant = row('Kant');
  assert.equal(kant.subtitle, null, 'the subtitle names the publisher\'s line (2026-11-26)');
  // Very Short Introductions is a publisher line (four books, four different authors), not a series.
  assert.equal(kant.line, 'Very Short Introductions'); assert.equal(kant.line_index, '100');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_series WHERE name = 'Very Short Introductions'").get().n, 0);
  const lw = row('Leviathan Wakes');
  assert.ok(lw, 'the title loses "(The Expanse Book 1)"');
  assert.deepEqual(db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').get(lw.id), { name: 'The Expanse', position: '1' });
  // The file-name slug is junk but its ISBN is kept.
  const slug = db.prepare("SELECT * FROM books WHERE title LIKE 'dokumen.pub%'").get();
  assert.equal(slug.junk_title, 1); assert.equal(slug.isbn, '9780192898142');
  assert.ok(db.prepare("SELECT 1 FROM book_identifiers WHERE book_id = ? AND scheme = 'isbn' AND value = '9780192898142'").get(slug.id));
  if (pdfTools.text && pdfTools.info) {
    // The word processor's title and "admin" are ignored; the ISBN on the page is read.
    const word = db.prepare("SELECT * FROM books WHERE isbn = '9780306406157'").get();
    assert.ok(word, 'ISBN from the PDF text');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_credits WHERE book_id = ?').get(word.id).n, 0);
    assert.equal(db.prepare('SELECT cover_entry FROM book_copies WHERE book_id = ?').get(word.id).cover_entry, pdfTools.image ? 'pdf:1' : null);
  } else t.diagnostic('poppler-utils not installed: PDF text checks skipped');
  // Every field the scan set is marked as coming from the files.
  assert.equal(JSON.parse(lw.field_sources).title, 'file');

  // An edit (locked) and a lookup are kept by the next scan; the book keeps its id when its file's title changes.
  db.prepare(`UPDATE books SET title = 'Leviathan Wakes (edited)', description = 'From a lookup', locked = '["title"]',
    field_sources = json_set(field_sources, '$.title', 'edit', '$.description', 'hardcover') WHERE id = ?`).run(lw.id);
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:title>Leviathan Wakes, Revised</dc:title><dc:creator opf:role="aut">James S. A. Corey</dc:creator><dc:description>From the file</dc:description></metadata></package>`;
  fs.writeFileSync(path.join(root, 'James S. A. Corey/Leviathan Wakes/metadata.opf'), opf);
  applyCatalog(db, await readLibrary(root), { root, runId: 2 });
  const again = db.prepare('SELECT * FROM books WHERE id = ?').get(lw.id);
  assert.ok(again, 'same id although the files now say another title');
  assert.equal(again.title, 'Leviathan Wakes (edited)'); assert.equal(again.description, 'From a lookup');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 7);
});

test('a book with its own .opf keeps its files: a workbook filed beside its companion text stays a separate book', async t => {
  // 2026-11-30 (live): "Applied Math for Wastewater Plant Operators - Workbook" was put in the series of its companion text and
  // filed into the same folder; " - Workbook" read as an author, the two names gave one title, and the scan made them one book.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'books-own-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'Nonfiction/Joanne Kirkpatrick Price/Mathematics for water and wastewater treatment plant operators');
  const opf = (title, isbn) => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>${title}</dc:title><dc:creator opf:role="aut">Joanne Kirkpatrick Price</dc:creator><dc:identifier opf:scheme="ISBN">${isbn}</dc:identifier>
    <meta name="calibre:series" content="Mathematics for water and wastewater treatment plant operators"/></metadata></package>`;
  await epub(path.join(dir, 'Applied math for wastewater plant operators (1991).epub'), { title: 'Applied math for wastewater plant operators', author: 'Joanne Kirkpatrick Price' });
  fs.writeFileSync(path.join(dir, 'Applied math for wastewater plant operators (1991).opf'), opf('Applied math for wastewater plant operators', '9780877628095'));
  await epub(path.join(dir, 'Applied Math for Wastewater Plant Operators - Workbook (1991).epub'), { title: 'Applied Math for Wastewater Plant Operators - Workbook', author: 'Joanne Kirkpatrick Price' });
  fs.writeFileSync(path.join(dir, 'Applied Math for Wastewater Plant Operators - Workbook (1991).opf'), opf('Applied Math for Wastewater Plant Operators - Workbook', '9780849387159'));
  // A second format of the text with the same name joins it; a loose copy dropped in by hand joins the one book of its title.
  await epub(path.join(dir, 'Applied math for wastewater plant operators (1991).kepub'), { title: 'x', author: 'y' }).catch(() => {});
  fs.renameSync(path.join(dir, 'Applied math for wastewater plant operators (1991).kepub'), path.join(dir, 'Applied math for wastewater plant operators (1991).mobi'));
  const res = await readLibrary(root);
  const books = [...res.books.values()].map(b => [b.fields.title, b.copies.map(c => path.basename(c.path)).sort()]).sort();
  assert.deepEqual(books, [
    ['Applied Math for Wastewater Plant Operators - Workbook', ['Applied Math for Wastewater Plant Operators - Workbook (1991).epub']],
    ['Applied math for wastewater plant operators', ['Applied math for wastewater plant operators (1991).epub', 'Applied math for wastewater plant operators (1991).mobi']],
  ]);
});

test('names: Omnibus\'s own series names ("07.5 - Title (Year)", second copies "(2)") give the title, not an author', () => {
  assert.deepEqual(N.parseFileName('00.5 - Virgins (2013).epub'), { title: 'Virgins', author: null, year: 2013, position: '00.5' });
  assert.deepEqual(N.parseFileName("17 - Dragon's Kin (2003) (2).epub"), { title: "Dragon's Kin", author: null, year: 2003, position: '17' });
  assert.notEqual(N.titleKey(N.parseFileName('07.5 - The Space Between (2012).epub').title), N.titleKey(N.parseFileName('07.5 - A Trail of Fire (2012).epub').title));
  assert.deepEqual(N.parseFileName('1. Dragonsblood - Anne McCaffrey (2006).epub'), { title: 'Dragonsblood', author: 'Anne McCaffrey', year: 2006, position: '1' });
});
