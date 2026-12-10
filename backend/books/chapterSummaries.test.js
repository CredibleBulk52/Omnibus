'use strict';
// Chapter summaries as a PDF (chapterSummaries.js, 2026-12-09).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const http = require('http');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createChapterSummaries, registerChapterSummaryRoutes, chaptersFrom, nameUnnamed, parseList, summariesOf } = require('./chapterSummaries');
const { createBookseller } = require('./bookseller');
const { initShelvesSchema } = require('./shelfRoutes');

// The chapter numbers a summaries call asks for ("1. Chapter 1:\n…").
const asked = body => [...String(body.messages[0].content).matchAll(/(?:^|\n\n)(\d+)\. /g)].map(m => Number(m[1]));
const part = (label, notes, o = {}) => ({ label, notes, cont: false, first: null, storyless: false, ...o });

test('parts become chapters: a part that carries on its chapter joins it; front and back matter is left out', () => {
  const out = chaptersFrom([
    part('Contents', '(no story in this part)', { storyless: true }),
    part('Chapter 1', 'Rome in 110 BC.', { first: 1 }),
    part('Chapter 2', 'Marius marries.', { first: 2 }),
    part('Chapter 2', 'Sulla appears.', { first: 2, cont: true }),
    part('Chapter 3 to Chapter 5', 'War in Africa.', { first: 3 }),
  ]);
  assert.deepEqual(out.map(c => [c.label, c.notes.length]), [['Chapter 1', 1], ['Chapter 2', 2], ['Chapter 3 to Chapter 5', 1]]);
});

test('parts without a chapter name: the pages before the first chapter as one "Opening pages"; a book with no chapters in sections', () => {
  const named = nameUnnamed(chaptersFrom([part('part 1 of 31 (from 0%)', 'A preface on sources.'), part('part 2 of 31 (from 3%)', 'An introduction.'), part('Chapter 1', 'The shrinking state.', { first: 1 })]));
  assert.deepEqual(named.map(c => [c.label, c.notes.length]), [['Opening pages', 2], ['Chapter 1', 1]]);
  const none = nameUnnamed(chaptersFrom([part('part 1 of 3 (from 0%)', 'A.'), part('part 2 of 3 (from 33%)', 'B.'), part('part 3 of 3 (from 66%)', 'C.')]));
  assert.deepEqual(none.map(c => c.label), ['Section 1', 'Section 2', 'Section 3']);
});

test('an answer is read by chapter number: the tool, a JSON array, objects with n, or numbered lines', () => {
  const as = m => [...m.entries()];
  assert.deepEqual(as(summariesOf({ tool: { summaries: [{ n: 2, summary: 'Two.' }, { n: 1, summary: 'One.' }] } })), [[2, 'Two.'], [1, 'One.']]);
  assert.deepEqual(as(summariesOf({ text: 'Here they are:\n["One.", "Two."]' })), [[1, 'One.'], [2, 'Two.']]);
  assert.deepEqual(as(summariesOf({ text: '```json\n{"summaries": [{"n": 3, "summary": "Three."}]}\n```' })), [[3, 'Three.']]);
  assert.deepEqual(as(summariesOf({ text: '1. One thing.\n2. Another thing,\nover two lines.' })), [[1, 'One thing.'], [2, 'Another thing, over two lines.']]);
});

test('the model\'s list is read from JSON, fenced JSON or numbered lines', () => {
  assert.deepEqual(parseList('["One.", "Two."]', 2), ['One.', 'Two.']);
  assert.deepEqual(parseList('```json\n{"summaries": ["One.", "Two."]}\n```', 2), ['One.', 'Two.']);
  assert.deepEqual(parseList('1. One thing.\n2. Another.', 2), ['One thing.', 'Another.']);
  assert.equal(parseList('nonsense', 2), null);
});

function setup({ parts } = {}) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, kind, first_published) VALUES ('b1', 'The First Man in Rome', 'first man in rome', 'fiction', 1990);
    INSERT INTO book_people (id, name) VALUES ('cm', 'Colleen McCullough');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('b1', 'cm', 'author', 0);`);
  const calls = [];
  const story = {
    keyOf: id => (id === 'b1' ? 'c1:1:toc' : null),
    chapterNotes: async (id, o) => { o.onTotal?.(2); o.onNote?.(); o.onNote?.(); return { key: 'c1:1:toc', format: 'epub', words: 300000, parts: parts || [part('Chapter 1', 'Marius in Rome.', { first: 1 }), part('Chapter 2', 'Julia and Marius wed.', { first: 2 })] }; },
  };
  const ai = { request: async body => {
    calls.push(body);
    const ns = asked(body);
    return body.tools ? { content: [{ type: 'tool_use', name: 'summaries', input: { summaries: ns.map(n => ({ n, summary: `Summary of chapter ${n}, in plain words.` })) } }], usage: { input_tokens: 1000, output_tokens: 200 } }
      : { content: [{ type: 'text', text: 'A novel of the late Roman Republic: Gaius Marius rises.' }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } };
  const S = createChapterSummaries({ db, story, ai, modelFor: () => 'notes-model', fontDir: os.tmpdir() });
  return { db, S, calls, story, ai };
}

test('written on a click, kept per book file, and drawn as a PDF', async () => {
  const { S, calls } = setup();
  assert.equal(S.status('b1').ready, false);
  assert.equal(S.status('b1').readable, true);
  const started = S.start('b1', 'ann');
  assert.ok(started.running);
  const s = await S.wait('b1', 5000);
  assert.equal(s.ready, true);
  assert.equal(s.chapters, 2);
  assert.match(s.overview, /Marius/);
  assert.deepEqual(s.list.map(c => c.label), ['Chapter 1', 'Chapter 2']);
  // Three calls: each chapter alone, then the book in brief; short summaries, stated as claims, in the model's own words.
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.slice(0, 2).map(c => c.messages[0].content.split(':')[0]).sort(), ['1. Chapter 1', '1. Chapter 2']);
  assert.match(calls[0].system[0].text, /50 to 90 words/);
  assert.match(calls[0].system[0].text, /no "it discusses…"/);
  assert.deepEqual(calls[0].tools.map(t => t.name), ['summaries']);
  assert.match(calls[0].system[0].text, /own words/);
  assert.match(calls[0].system[0].text, /a novel \(fiction\)/);
  assert.deepEqual(calls.map(c => c.thinking), [{ type: 'disabled' }, { type: 'disabled' }, { type: 'disabled' }]);
  assert.equal(s.outdated, false);
  const pdf = await S.pdf('b1');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 1500);
  assert.equal(S.fileName('b1'), 'The First Man in Rome - chapter summaries.pdf');
});

test('front and back matter (index letters too) is left out; an empty answer is asked again', async () => {
  const kept = chaptersFrom([part('part 1 of 9 (from 0%)', 'The title page, copyright notice and table of contents, with no narrative content.'),
    part('Chapter 1', 'The shrinking state and the growth of Egyptian capitalism; the author rejects neo-Weberian measures.', { first: 1 }),
    part('Index', 'Names and places.', { first: 2 }), part('Chapter 2', 'Revenue from the Suez Canal, oil and aid.', { first: 3 }),
    part('A to D', 'Entries for Abu-Lughod, archives and accommodation, with page numbers.', { first: 4 }), part('G to K', 'Generational difference, gesture.', { first: 5 }), part('Z', 'Zoroaster.', { first: 6 })]);
  assert.deepEqual(kept.map(c => c.label), ['Chapter 1', 'Chapter 2']);
  const { db } = setup();
  let n = 0, seen2 = 0;
  const ai = { request: async body => {
    if (!body.tools) return { content: [{ type: 'text', text: 'A study of the Egyptian state under Mubarak.' }], usage: {} };
    n++;
    assert.doesNotMatch(body.system[0].text, /empty string for it/);
    assert.deepEqual(body.tool_choice, { type: 'tool', name: 'summaries' });
    const which = body.messages[0].content.includes('Chapter 1') ? 1 : 2;
    assert.deepEqual(asked(body), [1], 'one chapter a call');
    // Chapter 1 as text in an unexpected shape; chapter 2 empty at first, then asked again.
    if (which === 1) return { content: [{ type: 'text', text: '[{"n": 1, "summary": "The state shrinks while capitalism grows."}]' }], usage: {} };
    if (!seen2++) return { content: [{ type: 'tool_use', name: 'summaries', input: { summaries: [] } }], usage: {} };
    return { content: [{ type: 'tool_use', name: 'summaries', input: { summaries: [{ n: 1, summary: 'Rent from the canal, oil and aid.' }] } }], usage: {} };
  } };
  const story = { keyOf: () => 'k', chapterNotes: async () => ({ key: 'k', format: 'pdf', words: 1,
    parts: [part('Chapter 1', 'The shrinking state.', { first: 1 }), part('Chapter 2', 'Rent.', { first: 2 })] }) };
  const S = createChapterSummaries({ db, story, ai, modelFor: () => 'm', fontDir: os.tmpdir() });
  S.start('b1', 'ann');
  const s = await S.wait('b1', 5000);
  assert.equal(n, 3, 'the empty chapter asked again');
  assert.deepEqual(s.list.map(c => [c.label, c.summary]), [['Chapter 1', 'The state shrinks while capitalism grows.'], ['Chapter 2', 'Rent from the canal, oil and aid.']]);
});

test('a book with no chapters of text says so', async () => {
  const { S } = setup({ parts: [part('Copyright', '(no story in this part)', { storyless: true })] });
  S.start('b1', 'ann');
  const s = await S.wait('b1', 5000);
  assert.equal(s.ready, false);
  assert.match(s.error, /No chapters with text/);
});

test('routes: anyone signed in reads the status and the PDF; only readers who may download have them written', async t => {
  const { S } = setup();
  const app = express(); app.use(express.json());
  let user = { sub: 'kid', role: 'user' };
  const requireAuth = (req, res, next) => { req.user = user; next(); };
  registerChapterSummaryRoutes({ app, requireAuth, canDownload: req => req.user.sub !== 'kid', summaries: S });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => server.close());
  const call = (method, p) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method }, res => {
      const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject); req.end();
  });
  assert.equal(JSON.parse((await call('GET', '/api/bookshelf/books/b1/summaries')).body).canWrite, false);
  assert.equal((await call('POST', '/api/bookshelf/books/b1/summaries')).status, 403);
  assert.equal((await call('GET', '/api/bookshelf/books/b1/summaries.pdf')).status, 404);
  user = { sub: 'ann', role: 'user' };
  assert.equal((await call('POST', '/api/bookshelf/books/b1/summaries')).status, 200);
  await S.wait('b1', 5000);
  user = { sub: 'kid', role: 'user' };
  const pdf = await call('GET', '/api/bookshelf/books/b1/summaries.pdf');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(pdf.headers['content-disposition'], /attachment; filename="The First Man in Rome - chapter summaries.pdf"/);
});

test('Mortimer: says whether summaries exist, writes them only on write: true for readers who may download, and offers the PDF', async () => {
  const { db, S } = setup();
  initShelvesSchema(db);
  const B = createBookseller({ db, getSetting: () => null, logger: { info() {}, warn() {}, error() {} }, ai: {}, modelFor: () => 'm', dataDir: os.tmpdir(),
    story: { progressOf: () => null }, summaries: S, callModel: async () => ({}) });
  const kid = { userId: 'kid', canDownload: false, context: { page: 'reader', bookId: 'b1' }, picks: new Map() };
  let r = await B.summariesTool({}, kid);
  assert.equal(r.ready, false);
  assert.equal(r.can_write, false);
  r = await B.summariesTool({ write: true }, kid);
  assert.match(r.note, /Only readers who may download/);
  const ann = { userId: 'ann', canDownload: true, context: { page: 'reader', bookId: 'b1' }, picks: new Map() };
  r = await B.summariesTool({ write: true }, ann);
  assert.equal(r.ready, true);
  assert.deepEqual(ann.files, [{ bookId: 'b1', label: 'Chapter summaries: The First Man in Rome (PDF)', url: '/api/bookshelf/books/b1/summaries.pdf' }]);
  r = await B.summariesTool({}, kid);
  assert.equal(r.ready, true);
  assert.equal(kid.files.length, 1);
});

test('the contents: the chapters with where each starts, read once per book file', async () => {
  const { db } = setup();
  let reads = 0;
  const story = { keyOf: id => (id === 'b1' ? 'k1' : null), textOf: async () => { reads++; return { format: 'epub', text: 'x'.repeat(1000),
    chapters: [{ label: null, start: 0 }, { label: 'Introduction', start: 20 }, { label: '3', name: 'THE FIRST YEAR, Chapter 3', start: 500 }, { label: '3', name: 'THE FIRST YEAR, Chapter 3', start: 600 }, { label: 'IV', start: 800 }] }; } };
  const S = createChapterSummaries({ db, story, ai: null, modelFor: null, fontDir: os.tmpdir() });
  const c = await S.contents('b1');
  assert.deepEqual(c.entries, [{ label: 'Introduction', at: 0.02 }, { label: 'THE FIRST YEAR, Chapter 3', at: 0.5 }, { label: 'Chapter IV', at: 0.8 }]);
  await S.contents('b1');
  assert.equal(reads, 1, 'kept');
  assert.deepEqual(await S.contents('nope'), { readable: false, entries: [] });
});

test('the contents: no cover or contents page, and the index letters become one Index entry', async () => {
  const { db } = setup();
  const L = (label, start) => ({ label, start });
  const story = { keyOf: () => 'k2', textOf: async () => ({ format: 'epub', text: 'x'.repeat(1000),
    chapters: [L('Cover', 0), L('Contents', 10), L('Preface', 20), L('I', 100), L('II', 300), L('Notes', 700), L('Bibliography', 800),
      L('A', 900), L('D', 910), L('G–K', 920), L('Z', 990)] }) };
  const S = createChapterSummaries({ db, story, ai: null, modelFor: null, fontDir: os.tmpdir() });
  assert.deepEqual((await S.contents('b1')).entries.map(e => [e.label, e.at]),
    [['Preface', 0.02], ['Chapter I', 0.1], ['Chapter II', 0.3], ['Notes', 0.7], ['Bibliography', 0.8], ['Index', 0.9]]);
});
