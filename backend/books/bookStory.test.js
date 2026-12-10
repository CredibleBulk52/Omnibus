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
  assert.deepEqual(r.parts, [{ part: 'Title page to Chapter One', notes: 'Notes on Title page to Chapter One: arrivals.' }]);
  assert.ok(r.latest_pages.endsWith(t.text.slice(at - 50, at - 2)) || r.latest_pages.endsWith(t.text.slice(at - 50, at - 1)), 'up to the end of the page');
  assert.ok(!r.latest_pages.includes('brother'), 'nothing past the place');
  assert.equal(r.written_now, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].system[0].text, /never what you know of the rest of the book/);
  // No thinking: it used up the notes' tokens on Haiku 5.5 (2026-12-10).
  assert.deepEqual([calls[0].thinking, calls[0].max_tokens], [{ type: 'disabled' }, 1200]);
  // Again, and for another reader: the notes are kept.
  const again = await S.storySoFar('h', { fraction: 0.7, userId: 'bo', title: 'The Harbour' });
  assert.deepEqual(again.parts.map(p => p.part), ['Title page to Chapter One', 'Chapter Two']);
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
  const text = `Title page\nContents\n\nPrologue\n${body(25)}CHAPTER ONE\n${body(25)}Chapter 2: The Ford\n${body(20)}Chapter 2: The Ford\n${body(20)}Chapter III\n${body(25)}He read chapter 4 of the manual.\nEpilogue\n${body(20)}`;
  const c = chaptersOf(text);
  assert.deepEqual(c.map(x => x.label), [null, 'Prologue', 'CHAPTER ONE', 'Chapter 2: The Ford', 'Chapter III', 'Epilogue']);
  assert.ok(c[3].text.split('Chapter 2: The Ford').length === 3, 'the repeated head stays inside one chapter');
  assert.ok(c[4].text.includes('He read chapter 4 of the manual.'), 'a sentence mentioning a chapter is not a heading');
  assert.deepEqual(chaptersOf('Chapter 1\nonly one heading').map(x => x.label), [null]);
});

// Round 3 (2026-12-06): the story so far in blocks, places by chapter, story_detail, chapters from an EPUB's contents.
const LONG = Array.from({ length: 30 }, (_, i) => ({ label: String(i + 1), text: `In chapter ${i + 1}, Gaius Marius did thing ${i + 1}.\n${para(`Marius${i}`, 160)}` }));
function setupLong() {
  const db = new Database(':memory:'); initBooksSchema(db);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'story-'));
  fs.writeFileSync(path.join(root, 'r.epub'), 'x');
  db.prepare("INSERT INTO books (id, title, sort_title) VALUES ('r', 'Rome', 'rome')").run();
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, mtime) VALUES ('c1', 'r', 'epub', ?, 1)").run(path.join(root, 'r.epub'));
  const calls = [];
  const ai = { request: async body => { calls.push(body); return { content: [{ type: 'text', text: body.system[0].text.includes('condense') ? 'SUMMARY of a stretch.' : 'NOTES.' }] }; } };
  return { db, calls, S: createBookStory({ db, getRoot: () => root, ai, modelFor: () => 'haiku', readers: { epub: async () => LONG.map((c, i) => ({ ...c, chapter: i })) } }) };
}

test('blocks: far back in summaries of ten parts, the last three parts as notes, the current part as text', async () => {
  const { S, calls } = setupLong();
  const t = await S.textOf('r');
  assert.equal(t.chapters.length, 30);
  const page = t.text.slice(t.chapters[27].start + 100, t.chapters[27].start + 900);
  const r = await S.storySoFar('r', { pageText: page, userId: 'ann', title: 'Rome' });
  const before = t.parts.filter(p => p.end <= t.chapters[27].start + 900).length;
  assert.equal(r.earlier.length, Math.floor((before - 3) / 10));
  assert.equal(r.earlier[0].summary, 'SUMMARY of a stretch.');
  assert.match(r.earlier[0].parts, /^Chapter 1 to Chapter/);
  assert.ok(r.parts.length >= 3 && r.parts.length < 13, `${r.parts.length} parts in detail`);
  assert.match(r.through, /in Chapter 28/);
  const writes = calls.length;
  await S.storySoFar('r', { pageText: page, userId: 'bo', title: 'Rome' });
  assert.equal(calls.length, writes, 'notes and summaries are kept');
  // story_detail: an earlier chapter's notes; nothing past the place.
  const d = await S.storyDetail('r', '4', { pageText: page });
  assert.equal(d.chapters, '4'); assert.ok(d.parts.length >= 1);
  assert.match((await S.storyDetail('r', '29', { pageText: page })).note, /No chapter "29"/);
  assert.ok((await S.storyDetail('r', '3-5', { pageText: page })).parts.length >= 2);
});

test('a place by chapter: the audiobook\'s or the reader\'s chapter matched by number or name, nearest the fraction', () => {
  const { numberOf, chapterSpot } = require('./bookStory');
  assert.deepEqual(['Chapter 12', '12', '12: The Ford', 'Chapter Twelve', 'Chapter XII', 'XII', 'Prologue', 'Opening Credits', 'I, Claudius'].map(numberOf), [12, 12, 12, 12, 12, 12, null, null, null]);
  const { text, chapters } = partsOf([{ label: 'Prologue', text: 'p'.repeat(1000) }, ...[1, 2, 1, 2].map((n, i) => ({ label: String(n), text: String(i).repeat(1000), chapter: i + 1 }))].map((x, i) => ({ chapter: i, ...x })));
  const spot = chapterSpot(text, chapters, { label: 'Chapter 2', within: 0.5, overall: 0.9 });
  assert.equal(spot.by, 'chapter');
  assert.equal(text[spot.at], '3', 'the second "2", nearest 90%');
  assert.equal(text[chapterSpot(text, chapters, { label: 'Prologue', within: 0.5 }).at], 'p');
  assert.equal(chapterSpot(text, chapters, { label: 'Opening Credits', within: 0.1 }), null);
  assert.equal(cutAt(text, { chapter: { label: 'Chapter 1', within: 0.2 }, fraction: 0.3 }, chapters).by, 'chapter');
});

test('an EPUB cut by its table of contents, anchors inside a file included', async t => {
  const ZipArchive = require('archiver').ZipArchive;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'b.epub');
  await new Promise((res, rej) => {
    const out = fs.createWriteStream(file), z = new ZipArchive(); out.on('close', res); z.on('error', rej); z.pipe(out);
    z.append('application/epub+zip', { name: 'mimetype', store: true });
    z.append('<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' });
    z.append(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
      <spine toc="ncx"><itemref idref="a"/><itemref idref="b"/></spine></package>`, { name: 'OEBPS/content.opf' });
    z.append(`<ncx><navMap><navPoint><navLabel><text>Prologue</text></navLabel><content src="a.xhtml"/></navPoint>
      <navPoint><navLabel><text>1</text></navLabel><content src="a.xhtml#c1"/></navPoint><navPoint><navLabel><text>2</text></navLabel><content src="b.xhtml"/></navPoint></navMap></ncx>`, { name: 'OEBPS/toc.ncx' });
    z.append('<html><head><title>Book Title</title></head><body><h1>Book Title</h1><p>Before it all.</p><h2 id="c1">1</h2><p>Marius woke.</p></body></html>', { name: 'OEBPS/a.xhtml' });
    z.append('<html><head><title>Book Title</title></head><body><h1>Book Title</h1><h2>2</h2><p>Sulla woke.</p></body></html>', { name: 'OEBPS/b.xhtml' });
    z.finalize();
  });
  const { epubChapters } = require('./sidecars');
  const secs = await epubChapters(file);
  assert.deepEqual(secs.map(s => [s.label, s.chapter, s.text.replace(/\n/g, ' ')]), [['Prologue', 0, 'Book Title Before it all.'], ['1', 1, '1 Marius woke.'], ['2', 2, 'Book Title 2 Sulla woke.']]);
});

test('Kindle and PDF headings: not the contents page, not a sentence that starts with a chapter\'s name (2026-12-10, The autumn of dictatorship)', () => {
  const { chaptersOf } = require('./bookStory');
  const body = n => ' The state shrank as revenues fell. '.repeat(n);
  const text = 'The Autumn of Dictatorship\nContents\nIntroduction\nChapter 1 The Shrinking State\nChapter 2 Revenue\nChapter 3 Local Government\nChapter 4 Taxes\nChapter 5 Spending\nEpilogue\n' + body(40)
    + '\nChapter 3 deals with the impact of the financial crisis on local government\nChapter 4 focuses on the regime’s attempts\nChapter 5, where the diminishing size\n' + body(60)
    + '\nChapter 1\n' + body(200) + '\nChapter 2: Revenue\n' + body(200) + '\nCHAPTER 3\n' + body(200) + '\nChapter 4 Taxes and Predation\n' + body(200) + '\nChapter Five\n' + body(200) + '\nEpilogue\n' + body(80);
  assert.deepEqual(chaptersOf(text).map(c => c.label), [null, 'Chapter 1', 'Chapter 2: Revenue', 'CHAPTER 3', 'Chapter 4 Taxes and Predation', 'Chapter Five', 'Epilogue']);
});
