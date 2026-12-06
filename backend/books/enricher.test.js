'use strict';
// The book enricher, version 2 (enricher.js: a reviewer of the evidence) and the Library care routes
// (careRoutes.js), 2026-11-26. The AI and the web search are stand-ins that answer from functions; the book
// sources cannot be reached, so the records saved in book_candidates are the evidence; covers come from a
// stand-in fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const ZipArchive = require('archiver').ZipArchive;
const sharp = require('sharp');
const { initBooksSchema } = require('./schema');
const { createLookupLane } = require('./sources/lane');
const { createBookLookup } = require('./lookup');
const { createBookEnricher, parseAnswer, verifiedIsbn, candHolds, pageHolds, overlap } = require('./enricher');
const { registerCareRoutes } = require('./careRoutes');

const BLURB = 'Captain Blite and Agent Cormac thought they had defeated the malevolent AI Straeger. But Straeger\'s mission to plunge the galaxy into war is far from over, and the Polity must stand with the Prador against it.';
const GOOGLE_DESC = `Neal Asher's second suspenseful space opera returns. "Balls-to-the-walls levels of exuberance" —Locus Magazine. FORGE A NEW FUTURE. OR BE CONSUMED BY THE PAST. ${BLURB}`;

async function epub(file, html) {
  const out = fs.createWriteStream(file), z = new ZipArchive();
  const done = new Promise((res, rej) => { out.on('close', res); z.on('error', rej); });
  z.pipe(out);
  z.append('application/epub+zip', { name: 'mimetype', store: true });
  z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', { name: 'META-INF/container.xml' });
  z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest>
    <item id="cov" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="tp" href="text/title%20page.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="cov"/><itemref idref="tp"/></spine></package>`, { name: 'OPS/content.opf' });
  z.append('<html><body><img src="c.jpg"/>Cover</body></html>', { name: 'OPS/cover.xhtml' });
  z.append(`<html><head><style>p{}</style></head><body>${html}</body></html>`, { name: 'OPS/text/title page.xhtml' });
  z.finalize(); await done;
}

async function setup(t, answer, { web = null, wrap = L => L, afterRun = null } = {}) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-enr-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const offline = async () => { const e = new Error('offline'); e.code = 'ECONNREFUSED'; throw e; };
  const big = await sharp({ create: { width: 500, height: 760, channels: 3, background: '#246' } }).jpeg().toBuffer();
  const images = async url => ({ ok: /good|isbn/.test(url), status: /good|isbn/.test(url) ? 200 : 404, arrayBuffer: async () => big });
  const lane = createLookupLane({ db, fetchImpl: offline, sleep: async () => {}, now: () => 0 });
  const settings = new Map();
  const getSetting = k => settings.get(k) ?? null, setSetting = (k, v) => settings.set(k, v);
  const L = createBookLookup({ db, lane, getSetting, dbDir: dir, fetchImpl: images });
  const prompts = [];
  const ai = { complete: async o => { prompts.push(o.prompt); const a = answer(o.prompt, prompts.length); return { text: typeof a === 'string' ? a : JSON.stringify(a), model: 'claude-haiku-5-5', usage: { input_tokens: 1000, output_tokens: 200 } }; } };
  let ready = true;
  const E = createBookEnricher({ db, lookup: wrap(L), ai, aiReady: () => ready, callCost: () => 0.002, estimateCost: () => 0.003, modelFor: id => (id === 'web_lookup' ? 'gemini:gemini-3.8-flash' : 'claude-haiku-5-5'),
    getSetting, setSetting, webLookup: web, afterRun });
  const book = async (id, title, author, { status = 'settled', junk = 0, by = 'epub', genres = '["Science Fiction"]', description = null, kind = 'fiction', created = '2026-01-01 00:00:00',
    page = null, year = null, sources = '{}', cover = 'k', name = null } = {}) => {
    db.prepare(`INSERT INTO books (id, title, sort_title, genres, junk_title, identified_by, metadata_status, field_sources, locked, description, kind, created_at, year, cover_copy_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`).run(id, title, title.toLowerCase(), genres, junk, by, status, sources, description, kind, created, year, cover === 'k' ? 'k_' + id : null);
    if (author) { db.prepare('INSERT OR IGNORE INTO book_people (id, name) VALUES (?, ?)').run('p_' + author, author); db.prepare("INSERT INTO book_credits VALUES (?, ?, 'author', 0)").run(id, 'p_' + author); }
    const file = path.join(dir, name || `${id}.${page ? 'epub' : 'mobi'}`);
    if (page) await epub(file, page); else fs.writeFileSync(file, 'mobi');
    db.prepare("INSERT INTO book_copies (id, book_id, kind, format, path) VALUES (?, ?, 'ebook', ?, ?)").run('k_' + id, id, page ? 'epub' : 'mobi', file);
  };
  const cand = (id, source, sid, data, score = 0.95) => db.prepare('INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, ?, ?, ?, ?)')
    .run(id, source, sid, score, JSON.stringify({ source, sourceId: sid, match: { score, title: 1, author: 1 }, ...data }));
  return { db, L, E, book, cand, prompts, settings, dir, setReady: v => { ready = v; } };
}
const fields = (db, id) => db.prepare('SELECT * FROM books WHERE id = ?').get(id);

test('review: gaps filled, errors corrected, only with checked evidence; edition facts only from this file\'s edition; the description tidied; Undo', async t => {
  const { db, E, book, cand, prompts } = await setup(t, () => ({
    changes: [
      { field: 'firstPublished', value: '2025', evidence: ['page', 'C2'], reason: 'copyright page' },          // empty: filled
      { field: 'year', value: '2026', evidence: ['C1'], reason: 'US edition' },                                // another edition's: rejected
      { field: 'isbn', value: '9781645061007', evidence: ['C1'] },                                             // an ISBN from a record: rejected
      { field: 'publisher', value: 'Tor', evidence: ['page'], reason: 'copyright page' },                      // empty: filled from the page
      { field: 'language', value: 'en', evidence: ['C1'] },                                                    // work fact: filled
      { field: 'subtitle', value: 'Time\'s Shadow Book Two', evidence: ['C2'] },                               // filled by Google before, one record: suggested
      { field: 'series', value: 'Made Up Saga', evidence: [] },                                                // no evidence: rejected
    ],
    description: { action: 'clean', from: 'C1', text: `Neal Asher's second suspenseful space opera returns. ${BLURB}` },
    genres: ['Space Opera'], kind: 'fiction', audience: 'adult' }));
  await book('da', 'Dark Agent', 'Neal Asher', { sources: '{"subtitle":"google"}', page: '<h1>Dark Agent</h1><p>Neal Asher</p><p>First published 2025 by Tor, an imprint of Pan Macmillan</p>' });
  db.prepare("UPDATE books SET subtitle = 'A Novel' WHERE id = 'da'").run();
  cand('da', 'google', 'gd1', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], description: GOOGLE_DESC, language: 'en', editionDate: '2026-02-03', pages: 470, isbn13: '9781645061007', publisher: 'Simon and Schuster', sure: true });
  cand('da', 'hardcover', '901', { title: 'Dark Agent', subtitle: 'Time\'s Shadow Book Two', authors: [{ name: 'Neal Asher' }], editionDate: '2025-04-10', publisher: 'Tor UK' });
  const r = await E.enrichBook('da', { reason: 'manual' });
  assert.match(prompts[0], /First published 2025 by Tor/); assert.match(prompts[0], /C2\. Hardcover/); assert.doesNotMatch(prompts[0], /\(same ISBN: this file/, 'no record is this file\'s edition');
  assert.equal(r.status, 'applied');
  const b = fields(db, 'da');
  assert.equal(b.first_published, 2025); assert.equal(b.publisher, 'Tor'); assert.equal(b.language, 'en');
  assert.equal(b.year, null); assert.equal(b.isbn, null);
  const why = Object.fromEntries(r.log.filter(l => l.status === 'rejected').map(l => [l.field, l.why]));
  assert.match(why.year, /another edition/); assert.match(why.isbn, /only from the book's own pages/); assert.match(why.series, /no record/);
  assert.equal(r.suggestion.changes.subtitle.value, 'Time\'s Shadow Book Two');
  assert.doesNotMatch(b.description, /Locus|FORGE/); assert.match(b.description, /Captain Blite/);
  assert.equal(JSON.parse(b.field_sources).firstPublished, 'assistant'); assert.equal(b.ai_version, 3);
  await E.accept(r.answerId, 'change:subtitle');
  assert.equal(fields(db, 'da').subtitle, 'Time\'s Shadow Book Two');
  assert.equal(E.undoAnswer(r.answerId), true);
  const u = fields(db, 'da');
  assert.equal(u.first_published, null); assert.equal(u.description, null); assert.equal(u.subtitle, 'A Novel');
});

test('edition facts from the record with the book\'s own ISBN, all from that one record', async t => {
  const { db, E, book, cand, prompts } = await setup(t, () => ({ changes: [
    { field: 'publisher', value: 'Tor', evidence: ['C1'] }, { field: 'pages', value: '610', evidence: ['C2'] }, { field: 'pages', value: '480', evidence: ['C1'] }],
    description: { action: 'keep' } }));
  await book('ag', 'Dark Agent', 'Neal Asher', { page: '<p>Dark Agent</p><p>ISBN 978-1-0350-3791-9</p>' });
  cand('ag', 'hardcover', 'h1', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], isbn13: '9781035037919', publisher: 'Tor', pages: 480 }, 0.97);
  cand('ag', 'google', 'g1', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], isbn13: '9781645061007', publisher: 'Simon and Schuster', pages: 610 });
  const r = await E.enrichBook('ag');
  assert.match(prompts[0], /C1\. Hardcover \(same ISBN: this file's edition\)/);
  const b = fields(db, 'ag');
  assert.equal(b.publisher, 'Tor'); assert.equal(b.pages, 480);
  assert.ok(r.log.some(l => l.field === 'pages' && l.value === '610' && l.status === 'rejected'));
});

test('corrections: two sources agreeing, or a value from the file name; a rewrite is not a tidy', async t => {
  const { db, E, book, cand } = await setup(t, () => ({
    changes: [{ field: 'firstPublished', value: '2011', evidence: ['C1', 'C2'] }, { field: 'subtitle', value: 'Ships of the Belt', evidence: ['C1'] }],
    description: { action: 'clean', from: 'C1', text: 'An entirely different summary that the model wrote by itself about wars between ships and lost colonies in deep space.' } }));
  await book('lw', 'Leviathan Wakes', 'James S. A. Corey', { description: null, sources: '{"firstPublished":"openlibrary","subtitle":"file"}' });
  db.prepare("UPDATE books SET first_published = 2010, subtitle = 'Expanse 1' WHERE id = 'lw'").run();
  cand('lw', 'google', 'g1', { title: 'Leviathan Wakes', subtitle: 'Ships of the Belt', editionDate: '2011-06-15', description: BLURB, sure: true });
  cand('lw', 'hardcover', 'h1', { title: 'Leviathan Wakes', firstPublished: 2011 });
  const r = await E.enrichBook('lw');
  const b = fields(db, 'lw');
  assert.equal(b.first_published, 2011); assert.equal(b.subtitle, 'Ships of the Belt');
  assert.equal(b.description, null, 'the tidy was not the source\'s words');
  assert.ok(r.log.some(l => l.field === 'description' && l.status === 'rejected'));
});

test('pick for a book waiting for review; a title page identity the book already has is not suggested', async t => {
  const { db, E, book, cand } = await setup(t, () => ({ pick: { candidate: 'C1', confidence: 'sure', reason: 'same' }, identity: { title: 'Dark Agent', authors: ['Neal Asher'], confidence: 'sure' },
    changes: [], description: { action: 'keep' } }));
  await book('x', 'Dark Agent', 'Neal Asher', { status: 'review', by: 'file name', description: 'x'.repeat(100) });
  cand('x', 'google', 'g9', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], description: BLURB, language: 'en' }, 0.8);
  const r = await E.enrichBook('x');
  assert.ok(r.applied.includes('pick')); assert.equal(r.suggestion.identity, undefined);
  assert.equal(fields(db, 'x').metadata_status, 'settled');
});

test('covers from other editions (no AI), and the web for what is still missing', async t => {
  const webCalls = [];
  const web = { lookup: async (q, o) => { webCalls.push({ q, o }); return { grounded: true, notes: 'Leviathan Wakes was first published in 2011 by Orbit. It is the first novel in The Expanse series.', sources: [{ url: 'https://www.orbitbooks.net/x' }], cost: 0 }; } };
  const { db, E, book, cand } = await setup(t, p => (/Notes from a web search/.test(p) ? { firstPublished: '2011', series: 'The Expanse', seriesIndex: '1', coverUrl: null }
    : { changes: [], description: { action: 'keep' } }), { web });
  await book('lw', 'Leviathan Wakes', 'James S. A. Corey', { cover: null, description: 'y'.repeat(100) });
  cand('lw', 'hardcover', 'h1', { title: 'Leviathan Wakes', authors: [{ name: 'James S. A. Corey' }], coverUrl: 'https://img/bad.jpg' });
  cand('lw', 'openlibrary', 'o1', { title: 'Leviathan Wakes', authors: [{ name: 'James S. A. Corey' }], coverUrl: 'https://img/good.jpg' });
  const r = await E.enrichBook('lw');
  const b = fields(db, 'lw');
  assert.ok(b.cover_file && r.applied.includes('cover')); assert.equal(JSON.parse(b.field_sources).cover, 'openlibrary');
  assert.equal(webCalls.length, 1); assert.equal(webCalls[0].o.detail, 'book'); assert.match(webCalls[0].q, /first published/); assert.doesNotMatch(webCalls[0].q, /front cover/);
  assert.equal(b.first_published, 2011); assert.equal(JSON.parse(b.field_sources).firstPublished, 'web');
  assert.equal(db.prepare('SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').get('lw').name, 'The Expanse');
});

test('new imports, the backlog (older reviews only on a click), runs with Undo, and no key (the genre retag was retired 2026-12-02)', async t => {
  const { db, E, book, settings, setReady } = await setup(t, () => ({ changes: [], genres: ['Fantasy'], description: { action: 'keep' }, kind: 'fiction', audience: 'adult' }));
  await book('a', 'Old Book', 'A Writer', { description: 'x'.repeat(100), genres: '[]' });
  assert.deepEqual(E.newImports(), [], 'the first time only marks where new starts');
  assert.ok(settings.get('books_enricher_since'));
  await book('b', 'New Book', 'B Writer', { description: 'y'.repeat(100), genres: '[]', created: '2099-01-01 00:00:00' });
  assert.deepEqual(E.newImports(), ['b']);
  db.prepare("UPDATE books SET ai_enriched_at = datetime('now'), ai_version = 1 WHERE id = 'a'").run();
  const bl = E.backlog();
  assert.equal(bl.total, 2); assert.equal(bl.counts.never, 1); assert.equal(bl.counts.older, 1);
  const job = await E.run(bl.ids, { reason: 'backlog' });
  assert.equal(job.applied, 2); assert.equal(E.backlog().total, 0, 'each book once');
  assert.equal(E.backlog({ all: true }).total, 2, 'every book again: only when asked');
  assert.equal(fields(db, 'a').audience, 'adult');
  assert.deepEqual(JSON.parse(fields(db, 'a').genres), [], 'genres are the classifier\'s, never the enricher\'s');
  assert.equal(E.undoRun(job.runId), 2);
  assert.equal(fields(db, 'a').audience, null);
  assert.equal(E.genresPending, undefined);
  assert.equal(E.retagBook, undefined);
  setReady(false);
  await book('c', 'Third', 'C Writer', { description: 'z'.repeat(100) });
  await assert.rejects(E.run(['c']), /No AI key/);
  const r = await E.enrichBook('c');
  assert.equal(r.status, 'failed'); assert.match(r.error, /No AI key/);
});

test('helpers: answers in code fences; evidence checks', () => {
  assert.deepEqual(parseAnswer('```json\n{"genres": ["History"]}\n```'), { genres: ['History'] });
  assert.equal(verifiedIsbn('978-0-316-12908-4', 'Copyright page ISBN 9780316129084'), '9780316129084');
  assert.equal(verifiedIsbn('9780316129084', 'nothing'), null);
  assert.equal(candHolds({ editionDate: '2011-06-15' }, 'firstPublished', '2011'), true);
  assert.equal(candHolds({ publisher: 'Orbit Books' }, 'publisher', 'Orbit'), true);
  assert.equal(candHolds({ pages: 470 }, 'pages', 480), true); assert.equal(candHolds({ pages: 470 }, 'pages', 999), false);
  assert.equal(pageHolds('First published in Great Britain 2025 by Tor', 'firstPublished', 2025), true);
  assert.equal(pageHolds('Copyright 2024', 'firstPublished', 2025), false);
  assert.ok(overlap(`Kept words. ${BLURB}`, GOOGLE_DESC) > 0.8);
});

test('care: duplicate copies and books without details', async t => {
  const { db, E, book } = await setup(t, () => ({}));
  await book('d1', 'Leviathan Wakes', 'James S. A. Corey');
  await book('d2', 'Leviathan Wakes', 'James S. A. Corey');
  await book('d3', 'Caliban\'s War', 'James S. A. Corey');
  await book('d4', 'Calibans War (2012)', 'Someone Else', { status: null, genres: '[]' });
  db.prepare("INSERT INTO book_identifiers VALUES ('d3', 'isbn', '9780316129060'), ('d4', 'isbn', '9780316129060')").run();
  const routes = {};
  const app = { delete() {}, get: (p, ...h) => { routes[`GET ${p}`] = h.pop(); }, post: (p, ...h) => { routes[`POST ${p}`] = h.pop(); }, put: (p, ...h) => { routes[`PUT ${p}`] = h.pop(); } };
  let writeChecks = 0;
  const pipeline = { dueWriteCount() { writeChecks++; return 0; } };
  const care = registerCareRoutes({ app, db, requireAdmin: (q, s, n) => n(), enricher: E, pipeline });
  const groups = care.duplicateGroups();
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(g => g.reasons[0]).sort(), ['same ISBN 9780316129060', 'same title and author']);
  const res = { json: v => (res.body = v), status: () => res };
  routes['POST /api/admin/bookshelf/duplicates/dismiss']({ body: { key: groups[0].key } }, res);
  assert.equal(care.duplicateGroups().length, 1);
  routes['GET /api/admin/bookshelf/checks']({ query: { gap: 'notLookedUp' } }, res);
  assert.equal(res.body.counts.notLookedUp, 1); assert.equal(res.body.counts.noGenres, 1); assert.deepEqual(res.body.books.map(b => b.id), ['d4']);
  routes['GET /api/admin/bookshelf/attention']({}, res);
  assert.equal(res.body.review, 0);
  // The overview (2026-11-27): what needs you (the badge), information, the pipeline and the group numbers.
  db.prepare("INSERT INTO book_ai_answers (book_id, kind, reason, status, error) VALUES ('d1', 'enrich', 'backlog', 'failed', 'x')").run();
  db.prepare("UPDATE books SET metadata_status = 'review' WHERE id = 'd3'").run();
  routes['GET /api/admin/bookshelf/overview']({}, res);
  const o = res.body;
  assert.deepEqual(o.needsYou, { review: 1, suggestions: 0, failedAi: 1, duplicates: 1, sameAuthors: 0, seriesToCheck: 0, classify: 0, scanErrors: 0, unwritten: 0 });
  assert.equal(o.badge, 3); assert.equal(o.total, 4); assert.equal(o.info.noDescription, 4);
  assert.equal(o.pipeline.lookups.review, 1); assert.equal(o.groups.duplicates, 1); assert.ok(o.groups.genres.genres > 10);
  routes['GET /api/admin/bookshelf/attention']({}, res);
  assert.equal(res.body.total, 3);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('books_auto_write', '1')").run();
  const checksBefore = writeChecks;
  routes['GET /api/admin/bookshelf/attention']({}, res);
  assert.equal(res.body.total, 3);
  assert.equal(writeChecks, checksBefore, 'an automatic write never contributes to the sidebar count');
  db.prepare("INSERT INTO book_ai_answers (book_id, kind, reason, status) VALUES ('d1', 'enrich', 'manual', 'applied')").run();
  routes['GET /api/admin/bookshelf/overview']({}, res);
  assert.equal(res.body.needsYou.failedAi, 0, 'a later review that worked clears it');
});

test('epubText: the first documents in reading order, the cover passed over', async t => {
  const { epubText } = require('./sidecars');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-epubtext-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'b.epub');
  await epub(file, '<h1>Armed Struggle</h1><p>The History of the IRA</p><p>Richard English</p><p>ISBN 978-0-330-49388-8 &amp; more</p>');
  const text = await epubText(file);
  assert.match(text, /^Armed Struggle\nThe History of the IRA/);
  assert.match(text, /ISBN 978-0-330-49388-8 & more/); assert.doesNotMatch(text, /Cover/);
  assert.equal(verifiedIsbn('9780330493888', text), '9780330493888');
});

test('a settled book: the fresh lookup refreshes what a lookup gave (old tags go), never what the AI or an admin set; the file-name hint clears', async t => {
  const fresh = { status: 'matched', bySource: {}, record: { tags: [], genres: ['Space Opera', 'Science Fiction'], description: 'Source text that is new.', language: 'en' },
    from: { tags: 'hardcover+google', genres: 'hardcover+google', description: 'google', language: 'google' } };
  const { db, E, book } = await setup(t, () => ({ changes: [], description: { action: 'keep' } }), { wrap: L => ({ ...L, lookup: async () => fresh }) });
  await book('da', 'Dark Agent', 'Neal Asher', { by: 'file name', description: 'Written by an earlier review.', genres: '["Adventure"]',
    sources: '{"title":"hardcover","tags":"hardcover","genres":"hardcover","description":"assistant"}' });
  db.prepare(`UPDATE books SET tags = '["kindle-import"]' WHERE id = 'da'`).run();
  assert.equal(E.needsOf('da').identify, false, 'a source has confirmed the title');
  const r = await E.enrichBook('da');
  const b = fields(db, 'da');
  assert.deepEqual(JSON.parse(b.tags), []); assert.deepEqual(JSON.parse(b.genres), ['Space Opera', 'Science Fiction']); assert.equal(b.language, 'en');
  assert.equal(b.description, 'Written by an earlier review.', 'the AI\'s description stays');
  assert.equal(b.metadata_status, 'settled'); assert.ok(r.applied.includes('refresh'));
});


test('genres and tags are the classifier\'s (2026-12-02): the enricher never asks for or writes them; Apply this record and lookups leave the classifier\'s', async t => {
  const { db, E, L, book, prompts } = await setup(t, () => ({ changes: [], description: { action: 'keep' }, genres: ['Adventure', 'Science Fiction'],
    tags: ['Space Opera', 'Military SF'], newTags: [{ name: 'Biopunk', genre: 'Science Fiction' }] }));
  await book('g1', 'Dark Agent', 'Neal Asher', { genres: '[]' });
  const r = await E.enrichBook('g1');
  assert.doesNotMatch(prompts[0], /The genres and tags/); assert.doesNotMatch(prompts[0], /"newTags"|"genres": \[/);
  assert.deepEqual(JSON.parse(fields(db, 'g1').genres), []); assert.deepEqual(JSON.parse(fields(db, 'g1').tags || '[]'), []);
  assert.ok(!r.suggestion?.tags); assert.ok(!r.applied.includes('genres'));
  assert.equal(E.needsOf('g1').genres, undefined, 'missing genres are not the enricher\'s gap');
  await assert.rejects(E.accept(r.answerId, 'tag:Biopunk'), /Nothing to accept|not found/i);
  // The classifier's labels stand like an admin's: the enricher and lookups leave them.
  await book('g3', 'Dragonflight', 'Anne McCaffrey', { genres: '["Science Fiction"]', sources: '{"genres":"classifier","tags":"classifier"}' });
  await E.enrichBook('g3');
  assert.deepEqual(JSON.parse(fields(db, 'g3').genres), ['Science Fiction']);
  await L.apply('g3', { genres: ['Fantasy'], tags: ['Epic Fantasy'] }, { genres: 'openlibrary', tags: 'openlibrary' }, { by: 'lookup' });
  assert.deepEqual(JSON.parse(fields(db, 'g3').genres), ['Science Fiction']);
});

test('new-tag proposals from before the classifier leave Metadata review at start; other parts of the same answer stay', async t => {
  const { db, L, book } = await setup(t, () => ({}));
  await book('p1', 'One', 'A Writer'); await book('p2', 'Two', 'B Writer');
  const ins = db.prepare("INSERT INTO book_ai_answers (book_id, kind, reason, suggestion, status) VALUES (?, 'enrich', 'import', ?, 'suggested')");
  const only = ins.run('p1', JSON.stringify({ tags: [{ name: 'Biopunk', genre: 'Science Fiction' }] })).lastInsertRowid;
  const both = ins.run('p2', JSON.stringify({ tags: [{ name: 'Biopunk', genre: 'Science Fiction' }], changes: { year: { value: 2011, was: null } } })).lastInsertRowid;
  createBookEnricher({ db, lookup: L });
  const row = id => db.prepare('SELECT suggestion, status FROM book_ai_answers WHERE id = ?').get(id);
  assert.deepEqual(row(only), { suggestion: null, status: 'dismissed' });
  assert.deepEqual([JSON.parse(row(both).suggestion), row(both).status], [{ changes: { year: { value: 2011, was: null } } }, 'suggested']);
});

test('Dark Agent, second run (2026-11-27): pages from the same publisher\'s print record; a tidy checked against every record\'s text; no Undo after a later lookup', async t => {
  const tidy = `Neal Asher's second suspenseful space opera returns. ${BLURB}`;
  const { db, E, book, cand } = await setup(t, () => ({ changes: [
    { field: 'pages', value: '610', evidence: ['C2'] }, { field: 'pages', value: '618', evidence: ['C3'] }, { field: 'publisher', value: 'Tor', evidence: ['page', 'C3'] }],
    description: { action: 'clean', from: 'C1', text: tidy } }));
  await book('da', 'Dark Agent', 'Neal Asher', { page: '<p>First published 2026 by Tor, an imprint of Pan Macmillan</p><p>ISBN 978-1-0350-3791-9</p>', description: GOOGLE_DESC });
  cand('da', 'hardcover', 'h1', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], isbn13: '9781035037919' }, 0.97);
  cand('da', 'google', 'g2', { title: 'Dark Agent: Time\'s Shadow Book 2', authors: [{ name: 'Neal Asher' }], isbn13: '9781761900860', publisher: 'Tor UK', pages: 618 });
  cand('da', 'google', 'g1', { title: 'Dark Agent', authors: [{ name: 'Neal Asher' }], isbn13: '9781645061007', publisher: 'Simon and Schuster', pages: 610, description: GOOGLE_DESC });
  const r = await E.enrichBook('da');
  const b = fields(db, 'da');
  assert.equal(b.publisher, 'Tor');
  assert.equal(b.pages, 618, 'the Tor print record\'s count, not the US edition\'s');
  assert.ok(r.log.some(l => l.field === 'pages' && l.value === '610' && l.status === 'rejected'));
  assert.equal(b.description, tidy, 'checked against Google\'s text though the AI named C1');
  // A later lookup: this review's Undo would bring back older data.
  const a = E.answersOf('da')[0];
  assert.equal(a.undoable, true);
  db.prepare("UPDATE books SET looked_up_at = datetime('now', '+1 minute') WHERE id = 'da'").run();
  assert.equal(E.answersOf('da')[0].undoable, false);
  assert.throws(() => E.undoAnswer(a.id), /looked up since/);
  assert.equal(fields(db, 'da').publisher, 'Tor');
  // After a reset its reviews are history: not listed.
  db.prepare("UPDATE book_ai_answers SET status = 'reset' WHERE book_id = 'da'").run();
  assert.equal(E.answersOf('da').length, 0);
});

test('a book looked up in the last fortnight: the review reads its saved records and asks no source (2026-11-27)', async t => {
  let asked = 0;
  const { db, E, book, cand, prompts } = await setup(t, () => ({ changes: [], description: { action: 'keep' } }),
    { wrap: L => ({ ...L, lookup: async (...a) => { asked++; return L.lookup(...a); } }) });
  await book('ab', 'Abaddon\'s Gate', 'James S. A. Corey');
  cand('ab', 'hardcover', 'h1', { title: 'Abaddon\'s Gate', authors: [{ name: 'James S. A. Corey' }], publisher: 'Orbit', isbn13: '9780316129077', sure: true }, 0.97);
  db.prepare("UPDATE books SET looked_up_at = datetime('now', '-2 days') WHERE id = 'ab'").run();
  await E.enrichBook('ab');
  assert.equal(asked, 0);
  assert.match(prompts[0], /C1\. Hardcover/);
  db.prepare("UPDATE books SET looked_up_at = datetime('now', '-20 days') WHERE id = 'ab'").run();
  await E.enrichBook('ab');
  assert.equal(asked, 1, 'an older lookup is asked again');
});

test('after a run that changed books, afterRun is told (metadataRoutes writes them when writing is on)', async t => {
  const seen = [];
  const { E, book, cand } = await setup(t, () => ({ changes: [{ field: 'firstPublished', value: '2013', evidence: ['C1', 'C2'] }], description: { action: 'keep' } }), { afterRun: j => seen.push(j.applied) });
  await book('ag', 'Abaddon\'s Gate', 'James S. A. Corey');
  cand('ag', 'hardcover', 'h1', { title: 'Abaddon\'s Gate', authors: [{ name: 'James S. A. Corey' }], firstPublished: 2013, sure: true }, 0.97);
  cand('ag', 'google', 'g1', { title: 'Abaddon\'s Gate', authors: [{ name: 'James S. A. Corey' }], editionDate: '2013-06-04', sure: true }, 0.95);
  await E.run(['ag'], { reason: 'backlog' });
  assert.deepEqual(seen, [1]);
});

test('China and the Great War (2026-11-27): a series that is a publisher\'s line becomes the line; a blurb from its own pages when the records only say "Publisher Description"', async t => {
  const BLURB2 = 'This book is the first full-length study of China\'s involvement in the First World War from perspectives of international history, using largely unknown archival materials from China, France, Germany, the UK, and the USA. It explains why China wanted to join the war, what its contributions were to the war effort and the emerging postwar world order.';
  const { db, E, book, cand } = await setup(t, () => ({ changes: [
    { field: 'series', value: 'Studies in the Social and Cultural History of Modern Warfare', evidence: ['page', 'C1'] }, { field: 'seriesIndex', value: '21', evidence: ['page'] }],
    description: { action: 'clean', from: 'C1', text: BLURB2 } }));
  await book('cg', 'China and the Great War', 'Guoqi Xu', { page: `<p>Studies in the Social and Cultural History of Modern Warfare</p><p>General Editor Jay Winter</p><p>${BLURB2}</p><p>Cambridge University Press 2005. ${'The war years. '.repeat(30)}</p>` });
  cand('cg', 'hardcover', 'h1', { title: 'China and the Great War', authors: [{ name: 'Guoqi Xu' }], description: 'Publisher Description', sure: true }, 0.97);
  const r = await E.enrichBook('cg');
  const b = fields(db, 'cg');
  assert.equal(b.line, 'Studies in the Social and Cultural History of Modern Warfare');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_series_entries WHERE book_id = 'cg'").get().n, 0, 'not a series');
  assert.ok(r.log.some(l => l.field === 'line' && l.status === 'filled'));
  assert.equal(b.description, BLURB2);
  assert.ok(r.log.some(l => l.field === 'description' && /pages/.test(l.status)));
});

test('no description anywhere and no pages: written from what the AI knows, for a settled book only (user, 2026-11-27)', async t => {
  const TEXT = 'A study of how China took part in the First World War, sending labourers to France and seeking a place in the postwar order.';
  const { db, E, book } = await setup(t, () => ({ changes: [], description: { action: 'write', from: 'knowledge', text: TEXT } }));
  await book('kn', 'China and the Great War', 'Guoqi Xu');
  await E.enrichBook('kn');
  assert.equal(fields(db, 'kn').description, TEXT);
  await book('un', 'scan_0042', null, { status: 'none', junk: 1, by: 'file name' });
  await E.enrichBook('un');
  assert.equal(fields(db, 'un').description, null, 'not for a book no source has identified');
});

test('Derecho internacional (2026-11-27): the file name names the publisher and year; a "tidy" of nothing is a written description', async t => {
  const TEXT = 'A Mexican textbook of public international law: its history, sources and subjects, the law of the sea, diplomatic relations and the settlement of disputes.';
  const { db, E, book, cand } = await setup(t, () => ({ changes: [
    { field: 'publisher', value: 'Editorial Porrúa', evidence: ['C1'] }, { field: 'year', value: '2009', evidence: ['file'] }, { field: 'year', value: '1999', evidence: ['C1'] }],
    description: { action: 'clean', from: 'C1', text: TEXT } }));
  await book('dx', 'Derecho internacional', 'César Sepúlveda', { year: 2025, name: '844941345-Sepulveda-Cesar-2009-Derecho-Internacional-Mexico-Porrua (2025).pdf' });
  cand('dx', 'openlibrary', 'o1', { title: 'Derecho internacional', authors: [{ name: 'César Sepúlveda' }], publisher: 'Porrúa', description: 'history  the international law', sure: true }, 1);
  const r = await E.enrichBook('dx');
  const b = fields(db, 'dx');
  assert.equal(b.publisher, 'Editorial Porrúa');
  assert.equal(b.year, 2009, 'corrected: the file name is the book\'s own');
  assert.equal(b.description, TEXT);
  assert.ok(r.log.some(l => l.field === 'description' && /what it knows/.test(l.status)));
});

test('duplicates (2026-11-27): Omnibus suggests one to keep; keeping it moves the other\'s files to the holding folder and forgets its record', async t => {
  const { db, E, book, dir } = await setup(t, () => ({}));
  await book('k1', 'Leviathan Wakes', 'James S. A. Corey', { status: 'settled', description: 'x' });
  await book('k2', 'Leviathan Wakes', 'James S. A. Corey', { status: null });
  const hold = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-hold-')); t.after(() => fs.rmSync(hold, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'k2.opf'), '<package/>');
  const app = { get() {}, post() {}, put() {}, delete() {} };
  const care = registerCareRoutes({ app, db, requireAdmin: (q, s, n) => n(), enricher: E, getRoot: () => dir, holdingRoot: hold });
  const [g] = care.duplicateGroups();
  assert.equal(g.suggest, 'k1'); assert.equal(g.suggestWhy, 'its record is settled');
  assert.equal(g.books[0].copies[0].rel, 'k1.mobi');
  const r = care.keepOne(g.key, 'k1');
  assert.deepEqual(r.errors, []);
  assert.equal(fs.existsSync(path.join(dir, 'k2.mobi')), false); assert.ok(fs.existsSync(path.join(hold, 'k2.mobi'))); assert.ok(fs.existsSync(path.join(hold, 'k2.opf')));
  assert.ok(fs.existsSync(path.join(dir, 'k1.mobi')), 'the kept one stays');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM books WHERE id = 'k2'").get().n, 0);
  assert.equal(care.duplicateGroups().length, 0);
  assert.throws(() => care.keepOne(g.key, 'k1'), /no longer there/);
});

test('Moreta (2026-11-27): a series name from one list and a number from another is rejected; a name with its own number is taken; a series from the matched records is not replaced', async t => {
  const { db, E, book, cand } = await setup(t, p => (/"Moreta/.test(p)
    ? { changes: [{ field: 'series', value: 'Dragonriders of Pern', evidence: ['C2'] }, { field: 'seriesIndex', value: '7', evidence: ['C1'] }] }
    : /"Dragondrums/.test(p) ? { changes: [{ field: 'series', value: 'Harper Hall of Pern', evidence: ['C1'] }] }
      : { changes: [{ field: 'series', value: 'Dragonriders of Pern', evidence: ['C1'] }, { field: 'seriesIndex', value: '3', evidence: ['C1'] }] }));
  const PERN = [{ name: 'Pern', position: '7' }, { name: 'Pern (Chronological Order)', position: '12' }];
  await book('mo', 'Moreta', 'Anne McCaffrey');
  cand('mo', 'hardcover', 'h1', { title: 'Moreta', authors: [{ name: 'Anne McCaffrey' }], series: PERN, sure: true }, 0.97);
  cand('mo', 'openlibrary', 'o1', { title: 'Moreta', authors: [{ name: 'Anne McCaffrey' }], series: [{ name: 'Dragonriders of Pern', position: '21' }] }, 0.95);
  // Its prompt shows every series a record lists.
  const r = await E.enrichBook('mo');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_series_entries WHERE book_id = 'mo'").get().n, 0);
  assert.ok(r.log.some(l => l.field === 'series' && l.status === 'rejected' && /this number/.test(l.why)), JSON.stringify(r.log));
  // A name with no number: the record's own number for it.
  await book('dd', 'Dragondrums', 'Anne McCaffrey');
  cand('dd', 'hardcover', 'h2', { title: 'Dragondrums', authors: [{ name: 'Anne McCaffrey' }], series: [{ name: 'Pern', position: '6' }, { name: 'Harper Hall of Pern', position: '3' }], sure: true }, 0.97);
  await E.enrichBook('dd');
  assert.deepEqual(db.prepare("SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = 'dd'").get(), { name: 'Harper Hall of Pern', position: '3' });
  // A book whose series came from a lookup keeps it.
  await book('wd', 'The White Dragon', 'Anne McCaffrey', { sources: '{"series":"hardcover"}' });
  db.prepare("INSERT INTO book_series (id, name) VALUES ('s_pern', 'Pern')").run();
  db.prepare("INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('wd', 's_pern', '5', 5)").run();
  cand('wd', 'hardcover', 'h3', { title: 'The White Dragon', authors: [{ name: 'Anne McCaffrey' }], series: [{ name: 'Dragonriders of Pern', position: '3' }, { name: 'Pern', position: '5' }], sure: true }, 0.97);
  const w = await E.enrichBook('wd');
  assert.ok(w.log.some(l => l.field === 'series' && /matched records/.test(l.why)));
  assert.equal(db.prepare("SELECT position FROM book_series_entries WHERE book_id = 'wd'").get().position, '5');
});

test('an older series suggestion is refused when the series comes from the records, or when no record pairs that name with a number', async t => {
  const { db, E, book, cand } = await setup(t, () => ({ changes: [] }));
  await book('dp', 'The Dolphins of Pern', 'Anne McCaffrey', { sources: '{"series":"hardcover"}' });
  db.prepare("INSERT INTO book_series (id, name) VALUES ('s_pern', 'Pern')").run();
  db.prepare("INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('dp', 's_pern', '12', 12)").run();
  cand('dp', 'hardcover', 'h1', { title: 'The Dolphins of Pern', authors: [{ name: 'Anne McCaffrey' }], series: [{ name: 'Pern', position: '12' }], sure: true }, 0.97);
  const ans = db.prepare("INSERT INTO book_ai_answers (book_id, kind, status, suggestion) VALUES ('dp', 'enrich', 'suggested', ?)").run(JSON.stringify({ changes: { series: { value: 'Dragonriders of Pern' } } })).lastInsertRowid;
  await assert.rejects(E.accept(ans, 'change:series'), /matched records/);
  db.prepare("UPDATE books SET field_sources = '{}' WHERE id = 'dp'").run();
  await assert.rejects(E.accept(ans, 'change:series'), /No record lists/);
  assert.equal(db.prepare("SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = 'dp'").get().name, 'Pern');
});

test('cover picked by hand (2026-11-27): one of the found covers, or the files\' own; locked', async t => {
  const { db, L, book, cand } = await setup(t, () => ({ changes: [] }));
  await book('bp', 'Bazaar Politics', 'Pierre Bourdieu');
  cand('bp', 'hardcover', 'h1', { title: 'Bazaar Politics', coverUrl: 'https://img.example/good-1.jpg', sure: true }, 0.97);
  cand('bp', 'google', 'g1', { title: 'Bazaar Politics', coverUrls: ['https://img.example/good-2.jpg', 'https://img.example/good-2-small.jpg'] }, 0.5);
  cand('bp', 'openlibrary', 'o1', { title: 'Bazaar Politics', coverUrl: 'https://img.example/good-1.jpg' }, 0.4);
  assert.deepEqual(L.coverChoices('bp').map(c => [c.url, c.source, c.matched]), [['https://img.example/good-1.jpg', 'hardcover', true], ['https://img.example/good-2.jpg', 'google', false]]);
  await assert.rejects(L.chooseCover('bp', 'https://elsewhere.example/x.jpg'), /not one the lookups found/);
  await L.chooseCover('bp', 'https://img.example/good-2.jpg');
  let b = fields(db, 'bp');
  assert.match(b.cover_file, /src-bp-/); assert.ok(JSON.parse(b.locked).includes('cover')); assert.equal(JSON.parse(b.field_sources).cover, 'edit');
  await L.chooseCover('bp', null);
  b = fields(db, 'bp');
  assert.equal(b.cover_file, null, 'the files\' own cover');
});

// User, 2026-12-05: "description rejected — not the source's own words" mostly on tidies that were already the book's description.
test('a tidy that is the description already: no line; one that drops praise and rejoins sentences: taken; another book\'s: a plain reason', async t => {
  const NOW = 'What is a family? Mario Puzo first answered that question, unforgettably, in his landmark bestseller The Godfather; with the creation of the Corleones he forever redefined the concept of blood loyalty. Now, thirty years later, Puzo offers his ultimate vision of the subject in this novel about the Borgias.';
  const TIDY = 'What is a family? Mario Puzo first answered that question in The Godfather, where the creation of the Corleones redefined the concept of blood loyalty. Thirty years later, Puzo offers his vision of the subject in this novel about the Borgias.';
  for (const [text, expect] of [[NOW, null], [TIDY, 'tidied'], ['Previously published as A Trail of Fire. Includes two never-published-before short stories from the bestselling author of the Outlander series, for every fan.', /another book/]]) {
    const { db, E, book, cand } = await setup(t, () => ({ changes: [], description: { action: 'clean', from: 'C1', text } }));
    await book('fa', 'The Family', 'Mario Puzo', { description: NOW });
    cand('fa', 'hardcover', 'h1', { title: 'The Family', description: NOW, sure: true });
    const r = await E.enrichBook('fa');
    const line = r.log.find(l => l.field === 'description');
    if (expect === null) assert.equal(line, undefined, 'already clean');
    else if (expect === 'tidied') { assert.equal(line.status, 'tidied'); assert.equal(fields(db, 'fa').description, TIDY); }
    else { assert.equal(line.status, 'rejected'); assert.match(line.why, expect); assert.equal(fields(db, 'fa').description, NOW); }
  }
});
