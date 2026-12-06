'use strict';
// Genres and tags as two lists (genres.js), the copyright page (copyright.js) and Kindle files (mobi.js), 2026-11-27.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const G = require('./genres');
const C = require('./copyright');
const M = require('./mobi');
const { initBooksSchema } = require('./schema');

// A Kindle file, built the way Kindle and Calibre write one: a Palm database whose record 0 holds the PalmDOC and
// MOBI headers and an EXTH block, then text records of 4096 bytes, each followed by its trailing entries.
function kindle({ name = 'Dark Agent', exth = {}, html, compress = false, extraFlags = 3 }) {
  const text = Buffer.from(html, 'utf8');
  const recs = [];
  for (let i = 0; i < text.length; i += 4096) {
    const chunk = text.subarray(i, i + 4096);
    let data = chunk;
    if (compress) { const out = []; for (const b of chunk) { if ((b >= 1 && b <= 8) || b >= 0x80) out.push(1, b); else out.push(b); } data = Buffer.from(out); }
    const tail = [];
    if (extraFlags & 1) tail.push(0x00);           // multibyte: (0 & 3) + 1 = this one byte
    if (extraFlags & 2) tail.push(0x81);           // an indexing entry of one byte (its size, read backwards)
    recs.push(Buffer.concat([data, Buffer.from(tail)]));
  }
  const exthRecs = Object.entries(exth).flatMap(([type, vals]) => [].concat(vals).map(v => { const b = Buffer.from(v, 'utf8'); const h = Buffer.alloc(8); h.writeUInt32BE(Number(type)); h.writeUInt32BE(b.length + 8, 4); return Buffer.concat([h, b]); }));
  const exthBody = Buffer.concat(exthRecs);
  const exthHead = Buffer.alloc(12); exthHead.write('EXTH', 0, 'latin1'); exthHead.writeUInt32BE(12 + exthBody.length, 4); exthHead.writeUInt32BE(exthRecs.length, 8);
  const r0 = Buffer.alloc(16 + 232);
  r0.writeUInt16BE(compress ? 2 : 1, 0); r0.writeUInt32BE(text.length, 4); r0.writeUInt16BE(recs.length, 8); r0.writeUInt16BE(4096, 10);
  r0.write('MOBI', 16, 'latin1'); r0.writeUInt32BE(232, 20); r0.writeUInt32BE(2, 24); r0.writeUInt32BE(65001, 28);
  const nameBuf = Buffer.from(name, 'utf8');
  r0.writeUInt32BE(r0.length + exthHead.length + exthBody.length, 84); r0.writeUInt32BE(nameBuf.length, 88);
  r0.writeUInt32BE(0x40, 0x80); r0.writeUInt16BE(extraFlags, 0xF2);
  const record0 = Buffer.concat([r0, exthHead, exthBody, nameBuf, Buffer.alloc(4)]);
  const all = [record0, ...recs];
  const head = Buffer.alloc(78 + 8 * all.length + 2);
  head.write(name.replace(/ /g, '_').slice(0, 31), 0, 'latin1'); head.write('BOOKMOBI', 60, 'latin1'); head.writeUInt16BE(all.length, 76);
  let off = head.length;
  all.forEach((r, i) => { head.writeUInt32BE(off, 78 + 8 * i); off += r.length; });
  return Buffer.concat([head, ...all]);
}

const COPYRIGHT = '<p>Also by Neal Asher</p><p>First published 2026 by Tor</p><p>This electronic edition published 2026 by Tor an imprint of Pan Macmillan</p><p>ISBN 978-1-0350-3791-9</p><p>Copyright © Neal Asher 2026</p>';

test('Kindle files: the header\'s metadata, the text (plain and PalmDOC), the copyright page at the back', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-mobi-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const html = `<html><body><h1>DARK AGENT</h1><p>Contents</p>${'<p>Blite and Cormac ran — through the ship’s hold.</p>'.repeat(300)}${COPYRIGHT}</body></html>`;
  for (const compress of [false, true]) {
    const file = path.join(dir, `da${compress ? 'c' : ''}.mobi`);
    fs.writeFileSync(file, kindle({ html, compress, exth: { 100: 'Asher, Neal', 101: 'Macmillan', 106: '2026-09-01', 524: 'en', 503: 'Dark Agent' } }));
    const m = await M.readMobi(file);
    assert.equal(m.title, 'Dark Agent'); assert.deepEqual(m.authors.map(a => a.name), ['Neal Asher']);
    assert.equal(m.publisher, 'Macmillan'); assert.equal(m.language, 'en');
    assert.equal(m.year, null, 'the header\'s date is when the file was made, not the edition');
    assert.equal(m.isbn, '9781035037919', 'from the copyright page at the back');
    const t2 = await M.mobiText(file, { maxChars: 3000 });
    assert.match(t2, /^DARK AGENT/); assert.match(t2, /ship’s hold/, 'UTF-8 text survives the records\' trailing bytes');
    assert.match(t2, /\[The copyright page, from further in the book\][\s\S]*First published 2026 by Tor[\s\S]*978-1-0350-3791-9/);
    assert.ok(t2.length <= 3000);
  }
  assert.equal(M.palmdoc(Buffer.from([0x61, 0x62, 0x63, 0x80, 0x18, 0xC2])).toString(), 'abcabc B', 'a copy back and a space pair');
  fs.writeFileSync(path.join(dir, 'x.mobi'), 'not a book');
  await assert.rejects(M.readMobi(path.join(dir, 'x.mobi')), /not a Kindle book/);
});

test('the copyright page: found anywhere; the ebook\'s ISBN when several are listed', () => {
  const back = `${'Chapter text. '.repeat(400)}Tor is a registered trademark.\nISBN 978-1-250-76871-1 (ebook)\nISBN 978 - 1 - 250 - 76872 - 8 (trade paperback)\nFirst Edition: November 2021\nCopyright © 2021`;
  assert.equal(C.ownIsbn(back), '9781250768711');
  assert.equal(C.ownIsbn('ISBN 978-1-250-38829-2 (hardcover)\nISBN 978-1-250-38830-8 (ebook)\nAll rights reserved'), '9781250388308');
  assert.equal(C.ownIsbn('A novel that mentions ISBN 978-1-250-38829-2 once.'), null, 'one mark is not a copyright page');
  assert.equal(C.withCopyright('Title page. First published 2020 by Orbit. ISBN 9780316129084', 'x'), 'Title page. First published 2020 by Orbit. ISBN 9780316129084');
});

test('two lists: broad genres, tags that bring their genre; old one-level names converted', () => {
  G.setTaxonomy(null);
  let m = G.mapSubjects(['Fiction / Science Fiction / Military', 'Fiction / Science Fiction / Space Opera', 'Science Fiction']);
  assert.deepEqual(m.genres, ['Science Fiction']); assert.deepEqual(m.tags.sort(), ['Military SF', 'Space Opera']);
  m = G.mapSubjects(['Space opera']);
  assert.deepEqual(m.genres, ['Science Fiction'], 'a tag alone still puts the book on its shelf');
  m = G.mapSubjects(['History', 'World War, 1939-1945', 'Iraq']);
  assert.deepEqual(m.genres, ['History']); assert.deepEqual(m.tags, ['Iraq', 'Middle East & North Africa', '20th century', 'Military History'], 'a world war says its period (2026-12-01b)');
  assert.deepEqual(G.relabel(['Space Opera', 'Military SF', 'Adventure'], []), { genres: ['Science Fiction'], tags: ['Space Opera', 'Military SF', 'Adventure'] });
  assert.deepEqual(G.relabel(['Mystery', 'Crime', 'Economics'], ['kindle-import']).genres, ['Mystery & Crime', 'Business and Economics']);
  // The scheme (2026-12-02): old genres become subjects, old tags the shelves; at most 2 genres (a home and a second).
  assert.deepEqual(G.relabel(['Politics & Government'], ['Conflict & Peace', 'Iraq']), { genres: ['Politics and Social Sciences'], tags: ['Security & Conflict', 'Iraq', 'Middle East & North Africa'] });
  assert.deepEqual(G.settle(['History', 'Politics and Social Sciences', 'Philosophy and Religion'], ['Cold War']), { genres: ['History', 'Politics and Social Sciences'], tags: ['Cold War'] });
  assert.deepEqual(G.settle(['Politics and Social Sciences', 'Philosophy and Religion'], ['Cold War']).genres, ['Politics and Social Sciences', 'History'], 'a tag\'s genre is never the one dropped');
  assert.deepEqual(G.mapSubjects(['Political science', 'History', 'History']).genres, ['History']);
  assert.deepEqual(G.mapSubjects(['Emigration and immigration', 'History']).tags, ['Migration & Diaspora'], 'Society\'s topics bring no genre (they stand on History books too)');
});

test('the scheme\'s lists are fixed (2026-12-02): admin-edited lists are dropped once; books move onto the lists; the classifier\'s labels are left alone', () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const settings = new Map([['books_taxonomy', '{"genres":[{"name":"SF"}],"tags":[]}']]), set = (k, v) => settings.set(k, v), get = k => settings.get(k) ?? null;
  G.setTaxonomy(null);
  const add = (id, genres, tags, src = '{}') => db.prepare("INSERT INTO books (id, title, sort_title, genres, tags, field_sources) VALUES (?, ?, ?, ?, ?, ?)").run(id, id, id, JSON.stringify(genres), JSON.stringify(tags), src);
  add('a', ['Space Opera', 'Military SF', 'Adventure'], [], '{"genres":"assistant"}');
  add('b', ['Politics & Government', 'History'], ['International Relations', 'Conflict & Peace']);
  add('c', ['Mystery', 'Thriller'], [], '{"genres":"edit"}');
  add('d', ['Science Fiction'], ['Planetary Romance', 'Science Fantasy'], '{"genres":"classifier","tags":"classifier"}');
  assert.equal(G.initTaxonomy(db, get, set), 3, 'onto the scheme, once');
  assert.equal(settings.get('books_taxonomy'), '', 'the edited lists are cleared');
  assert.equal(G.initTaxonomy(db, get, set), 0);
  const row = id => { const r = db.prepare('SELECT genres, tags FROM books WHERE id = ?').get(id); return { genres: JSON.parse(r.genres), tags: JSON.parse(r.tags) }; };
  assert.deepEqual(row('a'), { genres: ['Science Fiction'], tags: ['Space Opera', 'Military SF', 'Adventure'] });
  assert.deepEqual(row('b').genres, ['Politics and Social Sciences', 'History']);
  assert.deepEqual(row('b').tags, ['International Relations', 'Security & Conflict']);
  assert.deepEqual(row('c'), { genres: ['Mystery & Crime', 'Thriller'], tags: [] });
  assert.deepEqual(row('d'), { genres: ['Science Fiction'], tags: ['Planetary Romance', 'Science Fantasy'] });
  assert.throws(() => G.saveLists(db, set, G.defaults()), /fixed/);
  assert.equal(G.currentName('Politics & Government', 'genre'), 'Politics and Social Sciences');
  assert.equal(G.currentName('Conflict & Peace', 'tag'), 'Security & Conflict');
  assert.equal(G.currentName('Space Opera', 'tag'), null);
});

test('the scan: a Kindle file\'s header and copyright page; an EPUB\'s copyright page at the back; subjects onto the lists', async t => {
  const ZipArchive = require('archiver').ZipArchive;
  const { readLibrary } = require('./scanner');
  G.setTaxonomy(null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-scan-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Neal Asher'));
  fs.writeFileSync(path.join(root, 'Neal Asher', 'Dark Agent.mobi'), kindle({ html: `<p>DARK AGENT</p>${'<p>Text.</p>'.repeat(50)}${COPYRIGHT}`,
    exth: { 100: 'Neal Asher', 101: 'Macmillan', 105: ['Fiction / Science Fiction / Space Opera', 'Fiction / Science Fiction / Military'], 524: 'en' } }));
  // An EPUB whose package gives no ISBN; its copyright page is the last document.
  fs.mkdirSync(path.join(root, 'Adrian Tchaikovsky'));
  const file = path.join(root, 'Adrian Tchaikovsky', 'Elder Race.epub');
  await new Promise((res, rej) => {
    const out = fs.createWriteStream(file), z = new ZipArchive(); out.on('close', res); z.on('error', rej); z.pipe(out);
    z.append('application/epub+zip', { name: 'mimetype', store: true });
    z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', { name: 'META-INF/container.xml' });
    const docs = Array.from({ length: 14 }, (_, i) => i);
    z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0"><metadata><dc:title>Elder Race</dc:title><dc:creator>Adrian Tchaikovsky</dc:creator></metadata>
      <manifest>${docs.map(i => `<item id="d${i}" href="d${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${docs.map(i => `<itemref idref="d${i}"/>`).join('')}</spine></package>`, { name: 'c.opf' });
    for (const i of docs) z.append(`<html><body><p>${i === 13 ? 'ISBN 978-1-250-76871-1 (ebook)<br/>ISBN 978-1-250-76872-8 (trade paperback)<br/>First Edition: November 2021' : `Chapter ${i}. ${'Words. '.repeat(200)}`}</p></body></html>`, { name: `d${i}.xhtml` });
    z.finalize();
  });
  const { books } = await readLibrary(root);
  const all = [...books.values()].map(b => b.fields);
  const da = all.find(f => f.title === 'Dark Agent'), er = all.find(f => f.title === 'Elder Race');
  assert.equal(da.publisher, 'Macmillan'); assert.equal(da.isbn, '9781035037919'); assert.equal(da.identifiedBy, 'kindle');
  assert.deepEqual(da.genres, ['Science Fiction']); assert.deepEqual(da.tags.sort(), ['Military SF', 'Space Opera']);
  assert.equal(er.isbn, '9781250768711', 'the ebook ISBN from the copyright page at the back');
});

test('a reset book\'s own folders are read again, not the whole library; other books and their copies stay', async t => {
  const Database = require('better-sqlite3');
  const { createBookScanner } = require('./scanner');
  const { initBooksSchema } = require('./schema');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-only-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [a, b] of [['Neal Asher', 'Dark Agent'], ['Ann Leckie', 'Ancillary Justice']]) { fs.mkdirSync(path.join(root, a)); fs.writeFileSync(path.join(root, a, `${b}.mobi`), 'not a real kindle file'); }
  const db = new Database(':memory:'); initBooksSchema(db);
  const S = createBookScanner({ db, logger: null, getRoot: () => root });
  await S.scan();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_copies').get().n, 2);
  db.prepare("UPDATE books SET publisher = 'Somebody', field_sources = '{}'").run();
  const r = await S.scanFolders([path.join(root, 'Neal Asher')]);
  assert.ok(!r.error);
  const pub = title => db.prepare('SELECT publisher FROM books WHERE title = ?').get(title).publisher;
  assert.equal(pub('Dark Agent'), null, 'read again from its files');
  assert.equal(pub('Ancillary Justice'), 'Somebody', 'not read');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_copies').get().n, 2, 'the other book\'s copy stays');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_scan_runs').get().n, 1, 'no scan run recorded for a partial read');
});

test('filing: a publisher line kept as a series is not a series folder; university press series are lines (2026-11-27)', () => {
  const Database = require('better-sqlite3');
  const { initBooksSchema } = require('./schema');
  const { createBookOrganizer } = require('./organizer');
  const STD = require('./standard');
  assert.equal(STD.isPublisherLine('Yale Agrarian Studies'), true);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.prepare("INSERT INTO books (id, title, sort_title, metadata_status, first_published, line, line_index) VALUES ('rr', 'The Russian Revolution', 'russian revolution', 'settled', 2002, 'Very Short Introductions', '124')").run();
  db.prepare("INSERT INTO book_people (id, name) VALUES ('p', 'S. A. Smith')").run(); db.prepare("INSERT INTO book_credits VALUES ('rr', 'p', 'author', 0)").run();
  db.prepare("INSERT INTO book_series (id, name) VALUES ('s', 'Very Short Introductions')").run(); db.prepare("INSERT INTO book_series_entries (book_id, series_id, position) VALUES ('rr', 's', '124')").run();
  const O = createBookOrganizer({ db, getRoot: () => '/books' });
  assert.deepEqual(O.target(db.prepare("SELECT * FROM books WHERE id = 'rr'").get()), { dir: 'S. A. Smith', base: 'The Russian Revolution (2002)' });
});

test('one name per author (2026-11-27): the same name joined on its own, a likely one with something in common too, an initial-only one waits; a scan keeps the joined name; Undo', async () => {
  const Database = require('better-sqlite3');
  const { initBooksSchema } = require('./schema');
  const { createPeople, resolvePerson } = require('./people');
  const db = new Database(':memory:'); initBooksSchema(db);
  const book = (id, title, author, publisher = null) => {
    db.prepare("INSERT INTO books (id, title, sort_title, metadata_status, publisher) VALUES (?, ?, ?, 'settled', ?)").run(id, title, title.toLowerCase(), publisher);
    const pid = resolvePerson(db, author).id;
    db.prepare('INSERT OR IGNORE INTO book_people (id, name) VALUES (?, ?)').run(pid, author);
    db.prepare("INSERT INTO book_credits VALUES (?, ?, 'author', 0)").run(id, pid);
  };
  book('t1', 'The Silmarillion', 'Tolkien, J. R. R.'); book('t2', 'Unfinished Tales', 'J. R. R. Tolkien'); book('t3', 'The Hobbit', 'J.R.R. Tolkien');
  book('k1', 'Crisis', 'Henry A. Kissinger', 'Simon & Schuster'); book('k2', 'World Order', 'Henry Kissinger', 'Simon and Schuster'); book('k3', 'Diplomacy', 'Henry Kissinger', 'Simon & Schuster');
  book('p1', 'Kuwait', 'Joanne K. Price'); book('p2', 'Bahrain', 'Joanne Kirkpatrick Price'); book('p3', 'Qatar', 'Joanne Kirkpatrick Price');
  book('s1', 'The Russian Revolution', 'S. A. Smith'); book('s2', 'Atlas', 'Stephen Smith');
  const P = createPeople({ db });
  const g = P.groups();
  assert.equal(g.filter(x => x.auto).length, 3);
  assert.deepEqual(g.filter(x => !x.auto).map(x => x.people.map(p => p.name).sort()), [['S. A. Smith', 'Stephen Smith']]);
  assert.equal(P.autoMerge(), 3);
  const names = () => db.prepare('SELECT p.name FROM book_people p ORDER BY p.name').all().map(r => r.name);
  assert.deepEqual(names(), ['Henry Kissinger', 'J. R. R. Tolkien', 'Joanne Kirkpatrick Price', 'S. A. Smith', 'Stephen Smith']);
  // A scan or lookup bringing the other spelling back gets the kept one.
  assert.deepEqual(resolvePerson(db, 'Tolkien, J. R. R.'), { id: resolvePerson(db, 'J. R. R. Tolkien').id, name: 'J. R. R. Tolkien' });
  assert.equal(resolvePerson(db, 'Henry A. Kissinger').name, 'Henry Kissinger');
  // Undo: the name comes back with its book, and is not joined again on its own.
  const h = P.history().find(x => x.from === 'Henry A. Kissinger');
  P.undo(h.id);
  assert.ok(names().includes('Henry A. Kissinger'));
  assert.equal(P.autoMerge(), 0);
});

test('filing: an author folder spelled in other capitals is renamed, its other books\' paths follow, and nothing gets a "(2)" (2026-12-01)', t => {
  const Database = require('better-sqlite3');
  const { initBooksSchema } = require('./schema');
  const { createBookOrganizer } = require('./organizer');
  const { copyIdFor } = require('./scanner');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'books-case-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = path.join(root, 'Todd Mccaffrey', 'Pern');
  fs.mkdirSync(old, { recursive: true });
  for (const f of ['20 - Dragonheart (2008).epub', 'Dragonsblood (2005).epub']) fs.writeFileSync(path.join(old, f), f);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.prepare("INSERT INTO book_people (id, name) VALUES ('p', 'Todd McCaffrey')").run();
  db.prepare("INSERT INTO book_series (id, name) VALUES ('s', 'Pern')").run();
  for (const [id, title, year, pos, file] of [['dh', 'Dragonheart', 2008, '20', '20 - Dragonheart (2008).epub'], ['db', 'Dragonsblood', 2005, '18', 'Dragonsblood (2005).epub']]) {
    db.prepare("INSERT INTO books (id, title, sort_title, metadata_status, first_published) VALUES (?, ?, ?, 'settled', ?)").run(id, title, title.toLowerCase(), year);
    db.prepare("INSERT INTO book_credits VALUES (?, 'p', 'author', 0)").run(id);
    db.prepare('INSERT INTO book_series_entries (book_id, series_id, position, main) VALUES (?, ?, ?, 1)').run(id, 's', pos);
    const p = path.join(old, file);
    db.prepare("INSERT INTO book_copies (id, book_id, format, path) VALUES (?, ?, 'epub', ?)").run(copyIdFor(p), id, p);
  }
  const O = createBookOrganizer({ db, getRoot: () => root });
  const r = O.apply('db');
  const now = path.join(root, 'Todd McCaffrey', 'Pern');
  assert.deepEqual(fs.readdirSync(root), ['Todd McCaffrey']);
  assert.deepEqual(fs.readdirSync(now).sort(), ['18 - Dragonsblood (2005).epub', '20 - Dragonheart (2008).epub']);
  assert.deepEqual(r.moved.map(m => path.relative(root, m.to)), [path.join('Todd McCaffrey', 'Pern', '18 - Dragonsblood (2005).epub')]);
  const dh = db.prepare("SELECT id, path FROM book_copies WHERE book_id = 'dh'").get();
  assert.deepEqual(dh, { id: copyIdFor(path.join(now, '20 - Dragonheart (2008).epub')), path: path.join(now, '20 - Dragonheart (2008).epub') }, 'the other book in the folder follows');
  assert.equal(O.due().length, 0, 'nothing left to move, no "(2)"');
});

test('nonfiction tags (2026-12-01): regions and countries for nonfiction only, a country brings its region; the once-pass adds them from titles and subjects', () => {
  const Database = require('better-sqlite3');
  const { initBooksSchema } = require('./schema');
  G.setTaxonomy(null);
  assert.deepEqual(G.settle(['History'], ['Egypt']).tags, ['Egypt', 'Middle East & North Africa']);
  assert.deepEqual(G.settle(['Historical Fiction'], ['Egypt', 'Time Travel']).tags, ['Time Travel'], 'a novel set in Egypt takes no country tag');
  assert.deepEqual(G.mapSubjects(['Middle East -- Politics and government', 'Africa, North -- Politics', 'Nonfiction']).tags, ['Government & Institutions', 'Middle East & North Africa'], '"North Africa" is not Africa');
  assert.ok(!G.mapSubjects(['Latin America -- History', 'History']).tags.includes('United States'));
  assert.ok(G.mapSubjects(['Islam -- History', 'Religion']).tags.includes('Islam'));
  assert.equal(G.MAX_TAGS, 8);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, subtitle, genres, tags, kind, locked, field_sources) VALUES
    ('a', 'Iran Reframed', 'Anxieties of Power in the Islamic Republic', '["Politics & Government"]', '["International Relations"]', 'nonfiction', '[]', '{}'),
    ('b', 'Hamas Contained', NULL, '["Politics & Government"]', '[]', 'nonfiction', '[]', '{"tags":"edit"}'),
    ('c', 'The Mummy', NULL, '["Horror"]', '[]', 'fiction', '[]', '{}'),
    ('d', 'Diplomacy', NULL, '["Politics & Government"]', '[]', 'nonfiction', '[]', '{}');
    INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES ('d', 'openlibrary', 'x', 1, '{"subjects":["Europe -- Foreign relations","European federation"]}');`);
  const set = {};
  assert.deepEqual(G.nonfictionTagsOnce(db, k => set[k] || null, (k, v) => { set[k] = v; }), { tagged: 2 });
  const tags = id => JSON.parse(db.prepare('SELECT tags FROM books WHERE id = ?').get(id).tags);
  assert.deepEqual(tags('a'), ['International Relations', 'Islam', 'Iran', 'Middle East & North Africa']);
  assert.deepEqual(tags('b'), [], 'tags set by hand are left alone');
  assert.deepEqual(tags('c'), [], 'fiction is not touched');
  assert.deepEqual(tags('d'), ['Europe'], 'two subjects name it');
  assert.equal(G.nonfictionTagsOnce(db, k => set[k] || null, (k, v) => { set[k] = v; }), null, 'once');
});

test('the agreed vocabulary (2026-12-01b): periods for any book, old history tags renamed, Modern History gone, more countries, fiction crossovers', () => {
  G.setTaxonomy(null);
  let r = G.relabel(['History'], ['Ancient History', 'Medieval History', 'Modern History', 'Cold War']);
  assert.deepEqual(r.tags, ['Ancient', 'Medieval', 'Cold War'], 'the history periods became periods; Modern History is dropped');
  r = G.mapSubjects(['History', 'Lebanon -- History -- Civil War, 1975-1990', 'Twentieth century']);
  assert.ok(r.tags.includes('Lebanon') && r.tags.includes('Middle East & North Africa') && r.tags.includes('20th century'));
  r = G.settle(['Historical Fiction'], ['Ancient', 'Iraq', 'Love Story']);
  assert.deepEqual(r.tags, ['Ancient', 'Love Story'], 'a novel takes a period and fiction crossovers, never a country');
  r = G.settle(['Politics and Social Sciences'], ['Love Story', 'Contemporary', 'Afghanistan']);
  assert.deepEqual(r.tags, ['Contemporary', 'Afghanistan', 'South Asia'], 'non-fiction takes no fiction crossovers; a country brings its region');
  r = G.mapSubjects(['Science fantasy', 'Fiction', 'Science Fiction']);
  assert.ok(r.tags.includes('Science Fantasy'));
  assert.equal(G.taxonomy().tagOf.get('philosophers')?.genre, 'Philosophy and Religion');
});
