'use strict';
// The metadata admin routes and the flow (metadataRoutes.js, 2026-11-26), with lookups switched off so nothing
// leaves the machine: settings, an edit that locks, the write plan, a run that writes settled books once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { readLibrary, applyCatalog } = require('./scanner');
const { registerMetadataRoutes } = require('./metadataRoutes');

test('routes: settings, edit (locked), write plan, a run writes settled books once', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-mr-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-mrd-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(root, 'Mira Okafor/The Salt Archive'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Mira Okafor/The Salt Archive/The Salt Archive - Mira Okafor.mobi'), 'mobi');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const id = db.prepare('SELECT id FROM books').get().id;
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const app = express(); app.use(express.json());
  const admin = (req, res, next) => { req.user = { role: 'admin' }; next(); };
  const rescan = async () => { applyCatalog(db, await readLibrary(root), { root, runId: 2 }); return {}; };
  const M = registerMetadataRoutes({ app, db, dbDir: data, getSetting, setSetting: (k, v) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(k, v), logger: null, requireAdmin: admin, getRoot: () => root, rescan, timers: false });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); }); t.after(() => server.close());
  const call = async (u, method = 'GET', body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${u}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

  assert.equal((await call('/api/admin/bookshelf/settings', 'PUT', { openlibrary_contact: 'me@example.org', books_auto_write: '1', books_auto_rename: '0', nope: 'x' })).status, 200);
  const st = (await call('/api/admin/bookshelf/settings')).body;
  assert.equal(st.openlibrary_contact, 'me@example.org'); assert.equal(st.books_auto_write, '1'); assert.equal(st.nope, undefined); assert.deepEqual(st.keys, { hardcover: false, google: false });

  assert.equal((await call(`/api/admin/bookshelf/books/${id}`, 'PUT', { fields: { title: ' ' } })).status, 400);
  const ed = await call(`/api/admin/bookshelf/books/${id}`, 'PUT', { fields: { subtitle: 'A Tidewright Novel', series: 'The Tidewright Cycle', seriesIndex: '2', genres: ['Epic Fantasy', 'Fantasy'] } });
  assert.equal(ed.status, 200);
  const b = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  assert.equal(b.metadata_status, 'edited'); assert.deepEqual(JSON.parse(b.locked).sort(), ['genres', 'series', 'subtitle']);
  // A whole series at once (2026-12-08): its books take the same genres and tags, locked as an edit.
  const sid = db.prepare('SELECT series_id FROM book_series_entries WHERE book_id = ?').get(id).series_id;
  const was = db.prepare('SELECT genres, tags FROM books WHERE id = ?').get(id);
  assert.equal((await call(`/api/admin/bookshelf/series/${sid}/labels`, 'PUT', { genres: [], tags: [] })).status, 400);
  const whole = await call(`/api/admin/bookshelf/series/${sid}/labels`, 'PUT', { genres: ['Fantasy'], tags: ['Epic Fantasy', 'Epic Fantasy'] });
  assert.deepEqual([whole.status, whole.body.books], [200, 1]);
  const sb = db.prepare('SELECT genres, tags, locked FROM books WHERE id = ?').get(id);
  assert.deepEqual([JSON.parse(sb.genres), JSON.parse(sb.tags), JSON.parse(sb.locked).includes('tags')], [['Fantasy'], ['Epic Fantasy'], true]);
  db.prepare('UPDATE books SET genres = ?, tags = ? WHERE id = ?').run(was.genres, was.tags, id);   // as the rest of the test expects
  // Additional tags by hand, for the series and the book (2026-12-08).
  const ET = require('./extraTags'); ET.ensure(db);
  db.prepare("INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES (?, 'Tides', 2, 'classifier'), (?, 'Archives', 1, 'classifier')").run(id, id);
  db.prepare("INSERT INTO book_extra_tag_aliases (alias, term) VALUES ('Sea Magic', 'Ocean Magic')").run();
  const se = await call(`/api/admin/bookshelf/series/${sid}/extra`, 'PUT', { add: [{ term: 'sea magic', weight: 3 }, { term: 'Fantasy' }], remove: ['archives'] });
  assert.deepEqual([se.status, se.body.books, se.body.refused], [200, 1, [{ term: 'Fantasy', why: 'scheme' }]]);
  assert.deepEqual((await call(`/api/admin/bookshelf/series/${sid}/extra`)).body.terms.map(t => [t.term, t.books]), [['Ocean Magic', 1], ['Tides', 1]]);
  const own = (await call(`/api/admin/bookshelf/books/${id}/extra`)).body;
  assert.deepEqual([own.edited, own.terms.map(t => [t.term, t.weight, t.source])], [true, [['Ocean Magic', 3, 'edit'], ['Tides', 2, 'edit']]]);
  ET.fromRow(db, id, { extra: JSON.stringify([{ term: 'Storms', weight: 3 }]) });   // the classifier leaves them alone
  assert.deepEqual(ET.termsOf(db, id).map(t => t.term), ['Ocean Magic', 'Tides']);
  const put = await call(`/api/admin/bookshelf/books/${id}/extra`, 'PUT', { tags: [{ term: 'Tides', weight: 1 }, 'Lighthouses'] });
  assert.deepEqual(put.body.terms.map(t => [t.term, t.weight]), [['Lighthouses', 2], ['Tides', 1]]);
  assert.ok((await call('/api/admin/bookshelf/extra-tags')).body.terms.some(t => t.term === 'Lighthouses'));
  assert.equal((await call(`/api/admin/bookshelf/books/${id}/extra/hand-back`, 'POST')).body.edited, false);
  assert.ok(!JSON.parse(db.prepare('SELECT locked FROM books WHERE id = ?').get(id).locked).includes('extra'));
  ET.fromRow(db, id, { extra: JSON.stringify([{ term: 'Storms', weight: 3 }]) });   // handed back: the classifier's own replace them
  assert.deepEqual(ET.termsOf(db, id).map(t => t.term), ['Storms']);

  const plan = (await call(`/api/admin/bookshelf/books/${id}/write-plan`)).body;
  assert.equal(path.basename(plan.sidecar), 'metadata.opf'); assert.match(plan.opf, /calibre:series" content="The Tidewright Cycle"/);
  assert.deepEqual(plan.files.map(f => f.action), ['unchanged']);   // a MOBI: sidecar only

  // A run without lookups writes the edited book, once.
  await call('/api/admin/bookshelf/metadata/run', 'POST', { lookup: false, write: true });
  for (let i = 0; i < 50 && (await call('/api/admin/bookshelf/metadata/job')).body.job?.running; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal((await call('/api/admin/bookshelf/metadata/job')).body.job.written, 1);
  assert.ok(fs.existsSync(path.join(root, 'Mira Okafor/The Salt Archive/metadata.opf')));
  await call('/api/admin/bookshelf/metadata/run', 'POST', { lookup: false, write: true });
  for (let i = 0; i < 50 && (await call('/api/admin/bookshelf/metadata/job')).body.job?.running; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal((await call('/api/admin/bookshelf/metadata/job')).body.job.written, 0, 'unchanged record: not written again');

  // A change after the write (the AI review, 2026-11-27): due again; written when asked, also while a run without
  // writing is going (after it).
  await call(`/api/admin/bookshelf/books/${id}`, 'PUT', { fields: { description: 'A tide-bound archive and the woman who reads it, in a city that floods by the calendar.' } });
  assert.equal((await call('/api/admin/bookshelf/metadata/job')).body.due.write, 1);
  const slow = M.runFlow({ lookup: false, write: false, reason: 'test' });   // a run that will not write
  M.requestWrite('after the AI review');
  await slow;
  for (let i = 0; i < 100 && (M.dueWrites().length || (await call('/api/admin/bookshelf/metadata/job')).body.job?.running); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(M.dueWrites().length, 0);
  assert.equal((await call('/api/admin/bookshelf/metadata/job')).body.job.reason, 'after the AI review');

  // Export (2026-11-27): CSV with a header row; JSON with descriptions.
  const csv = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/bookshelf/export`).then(r => r.text());
  assert.match(csv.split("\r\n")[0], /^\ufeff?id,title,subtitle,authors/);   // (fetch drops the BOM)
  assert.match(csv, /,A Tidewright Novel,[^,]+,The Tidewright Cycle,2,,,.*Epic Fantasy; Fantasy,.*,edited,Mira Okafor\/The Salt Archive\//);
  const js = (await call('/api/admin/bookshelf/export?format=json')).body;
  assert.equal(js.books[0].subtitle, 'A Tidewright Novel'); assert.match(js.books[0].description, /tide-bound archive/);
  // Book sources usage: three sources, nothing asked yet.
  const us = (await call('/api/admin/bookshelf/sources/usage')).body;
  assert.deepEqual(us.sources.map(x => x.id), ['openlibrary', 'hardcover', 'google']); assert.equal(us.sources[1].ready, false); assert.equal(us.sources[0].last24h, 0);

  const rv = (await call('/api/admin/bookshelf/review')).body;
  assert.deepEqual(rv.counts, { edited: 1 }); assert.deepEqual(rv.books, []);

  // Reset: the bulk reset leaves edited books alone unless asked; a book's reset returns it to its files.
  assert.equal((await call('/api/admin/bookshelf/metadata/reset', 'POST', {})).body.reset, 0);
  const cover = path.join(data, 'book-covers', `src-${id}-x.img`); fs.mkdirSync(path.dirname(cover), { recursive: true }); fs.writeFileSync(cover, 'x');
  db.prepare("UPDATE books SET cover_file = ?, looked_up_at = datetime('now'), ai_enriched_at = datetime('now'), ai_version = 2 WHERE id = ?").run(cover, id);
  db.prepare("INSERT INTO book_identifiers VALUES (?, 'hardcover', '99')").run(id);
  db.prepare("INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, 'google', 'g', 0.9, '{}')").run(id);
  const rs = await call(`/api/admin/bookshelf/books/${id}/reset`, 'POST');
  assert.equal(rs.status, 200);
  const after = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  assert.equal(after.metadata_status, null); assert.equal(after.cover_file, null); assert.equal(after.ai_enriched_at, null, 'back in the enricher\'s backlog'); assert.equal(after.subtitle, 'A Tidewright Novel', 'read back from the metadata.opf the run wrote');
  assert.deepEqual(JSON.parse(after.locked), []); assert.equal(JSON.parse(after.field_sources).subtitle, 'file');
  assert.equal(fs.existsSync(cover), false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_identifiers WHERE book_id = ? AND scheme = 'hardcover'").get(id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_candidates WHERE book_id = ?').get(id).n, 0);
  assert.equal(db.prepare('SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').get(id)?.name, 'The Tidewright Cycle', 'from the written metadata.opf, now as a file value');
});

test('the pipeline (2026-11-27): the code backfill is never-looked-up + unmatched after 30 days, overnight once between 01:00 and 06:00, stopping at 06:00; a scan looks up new imports only', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(k, v);
  const add = (id, status, lookedDaysAgo = null, created = '2026-01-01 00:00:00') => db.prepare(`INSERT INTO books (id, title, sort_title, metadata_status, looked_up_at, created_at, field_sources, locked)
    VALUES (?, ?, ?, ?, ${lookedDaysAgo == null ? 'NULL' : `datetime('now', '-${lookedDaysAgo} days')`}, ?, '{}', '[]')`).run(id, id, id, status, created);
  add('never', null); add('old-miss', 'none', 40); add('new-miss', 'review', 5); add('done', 'settled', 40);
  let now = new Date(2026, 10, 27, 3, 0, 0);
  const calls = [];
  const L = { lookup: async id => { calls.push(id); now = new Date(now.getTime() + 2000); return { status: 'none', bySource: {}, record: {}, from: {} }; }, apply: async () => {}, facts: () => null, sources: {} };
  const app = express(); app.use(express.json());
  const M = registerMetadataRoutes({ app, db, dbDir: os.tmpdir(), getSetting, setSetting, logger: null, requireAdmin: (q, s, n) => n(), getRoot: () => os.tmpdir(), lookupImpl: L, clock: () => now, timers: false });

  assert.deepEqual(M.dueLookups(), { never: ['never'], recheck: ['old-miss'] });
  const j = await M.nightly();
  assert.deepEqual(calls, ['never', 'old-miss']); assert.equal(j.reason, 'nightly'); assert.equal(j.rechecked, 1);
  assert.equal(JSON.parse(getSetting('books_lookup_last')).looked, 2);
  assert.equal(await M.nightly(), null, 'once a night');
  now = new Date(2026, 10, 28, 7, 0, 0); assert.equal(await M.nightly(), null, 'not after 06:00');
  setSetting('books_lookup_nightly', '0'); now = new Date(2026, 10, 28, 2, 0, 0); assert.equal(await M.nightly(), null, 'switched off');
  setSetting('books_lookup_nightly', '1');
  // The window ends during the run: it stops, and says so.
  calls.length = 0; now = new Date(2026, 10, 29, 5, 59, 59);
  const k = await M.nightly();
  assert.deepEqual(calls, ['never']); assert.match(k.stoppedEarly, /overnight window ended/);

  // A scan: new imports only (after the mark the first scan sets), not the backlog.
  calls.length = 0;
  M.afterScan();   // the first scan: marks where "new" starts
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(calls, []);
  add('arrived', null, null, '2099-01-01 00:00:00');
  M.afterScan();
  for (let i = 0; i < 50 && !calls.length; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(calls, ['arrived']);
});

test('post-processing (2026-11-27): a settled book is filed as Author/Series/## - Title (Year), its sidecar written there, the old folder emptied; Undo puts it back', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-org-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-orgd-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  const old = path.join(root, 'CalibreLibrary/Neal Asher/Dark Agent (12)');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'Dark Agent - Neal Asher.mobi'), 'mobi');
  fs.writeFileSync(path.join(old, 'metadata.opf'), '<package><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Dark Agent</dc:title></metadata></package>');
  fs.writeFileSync(path.join(old, 'cover.jpg'), 'jpg');
  fs.mkdirSync(path.join(root, 'Roger Scruton')); fs.writeFileSync(path.join(root, 'Roger Scruton', 'Kant.mobi'), 'mobi');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(k, v);
  const app = express(); app.use(express.json());
  const hold = path.join(data, 'hold');
  const M = registerMetadataRoutes({ app, db, dbDir: data, getSetting, setSetting, logger: null, requireAdmin: (q, s, n) => n(), getRoot: () => root, timers: false, holdingRoot: hold });
  const da = db.prepare("SELECT id FROM books WHERE title = 'Dark Agent'").get().id, ka = db.prepare("SELECT id FROM books WHERE title = 'Kant'").get().id;
  // Dark Agent settled with a series; Kant settled with a first-published year; neither has been written.
  await M.lookup.apply(da, { title: 'Dark Agent', series: "Time's Shadow", seriesIndex: '2', firstPublished: 2026, authors: [{ name: 'Neal Asher', role: 'author' }] }, {}, { by: 'review' });
  await M.lookup.apply(ka, { title: 'Kant', firstPublished: 1982, authors: [{ name: 'Roger Scruton', role: 'author' }] }, {}, { by: 'review' });
  const p = M.organizer.plan(da);
  assert.equal(path.relative(root, p.moves[0].to), path.join('Neal Asher', "Time's Shadow", '02 - Dark Agent (2026).mobi'));
  assert.equal(M.dueWrites().length, 2);
  const job = await M.runFlow({ lookup: false, write: true, reason: 'filing' });
  assert.equal(job.written, 2); assert.equal(job.filed, 2);
  const newDa = path.join(root, 'Neal Asher', "Time's Shadow", '02 - Dark Agent (2026).mobi');
  assert.ok(fs.existsSync(newDa)); assert.ok(fs.existsSync(path.join(root, 'Neal Asher', "Time's Shadow", '02 - Dark Agent (2026).opf')), 'written at the new place');
  assert.ok(fs.existsSync(path.join(root, 'Roger Scruton', 'Kant (1982).mobi')));
  assert.equal(fs.existsSync(old), false, 'the old Calibre folder: its metadata and cover went to the holding folder');
  assert.ok(fs.existsSync(path.join(hold, 'Left after renaming', 'CalibreLibrary/Neal Asher/Dark Agent (12)', 'cover.jpg')));
  assert.match(db.prepare('SELECT cover_file FROM books WHERE id = ?').get(da).cover_file, /own-/, 'its folder cover kept by Omnibus');
  assert.equal(db.prepare('SELECT path FROM book_copies WHERE book_id = ?').get(da).path, newDa);
  // A scan finds the same books where they now are.
  applyCatalog(db, await readLibrary(root), { root, runId: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 2);
  assert.equal(db.prepare("SELECT title FROM books WHERE id = ?").get(da).title, 'Dark Agent');
  assert.equal(M.organizer.due().length, 0);
  // Undo the batch: files back.
  const [b] = M.organizer.batches();
  const u = M.organizer.undo(b.batch);
  assert.deepEqual(u.errors, []);
  assert.ok(fs.existsSync(path.join(old, 'Dark Agent - Neal Asher.mobi'))); assert.ok(fs.existsSync(path.join(old, 'cover.jpg')));
  assert.ok(fs.existsSync(path.join(root, 'Roger Scruton', 'Kant.mobi')));
  assert.equal(fs.existsSync(path.join(root, 'Roger Scruton', 'Kant (1982).opf')), false, 'the sidecar it wrote at the new place goes too');
  assert.equal(fs.existsSync(path.join(root, 'Neal Asher', "Time's Shadow")), false);
});

test('libraries (2026-11-27): Fiction and Nonfiction folders; books filed into the one their kind names; a pin overrides; a scan keeps them; browse narrows to one', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-lib-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-libd-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(root, 'Neal Asher')); fs.writeFileSync(path.join(root, 'Neal Asher', 'Dark Agent.mobi'), 'mobi');
  fs.mkdirSync(path.join(root, 'Roger Scruton')); fs.writeFileSync(path.join(root, 'Roger Scruton', 'Kant.mobi'), 'mobi');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  applyCatalog(db, await readLibrary(root), { root, runId: 1 });
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(k, v);
  const app = express(); app.use(express.json());
  const M = registerMetadataRoutes({ app, db, dbDir: data, getSetting, setSetting, logger: null, requireAdmin: (q, s, n) => n(), getRoot: () => root, timers: false, holdingRoot: path.join(data, 'hold') });
  const da = db.prepare("SELECT id FROM books WHERE title = 'Dark Agent'").get().id, ka = db.prepare("SELECT id FROM books WHERE title = 'Kant'").get().id;
  await M.lookup.apply(da, { title: 'Dark Agent', kind: 'fiction', firstPublished: 2026, authors: [{ name: 'Neal Asher', role: 'author' }] }, {}, { by: 'review' });
  await M.lookup.apply(ka, { title: 'Kant', kind: 'nonfiction', firstPublished: 1982, authors: [{ name: 'Roger Scruton', role: 'author' }] }, {}, { by: 'review' });
  M.libraries.setupKinds();
  const libs = Object.fromEntries(M.libraries.list().map(l => [l.name, l.id]));
  assert.ok(fs.existsSync(path.join(root, 'Fiction')) && fs.existsSync(path.join(root, 'Nonfiction')));
  await M.runFlow({ lookup: false, write: true, reason: 'filing' });
  assert.ok(fs.existsSync(path.join(root, 'Fiction', 'Neal Asher', 'Dark Agent (2026).mobi')));
  assert.ok(fs.existsSync(path.join(root, 'Nonfiction', 'Roger Scruton', 'Kant (1982).mobi')));
  assert.equal(fs.existsSync(path.join(root, 'Neal Asher')), false, 'the old author folder emptied and removed');
  const lib = id => db.prepare('SELECT library_id FROM books WHERE id = ?').get(id).library_id;
  assert.equal(lib(da), libs.Fiction); assert.equal(lib(ka), libs.Nonfiction);
  // A pin: Kant into Fiction, moved on the next pass.
  M.libraries.pin(ka, libs.Fiction);
  await M.runFlow({ lookup: false, write: true, reason: 'filing' });
  assert.ok(fs.existsSync(path.join(root, 'Fiction', 'Roger Scruton', 'Kant (1982).mobi'))); assert.equal(lib(ka), libs.Fiction);
  M.libraries.pin(ka, null);
  await M.runFlow({ lookup: false, write: true, reason: 'filing' });
  assert.equal(lib(ka), libs.Nonfiction);
  // A scan keeps them, and a book dropped straight into a library folder is not by an author called "Fiction".
  fs.writeFileSync(path.join(root, 'Fiction', 'Elder Race - Adrian Tchaikovsky.mobi'), 'mobi');
  const { createBookScanner } = require('./scanner');
  await createBookScanner({ db, logger: null, getRoot: () => root }).scan();
  assert.equal(lib(da), libs.Fiction); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 3);
  const er = db.prepare("SELECT b.library_id, p.name FROM books b JOIN book_credits c ON c.book_id = b.id JOIN book_people p ON p.id = c.person_id WHERE b.title = 'Elder Race'").get();
  assert.equal(er.name, 'Adrian Tchaikovsky'); assert.equal(er.library_id, libs.Fiction);
});

test('identifiers: a stray one is removed for good (scans and lookups do not add it back), the ISBN follows, and it can be put back', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-ids-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-idsd-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, isbn, field_sources) VALUES ('trail', 'A Trail of Fire', 'trail of fire', '9780553392111', '{"isbn":"file"}'), ('space', 'The Space Between', 'space between', NULL, '{}');
    INSERT INTO book_identifiers VALUES ('trail', 'isbn', '9780553392111'), ('trail', 'isbn', '9781409144489'), ('trail', 'hardcover', '428477'), ('trail', 'hardcover', '428249'),
      ('trail', 'calibre_uuid', 'trail'), ('space', 'hardcover', '428477'), ('space', 'isbn', '9780553392111');`);
  const app = express(); app.use(express.json());
  registerMetadataRoutes({ app, db, dbDir: data, getSetting: () => null, setSetting: () => {}, logger: null, requireAdmin: (req, res, next) => next(), getRoot: () => root, rescan: async () => ({}), rescanFolders: async () => ({}), timers: false });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); }); t.after(() => server.close());
  const call = async (u, method = 'GET', body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${u}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  // The record shows which numbers another book has too.
  let rec = (await call('/api/admin/bookshelf/books/trail/record')).body;
  assert.deepEqual(rec.identifiers.filter(i => i.alsoOn.length).map(i => [i.scheme, i.value, i.alsoOn.map(b => b.title)]),
    [['hardcover', '428477', ['The Space Between']], ['isbn', '9780553392111', ['The Space Between']]]);
  // Removed: gone, the record's ISBN moves to its other one (as an edit), and nothing adds it back.
  assert.equal((await call('/api/admin/bookshelf/books/trail/identifiers?scheme=isbn&value=9780553392111', 'DELETE')).status, 200);
  assert.equal((await call('/api/admin/bookshelf/books/trail/identifiers?scheme=hardcover&value=428477', 'DELETE')).status, 200);
  const b = db.prepare("SELECT isbn, field_sources FROM books WHERE id = 'trail'").get();
  assert.equal(b.isbn, '9781409144489'); assert.equal(JSON.parse(b.field_sources).isbn, 'edit');
  db.prepare("INSERT OR IGNORE INTO book_identifiers VALUES ('trail', 'isbn', '9780553392111')").run();   // a scan of the old metadata file, a lookup
  db.prepare("INSERT OR IGNORE INTO book_identifiers VALUES ('space', 'isbn', '9780553392111')").run();   // the novella keeps its own
  rec = (await call('/api/admin/bookshelf/books/trail/record')).body;
  assert.deepEqual(rec.identifiers.map(i => i.value).sort(), ['428249', '9781409144489', 'trail']);
  assert.deepEqual(rec.removedIdentifiers.map(i => i.value).sort(), ['428477', '9780553392111']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_identifiers WHERE book_id = 'space'").get().n, 2);
  // Not the book's own id in its files; not one it does not have.
  assert.equal((await call('/api/admin/bookshelf/books/trail/identifiers?scheme=calibre_uuid&value=trail', 'DELETE')).status, 400);
  assert.equal((await call('/api/admin/bookshelf/books/trail/identifiers?scheme=isbn&value=123', 'DELETE')).status, 404);
  // Put back.
  assert.equal((await call('/api/admin/bookshelf/books/trail/identifiers', 'POST', { scheme: 'hardcover', value: '428477' })).status, 200);
  assert.ok(db.prepare("SELECT 1 FROM book_identifiers WHERE book_id = 'trail' AND value = '428477'").get());
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_identifiers_removed WHERE book_id = 'trail'").get().n, 1);
});

test('the language check (2026-12-01): a book recorded in another language than its text is looked up again; the text\'s language is applied even with no match; a book with none gets it; an edited one is left', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(k, v);
  const add = (id, language, locked = '[]') => db.prepare("INSERT INTO books (id, title, sort_title, language, metadata_status, field_sources, locked) VALUES (?, ?, ?, ?, 'settled', '{}', ?)").run(id, id, id, language, locked);
  add('spanish-record', 'es'); add('fine', 'en'); add('empty', null); add('edited', 'es', '["language"]'); add('no-text', 'es');
  const looked = [], applied = [];
  const L = { textLanguageOf: async id => (id === 'no-text' ? null : 'en'),
    lookup: async id => { looked.push(id); return { status: 'none', bySource: {}, record: { language: 'en', isbn: null, dropIdentifiers: [{ scheme: 'isbn', value: '978' }] }, from: { language: 'text', isbn: 'text' } }; },
    apply: async (id, record, from, opts) => { applied.push([id, record, opts.keepStatus]); }, facts: () => null, sources: {} };
  const M = registerMetadataRoutes({ app: express(), db, dbDir: os.tmpdir(), getSetting, setSetting, logger: null, requireAdmin: (q, s, n) => n(), getRoot: () => os.tmpdir(), lookupImpl: L, timers: false });
  const r = await M.languageCheck({ write: false });
  assert.deepEqual(looked, ['spanish-record']);
  assert.deepEqual(applied.map(a => a[0]), ['spanish-record']);
  assert.deepEqual(applied[0][1], { language: 'en', isbn: null, dropIdentifiers: [{ scheme: 'isbn', value: '978' }] }, 'no sure match: the text\'s fields still applied');
  assert.equal(applied[0][2], true, 'its status kept');
  assert.equal(db.prepare("SELECT language FROM books WHERE id = 'empty'").get().language, 'en');
  assert.equal(JSON.parse(db.prepare("SELECT field_sources FROM books WHERE id = 'empty'").get().field_sources).language, 'text');
  assert.deepEqual([r.read, r.due, r.filled], [3, 1, 1], "the edited book is not read; the one with no text says nothing");
});
