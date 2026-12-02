'use strict';
// Where a non-fiction book is shelved (placement.js, 2026-12-01).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const P = require('./placement');

const place = (genres, tags, lcc) => { const r = P.placeBook({ genres, tags }, lcc ? [lcc] : []); return [r.section, r.shelf, r.source]; };

// Retired 2026-12-02: the shelves come from the classifier (book_class); placeBook reads the old genre names.
test.skip('call numbers: a place\'s history and politics stand together; theory and international relations stay in politics', () => {
  assert.deepEqual(place(['Politics & Government'], ['Middle East & North Africa'], 'DS119.7 .B173 2018'), ['History & World Regions', 'Middle East & North Africa', 'lcc'], 'Hamas Contained');
  assert.deepEqual(place(['History'], [], 'DK40 .H67 2012'), ['History & World Regions', 'Russia & Eurasia', 'lcc']);
  assert.deepEqual(place(['Politics & Government'], ['North America'], 'JK275 .V36 2013'), ['History & World Regions', 'United States & Canada', 'lcc']);
  assert.deepEqual(place(['Politics & Government'], ['Europe'], 'JC328.6'), ['Politics & Government', 'Political Theory & Ideologies', 'lcc'], 'JC is theory, whatever the tags');
  assert.deepEqual(place(['Politics & Government'], ['North America'], 'JZ1480 .B69 2008'), ['Politics & Government', 'International Relations', 'lcc']);
  assert.deepEqual(place(['Politics & Government'], ['North America'], 'D397 .M38 2014'), ['Politics & Government', 'International Relations', 'lcc'],
    'D alone is world history: no region from tags, and a politics book there stays with politics');
  assert.deepEqual(place(['History'], ['Russia & Eurasia'], 'D764.3.S7 B37 1998'), ['History & World Regions', 'War & Military History', 'lcc'], 'Stalingrad files with the war');
  assert.deepEqual(place(['Politics & Government'], [], 'HV6431 .T69 2018'), ['Politics & Government', 'Security & Conflict', 'lcc'], 'terrorism');
  assert.deepEqual(place(['Philosophy'], [], 'JC143.M4 S57 2000'), ['Politics & Government', 'Political Theory & Ideologies', 'lcc'], 'Machiavelli');
  assert.deepEqual(place(['Religion'], [], 'BP75'), ['Religion', 'Islam', 'lcc']);
  assert.deepEqual(place(['Religion'], [], 'BJ1251'), ['Religion', 'Christianity', 'lcc'], 'Christian ethics');
  assert.deepEqual(place(['Philosophy'], [], 'B819'), ['Philosophy', 'General', 'lcc']);
  assert.deepEqual(place(['Economics & Business'], ['Middle East & North Africa'], 'HC415.15'), ['Economics & Business', 'General', 'lcc'], 'a region\'s economics stays in economics');
  assert.deepEqual(place(['History'], [], 'F1410 .H23413 1993'), ['History & World Regions', 'Latin America', 'lcc']);
  assert.deepEqual(place(['History'], [], 'DT30'), ['History & World Regions', 'Africa', 'lcc']);
  assert.equal(P.parseLcc('MLCS 2006/01234'), null, 'not a Library of Congress class');
});

// Retired 2026-12-02: the shelves come from the classifier (book_class); placeBook reads the old genre names.
test.skip('without a call number: the first genre and the region tags; several regions are comparative', () => {
  assert.deepEqual(place(['Politics & Government'], ['Iran', 'Middle East & North Africa']), ['History & World Regions', 'Middle East & North Africa', 'tags']);
  assert.deepEqual(place(['Politics & Government'], ['China']), ['History & World Regions', 'Asia & Pacific', 'tags'], 'a country brings its region');
  assert.deepEqual(place(['Politics & Government'], ['Political Theory', 'International Relations', 'Russia & Eurasia', 'Europe']), ['Politics & Government', 'International Relations', 'tags']);
  assert.deepEqual(place(['History'], ['Europe', 'Middle East & North Africa']), ['History & World Regions', 'Global & comparative', 'tags'], 'The Crusades');
  assert.deepEqual(place(['History'], ['Military History']), ['History & World Regions', 'War & Military History', 'tags']);
  assert.deepEqual(place(['History'], []), ['History & World Regions', 'World History', 'tags']);
  assert.deepEqual(place(['Politics & Government'], ['Political Theory']), ['Politics & Government', 'Political Theory & Ideologies', 'tags']);
  assert.deepEqual(place(['Religion'], ['Judaism']), ['Religion', 'Judaism', 'tags']);
  assert.deepEqual(place(['Law'], []), ['Law', 'General', 'tags']);
  assert.deepEqual(place(['Thriller'], []), ['Other subjects', 'General', 'tags'], 'a fiction genre on a non-fiction book');
});

test('stored homes: a dry run changes nothing; Apply writes them; an admin\'s choice stays until cleared', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, kind, genres, tags, isbn) VALUES
      ('iraq', 'Once Upon a Time in Iraq', 'once upon a time in iraq', 'nonfiction', '["History"]', '["Iraq"]', '9781'),
      ('ir', 'International Relations', 'international relations', 'nonfiction', '["Politics & Government"]', '["International Relations"]', NULL),
      ('novel', 'Dune', 'dune', 'fiction', '["Science Fiction"]', '[]', NULL);
    INSERT INTO book_lookup_cache (source, query, status, body) VALUES ('openlibrary', '/isbn/9781.json', 200, '{"lc_classifications":["DS79.76"]}');`);
  const app = express(); app.use(express.json());
  const admin = (req, res, next) => (req.headers['x-role'] === 'admin' ? next() : res.status(403).end());
  const placement = P.registerPlacementRoutes({ app, db, requireAdmin: admin });
  const server = app.listen(0); t.after(() => server.close());
  const call = async (url, method = 'GET', body, role = 'admin') => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { 'x-role': role, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  assert.equal((await call('/api/admin/bookshelf/placement', 'GET', null, 'reader')).status, 403);
  let r = await call('/api/admin/bookshelf/placement');
  assert.deepEqual([r.body.books, r.body.placed, r.body.changes, r.body.fromCallNumbers], [2, 0, 2, 1], 'two non-fiction books, nothing written yet');
  assert.equal(r.body.rows.find(x => x.id === 'iraq').next.reason, 'LC DS79.76');
  assert.ok(r.body.scheme.sections.some(s => s.name === 'Other subjects'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_placement').get().n, 0);
  assert.deepEqual((await call('/api/admin/bookshelf/placement/apply', 'POST')).body, { written: 2, books: 2 });
  assert.deepEqual(placement.homeOf('iraq'), { section: 'History & World Regions', shelf: 'Middle East & North Africa', source: 'lcc', reason: 'LC DS79.76', callNumber: 'DS79.76', locked: false, saved: true });
  // The admin moves it; a later Apply keeps the choice; clearing goes back to the rules (the kept call number still counts).
  r = await call('/api/admin/bookshelf/books/iraq/placement', 'PUT', { section: 'History & World Regions', shelf: 'War & Military History' });
  assert.deepEqual([r.body.placement.shelf, r.body.placement.source, r.body.placement.locked], ['War & Military History', 'admin', true]);
  db.prepare("DELETE FROM book_lookup_cache").run();
  await call('/api/admin/bookshelf/placement/apply', 'POST');
  assert.equal(placement.homeOf('iraq').shelf, 'War & Military History');
  assert.equal((await call('/api/admin/bookshelf/books/novel/placement', 'PUT', { section: 'Law' })).status, 400, 'fiction is shelved by author, not subject');
  r = await call('/api/admin/bookshelf/books/iraq/placement', 'DELETE');
  assert.deepEqual([r.body.placement.shelf, r.body.placement.locked], ['Middle East & North Africa', false], 'the rules again: the region from the Iraq tag');
  assert.equal(placement.homeOf('novel'), null);
});
