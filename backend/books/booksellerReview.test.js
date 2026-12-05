'use strict';
// The bookseller's second opinion (booksellerReview.js, 2026-12-05): what he is shown, flags only on real targets,
// record fixes as Manage book edits, indexer releases only, the latest review kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createReviewer } = require('./booksellerReview');

function setup(answer) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, first_published, language, kind) VALUES ('b1', 'Children of Memory', 'children of memory', '2022', 'en', 'fiction');
    INSERT INTO book_people (id, name) VALUES ('at', 'Adrian Tchaikovsky');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('b1', 'at', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('ct', 'Children of Time');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('b1', 'ct', '2', 2, 1);
    CREATE TABLE book_download_follows (id TEXT PRIMARY KEY, kind TEXT, external TEXT, name TEXT, future INTEGER, since TEXT, checked INTEGER, due INTEGER, error TEXT, language TEXT);
    INSERT INTO book_download_follows VALUES ('f1', 'series', 'x', 'Wheel of Time', 1, '', 1, 0, NULL, 'en');
    CREATE TABLE book_download_wanted (id TEXT PRIMARY KEY, book TEXT, status TEXT, language TEXT);
    INSERT INTO book_download_wanted VALUES ('w1', '{"title":"Dune","authors":[{"name":"Frank Herbert"}],"date":"1965"}', 'review', 'en');`);
  const calls = [];
  const monitor = { membersOf: () => [{ id: 'm1', title: 'The Eye of the World', authors: ['Robert Jordan'], position: 1 }, { id: 'm14', title: 'A Memory of Light', authors: ['Robert Jordan', 'Brandon Sanderson'], position: 14 }] };
  const R = createReviewer({ db, monitor, getRoot: () => '/books', cfg: () => ({ name: 'Mortimer Vellum', longModel: 'long-model', webSearch: true }),
    callModel: async (body, meta) => { calls.push({ body, meta }); return { content: [{ type: 'tool_use', id: 'v', name: 'verdict', input: answer }], usage: { input_tokens: 10, output_tokens: 5 } }; } });
  return { db, R, calls };
}

test('a record: shown with its fields; a fixable flag carries the Manage book edit; unknown targets dropped; kept', async () => {
  const { R, calls } = setup({ verdict: 'problem', summary: 'Well, actually… it is the third book.', flags: [
    { target: 'seriesIndex', label: 'Wrong number', note: 'Children of Memory is book 3.', suggested: '3' },
    { target: 'firstPublished', label: 'Year', note: 'Fine.', suggested: 'nineteen' },
    { target: 'authors', label: 'Authors', note: 'x', suggested: 'Adrian Tchaikovsky; Someone Else' },
    { target: 'b99', label: 'Nonsense', note: 'x' }] });
  const out = await R.review({ subject: 'record', id: 'b1', userId: 'root' });
  assert.equal(out.status, 200);
  assert.equal(calls[0].body.model, 'long-model');
  assert.equal(calls[0].meta.task, 'long_answer');
  assert.ok(calls[0].body.tools.some(t => t.type === 'web_search_20250305' && t.max_uses === 2));
  assert.match(calls[0].body.messages[0].content, /BOOK RECORD: .*"series":"Children of Time","seriesIndex":"2"/);
  assert.match(calls[0].body.system[0].text, /You never start, stop or change a download/);
  const f = out.body.flags;
  assert.deepEqual(f.map(x => x.target), ['seriesIndex', 'firstPublished', 'authors']);
  assert.deepEqual(f[0].fix, { seriesList: [{ name: 'Children of Time', position: '3', main: true }] });
  assert.equal(f[1].fix, undefined, 'not a year: advice only');
  assert.deepEqual(f[2].fix.authors.map(a => a.name), ['Adrian Tchaikovsky', 'Someone Else']);
  assert.equal(R.latest('record', 'b1').summary, 'Well, actually… it is the third book.');
});

test('a follow: the book list goes to him; flags only for books on it', async () => {
  const { R, calls } = setup({ verdict: 'check', summary: 'Sigh… very well.', flags: [{ target: 'm14', label: 'Continuation', note: 'Finished by Brandon Sanderson.' }, { target: 'zz', label: 'x', note: 'x' }] });
  const out = await R.review({ subject: 'follow', id: 'f1' });
  assert.match(calls[0].body.messages[0].content, /FOLLOWED SERIES: "Wheel of Time" \(language wanted: en\)/);
  assert.match(calls[0].body.messages[0].content, /"id":"m14","title":"A Memory of Light"/);
  assert.deepEqual(out.body.flags.map(x => [x.target, x.label]), [['m14', 'Continuation']]);
  assert.equal((await R.review({ subject: 'follow', id: 'nope' })).status, 400);
});

test('a release: only torrent and Usenet releases are reviewed', async () => {
  const { R, calls } = setup({ verdict: 'fine', summary: 'Hm.', flags: [{ target: 'r1', label: 'Best', note: 'Right book.' }, { target: 'r2', label: 'x', note: 'x' }] });
  const out = await R.review({ subject: 'release', id: 'w1', body: { releases: [
    { id: 'r1', title: 'Frank Herbert - Dune (1965) epub', protocol: 'torrent', size: 1200000, format: 'epub', seeders: 40 },
    { id: 'r2', title: 'Dune', protocol: 'anna', format: 'epub' }] } });
  const sent = calls[0].body.messages[0].content;
  assert.match(sent, /WANTED BOOK: \{"title":"Dune","authors":\["Frank Herbert"\],"published":"1965","language":"en"\}/);
  assert.match(sent, /"id":"r1".*"size":"1172 KB"/);
  assert.doesNotMatch(sent, /"id":"r2"/);
  assert.deepEqual(out.body.flags.map(x => x.target), ['r1']);
  assert.equal((await R.review({ subject: 'release', id: 'w1', body: { releases: [{ id: 'r2', protocol: 'anna' }] } })).status, 400);
});
