'use strict';
// Looking books up (lookup.js, match.js, genres.js, sources/*): answers shaped like Open Library's, Hardcover's and
// Google Books' (2026-11-26), served by a stand-in fetch; nothing leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createLookupLane } = require('./sources/lane');
const { createBookLookup } = require('./lookup');
const { mapSubjects } = require('./genres');
const M = require('./match');
const sharp = require('sharp');

// Pictures served for cover URLs: a real cover, Google's 128 px thumbnail, an author's square photo.
const IMG = {};
test.before(async () => {
  const img = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#357' } }).jpeg().toBuffer();
  IMG.cover = await img(400, 600); IMG.big = await img(800, 1200); IMG.thumb = await img(128, 194); IMG.photo = await img(200, 198);
});
const imageFor = url => /thumb/.test(url) ? IMG.thumb : /photo/.test(url) ? IMG.photo : /fife=w800|big/.test(url) ? IMG.big : IMG.cover;

const LONG = 'Earth is failing. Humanity is a fragile seed cast out into the stars, carrying the last of a dying world to a new home that may not be what it seems. ';
const OL = {
  '/isbn/9781529087208.json': { key: '/books/OL1M', title: 'Children of Memory', publishers: ['Tor'], publish_date: 'Sept 15, 2022', number_of_pages: 512,
    works: [{ key: '/works/OL1W' }], isbn_13: ['9781529087208'], languages: [{ key: '/languages/eng' }], covers: [123] },
  '/works/OL1W.json': { key: '/works/OL1W', title: 'Children of Memory', description: { type: '/type/text', value: 'Open Library: ' + LONG },
    subjects: ['Science fiction', 'Space opera', 'Artificial intelligence'], first_publish_date: '2022', authors: [{ author: { key: '/authors/OL1A' } }] },
  '/authors/OL1A.json': { name: 'Adrian Tchaikovsky' },
};
const GOOGLE_ISBN = { items: [{ id: 'g1', volumeInfo: { title: 'Children of Memory', authors: ['Adrian Tchaikovsky'], publisher: 'Orbit', publishedDate: '2022-09-15',
  description: '<p>Google: short.</p>', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9781529087208' }], categories: ['Fiction / Science Fiction / Space Opera'],
  imageLinks: { thumbnail: 'http://books.google.com/books/content?id=g1&edge=curl' }, language: 'en', pageCount: 512 } }] };
const HC_SMALL = { data: { editions: [{ id: 5, isbn_13: '9781529087208', pages: 500, release_date: '2022-09-15', publisher: { name: 'Pan Macmillan' },
  book: { id: 77, title: 'Children of Memory', subtitle: null, description: 'Hardcover: ' + LONG, release_year: 2022, slug: 'children-of-memory',
    contributions: [{ author: { name: 'Adrian Tchaikovsky' }, contribution: null }] } }] } };

function fakeFetch(log) {
  return async (url, opts = {}) => {
    log.push(`${opts.method || 'GET'} ${url}`);
    const reply = (status, body) => ({ status, ok: status < 300, headers: { get: () => null }, text: async () => JSON.stringify(body), arrayBuffer: async () => imageFor(url) });
    if (url.startsWith('https://openlibrary.org')) {
      const p = url.slice('https://openlibrary.org'.length);
      if (p.startsWith('/search.json') && /dark agent/i.test(new URL(url).searchParams.get('title') || '')) return reply(200, { docs: [
        { key: '/works/OL45W', title: 'Dark Agent', author_name: ['Neal Asher'], first_publish_year: 2023, edition_count: 4 }] });
      if (p.startsWith('/search.json')) {
        const q = new URL(url).searchParams;
        if (/salt archive/i.test(q.get('title'))) return reply(200, { docs: [
          { key: '/works/OL9W', title: 'The Salt Archive', author_name: ['Mira Okafor'], first_publish_year: 2012, cover_i: 9, subject: ['Fantasy'] },
          { key: '/works/OL8W', title: 'Salt', author_name: ['Someone Else'], first_publish_year: 2001 }] });
        return reply(200, { docs: [] });
      }
      if (/dark agent/i.test(new URL(url).searchParams.get('title') || '') && p.startsWith('/search.json')) return reply(200, { docs: [
        { key: '/works/OL45W', title: 'Dark Agent', author_name: ['Neal Asher'], first_publish_year: 2023, edition_count: 4 }] });
      if (p === '/works/OL45W.json') return reply(200, { key: '/works/OL45W', title: 'Dark Agent', subjects: ['Science fiction'] });
      if (p === '/works/OL9W.json') return reply(200, { key: '/works/OL9W', title: 'The Salt Archive', description: 'A tidewright keeps the archive of salt. ' + LONG, subjects: ['Fantasy', 'Epic fantasy'] });
      return OL[p] ? reply(200, OL[p]) : reply(404, { error: 'notfound' });
    }
    if (url.startsWith('https://www.googleapis.com')) {
      if (/Dark\+Agent|Dark%20Agent|Dark Agent/i.test(decodeURIComponent(url))) return reply(200, { items: [
        { id: 'gd1', volumeInfo: { title: 'Dark Agent', authors: ['Neal Asher'], publishedDate: '2023-04-13', language: 'en', description: 'Google: ' + LONG,
          imageLinks: { thumbnail: 'http://books.google.com/books/content?id=gd1&zoom=1&thumb' } } },
        { id: 'gd2', volumeInfo: { title: "Dark Agent: Time's Shadow Book 2", authors: ['Neal Asher'], publishedDate: '2023', imageLinks: { thumbnail: 'http://books.google.com/thumb' } } }] });
      if (/Salt.Archive/i.test(decodeURIComponent(url))) return reply(200, { items: [
        { id: 'gs1', volumeInfo: { title: 'The Salt Archive', authors: ['Mira Okafor'], publishedDate: '2013', description: 'Google: ' + LONG } },
        { id: 'gs2', volumeInfo: { title: 'The Salt Archive Revisited', authors: ['Mira Okafor'], publishedDate: '2019' } }] });
      return reply(200, /isbn%3A9781529087208|isbn:9781529087208/.test(url) ? GOOGLE_ISBN : { totalItems: 0 });
    }
    if (url.startsWith('https://api.hardcover.app')) {
      const body = JSON.parse(opts.body);
      if (/cached_contributors/.test(body.query)) return reply(200, { errors: [{ message: "field 'cached_contributors' not found in type: 'books'" }] });
      if (/editions/.test(body.query) && body.variables.isbn === '9781529087208') return reply(200, HC_SMALL);
      if (/search/.test(body.query) && /Dark Agent/.test(body.variables.q)) return reply(200, { data: { search: { results: { hits: [
        { document: { id: 900, title: 'Dark Agent', author_names: ['Neal Asher'], users_count: 1, genres: [] } },
        { document: { id: 901, title: 'Dark Agent', author_names: ['Neal Asher'], users_count: 240, genres: ['Science Fiction'],
          featured_series: { position: 2, series: { name: "Time's Shadow" } }, image: { url: 'https://hardcover/photo.jpg' } } }] } } } });
      if (/search/.test(body.query)) return reply(200, { data: { search: { results: { hits: [] } } } });
      if (/books\(where/.test(body.query) && body.variables.id === 901) return reply(200, { data: { books: [{ id: 901, title: 'Dark Agent', description: null, release_year: null,
        cached_tags: JSON.stringify({ Genre: [{ tag: 'Science Fiction' }], Tag: [{ tag: 'kindle-import' }] }), book_series: [{ position: 2, series: { id: 4, name: "Time's Shadow" } }] }] } });
      return reply(200, { data: { editions: [] } });
    }
    if (/covers\.openlibrary\.org|books\.google\.com|hardcover/.test(url)) return reply(200, {});
    return reply(404, {});
  };
}

function setup(t) {
  const db = new Database(':memory:'); initBooksSchema(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-lookup-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = [];
  const settings = { hardcover_api_token: 'abc123', google_books_api_key: '' };
  const lane = createLookupLane({ db, fetchImpl: fakeFetch(log), sleep: async () => {}, now: () => 0 });
  const L = createBookLookup({ db, lane, getSetting: k => settings[k] || null, dbDir: dir, fetchImpl: fakeFetch(log) });
  const book = (id, title, author, { isbn = null, junk = 0, sources = '{}' } = {}) => {
    db.prepare("INSERT INTO books (id, title, sort_title, isbn, genres, junk_title, field_sources) VALUES (?, ?, ?, ?, '[]', ?, ?)").run(id, title, title.toLowerCase(), isbn, junk, sources);
    if (isbn) db.prepare("INSERT INTO book_identifiers VALUES (?, 'isbn', ?)").run(id, isbn);
    if (author) { db.prepare('INSERT OR IGNORE INTO book_people (id, name) VALUES (?, ?)').run('p_' + author, author); db.prepare("INSERT INTO book_credits VALUES (?, ?, 'author', 0)").run(id, 'p_' + author); }
  };
  return { db, L, log, book, settings };
}

test('by ISBN: all three sources sure; the record takes each field from the agreed source', async t => {
  const { db, L, log, book } = setup(t);
  book('b1', 'Children of Memory', 'Adrian Tchaikovsky', { isbn: '9781529087208' });
  const r = await L.lookup('b1');
  assert.equal(r.status, 'matched');
  assert.deepEqual(r.sure.sort(), ['google', 'hardcover', 'openlibrary']);
  assert.equal(r.record.title, 'Children of Memory'); assert.equal(r.from.title, 'hardcover');
  assert.match(r.record.description, /^Hardcover:/); assert.equal(r.from.description, 'hardcover');
  assert.equal(r.record.firstPublished, 2022); assert.equal(r.from.firstPublished, 'hardcover');
  assert.equal(r.record.publisher, 'Tor', 'edition facts from the edition with this ISBN (Open Library before Hardcover)');
  assert.equal(r.record.language, 'en'); assert.equal(r.record.isbn, undefined, 'the book\'s own ISBN stays (its files gave it)');
  assert.deepEqual(r.record.genres, ['Science Fiction']); assert.ok(r.record.tags.includes('Space Opera'), 'the specific one is a tag'); assert.equal(r.record.kind, 'fiction');
  assert.deepEqual(r.record.identifiers, { hardcover: '77', openlibrary_work: 'OL1W', openlibrary_edition: 'OL1M', google: 'g1' });
  // Hardcover refused the full query; the smaller one was asked and the refusal is kept for the metadata lab.
  assert.match(r.bySource.hardcover.problems[0], /cached_contributors/);
  // Asked again: every answer comes from the cache.
  const before = log.length; await L.lookup('b1'); assert.equal(log.length, before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_candidates WHERE book_id = ?').get('b1').n, 3);
});

test('apply: fields and their sources are written; an edit locks them; a later lookup keeps locked fields', async t => {
  const { db, L, book } = setup(t);
  book('b1', 'Children Of Memory', 'Adrian Tchaikovsky', { isbn: '9781529087208' });
  const r = await L.lookup('b1');
  await L.apply('b1', r.record, r.from, { by: 'lookup' });
  let b = db.prepare('SELECT * FROM books WHERE id = ?').get('b1');
  assert.equal(b.title, 'Children of Memory'); assert.equal(b.publisher, 'Tor'); assert.equal(b.first_published, 2022); assert.equal(b.metadata_status, 'settled');
  assert.ok(b.cover_file && fs.existsSync(b.cover_file), 'the cover was saved');
  assert.equal(JSON.parse(b.field_sources).title, 'hardcover');
  assert.ok(db.prepare("SELECT 1 FROM book_identifiers WHERE book_id = 'b1' AND scheme = 'openlibrary_work' AND value = 'OL1W'").get());
  await L.apply('b1', { title: 'Children of Memory (my edition)' }, {}, { by: 'edit' });
  b = db.prepare('SELECT * FROM books WHERE id = ?').get('b1');
  assert.deepEqual(JSON.parse(b.locked), ['title']); assert.equal(b.metadata_status, 'edited');
  await L.apply('b1', r.record, r.from, { by: 'lookup' });
  assert.equal(db.prepare('SELECT title FROM books WHERE id = ?').get('b1').title, 'Children of Memory (my edition)');
});

test('by title and author: one clear match is sure (details fetched); a junk title is never searched', async t => {
  const { L, book } = setup(t);
  book('b2', 'The Salt Archive', 'Mira Okafor');
  const r = await L.lookup('b2');
  const ol = r.bySource.openlibrary.candidates;
  assert.equal(ol[0].sure, true); assert.equal(ol[1].sure, false);
  assert.match(ol[0].description, /tidewright/, 'details fetched'); assert.deepEqual(r.record.genres, ['Fantasy']); assert.deepEqual(r.record.tags, ['Epic Fantasy']);
  book('b3', 'admin', null, { junk: 1 });
  const j = await L.lookup('b3');
  assert.equal(j.status, 'none'); assert.deepEqual(j.bySource.openlibrary.asked, []);
});

test('matching and genres', () => {
  assert.equal(M.titleScore('Kant', 'Kant: A Very Short Introduction'), 0.85);
  assert.equal(M.authorScore([{ name: 'J.R.R. Tolkien' }], [{ name: 'J. R. R. Tolkien' }]), 1);
  const g = mapSubjects(['History', 'Politics and government', 'Iraq', 'World War, 1939-1945']);
  assert.equal(g.kind, 'nonfiction'); assert.ok(g.genres.includes('History') && g.tags.includes('Military History'));
  assert.ok(g.tags.includes('Iraq') && g.tags.includes('Middle East & North Africa'), 'a country on the lists is a tag and brings its region (2026-12-01)');
  assert.ok(!mapSubjects(['History', 'Werbung', 'series:The Expanse']).tags.length, 'subjects off the lists are dropped');
});

test('Dark Agent (first real run): the fuller Hardcover copy; Google sure despite a series-titled edition; dates and covers kept right', async t => {
  const { db, L, book } = setup(t);
  book('da', 'Dark Agent', 'Neal Asher');
  const r = await L.lookup('da');
  assert.equal(r.bySource.hardcover.candidates[0].sourceId, '901', 'the copy with readers, a series and a cover comes first');
  assert.equal(r.bySource.google.candidates[0].sure, true, "another edition of the same book does not block Google");
  assert.deepEqual(r.sure.sort(), ['google', 'hardcover', 'openlibrary']);
  assert.equal(r.record.series, "Time's Shadow"); assert.equal(r.record.seriesIndex, '2');
  assert.equal(r.record.firstPublished, 2023, "Open Library's search year is kept after its details call");
  assert.match(r.record.description, /^Google:/); assert.equal(r.record.publisher, undefined, 'no ISBN-matched edition: edition facts stay unset');
  assert.equal(r.record.language, 'en', 'language from any sure source'); assert.deepEqual(r.record.tags, [], 'tags answered (empty) so old ones go');
  assert.ok(!(r.record.tags || []).includes('kindle-import'));
  // Covers: Hardcover's is a square photo, Google's large picture is taken.
  await L.apply('da', r.record, r.from, { by: 'lookup' });
  const b = db.prepare('SELECT cover_file, field_sources FROM books WHERE id = ?').get('da');
  assert.ok(b.cover_file); assert.equal(JSON.parse(b.field_sources).cover, 'google');
  assert.equal((await sharp(fs.readFileSync(b.cover_file)).metadata()).height, 1200);
});

test('agreement: a source whose best answer is not clearly ahead counts when it agrees with a sure one', async t => {
  const { L, book } = setup(t);
  book('sa', 'The Salt Archive', 'Mira Okafor');
  const r = await L.lookup('sa');
  const g = r.bySource.google.candidates[0];
  assert.equal(g.sourceId, 'gs1'); assert.equal(g.sure, true); assert.deepEqual(g.match.agrees, ['openlibrary']);
  // Not when the years contradict.
  const other = { match: { title: 1, author: 1, score: 1 }, firstPublished: 1950, title: 'X', authors: [] };
  assert.equal(M.corroborates({ title: 'X' }, other, [other], [{ source: 'openlibrary', firstPublished: 2012 }]), false);
  assert.equal(M.corroborates({ title: 'X', junkTitle: true }, { ...other, firstPublished: 2012 }, [], [{ firstPublished: 2012 }]), false);
});

test('covers: thumbnails, photos and smaller pictures than the files\' own are not taken', async t => {
  const { db, L, book } = setup(t);
  book('c1', 'Some Book', 'Some One');
  await L.apply('c1', { coverUrls: [{ url: 'https://books.google.com/thumb.jpg', source: 'google' }, { url: 'https://hardcover/photo.jpg', source: 'hardcover' }] }, {}, { by: 'review' });
  assert.equal(db.prepare('SELECT cover_file FROM books WHERE id = ?').get('c1').cover_file, null);
  await L.apply('c1', { coverUrls: [{ url: 'https://books.google.com/thumb.jpg', source: 'google' }, { url: 'https://covers.openlibrary.org/b/id/5-L.jpg', source: 'openlibrary' }] }, {}, { by: 'review' });
  assert.equal(JSON.parse(db.prepare('SELECT field_sources FROM books WHERE id = ?').get('c1').field_sources).cover, 'openlibrary');
  // The files' own cover (500 px): a 600 px source cover is not enough better; a 1200 px one is.
  const own = path.join(os.tmpdir(), `bk-own-${process.pid}.jpg`); t.after(() => fs.rmSync(own, { force: true }));
  fs.writeFileSync(own, await sharp({ create: { width: 330, height: 500, channels: 3, background: '#000' } }).jpeg().toBuffer());
  book('c2', 'Other Book', 'Some One');
  db.prepare("INSERT INTO book_copies (id, book_id, kind, format, path, cover_path) VALUES ('k2', 'c2', 'ebook', 'epub', '/nowhere.epub', ?)").run(own);
  db.prepare("UPDATE books SET cover_copy_id = 'k2' WHERE id = 'c2'").run();
  await L.apply('c2', { coverUrls: [{ url: 'https://covers.openlibrary.org/b/id/6-L.jpg', source: 'openlibrary' }] }, {}, { by: 'review' });
  assert.equal(db.prepare('SELECT cover_file FROM books WHERE id = ?').get('c2').cover_file, null);
  await L.apply('c2', { coverUrls: [{ url: 'https://covers.openlibrary.org/big.jpg', source: 'openlibrary' }] }, {}, { by: 'review' });
  assert.ok(db.prepare('SELECT cover_file FROM books WHERE id = ?').get('c2').cover_file);
  // No first publication anywhere: the earliest edition year of the same book stands in as first published.
  const y = M.merge({ title: 'Dark Agent', genres: [] }, [{ source: 'google', title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], editionDate: '2026-02-03', editionYears: [2026, 2025] }]);
  assert.equal(y.record.firstPublished, 2025); assert.equal(y.from.firstPublished, 'google'); assert.equal(y.record.year, undefined, 'this file\'s edition year is not guessed');
  assert.equal(M.stripSeries("Dark Agent: Time's Shadow Book 2"), 'Dark Agent');
  assert.equal(M.stripSeries('Leviathan Wakes (The Expanse #1)'), 'Leviathan Wakes');
  assert.equal(M.stripSeries('Kant: A Very Short Introduction'), 'Kant: A Very Short Introduction');
});

test('merge (2026-11-26): Hardcover\'s publisher line is a line; the file\'s own edition facts win; junk descriptions lose to the file\'s; tags only from Hardcover and Google', () => {
  const file = { title: 'Abolitionism', subtitle: 'A Very Short Introduction', publisher: 'Oxford University Press', pages: null, description: 'From early slave rebels to radical reformers, a full blurb of the book that the files carry with them.', field_sources: '{}', genres: [] };
  const sure = [
    { source: 'hardcover', title: 'Abolitionism', authors: [{ name: 'Richard S. Newman' }], series: [{ name: 'Very Short Introductions', position: '578' }], description: 'Publisher Description', subjects: ['History'], match: { byIsbn: true } },
    { source: 'openlibrary', title: 'Abolitionism', publisher: 'Oxford University Press, Incorporated', pages: 144, editionDate: 'April 18, 2018', subjects: ['Werbung', 'series:Very Short Introductions', 'History'], match: { byIsbn: true } },
    { source: 'google', title: 'Abolitionism: A Very Short Introduction', description: 'A fresh synthesis of the abolitionist movement.', subjects: ['History / United States', 'Social Science'], match: {} },
  ];
  const { record } = M.merge(file, sure);
  assert.equal(record.series, undefined); assert.equal(record.line, 'Very Short Introductions'); assert.equal(record.lineIndex, '578');
  assert.equal(record.subtitle, null, 'the subtitle was the line');
  assert.equal(record.publisher, undefined, 'the file\'s own publisher stays'); assert.equal(record.pages, 144); assert.equal(record.editionDate, '2018-04-18');
  assert.equal(record.description, undefined, 'no source description beats the file\'s own');
  assert.ok(!record.tags.some(t => /werbung|series:/i.test(t)));
  assert.deepEqual(M.cleanTags(['National characteristics, Chin', 'National characteristics, Chinese', 'nyt:bestseller', 'Fiction', 'China']), ['National characteristics, Chinese', 'China']);
});

test('a file with no ISBN: the publisher and year all sure sources agree on; none when they differ; series blurbs cut (2026-11-27)', () => {
  const { merge } = require('./match');
  const STD = require('./standard');
  const file = { title: 'Crisis', field_sources: '{}', isbns: [], genres: [], tags: [] };
  const c = (source, publisher, editionDate) => ({ source, title: 'Crisis', authors: [{ name: 'Henry Kissinger' }], publisher, editionDate, match: { score: 1, byIsbn: false }, sure: true });
  let r = merge(file, [{ ...c('hardcover', null, null), firstPublished: 2003 }, c('openlibrary', 'Simon & Schuster', '2003'), c('google', 'Simon and Schuster', null)]);
  assert.equal(r.record.publisher, 'Simon & Schuster'); assert.equal(r.from.publisher, 'openlibrary+google');
  assert.equal(r.record.year, 2003);
  r = merge(file, [c('openlibrary', 'Macmillan Publishers New Zealand Ltd', '2026'), c('google', 'Simon and Schuster', '2026')]);
  assert.equal(r.record.publisher, undefined, 'sources disagree');
  r = merge({ ...file, isbns: ['9781035037919'] }, [c('openlibrary', 'Tor', '2026'), c('google', 'Tor UK', '2026')]);
  assert.equal(r.record.publisher, undefined, 'a file with its own ISBN waits for the record of that ISBN');
  assert.equal(STD.cleanDescription('Kant is arguably the most influential modern philosopher, and one of the most difficult; Scruton shows why. ABOUT THE SERIES: The Very Short Introductions series contains hundreds of titles.'),
    'Kant is arguably the most influential modern philosopher, and one of the most difficult; Scruton shows why.');
});
