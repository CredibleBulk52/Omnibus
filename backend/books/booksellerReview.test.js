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
  const monitor = { membersOf: () => [{ id: 'm1', title: 'The Eye of the World', authors: ['Robert Jordan'], position: 1 }, { id: 'm14', title: 'A Memory of Light', authors: ['Robert Jordan', 'Brandon Sanderson'], position: 14 },
    { id: 'm4', title: 'The Shadow Rising', authors: ['Robert Jordan'], position: 4, extra: 'Box set or collection' },
    ...Array.from({ length: 300 }, (_, i) => ({ id: `t${i}`, title: `Translation ${i}`, position: (i % 14) + 1, extra: 'Other-language title' }))] };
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
  assert.deepEqual(f[0].fix, { method: 'PUT', url: '/api/admin/bookshelf/books/b1', body: { fields: { seriesList: [{ name: 'Children of Time', position: '3', main: true }] } } });
  assert.equal(f[1].fix, undefined, 'not a year: advice only');
  assert.deepEqual(f[2].fix.body.fields.authors.map(a => a.name), ['Adrian Tchaikovsky', 'Someone Else']);
  assert.equal(R.latest('record', 'b1').summary, 'Well, actually… it is the third book.');
});

test('a follow: the list, then the extras (translations only counted past 80); fixes that change the list, as the book allows; citations dropped', async () => {
  const { R, calls } = setup({ verdict: 'problem', summary: 'Well, actually… \uE200cite\uE202turn1search1\uE201 the fourth novel citeturn978117search1.', flags: [
    { target: 'm14', label: 'Continuation', note: 'Finished by Brandon Sanderson.' }, { target: 'zz', label: 'x', note: 'x' },
    { target: 'm4', label: 'Restore book #4', note: 'The fourth novel.', action: 'restore' },
    { target: 'm1', label: 'Prologue excerpt', note: 'x', action: 'set_aside' },
    { target: 'm14', label: 'Number', note: 'x', action: 'renumber', suggested: '15' },
    { target: 'm1', label: 'Wrong', note: 'x', action: 'restore' }] });
  const out = await R.review({ subject: 'follow', id: 'f1' });
  const sent = calls[0].body.messages[0].content;
  assert.match(sent, /FOLLOWED SERIES: "Wheel of Time" \(language wanted: en\)/);
  assert.match(sent, /ON THE LIST \(2\):\n.*"id":"m14","title":"A Memory of Light"/);
  assert.match(sent, /SET ASIDE AS EXTRAS \(80, and 221 more other-language titles and editions not shown\):\n\[\{"id":"m4"/);
  assert.equal(out.body.summary, 'Well, actually… the fourth novel.');
  assert.deepEqual(out.body.flags.map(x => [x.target, x.label, x.fix ? [x.fix.method, x.fix.url, x.fix.body] : null]), [
    ['m14', 'Continuation', null],
    ['m4', 'Restore book #4', ['POST', '/api/book-downloads/monitor/f1/members/m4', { extra: null }]],
    ['m1', 'Prologue excerpt', ['POST', '/api/book-downloads/monitor/f1/members/m1', { extra: 'Prologue excerpt (by hand)' }]],
    ['m14', 'Number', ['POST', '/api/book-downloads/monitor/f1/members/m14', { position: 15 }]],
    ['m1', 'Wrong', null]]);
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
