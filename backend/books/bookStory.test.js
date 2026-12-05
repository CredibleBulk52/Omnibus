'use strict';
// The story so far from a book's own text (bookStory.js, 2026-12-05): parts, the reader's place, notes written once,
// passages only from what was read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createBookStory, partsOf, cutAt } = require('./bookStory');

const para = (who, n) => Array.from({ length: n }, (_, i) => `${who} walked to the harbour on day ${i} and counted the ships; the gulls were loud and the wind came from the west.`).join('\n');
const CHAPTERS = [
  { label: 'Title page', text: 'THE HARBOUR\nA novel' },
  { label: 'Chapter One', text: `Maud Pell arrived in Saltmarsh.\n${para('Maud', 60)}` },
  { label: 'Chapter Two', text: `Captain Orrin Vale met Maud at the quay.\n${para('Orrin', 60)}` },
  { label: 'Chapter Three', text: `The secret: Orrin is Maud's brother.\n${para('Maud and Orrin', 60)}` },
];

test('a book in parts: short pages join the next, long chapters are cut at a paragraph', () => {
  const { text, parts } = partsOf(CHAPTERS);
  assert.deepEqual(parts.map(p => p.label), ['Title page', 'Chapter Two', 'Chapter Three']);
  assert.ok(text.slice(parts[0].start, parts[0].end).includes('Maud Pell arrived'), 'the title page joined chapter one');
  const long = partsOf([{ label: 'Endless', text: Array.from({ length: 700 }, (_, i) => `Line ${i} of a very long chapter that goes on and on.`).join('\n') }]);
  assert.ok(long.parts.length >= 2);
  assert.ok(long.parts.every(p => p.end - p.start <= 24000));
  assert.equal(long.parts[1].label, 'Endless (cont.)');
  assert.equal(long.text[long.parts[0].end], '\n', 'cut at a line break');
});

test('the reader\'s place: the page\'s first words, else the fraction (a little short)', () => {
  const { text } = partsOf(CHAPTERS);
  const at = text.indexOf('Captain Orrin Vale');
  const page = text.slice(at, at + 300).replace(/\n/g, '  ');
  const c = cutAt(text, { pageText: page, fraction: 0.9 });
  assert.equal(c.by, 'page');
  assert.ok(Math.abs(c.at - (at + 300)) <= 5, 'cut at the end of the page text');
  assert.equal(cutAt(text, { pageText: 'words from another edition entirely, nowhere in this text at all', fraction: 0.5 }).by, 'fraction');
  assert.equal(cutAt(text, { fraction: 0.5 }).at, Math.floor(text.length * 0.49));
  assert.deepEqual(cutAt(text, {}), { at: 0, by: 'start' });
});

function setup() {
  const db = new Database(':memory:'); initBooksSchema(db);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'story-'));
  fs.writeFileSync(path.join(root, 'h.epub'), 'x');
  db.prepare("INSERT INTO books (id, title, sort_title) VALUES ('h', 'The Harbour', 'harbour')").run();
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, mtime) VALUES ('c1', 'h', 'epub', ?, 1)").run(path.join(root, 'h.epub'));
  const calls = [];
  const ai = { request: async body => { calls.push(body); const t = body.messages[0].content; return { content: [{ type: 'text', text: `Notes on ${/"The Harbour", (.*?):/.exec(t)[1]}: ${t.includes('brother') ? 'the secret' : 'arrivals'}.` }] }; } };
  const S = createBookStory({ db, getRoot: () => root, ai, modelFor: () => 'haiku', readers: { epub: async () => CHAPTERS } });
  return { db, S, calls };
}

test('the story so far: notes for the parts before the place, written once; the last pages as they are; nothing after', async () => {
  const { S, calls } = setup();
  const t = await S.textOf('h');
  const at = t.text.indexOf('Captain Orrin Vale') + 2000;
  const r = await S.storySoFar('h', { pageText: t.text.slice(at - 300, at), userId: 'ann', title: 'The Harbour' });
  assert.equal(r.place_found_by, 'page');
  assert.deepEqual(r.parts, [{ part: 'Title page', notes: 'Notes on Title page: arrivals.' }]);
  assert.ok(r.latest_pages.endsWith(t.text.slice(at - 50, at - 2)) || r.latest_pages.endsWith(t.text.slice(at - 50, at - 1)), 'up to the end of the page');
  assert.ok(!r.latest_pages.includes('brother'), 'nothing past the place');
  assert.equal(r.written_now, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].system[0].text, /never what you know of the rest of the book/);
  // Again, and for another reader: the notes are kept.
  const again = await S.storySoFar('h', { fraction: 0.7, userId: 'bo', title: 'The Harbour' });
  assert.deepEqual(again.parts.map(p => p.part), ['Title page', 'Chapter Two']);
  assert.equal(calls.length, 2, 'only the new part was written');
  const whole = await S.storySoFar('h', { whole: true, userId: 'bo', title: 'The Harbour' });
  assert.equal(whole.through, 'the whole book');
  assert.equal(whole.parts.at(-1).notes, 'Notes on Chapter Three: the secret.');
});

test('passages: a name in the read text only, first and latest mentions', async () => {
  const { S } = setup();
  const t = await S.textOf('h');
  const r = await S.passages('h', 'orrin vale', { fraction: 0.7 });
  assert.equal(r.mentions_so_far, 1);
  assert.match(r.passages[0].text, /Captain Orrin Vale met Maud/);
  assert.equal(r.passages[0].where, 'Chapter Two');
  const brother = await S.passages('h', 'brother', { pageText: t.text.slice(t.text.indexOf('Captain'), t.text.indexOf('Captain') + 200) });
  assert.equal(brother.mentions_so_far, 0, 'not read yet');
  const many = await S.passages('h', 'counted the ships', { fraction: 1 });
  assert.equal(many.passages.length, 8);
  assert.equal(many.note, 'The first four and the latest four mentions.');
});

test('a book with no readable text, or outside the books folder', async () => {
  const { S, db } = setup();
  db.prepare("INSERT INTO books (id, title, sort_title) VALUES ('x', 'Elsewhere', 'elsewhere')").run();
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, mtime) VALUES ('c2', 'x', 'epub', '/somewhere/else.epub', 1)").run();
  assert.match((await S.storySoFar('x', {})).error, /outside the books folder/);
  assert.match((await S.storySoFar('nope', {})).error, /no ebook file/);
});

test('Kindle and PDF text: chapters found by their headings; a running head makes one chapter; too few headings, one section', () => {
  const { chaptersOf } = require('./bookStory');
  const body = n => `${'Words of the story. '.repeat(n)}\n`;
  const text = `Title page\nContents\n\nPrologue\n${body(5)}CHAPTER ONE\n${body(5)}Chapter 2: The Ford\n${body(3)}Chapter 2: The Ford\n${body(3)}Chapter III\n${body(5)}He read chapter 4 of the manual.\nEpilogue\n${body(2)}`;
  const c = chaptersOf(text);
  assert.deepEqual(c.map(x => x.label), [null, 'Prologue', 'CHAPTER ONE', 'Chapter 2: The Ford', 'Chapter III', 'Epilogue']);
  assert.ok(c[3].text.split('Chapter 2: The Ford').length === 3, 'the repeated head stays inside one chapter');
  assert.ok(c[4].text.includes('He read chapter 4 of the manual.'), 'a sentence mentioning a chapter is not a heading');
  assert.deepEqual(chaptersOf('Chapter 1\nonly one heading').map(x => x.label), [null]);
});
