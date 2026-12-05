'use strict';
// ─── Books: the story so far, from the book's own text (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md round 2) ───
// User chose the book's own text over the model's memory: accurate for any book, and it can never spoil past the
// reader's place. A book's text (EPUB by reading order, Kindle, PDF) is cut into parts of a chapter or so; each part
// gets short notes (what happens, who appears) written once by the Book Notes model and kept for every reader. The
// bookseller's tools read the notes up to the reader's place, plus the last pages before it as they are, and search
// the read text for a name or a phrase ("who is this?"). Nothing is read past the place.
//
// The place: the reader sends the first words of the page they are on; the text is cut where those words end. When
// they cannot be found (another edition, a PDF's line breaks), the reader's fraction of the book is used, a little
// short of it to be safe.
const fs = require('fs');
const path = require('path');
const { epubSections } = require('./sidecars');
const { pdfText } = require('./pdf');
const mobi = require('./mobi');

const ORDER = ['epub', 'azw3', 'mobi', 'azw', 'pdf'];
const PART_MIN = 2500, PART_MAX = 24000, PART_AIM = 18000;
const MAX_PARTS = 160;
const RECENT = 9000;          // the last pages before the place, as they are
const PARALLEL = 4;
const NOTE_TASK = 'book_notes';

// The same characters, made easy to search: lower case, straight quotes, every space and line break one space.
const flat = s => String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s/g, ' ');
const squash = s => flat(s).replace(/ {2,}/g, ' ').trim();

// Kindle and PDF text has no reading order of documents: its chapters are found by their headings, lines that are only
// "Chapter 12", "CHAPTER TWELVE: The Ford", "Part One", "Prologue" or "Epilogue" (2026-12-05). Fewer than three: one
// section (parts by length). A heading repeated on every page (a PDF's running head) makes one chapter.
const HEADING = /^[ \t]*((?:chapter|part|book)[ \t]+(?:\d{1,3}|[ivxlc]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty[\w-]*|thirty[\w-]*|forty[\w-]*|fifty[\w-]*)\b[^\n]{0,70}|prologue|epilogue|interlude|afterword)[ \t]*$/gim;
function chaptersOf(text) {
  const t = String(text || '');
  const marks = [...t.matchAll(HEADING)].map(m => ({ at: m.index, label: m[1].replace(/\s+/g, ' ').trim() }));
  if (marks.length < 3) return [{ label: null, text: t }];
  const out = [{ label: null, text: t.slice(0, marks[0].at) }];
  marks.forEach((m, i) => {
    const text = t.slice(m.at, i + 1 < marks.length ? marks[i + 1].at : t.length);
    const last = out[out.length - 1];
    if (last.label && last.label.toLowerCase() === m.label.toLowerCase()) last.text += text;   // a running head
    else out.push({ label: m.label.length > 60 ? `${m.label.slice(0, 57)}…` : m.label, text });
  });
  return out.filter(x => x.text.trim());
}

// Text → parts of a chapter or so: short documents (a title page, an epigraph) join the next; long ones are cut at a
// paragraph near PART_AIM characters.
function partsOf(sections) {
  let text = '';
  const raw = [];
  for (const s of sections) {
    const t = String(s.text || '').trim();
    if (!t) continue;
    if (text) text += '\n\n';
    raw.push({ label: s.label || null, start: text.length, end: text.length + t.length });
    text += t;
  }
  const merged = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && last.end - last.start < PART_MIN) { last.end = r.end; last.label = last.label || r.label; }
    else merged.push({ ...r });
  }
  const parts = [];
  for (const m of merged) {
    let from = m.start, n = 0;
    while (m.end - from > PART_MAX) {
      let cut = text.lastIndexOf('\n', from + PART_AIM);
      if (cut <= from + PART_MIN) cut = from + PART_AIM;
      parts.push({ label: m.label ? `${m.label}${n ? ` (cont.)` : ''}` : null, start: from, end: cut });
      from = cut; n++;
    }
    parts.push({ label: m.label ? `${m.label}${n ? ' (cont.)' : ''}` : null, start: from, end: m.end });
  }
  // Too many parts (a book of 300 tiny chapters): neighbours join until there are few enough.
  while (parts.length > MAX_PARTS) {
    for (let i = 0; i + 1 < parts.length; i++) { parts[i].end = parts[i + 1].end; parts.splice(i + 1, 1); }
  }
  return { text, parts: parts.map((p, i) => ({ ...p, index: i })) };
}

// Where the reader is, as a place in the text: the end of the page's first words, else the fraction (less 1%).
// Matched without spaces or line breaks: a browser's page text runs paragraphs together ("again.In chapter").
function squeezed(text) {
  const f = flat(text), map = new Int32Array(f.length);
  let out = '', n = 0;
  for (let i = 0; i < f.length; i++) if (f[i] !== ' ') { out += f[i]; map[n++] = i; }
  return { out, map };
}
function cutAt(text, { pageText, fraction } = {}) {
  const page = flat(pageText).replace(/ /g, '');
  if (page.length >= 40) {
    const hay = squeezed(text);
    for (const from of [0, 60, 120, 180]) {
      const needle = page.slice(from, from + 70);
      if (needle.length < 30) continue;
      const at = hay.out.indexOf(needle);
      if (at >= 0 && hay.out.indexOf(needle, at + 1) < 0) {
        const end = Math.min(hay.out.length, at - from + page.length) - 1;
        return { at: Math.min(text.length, hay.map[Math.max(0, end)] + 1), by: 'page' };
      }
    }
  }
  const f = Number(fraction);
  if (Number.isFinite(f) && f > 0) return { at: Math.floor(text.length * Math.max(0, Math.min(1, f) - 0.01)), by: 'fraction' };
  return { at: 0, by: 'start' };
}

function createBookStory({ db, getRoot = () => '/books', ai = null, modelFor = null, aiRun = null, logger = null, readers = {} }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_story_notes (
    book_id TEXT NOT NULL, copy_key TEXT NOT NULL, part INTEGER NOT NULL, label TEXT, start INTEGER, "end" INTEGER,
    notes TEXT NOT NULL, model TEXT, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (book_id, copy_key, part))`);
  const read = {
    epub: readers.epub || epubSections,
    kindle: readers.kindle || (async file => { const buf = await fs.promises.readFile(file); const { h } = mobi.parseHeader(buf); return chaptersOf(mobi.textOf(buf, h, { maxRecords: 100000 })); }),
    pdf: readers.pdf || (async file => chaptersOf(await pdfText(file, { pages: 5000, maxChars: 20e6 }))),
  };
  const inRoot = file => { const root = path.resolve(getRoot()), f = path.resolve(file); return f === root || f.startsWith(root + path.sep); };
  // The copy to read: the format the reader has open, else EPUB first.
  function copyOf(bookId, format) {
    const all = db.prepare('SELECT id, format, path, mtime FROM book_copies WHERE book_id = ?').all(String(bookId))
      .filter(c => ORDER.includes(String(c.format).toLowerCase()));
    const want = String(format || '').toLowerCase();
    return all.find(c => String(c.format).toLowerCase() === want)
      || all.sort((a, b) => ORDER.indexOf(String(a.format).toLowerCase()) - ORDER.indexOf(String(b.format).toLowerCase()))[0] || null;
  }
  // A few books' text kept in memory (a conversation asks about the same book again and again).
  const cache = new Map();
  async function textOf(bookId, format) {
    const c = copyOf(bookId, format);
    if (!c) return { error: 'This book has no ebook file Omnibus can read.' };
    if (!inRoot(c.path)) return { error: 'This book\'s file is outside the books folder.' };
    // Kindle and PDF parts follow chapters since 2026-12-05: their notes are keyed apart from the older parts by length.
    const key = `${c.id}:${c.mtime || ''}${String(c.format).toLowerCase() === 'epub' ? '' : ':ch'}`;
    if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return hit; }
    const f = String(c.format).toLowerCase();
    let sections;
    try { sections = f === 'epub' ? await read.epub(c.path) : f === 'pdf' ? await read.pdf(c.path) : await read.kindle(c.path); }
    catch (e) { return { error: `The book's text could not be read (${e.message}).` }; }
    const { text, parts } = partsOf(sections || []);
    if (text.length < 500) return { error: 'This book has next to no text Omnibus can read (a scan, or a protected file).' };
    const out = { key, format: f, text, parts };
    cache.set(key, out);
    while (cache.size > 4) cache.delete(cache.keys().next().value);
    return out;
  }
  const where = (t, at) => { const p = t.parts.find(x => at >= x.start && at <= x.end) || t.parts[t.parts.length - 1]; return p; };
  const labelOf = (t, p) => p.label || `part ${p.index + 1} of ${t.parts.length} (from ${Math.round((p.start / t.text.length) * 100)}%)`;

  // Notes for one part, written once.
  const progress = new Map();   // userId → { done, total }
  async function notesFor(bookId, t, part, { title, userId }) {
    const have = db.prepare('SELECT notes FROM book_story_notes WHERE book_id = ? AND copy_key = ? AND part = ?').get(String(bookId), t.key, part.index);
    if (have) return have.notes;
    if (!ai?.request || !modelFor) throw new Error('No AI model is set for Book Notes.');
    const model = modelFor(NOTE_TASK);
    const body = {
      model, max_tokens: 700,
      system: [{ type: 'text', text: `You write private reading notes on one part of a book, used later to remind a reader of the story so far. Only what this part says: never what you know of the rest of the book, never guesses about what comes later.
Write 120 to 220 words of plain sentences, in the order things happen: what happens; who appears, by full name, with who they are and how they relate to others as this part reveals it; places; anything the reader is clearly meant to wonder about. For non-fiction: the argument, the people and events it covers, the key terms. No headings, no lists, no opinions, no quotations longer than a few words.
If this part is front or back matter (contents, copyright, acknowledgements, an index), answer only: (no story in this part)` }],
      messages: [{ role: 'user', content: `"${title}", ${labelOf(t, part)}:\n\n${t.text.slice(part.start, part.end)}` }],
    };
    const res = await ai.request(body, { timeout: 120000, task: NOTE_TASK, source: 'books-assistant' });
    // Counted in the month's AI budget (ai_usage, kind books-notes), never as a question (2026-12-05).
    try {
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, model_calls, kind, ok) VALUES (?,?,?,?,?,1,'books-notes',1)`)
        .run(String(userId || ''), new Date().toISOString().slice(0, 10), model, res.usage?.input_tokens || 0, res.usage?.output_tokens || 0);
    } catch { /* no usage table (tests) */ }
    const notes = String((res.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n')).trim().slice(0, 4000);
    if (!notes) throw new Error('Book Notes gave no answer.');
    db.prepare(`INSERT INTO book_story_notes (book_id, copy_key, part, label, start, "end", notes, model) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(book_id, copy_key, part) DO UPDATE SET notes = excluded.notes, model = excluded.model, created_at = datetime('now')`)
      .run(String(bookId), t.key, part.index, part.label, part.start, part.end, notes, model);
    const p = progress.get(userId); if (p) p.done++;
    return notes;
  }
  async function notesForAll(bookId, t, parts, meta) {
    const out = new Array(parts.length);
    let next = 0;
    const work = async () => { while (next < parts.length) { const i = next++; out[i] = await notesFor(bookId, t, parts[i], meta); } };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, parts.length) }, work));
    return out;
  }

  // The story so far: notes for every part before the place, the part the reader is in as text up to the place (its
  // last RECENT characters), and where that is. whole: the whole book (a book the reader has finished).
  async function storySoFar(bookId, { format, pageText, fraction, whole = false, userId = '', title = '' } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return { error: t.error };
    const cut = whole ? { at: t.text.length, by: 'whole' } : cutAt(t.text, { pageText, fraction });
    const before = t.parts.filter(p => p.end <= cut.at);
    const current = whole ? null : t.parts.find(p => p.start < cut.at && p.end > cut.at) || null;
    const missing = before.filter(p => !db.prepare('SELECT 1 FROM book_story_notes WHERE book_id = ? AND copy_key = ? AND part = ?').get(String(bookId), t.key, p.index)).length;
    progress.set(userId, { done: 0, total: missing });
    let notes;
    try { notes = await notesForAll(bookId, t, before, { title, userId }); }
    finally { progress.delete(userId); }
    const recentFrom = current ? Math.max(current.start, cut.at - RECENT) : cut.at;
    return {
      through: whole ? 'the whole book' : `${Math.round((cut.at / t.text.length) * 100)}% of the text${current?.label ? `, in ${current.label}` : ''}`,
      place_found_by: cut.by,
      parts: before.map((p, i) => ({ part: labelOf(t, p), notes: notes[i] })).filter(p => !/^\(no story in this part\)$/i.test(p.notes.trim())),
      latest_pages: current && cut.at > current.start ? t.text.slice(recentFrom, cut.at) : undefined,
      written_now: missing,
    };
  }

  // A name or a phrase in the text the reader has read: its first mentions (where it was introduced) and its latest.
  async function passages(bookId, query, { format, pageText, fraction, width = 320 } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return { error: t.error };
    const q = squash(query);
    if (q.length < 2) return { error: 'Search for a name or a few words.' };
    const cut = cutAt(t.text, { pageText, fraction });
    const hay = flat(t.text.slice(0, cut.at));
    const hits = [];
    for (let at = hay.indexOf(q); at >= 0 && hits.length < 400; at = hay.indexOf(q, at + q.length)) hits.push(at);
    const pick = hits.length <= 8 ? hits : [...hits.slice(0, 4), ...hits.slice(-4)];
    const snip = at => ({ where: labelOf(t, where(t, at)), at: `${Math.round((at / t.text.length) * 100)}%`,
      text: `${at - width > 0 ? '…' : ''}${t.text.slice(Math.max(0, at - width), Math.min(cut.at, at + q.length + width)).replace(/\s+/g, ' ').trim()}…` });
    return { query, mentions_so_far: hits.length, passages: pick.map(snip), note: hits.length > 8 ? 'The first four and the latest four mentions.' : undefined };
  }

  return { storySoFar, passages, textOf, progressOf: userId => progress.get(userId) || null, partsOf, cutAt };
}

module.exports = { createBookStory, partsOf, cutAt, chaptersOf, NOTE_TASK };
