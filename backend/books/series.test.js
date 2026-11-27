'use strict';
// A book in more than one series (series.js, 2026-11-27): Pern and Middle Earth.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const SER = require('./series');
const { merge } = require('./match');
const { createLookupLane } = require('./sources/lane');
const { createBookLookup } = require('./lookup');
const { recordFor, buildOpf } = require('./writer');
const { parseOpf } = require('./sidecars');

const HC = {
  wd: [{ name: 'Dragonriders of Pern', position: '3' }, { name: 'Pern', position: '5' }, { name: 'Pern (Chronological Order)', position: '21' }],
  df: [{ name: 'Dragonriders of Pern', position: '1' }, { name: 'Pern', position: '1' }, { name: 'Pern (Chronological Order)', position: null }],
  mo: [{ name: 'Pern', position: '7' }, { name: 'Pern (Chronological Order)', position: '12' }],
  ds: [{ name: 'Pern', position: '4' }, { name: 'Harper Hall of Pern', position: '2' }],
};
const TITLE = { wd: 'The White Dragon', df: 'Dragonflight', mo: 'Moreta', ds: 'Dragonsinger' };

function setup(t) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-ser-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = new Map();
  const lane = createLookupLane({ db, fetchImpl: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }); }, sleep: async () => {}, now: () => 0 });
  const L = createBookLookup({ db, lane, getSetting: k => settings.get(k) ?? null, dbDir: dir });
  db.prepare("INSERT INTO book_people (id, name) VALUES ('p_am', 'Anne McCaffrey')").run();
  const book = (id, series = null) => {
    db.prepare("INSERT INTO books (id, title, sort_title, genres, metadata_status, field_sources, locked) VALUES (?, ?, ?, '[]', 'settled', ?, '[]')").run(id, TITLE[id], TITLE[id].toLowerCase(), JSON.stringify(series ? { series: 'hardcover' } : {}));
    db.prepare("INSERT INTO book_credits VALUES (?, 'p_am', 'author', 0)").run(id);
    if (series) SER.writeSeries(db, id, series, []);
  };
  const shelves = () => db.prepare(`SELECT s.name, b.title, e.position, e.main FROM book_series_entries e JOIN book_series s ON s.id = e.series_id JOIN books b ON b.id = e.book_id ORDER BY s.name, e.sort`).all()
    .map(r => `${r.name} #${r.position} ${r.title}${r.main ? '' : ' (also)'}`);
  return { db, L, book, shelves, settings };
}

test('story series: reading orders and lines left out; the widest is the main series', () => {
  assert.deepEqual(SER.storySeries(HC.wd), [{ name: 'Dragonriders of Pern', position: '3' }, { name: 'Pern', position: '5' }]);
  assert.deepEqual(SER.storySeries([{ name: 'Very Short Introductions', position: '50' }, { name: 'The Expanse', position: '1' }]).map(s => s.position), ['1'], 'a line is not a story series');
  assert.equal(SER.pickMain(SER.storySeries(HC.wd)).name, 'Pern', 'the longer list');
  assert.equal(SER.pickMain(SER.storySeries(HC.df)).name, 'Pern', 'a tie: the shorter name');
  assert.equal(SER.pickMain(SER.storySeries(HC.wd), new Map([['dragonriders of pern', 5]])).name, 'Dragonriders of Pern', 'most of the author\'s books');
  assert.ok(SER.isOrderVariant('Pern (Chronological Order)') && !SER.isOrderVariant('Pern'));
});

test('merge lists every series; apply keeps them all, the author\'s widest as main, each shelf numbered its own way', async t => {
  const { db, L, book, shelves } = setup(t);
  for (const id of ['wd', 'df', 'mo', 'ds']) {
    book(id);
    const { record, from } = merge(L.facts(id), [{ source: 'hardcover', sourceId: id, title: TITLE[id], authors: [{ name: 'Anne McCaffrey' }], series: HC[id], match: { score: 1 }, sure: true }]);
    await L.apply(id, record, from, { by: 'lookup' });
  }
  assert.deepEqual(shelves(), [
    'Dragonriders of Pern #1 Dragonflight (also)', 'Dragonriders of Pern #3 The White Dragon (also)',
    'Harper Hall of Pern #2 Dragonsinger (also)',
    'Pern #1 Dragonflight', 'Pern #4 Dragonsinger', 'Pern #5 The White Dragon', 'Pern #7 Moreta']);
  // An edit of the main series keeps the others.
  await L.apply('wd', { series: 'Pern', seriesIndex: '5' }, {}, { by: 'edit' });
  assert.ok(shelves().includes('Dragonriders of Pern #3 The White Dragon (also)'));
  // The file record: main series as Calibre's, the others for Omnibus; read back.
  const r = recordFor(db, 'wd');
  assert.equal(r.series, 'Pern'); assert.deepEqual(r.seriesAlso, [{ name: 'Dragonriders of Pern', position: '3' }]);
  const opf = buildOpf(r);
  assert.match(opf, /omnibus:series_also/);
  const back = await parseOpf(opf);
  assert.equal(back.series, 'Pern'); assert.deepEqual(back.seriesAlso, [{ name: 'Dragonriders of Pern', position: '3' }]);
  // A book in one series: no seriesAlso (its written hash is as before).
  assert.equal(recordFor(db, 'mo').seriesAlso, undefined);
});

test('once at start: series rebuilt from the saved Hardcover records; an edited series stays main', t => {
  const { db, book, shelves, settings } = setup(t);
  // As the old lookup left them: Hardcover's first series, Moreta given Open Library's name with Hardcover's number.
  book('wd', { name: 'Dragonriders of Pern', position: '3' }); book('df', { name: 'Dragonriders of Pern', position: '1' });
  book('mo', { name: 'Dragonriders of Pern', position: '7' }); book('ds', { name: 'Pern', position: '4' });
  db.prepare("UPDATE books SET field_sources = '{\"series\":\"assistant\"}' WHERE id = 'mo'").run();
  db.prepare("UPDATE books SET field_sources = '{\"series\":\"edit\"}', locked = '[\"series\"]' WHERE id = 'ds'").run();
  db.prepare("UPDATE book_series_entries SET position = '4' WHERE book_id = 'ds'").run();
  for (const id of Object.keys(HC)) {
    db.prepare("INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, 'hardcover', ?, 1, ?)").run(id, 'h_' + id, JSON.stringify({ source: 'hardcover', title: TITLE[id], series: HC[id] }));
    db.prepare("INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, 'hardcover', ?, 0.4, ?)").run(id, 'x_' + id, JSON.stringify({ source: 'hardcover', title: 'Other', series: [{ name: 'Wrong', position: '9' }] }));
    db.prepare("INSERT INTO book_identifiers (book_id, scheme, value) VALUES (?, 'hardcover', ?)").run(id, 'h_' + id);
  }
  const n = SER.applySeriesOnce(db, k => settings.get(k) ?? null, (k, v) => settings.set(k, v));
  assert.ok(n >= 3);
  assert.deepEqual(shelves(), [
    'Dragonriders of Pern #1 Dragonflight (also)', 'Dragonriders of Pern #3 The White Dragon (also)',
    'Harper Hall of Pern #2 Dragonsinger (also)',
    'Pern #1 Dragonflight', 'Pern #4 Dragonsinger', 'Pern #5 The White Dragon', 'Pern #7 Moreta']);
  assert.equal(JSON.parse(db.prepare("SELECT field_sources FROM books WHERE id = 'mo'").get().field_sources).series, 'hardcover');
  assert.equal(SER.applySeriesOnce(db, k => settings.get(k) ?? null, (k, v) => settings.set(k, v)), 0, 'once');
});
