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
  // No number in the wide series: the book's own, narrower series (The Fall of Gondolin, Unfinished Tales).
  const tolkien = new Map([['middle earth', 6], ['tales of middle earth', 3]]);
  assert.equal(SER.pickMain([{ name: 'Tales of Middle Earth', position: null }, { name: 'Middle Earth', position: null }], tolkien).name, 'Tales of Middle Earth');
  tolkien.numbered = new Set(['middle earth']);
  assert.equal(SER.pickMain([{ name: 'Tales of Middle Earth', position: null }, { name: 'Middle Earth', position: null }], tolkien).name, 'Tales of Middle Earth');
  assert.equal(SER.pickMain([{ name: 'Middle Earth', position: null }], tolkien), null, 'a wide series that numbers the others but not this book: no main series');
  // A one-book "series" named like the book (Unfinished Tales, a collection) is no series; Dune #1 is.
  assert.deepEqual(SER.storySeries([{ name: 'Unfinished Tales', position: null }, { name: 'Middle Earth', position: null }], ['Unfinished Tales of Númenor and Middle-Earth']), [{ name: 'Middle Earth', position: null }]);
  assert.deepEqual(SER.storySeries([{ name: 'Dune', position: '1' }], ['Dune']), [{ name: 'Dune', position: '1' }]);
  assert.equal(SER.pickMain([{ name: 'The Lord of the Rings', position: '1' }, { name: 'Middle Earth', position: '2' }], tolkien).name, 'Middle Earth');
  assert.equal(SER.pickMain([{ name: 'Tales of Middle Earth', position: '2' }, { name: 'Middle Earth', position: null }], tolkien).name, 'Tales of Middle Earth', 'a number beats a wide series without one');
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
  db.prepare("INSERT INTO book_ai_answers (book_id, kind, status, suggestion) VALUES ('mo', 'enrich', 'suggested', ?)").run(JSON.stringify({ changes: { series: { value: 'Dragonriders of Pern' }, year: { value: '1983' } } }));
  db.prepare("INSERT INTO book_ai_answers (book_id, kind, status, suggestion) VALUES ('wd', 'enrich', 'suggested', ?)").run(JSON.stringify({ changes: { series: { value: 'Dragonriders of Pern' } } }));
  const n = SER.applySeriesOnce(db, k => settings.get(k) ?? null, (k, v) => settings.set(k, v));
  assert.ok(n >= 3);
  assert.deepEqual(shelves(), [
    'Dragonriders of Pern #1 Dragonflight (also)', 'Dragonriders of Pern #3 The White Dragon (also)',
    'Harper Hall of Pern #2 Dragonsinger (also)',
    'Pern #1 Dragonflight', 'Pern #4 Dragonsinger', 'Pern #5 The White Dragon', 'Pern #7 Moreta']);
  assert.equal(JSON.parse(db.prepare("SELECT field_sources FROM books WHERE id = 'mo'").get().field_sources).series, 'hardcover');
  assert.deepEqual(db.prepare('SELECT book_id, suggestion FROM book_ai_answers ORDER BY id').all(), [
    { book_id: 'mo', suggestion: JSON.stringify({ changes: { year: { value: '1983' } } }) }, { book_id: 'wd', suggestion: null }]);
  assert.equal(SER.applySeriesOnce(db, k => settings.get(k) ?? null, (k, v) => settings.set(k, v)), 0, 'once');
});

test('Tolkien (2026-11-27): Unfinished Tales is one book, on the Middle Earth shelf with no main series; The Fall of Gondolin goes with its Tales', async t => {
  const { db, L, shelves, settings } = setup(t);
  const T = {
    ho: ['The Hobbit', [{ name: 'Middle Earth', position: '1' }]],
    fr: ['The Fellowship of the Ring', [{ name: 'The Lord of the Rings', position: '1' }, { name: 'Middle Earth', position: '2' }]],
    ut: ['Unfinished Tales of Númenor and Middle-Earth', [{ name: 'Unfinished Tales', position: null }, { name: 'Middle Earth', position: null }]],
    fg: ['The Fall of Gondolin', [{ name: 'Tales of Middle Earth', position: null }, { name: 'Middle Earth', position: null }]],
    ch: ['The Children of Húrin', [{ name: 'Tales of Middle Earth', position: null }]],
  };
  db.prepare("INSERT INTO book_people (id, name) VALUES ('p_jrrt', 'J.R.R. Tolkien')").run();
  for (const [id, [title, series]] of Object.entries(T)) {
    db.prepare("INSERT INTO books (id, title, sort_title, genres, metadata_status, field_sources, locked) VALUES (?, ?, ?, '[]', 'settled', '{\"series\":\"hardcover\"}', '[]')").run(id, title, title.toLowerCase());
    db.prepare("INSERT INTO book_credits VALUES (?, 'p_jrrt', 'author', 0)").run(id);
    // What the first rebuild left: Unfinished Tales in its own "series".
    SER.writeSeries(db, id, { name: STD_NAME(series[0].name), position: series[0].position }, []);
    db.prepare("INSERT INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, 'hardcover', ?, 1, ?)").run(id, 'h_' + id, JSON.stringify({ source: 'hardcover', title, series }));
  }
  SER.applySeriesOnce(db, k => settings.get(k) ?? null, (k, v) => settings.set(k, v));
  assert.deepEqual(shelves().sort(), [
    'Middle Earth #1 The Hobbit', 'Middle Earth #2 The Fellowship of the Ring', 'Middle Earth #null The Fall of Gondolin (also)', 'Middle Earth #null Unfinished Tales of Númenor and Middle-Earth (also)',
    'Tales of Middle Earth #null The Children of Húrin', 'Tales of Middle Earth #null The Fall of Gondolin', 'The Lord of the Rings #1 The Fellowship of the Ring (also)'].sort());
  // A lookup of Unfinished Tales gives the same.
  const { merge } = require('./match');
  const { record, from } = merge(L.facts('ut'), [{ source: 'hardcover', sourceId: 'h_ut', title: T.ut[0], authors: [{ name: 'J.R.R. Tolkien' }], series: T.ut[1], match: { score: 1 }, sure: true }]);
  delete record.authors;   // (the test's author id is not the one the catalogue would make)
  await L.apply('ut', record, from, { by: 'lookup' });
  assert.deepEqual(db.prepare("SELECT s.name, e.main FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = 'ut'").all(), [{ name: 'Middle Earth', main: 0 }]);
});
const STD_NAME = n => require('./standard').seriesName(n);

test('what each series is (2026-11-27): worlds, lines, not-series and files-only names decided once per series; main series by kind; an admin\'s choice stays', t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const person = (id, name) => db.prepare('INSERT OR IGNORE INTO book_people (id, name) VALUES (?, ?)').run(id, name);
  const add = (id, title, author, series, src = 'hardcover') => {
    db.prepare("INSERT INTO books (id, title, sort_title, genres, metadata_status, field_sources, locked) VALUES (?, ?, ?, '[]', 'settled', ?, '[]')").run(id, title, title.toLowerCase(), JSON.stringify({ series: src }));
    person('p_' + author, author); db.prepare("INSERT INTO book_credits VALUES (?, ?, 'author', 0)").run(id, 'p_' + author);
    SER.writeSeries(db, id, series[0], series.slice(1));
  };
  add('df', 'Dragonflight', 'Anne McCaffrey', [{ name: 'Dragonriders of Pern', position: '1' }, { name: 'Pern', position: '1' }]);
  add('dq', 'Dragonquest', 'Anne McCaffrey', [{ name: 'Dragonriders of Pern', position: '2' }, { name: 'Pern', position: '2' }]);
  add('wd', 'The White Dragon', 'Anne McCaffrey', [{ name: 'Dragonriders of Pern', position: '3' }, { name: 'Pern', position: '5' }]);
  add('mo', 'Moreta', 'Anne McCaffrey', [{ name: 'Pern', position: '7' }]);
  add('ho', 'The Hobbit', 'J.R.R. Tolkien', [{ name: 'Middle Earth', position: '1' }]);
  add('fr', 'The Fellowship of the Ring', 'J.R.R. Tolkien', [{ name: 'The Lord of the Rings', position: '1' }, { name: 'Middle Earth', position: '2' }]);
  add('tt', 'The Two Towers', 'J.R.R. Tolkien', [{ name: 'The Lord of the Rings', position: '2' }, { name: 'Middle Earth', position: '3' }]);
  add('ut', 'Unfinished Tales of Númenor and Middle-Earth', 'J.R.R. Tolkien', [{ name: 'Unfinished Tales', position: null }, { name: 'Middle Earth', position: null }]);
  add('fg', 'The Fall of Gondolin', 'J.R.R. Tolkien', [{ name: 'Tales of Middle Earth', position: null }, { name: 'Middle Earth', position: null }]);
  add('ch', 'The Children of Húrin', 'J.R.R. Tolkien', [{ name: 'Tales of Middle Earth', position: null }]);
  add('sv', 'Strategic Vision', 'Zbigniew Brzezinski', [{ name: 'Brzezinski', position: '1' }], 'file');
  add('oc', 'Out of Control', 'Zbigniew Brzezinski', [{ name: 'Brzezinski', position: '1' }], 'file');
  add('rd', 'The Road', 'Cormac McCarthy', [{ name: 'New York Review Books classics', position: null }], 'assistant');
  add('wz', 'World War Z', 'Max Brooks', [{ name: 'World War Z', position: '1' }], 'file');
  add('wh', 'White House Years', 'Henry Kissinger', [{ name: "Henry Kissinger's Memoirs", position: '1' }], 'file');
  add('ru', 'The Russian Revolution', 'S. A. Smith', [{ name: 'Very Short Introductions', position: '450' }], 'file');
  SER.refresh(db);
  const R = SER.rules(db), kind = n => { const r = R.get(SER.seriesId(n)); return r && `${r.kind}${r.sure ? '' : '?'}`; };
  assert.deepEqual({ pern: kind('Pern'), drop: kind('Dragonriders of Pern'), me: kind('Middle Earth'), lotr: kind('The Lord of the Rings'), ut: kind('Unfinished Tales'), tales: kind('Tales of Middle Earth'),
    brz: kind('Brzezinski'), nyrb: kind('New York Review Books classics'), wwz: kind('World War Z'), hk: kind("Henry Kissinger's Memoirs"), vsi: kind('Very Short Introductions') },
  { pern: 'world', drop: 'series', me: 'world', lotr: 'series', ut: 'none', tales: 'series', brz: 'none', nyrb: 'line?', wwz: 'none?', hk: 'series?', vsi: 'line' });
  assert.equal(R.get(SER.seriesId('Dragonriders of Pern')).parent_id, SER.seriesId('Pern'));
  assert.equal(R.get(SER.seriesId('The Lord of the Rings')).parent_id, SER.seriesId('Middle Earth'));
  const main = id => db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1').get(id) || null;
  const all = id => db.prepare('SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY s.name').all(id).map(r => r.name);
  assert.deepEqual(main('wd'), { name: 'Pern', position: '5' }, 'the world that numbers it');
  assert.deepEqual(main('fr'), { name: 'Middle Earth', position: '2' });
  assert.deepEqual(all('fr'), ['Middle Earth', 'The Lord of the Rings']);
  assert.equal(main('ut'), null, 'Unfinished Tales stands alone');
  assert.deepEqual(all('ut'), ['Middle Earth']);
  assert.deepEqual(main('fg'), { name: 'Tales of Middle Earth', position: null });
  assert.deepEqual(all('sv'), [], 'an author\'s name is no series');
  const rd = db.prepare("SELECT line FROM books WHERE id = 'rd'").get();
  assert.equal(rd.line, 'New York Review Books classics', 'a line goes to the book\'s line');
  assert.deepEqual(SER.pending(db).check.map(x => x.name).sort(), ["Henry Kissinger's Memoirs", 'New York Review Books classics', 'World War Z']);
  // An admin: Kissinger's memoirs are a series (confirm); World War Z's set-aside taken back.
  SER.decide(db, SER.seriesId("Henry Kissinger's Memoirs"), { confirm: true });
  SER.decide(db, SER.seriesId('World War Z'), { kind: 'series' });
  assert.deepEqual(main('wz'), { name: 'World War Z', position: '1' });
  assert.deepEqual(SER.pending(db).check.map(x => x.name), ['New York Review Books classics']);
  // NYRB classics made a series again: the line it had been made goes.
  SER.decide(db, SER.seriesId('New York Review Books classics'), { kind: 'series' });
  assert.equal(db.prepare("SELECT line FROM books WHERE id = 'rd'").get().line, null);
  assert.deepEqual(all('rd'), ['New York Review Books classics']);
  // The admin's choices survive the next check; a new name is shown everywhere.
  SER.decide(db, SER.seriesId('Tales of Middle Earth'), { name: 'The Great Tales of Middle-earth' });
  SER.refresh(db);
  assert.equal(SER.rules(db).get(SER.seriesId('World War Z')).kind, 'series');
  assert.deepEqual(main('fg'), { name: 'The Great Tales of Middle-earth', position: null });
  const v = SER.view(db, SER.seriesId('Pern'));
  assert.equal(v.kind, 'world'); assert.deepEqual(v.children.map(c => c.name), ['Dragonriders of Pern']);
});

test('an admin edits a book\'s series: every series with its number, the main one theirs, kept by the checks and lookups', async t => {
  const { db, L, book, shelves } = setup(t);
  for (const id of ['wd', 'df']) { book(id); const { record, from } = merge(L.facts(id), [{ source: 'hardcover', sourceId: id, title: TITLE[id], authors: [{ name: 'Anne McCaffrey' }], series: HC[id], match: { score: 1 }, sure: true }]); delete record.authors; await L.apply(id, record, from, { by: 'lookup' }); }
  SER.refresh(db);
  await L.apply('wd', { series: 'Dragonriders of Pern', seriesIndex: '3', seriesList: [{ name: 'Dragonriders of Pern', position: '3' }, { name: 'Pern', position: '5' }, { name: 'The Pern Omnibus', position: null }] }, {}, { by: 'edit' });
  SER.refresh(db);
  const wd = shelves().filter(x => /White Dragon/.test(x));
  assert.deepEqual(wd.sort(), ['Dragonriders of Pern #3 The White Dragon', 'Pern #5 The White Dragon (also)', 'The Pern Omnibus #null The White Dragon (also)']);
  assert.ok(JSON.parse(db.prepare("SELECT locked FROM books WHERE id = 'wd'").get().locked).includes('series'));
  // Removing all of them.
  await L.apply('wd', { series: null, seriesIndex: null, seriesList: [] }, {}, { by: 'edit' });
  assert.deepEqual(shelves().filter(x => /White Dragon/.test(x)), []);
});

test('sort names keep a suffix after the given names (2026-11-27: "Jr., Eddie S. Glaude")', () => {
  const N = require('./names');
  assert.equal(N.sortName('Eddie S. Glaude Jr.'), 'Glaude, Eddie S., Jr.');
  assert.equal(N.sortName('Eddie S. Glaude, Jr.'), 'Glaude, Eddie S., Jr.');
  assert.equal(N.sortName('James A. Baker III'), 'Baker, James A., III');
  assert.equal(N.sortName('Neal Asher'), 'Asher, Neal');
  assert.equal(N.sortName('Madonna'), 'Madonna');
});
