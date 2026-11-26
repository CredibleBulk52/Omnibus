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
    const reply = (status, body) => ({ status, ok: status < 300, headers: { get: () => null }, text: async () => JSON.stringify(body), arrayBuffer: async () => Buffer.alloc(5000, 1) });
    if (url.startsWith('https://openlibrary.org')) {
      const p = url.slice('https://openlibrary.org'.length);
      if (p.startsWith('/search.json')) {
        const q = new URL(url).searchParams;
        if (/salt archive/i.test(q.get('title'))) return reply(200, { docs: [
          { key: '/works/OL9W', title: 'The Salt Archive', author_name: ['Mira Okafor'], first_publish_year: 2012, cover_i: 9, subject: ['Fantasy'] },
          { key: '/works/OL8W', title: 'Salt', author_name: ['Someone Else'], first_publish_year: 2001 }] });
        return reply(200, { docs: [] });
      }
      if (p === '/works/OL9W.json') return reply(200, { key: '/works/OL9W', title: 'The Salt Archive', description: 'A tidewright keeps the archive of salt. ' + LONG, subjects: ['Fantasy', 'Epic fantasy'] });
      return OL[p] ? reply(200, OL[p]) : reply(404, { error: 'notfound' });
    }
    if (url.startsWith('https://www.googleapis.com')) return reply(200, /isbn%3A9781529087208|isbn:9781529087208/.test(url) ? GOOGLE_ISBN : { totalItems: 0 });
    if (url.startsWith('https://api.hardcover.app')) {
      const body = JSON.parse(opts.body);
      if (/cached_contributors/.test(body.query)) return reply(200, { errors: [{ message: "field 'cached_contributors' not found in type: 'books'" }] });
      if (/editions/.test(body.query) && body.variables.isbn === '9781529087208') return reply(200, HC_SMALL);
      if (/search/.test(body.query)) return reply(200, { data: { search: { results: { hits: [] } } } });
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
  assert.equal(r.record.language, 'en'); assert.equal(r.record.isbn, '9781529087208');
  assert.deepEqual(r.record.genres.slice(0, 2), ['Space Opera', 'Science Fiction']); assert.equal(r.record.kind, 'fiction');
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
  assert.match(r.record.description, /tidewright/); assert.deepEqual(r.record.genres, ['Epic Fantasy', 'Fantasy']);
  book('b3', 'admin', null, { junk: 1 });
  const j = await L.lookup('b3');
  assert.equal(j.status, 'none'); assert.deepEqual(j.bySource.openlibrary.asked, []);
});

test('matching and genres', () => {
  assert.equal(M.titleScore('Kant', 'Kant: A Very Short Introduction'), 0.85);
  assert.equal(M.authorScore([{ name: 'J.R.R. Tolkien' }], [{ name: 'J. R. R. Tolkien' }]), 1);
  const g = mapSubjects(['History', 'Politics and government', 'Iraq', 'World War, 1939-1945']);
  assert.equal(g.kind, 'nonfiction'); assert.ok(g.genres.includes('Military History') && g.genres.includes('History'));
  assert.ok(g.tags.includes('Iraq'));
});
