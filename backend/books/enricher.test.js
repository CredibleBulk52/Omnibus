'use strict';
// The book enricher (enricher.js) and the Library care routes (careRoutes.js), 2026-11-26. The AI is a
// stand-in that answers from a function; the book sources answer nothing (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createLookupLane } = require('./sources/lane');
const { createBookLookup } = require('./lookup');
const { createBookEnricher, parseAnswer, verifiedIsbn } = require('./enricher');
const { registerCareRoutes } = require('./careRoutes');
const { GENRE_VERSION } = require('./genres');

const LONG = 'Captain Blite and Agent Cormac thought they had beaten the AI Straeger, but its war is far from over, and the Polity must stand with the Prador against it.';

function setup(t, answer) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-enr-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const nothing = async () => ({ status: 404, ok: false, headers: { get: () => null }, text: async () => '{}', arrayBuffer: async () => Buffer.alloc(0) });
  const lane = createLookupLane({ db, fetchImpl: nothing, sleep: async () => {}, now: () => 0 });
  const settings = new Map();
  const getSetting = k => settings.get(k) ?? null, setSetting = (k, v) => settings.set(k, v);
  const L = createBookLookup({ db, lane, getSetting, dbDir: dir, fetchImpl: nothing });
  const prompts = [];
  const ai = { complete: async o => { prompts.push(o.prompt); const a = answer(o.prompt, prompts.length); return { text: typeof a === 'string' ? a : JSON.stringify(a), model: 'claude-haiku-5-5', usage: { input_tokens: 1000, output_tokens: 200 } }; } };
  let ready = true;
  const E = createBookEnricher({ db, lookup: L, ai, aiReady: () => ready, callCost: () => 0.002, estimateCost: () => 0.003, modelFor: () => 'claude-haiku-5-5', getSetting, setSetting });
  const book = (id, title, author, { status = null, junk = 0, by = 'epub', genres = '[]', description = null, kind = null, created = '2026-01-01 00:00:00' } = {}) => {
    db.prepare(`INSERT INTO books (id, title, sort_title, genres, junk_title, identified_by, metadata_status, field_sources, locked, description, kind, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, '{}', '[]', ?, ?, ?)`).run(id, title, title.toLowerCase(), genres, junk, by, status, description, kind, created);
    if (author) { db.prepare('INSERT OR IGNORE INTO book_people (id, name) VALUES (?, ?)').run('p_' + author, author); db.prepare("INSERT INTO book_credits VALUES (?, ?, 'author', 0)").run(id, 'p_' + author); }
    db.prepare("INSERT INTO book_copies (id, book_id, kind, format, path) VALUES (?, ?, 'ebook', 'mobi', ?)").run('k_' + id, id, path.join(dir, `${id} ${title}.mobi`));
  };
  const cand = (id, source, sid, data, score = 0.9) => db.prepare('INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, ?, ?, ?, ?)')
    .run(id, source, sid, score, JSON.stringify({ source, sourceId: sid, match: { score, title: 1, author: 1 }, ...data }));
  return { db, L, E, book, cand, prompts, settings, setReady: v => { ready = v; } };
}

test('pick: a sure pick among the review candidates settles the book; Undo puts it back', async t => {
  const { db, E, book, cand, prompts } = setup(t, () => ({ pick: { candidate: 'C1', confidence: 'sure', reason: 'Same title and author' }, genres: ['Space Opera'], kind: 'fiction', audience: 'adult',
    series: null, description: null }));
  book('da', 'Dark Agent', 'Neal Asher', { status: 'review' });
  cand('da', 'google', 'gd1', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], description: 'Google: ' + LONG, language: 'en', editionDate: '2025-04-10', series: [] });
  cand('da', 'openlibrary', 'OL1W', { title: 'Dark Agents of Somewhere', authors: [{ name: 'Someone' }] }, 0.5);
  const r = await E.enrichBook('da', { reason: 'backlog' });
  assert.equal(r.status, 'applied'); assert.ok(r.applied.includes('pick'));
  assert.match(prompts[0], /C1\. Google Books: "Dark Agent" — Neal Asher/);
  const b = db.prepare('SELECT * FROM books WHERE id = ?').get('da');
  assert.equal(b.metadata_status, 'settled'); assert.match(b.description, /^Google:/);
  assert.equal(JSON.parse(b.field_sources).description, 'google', 'the picked record keeps its own source');
  assert.ok(b.ai_enriched_at);
  assert.equal(E.undoAnswer(r.answerId), true);
  const u = db.prepare('SELECT metadata_status, description FROM books WHERE id = ?').get('da');
  assert.equal(u.metadata_status, 'review'); assert.equal(u.description, null);
});

test('identify: a book known by its file name gets its real title (no invented ISBN); likely picks are only suggested', async t => {
  const { db, E, book, cand } = setup(t, (p, n) => n === 1
    ? { identity: { title: 'Crisis', subtitle: 'The Anatomy of Two Major Foreign Policy Crises', authors: ['Henry Kissinger'], isbn: '9780743249119', confidence: 'sure' }, genres: ['International Relations', 'History'],
      kind: 'nonfiction', audience: 'adult', series: null, description: null }
    : { pick: null });
  book('cr', 'crisis_scan_final', null, { status: 'none', junk: 1, by: 'file name' });
  const r = await E.enrichBook('cr', { reason: 'import' });
  const b = db.prepare('SELECT * FROM books WHERE id = ?').get('cr');
  assert.equal(b.title, 'Crisis'); assert.equal(b.subtitle, 'The Anatomy of Two Major Foreign Policy Crises');
  assert.equal(JSON.parse(b.field_sources).title, 'assistant'); assert.equal(b.isbn, null, 'the ISBN was in neither the text nor the file names');
  assert.deepEqual(JSON.parse(b.genres), ['International Relations', 'History']);
  assert.ok(r.applied.includes('identity') && r.applied.includes('genres'));

  const s = setup(t, () => ({ pick: { candidate: 'C1', confidence: 'likely', reason: 'Probably' }, genres: [], series: { name: 'Polity', position: '3', confidence: 'likely' }, description: null }));
  s.book('x', 'Gridlinked', 'Neal Asher', { status: 'review', genres: '["Science Fiction"]', description: 'x'.repeat(100) });
  s.cand('x', 'hardcover', '55', { title: 'Gridlinked', authors: [{ name: 'Neal Asher' }] });
  const r2 = await s.E.enrichBook('x');
  assert.equal(r2.status, 'suggested'); assert.deepEqual(Object.keys(r2.suggestion).sort(), ['pick', 'series'], 'a series no source names is only suggested');
  assert.equal(s.E.suggestions().length, 1);
  await s.E.accept(r2.answerId, 'series');
  assert.equal(s.db.prepare('SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').get('x').name, 'Polity');
});

test('fills only what is missing: genres from the list, a series a source confirms, a description; locked fields stay', async t => {
  const { db, E, book, cand } = setup(t, () => ({ genres: ['Space Opera', 'Not A Genre', 'Science Fiction'], kind: 'fiction', audience: 'adult',
    series: { name: "Time's Shadow", position: '2', confidence: 'sure' }, description: LONG, pick: null }));
  book('da', 'Dark Agent', 'Neal Asher', { status: 'settled' });
  cand('da', 'hardcover', '900', { title: 'Dark Agent', series: [{ name: "Time's Shadow", position: '2' }] });
  db.prepare(`UPDATE books SET locked = '["description"]' WHERE id = 'da'`).run();
  const r = await E.enrichBook('da');
  const b = db.prepare('SELECT * FROM books WHERE id = ?').get('da');
  assert.deepEqual(JSON.parse(b.genres), ['Space Opera', 'Science Fiction']);
  assert.equal(b.metadata_status, 'settled'); assert.equal(b.description, null, 'locked: left alone');
  assert.ok(!r.applied.includes('description'));
  assert.equal(db.prepare('SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').get('da').name, "Time's Shadow");
  assert.equal(JSON.parse(b.field_sources).series, 'assistant');
});

test('new imports, the backlog, runs with Undo, genre retag, and no key', async t => {
  const { db, E, book, settings, setReady } = setup(t, p => (/Choose up to 4 genres/.test(p) ? { genres: ['Mystery'], kind: 'fiction', audience: 'adult' }
    : { genres: ['Fantasy'], kind: 'fiction', audience: 'adult', series: null, description: null }));
  book('a', 'Old Book', 'A Writer', { status: 'settled', description: 'x'.repeat(100), kind: 'nonfiction' });
  assert.deepEqual(E.newImports(), [], 'the first time only marks where new starts');
  assert.ok(settings.get('books_enricher_since'));
  book('b', 'New Book', 'B Writer', { status: 'settled', description: 'y'.repeat(100), kind: 'nonfiction', created: '2099-01-01 00:00:00' });
  assert.deepEqual(E.newImports(), ['b']);
  const bl = E.backlog();
  assert.equal(bl.total, 2); assert.equal(bl.counts.genres, 2); assert.equal(bl.perBook, 0.003);
  const job = await E.run(bl.ids, { reason: 'backlog' });
  assert.equal(job.applied, 2); assert.equal(Math.round(job.cost * 1000), 4);
  assert.deepEqual(JSON.parse(db.prepare('SELECT genres FROM books WHERE id = ?').get('a').genres), ['Fantasy']);
  assert.equal(E.backlog().total, 0, 'each book once');
  assert.equal(E.undoRun(job.runId), 2);
  assert.deepEqual(JSON.parse(db.prepare('SELECT genres FROM books WHERE id = ?').get('a').genres), []);
  // Genres retag
  assert.equal(E.genresPending().length, 2);
  const g = await E.run(E.genresPending(), { kind: 'genres' });
  assert.equal(g.applied, 2); assert.equal(db.prepare('SELECT genre_version FROM books WHERE id = ?').get('a').genre_version, GENRE_VERSION);
  assert.equal(E.genresPending().length, 0);
  // No key: refused, nothing marked.
  setReady(false);
  book('c', 'Third', 'C Writer', { status: 'settled', description: 'z'.repeat(100) });
  await assert.rejects(E.run(['c']), /No AI key/);
  const r = await E.enrichBook('c');
  assert.equal(r.status, 'failed'); assert.match(r.error, /No AI key/);
});

test('helpers: answers in code fences; ISBNs only from the text', () => {
  assert.deepEqual(parseAnswer('```json\n{"genres": ["History"]}\n```'), { genres: ['History'] });
  assert.equal(parseAnswer('no json here'), null);
  assert.equal(verifiedIsbn('978-0-316-12908-4', 'Copyright page ISBN 9780316129084'), '9780316129084');
  assert.equal(verifiedIsbn('9780316129084', 'nothing'), null);
});

test('care: duplicate copies and books without details', async t => {
  const { db, E, book } = setup(t, () => ({}));
  book('d1', 'Leviathan Wakes', 'James S. A. Corey', { status: 'settled' });
  book('d2', 'Leviathan Wakes', 'James S. A. Corey', { status: 'settled' });
  book('d3', 'Caliban\'s War', 'James S. A. Corey', { status: 'settled' });
  book('d4', 'Calibans War (2012)', 'Someone Else');
  db.prepare("INSERT INTO book_identifiers VALUES ('d3', 'isbn', '9780316129060'), ('d4', 'isbn', '9780316129060')").run();
  const routes = {};
  const app = { get: (p, ...h) => { routes[`GET ${p}`] = h.pop(); }, post: (p, ...h) => { routes[`POST ${p}`] = h.pop(); } };
  const care = registerCareRoutes({ app, db, requireAdmin: (q, s, n) => n(), enricher: E });
  const groups = care.duplicateGroups();
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(g => g.reasons[0]).sort(), ['same ISBN 9780316129060', 'same title and author']);
  const res = { json: v => (res.body = v), status: () => res };
  routes['POST /api/admin/bookshelf/duplicates/dismiss']({ body: { key: groups[0].key } }, res);
  assert.equal(care.duplicateGroups().length, 1);
  routes['GET /api/admin/bookshelf/checks']({ query: { gap: 'notLookedUp' } }, res);
  assert.equal(res.body.counts.notLookedUp, 1); assert.equal(res.body.counts.noGenres, 4); assert.deepEqual(res.body.books.map(b => b.id), ['d4']);
});

test('epubText: the first documents in reading order, cover and contents passed over', async t => {
  const archiver = require('archiver');
  const { epubText } = require('./sidecars');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-epubtext-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'b.epub');
  const out = fs.createWriteStream(file), z = archiver('zip');
  const done = new Promise((res, rej) => { out.on('close', res); z.on('error', rej); });
  z.pipe(out);
  z.append('application/epub+zip', { name: 'mimetype', store: true });
  z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest>
    <item id="cov" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="tp" href="text/title%20page.xhtml" media-type="application/xhtml+xml"/><item id="ch" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="cov"/><itemref idref="tp"/><itemref idref="ch"/></spine></package>`, { name: 'OPS/content.opf' });
  z.append('<html><body><img src="c.jpg"/>Cover</body></html>', { name: 'OPS/cover.xhtml' });
  z.append('<html><head><style>p{}</style></head><body><h1>Armed Struggle</h1><p>The History of the IRA</p><p>Richard English</p><p>ISBN 978-0-330-49388-8 &amp; more</p></body></html>', { name: 'OPS/text/title page.xhtml' });
  z.append('<html><body><p>Chapter one begins in 1916, when the Rising was put down within a week.</p></body></html>', { name: 'OPS/text/ch1.xhtml' });
  z.finalize(); await done;
  const text = await epubText(file);
  assert.match(text, /^Armed Struggle\nThe History of the IRA/);
  assert.match(text, /ISBN 978-0-330-49388-8 & more/); assert.match(text, /Chapter one begins in 1916/); assert.doesNotMatch(text, /Cover/);
  assert.equal(verifiedIsbn('9780330493888', text), '9780330493888');
});
