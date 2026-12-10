'use strict';
// ─── Books: the story so far, from the book's own text (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md round 2) ───
// User chose the book's own text over the model's memory: accurate for any book, and it can never spoil past the
// reader's place. A book's text (EPUB by reading order, Kindle, PDF) is cut into parts of a chapter or so; each part
// gets short notes (what happens, who appears) written once by the Book Notes model and kept for every reader. The
// bookseller's tools read the notes up to the reader's place, plus the last pages before it as they are, and search
// the read text for a name or a phrase ("who is this?"). Nothing is read past the place.
//
// The place: the reader sends the text of the page they are on; the text is cut where that page ends. When it cannot
// be found (another edition, a PDF's line breaks), the chapter they are in (the reader's chapter, or the audiobook's,
// matched to the text's chapter by its number or name) and how far into it they are; else the fraction of the book, a
// little short of it to be safe.
//
// Round 3 (2026-12-06, user: "handle it more like comic book series recaps … blocks of info with more detail at
// different parts"): the story so far comes in blocks. Far back, one short summary for every ARC_SIZE parts (written
// once from those parts' notes, kept for every reader); the last RECENT_PARTS parts before the place as their notes;
// the part the reader is in as its text. story_detail opens an earlier chapter's notes. EPUB chapters come from the
// book's table of contents (sidecars.js epubChapters).
const fs = require('fs');
const path = require('path');
const { epubChapters } = require('./sidecars');
const { pdfText, pdfOutline, pdfPages, sectionsByOutline } = require('./pdf');
const mobi = require('./mobi');
const { providerOf } = require('../ai/aiClient');

// Notes are plain writing: no thinking (2026-12-10: Haiku 5.5 thought through all 700 tokens of 4 notes in 9 and gave no
// notes, so chapter summaries failed with "Book Notes gave no answer"). Claude only; other providers get room instead.
const noThinking = model => (providerOf(model) === 'anthropic' ? { thinking: { type: 'disabled' } } : {});

const ORDER = ['epub', 'azw3', 'mobi', 'azw', 'pdf'];
const PART_MIN = 2500, PART_MAX = 24000, PART_AIM = 18000;
const MAX_PARTS = 160;
const RECENT = 9000;          // the last pages before the place, as they are
const PARALLEL = 4;
const NOTE_TASK = 'book_notes';
const ARC_SIZE = 10, RECENT_PARTS = 3, DETAIL_PARTS = 6;

// The same characters, made easy to search: lower case, straight quotes, every space and line break one space.
const flat = s => String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s/g, ' ');
const squash = s => flat(s).replace(/ {2,}/g, ' ').trim();

// Kindle and PDF text has no reading order of documents: its chapters are found by their headings, lines that are only
// "Chapter 12", "CHAPTER TWELVE: The Ford", "Part One", "Prologue" or "Epilogue" (2026-12-05). Fewer than three: one
// section (parts by length). A heading repeated on every page (a PDF's running head) makes one chapter.
const HEADING = /^[ \t]*((?:chapter|part|book)[ \t]+(?:\d{1,3}|[ivxlc]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty[\w-]*|thirty[\w-]*|forty[\w-]*|fifty[\w-]*)\b[^\n]{0,70}|prologue|epilogue|interlude|afterword)[ \t]*$/gim;
// Not headings (2026-12-10, The autumn of dictatorship): a sentence that starts with a chapter's name ("Chapter 3 deals
// with…", "Chapter 5, where…": the introduction's outline of the book), and the contents page (three or more headings
// a few lines apart).
const sentence = label => /^\s*[,;]|^\s+[a-z]/.test(String(label).replace(/^(?:chapter|part|book)\s+[^\s,;]+/i, ''));
const CONTENTS_GAP = 300;   // characters between contents lines; a real chapter is far longer
function chaptersOf(text) {
  const t = String(text || '');
  let marks = [...t.matchAll(HEADING)].map(m => ({ at: m.index, label: m[1].replace(/\s+/g, ' ').trim() }))
    .filter(m => !sentence(m.label));
  const listed = new Set();
  for (let i = 0; i < marks.length;) {
    let j = i;
    while (j + 1 < marks.length && marks[j + 1].at - marks[j].at < CONTENTS_GAP) j++;
    if (j - i >= 2) for (let k = i; k <= j; k++) listed.add(k);
    i = j + 1;
  }
  marks = marks.filter((m, i) => !listed.has(i));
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
// A label most sections share (every file headed by the book's title) names nothing: dropped.
function usefulLabels(sections) {
  const counts = new Map();
  for (const s of sections) if (s.label) counts.set(s.label, (counts.get(s.label) || 0) + 1);
  const named = sections.filter(s => s.label).length;
  return sections.map(s => (s.label && named >= 4 && counts.get(s.label) > named / 2 ? { ...s, label: null } : s));
}
function partsOf(sectionsIn) {
  const sections = usefulLabels(sectionsIn || []);
  let text = '';
  const raw = [], chapters = [];
  let key = null;
  sections.forEach((s, n) => {
    const t = String(s.text || '').trim();
    if (!t) return;
    if (text) text += '\n\n';
    raw.push({ label: s.label || null, start: text.length, end: text.length + t.length });
    // Chapters: a TOC entry's sections (chapter), else each labelled section; an unlabelled one continues the last.
    const k = s.chapter != null ? `c${s.chapter}` : s.label ? `s${n}` : key;
    if (k !== null && k === key && chapters.length) chapters[chapters.length - 1].end = text.length + t.length;
    else if (k !== null) chapters.push({ index: chapters.length, label: s.label || chapters[chapters.length - 1]?.label || null, start: text.length, end: text.length + t.length });
    key = k;
    text += t;
  });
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
  // Chapters numbered again in each part or year ("1", "2", … under "The First Year", then again): each numbered one is
  // named with the heading before it ("THE FIRST YEAR (110 B.C), Chapter 3").
  const nums = chapters.map(c => numberOf(c.label)).filter(n => n != null);
  if (new Set(nums).size < nums.length) {
    let head = null;
    for (const c of chapters) { if (numberOf(c.label) == null) head = c.label; else if (head) c.name = `${head}, Chapter ${numberOf(c.label)}`; }
  }
  // Each part: the chapters it covers (first and last), for story_detail and its label.
  const inChapter = at => { let c = null; for (const ch of chapters) { if (ch.start <= at) c = ch; else break; } return c; };
  return { text, chapters, parts: parts.map((p, i) => {
    const a = inChapter(p.start), b = inChapter(Math.max(p.start, p.end - 1));
    return { ...p, index: i, chapters: a ? [a.index, (b || a).index] : null };
  }) };
}
// "Chapter 12", "12", "12: The Ford", "Chapter Twelve", "XII" → 12; anything else → null.
const WORDS = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
function numberOf(label) {
  const raw = String(label || '').trim(), said = /^(?:chapter|ch\.?|chap\.?)\s*/i.test(raw);
  const l = raw.toLowerCase().replace(/^(?:chapter|ch\.?|chap\.?)\s*/, '').trim();
  let m = /^(\d{1,4})\b/.exec(l);
  if (m) return Number(m[1]);
  m = /^([ivxlc]{1,7})(?=$|[\s:.])/.exec(l);
  if (m && (said || m[1] === l)) {
    const v = { i: 1, v: 5, x: 10, l: 50, c: 100 }; let n = 0;
    for (let i = 0; i < m[1].length; i++) { const x = v[m[1][i]], y = v[m[1][i + 1]] || 0; n += x < y ? -x : x; }
    return n || null;
  }
  const w = WORDS.indexOf(l.split(/[\s:.-]+/)[0]);
  return w >= 0 && (said || l.split(/[\s:.-]+/).length === 1) ? w + 1 : null;
}
const labelKey = l => squash(l).replace(/^(?:chapter|ch\.?)\s+/, '').replace(/[^\p{L}\p{N} ]/gu, '').trim();
// The place in a chapter: the text's chapter with the same number (or name) as the reader's or the audiobook's; of
// several with that number (books that count again in each part), the one nearest the overall fraction. within: how
// far into the chapter (0–1), less a little to be safe.
function chapterSpot(text, chapters, ch) {
  if (!ch?.label || !chapters?.length) return null;
  const n = numberOf(ch.label), key = labelKey(ch.label);
  let cands = chapters.filter(c => c.label && (n != null ? numberOf(c.label) === n : labelKey(c.label) === key));
  if (!cands.length && n == null) return null;
  if (!cands.length) return null;
  const f = Number(ch.overall);
  if (cands.length > 1 && Number.isFinite(f)) cands = [...cands].sort((a, b) => Math.abs(a.start / text.length - f) - Math.abs(b.start / text.length - f));
  const c = cands[0];
  // How far in: the listener's place in the chapter; for the reader (no within), the fraction, kept inside the chapter.
  if (ch.within == null || ch.within === '') {
    if (!Number.isFinite(f)) return { at: c.start, by: 'chapter', chapter: c.label };
    return { at: Math.min(c.end, Math.max(c.start, Math.floor(text.length * Math.max(0, f - 0.01)))), by: 'chapter', chapter: c.label };
  }
  const w = Math.max(0, Math.min(1, Number(ch.within) || 0) - 0.03);
  return { at: Math.floor(c.start + (c.end - c.start) * w), by: 'chapter', chapter: c.label };
}

// Where the reader is, as a place in the text: the end of the page's first words, else the fraction (less 1%).
// Matched without spaces or line breaks: a browser's page text runs paragraphs together ("again.In chapter").
function squeezed(text) {
  const f = flat(text), map = new Int32Array(f.length);
  let out = '', n = 0;
  for (let i = 0; i < f.length; i++) if (f[i] !== ' ') { out += f[i]; map[n++] = i; }
  return { out, map };
}
function cutAt(text, { pageText, fraction, chapter } = {}, chapters = []) {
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
  const spot = chapterSpot(text, chapters, chapter ? { overall: fraction, ...chapter } : null);
  if (spot) return spot;
  const f = Number(fraction);
  if (Number.isFinite(f) && f > 0) return { at: Math.floor(text.length * Math.max(0, Math.min(1, f) - 0.01)), by: 'fraction' };
  return { at: 0, by: 'start' };
}

function createBookStory({ db, getRoot = () => '/books', ai = null, modelFor = null, aiRun = null, logger = null, readers = {} }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_story_notes (
    book_id TEXT NOT NULL, copy_key TEXT NOT NULL, part INTEGER NOT NULL, label TEXT, start INTEGER, "end" INTEGER,
    notes TEXT NOT NULL, model TEXT, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (book_id, copy_key, part));
    CREATE TABLE IF NOT EXISTS book_story_arcs (
    book_id TEXT NOT NULL, copy_key TEXT NOT NULL, arc INTEGER NOT NULL, label TEXT, summary TEXT NOT NULL, model TEXT,
    created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (book_id, copy_key, arc))`);
  const read = {
    epub: readers.epub || epubChapters,
    kindle: readers.kindle || (async file => { const buf = await fs.promises.readFile(file); const { h } = mobi.parseHeader(buf); return chaptersOf(mobi.textOf(buf, h, { maxRecords: 100000 })); }),
    // A PDF's chapters from its outline when it has one (2026-12-10), else from headings in its text.
    pdf: readers.pdf || (async file => {
      const outline = await pdfOutline(file).catch(() => []);
      if (outline.length >= 3) { const pages = await pdfPages(file); const s = pages && sectionsByOutline(pages, outline); if (s) return s; }
      return chaptersOf(await pdfText(file, { pages: 5000, maxChars: 20e6 }));
    }),
  };
  const keyFor = c => { const f = String(c.format).toLowerCase(); return `${c.id}:${c.mtime || ''}${f === 'epub' ? ':toc' : f === 'pdf' ? ':pdf3' : ':ch2'}`; };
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
    // EPUB parts follow the table of contents since 2026-12-06 (':toc'): their notes are keyed apart from the older ones.
    // ':ch2' (2026-12-10): Kindle headings found anew (no sentences, no contents page); ':pdf3': PDF chapters from the
    // outline when it has one. Notes are written again for the new parts.
    const key = keyFor(c);
    if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return hit; }
    const f = String(c.format).toLowerCase();
    let sections;
    try { sections = f === 'epub' ? await read.epub(c.path) : f === 'pdf' ? await read.pdf(c.path) : await read.kindle(c.path); }
    catch (e) { return { error: `The book's text could not be read (${e.message}).` }; }
    const { text, parts, chapters } = partsOf(sections || []);
    if (text.length < 500) return { error: 'This book has next to no text Omnibus can read (a scan, or a protected file).' };
    const out = { key, format: f, text, parts, chapters };
    cache.set(key, out);
    while (cache.size > 4) cache.delete(cache.keys().next().value);
    return out;
  }
  const where = (t, at) => { const p = t.parts.find(x => at >= x.start && at <= x.end) || t.parts[t.parts.length - 1]; return p; };
  // A part's name: its chapters ("Chapter 3", "Chapters 3 to 5", "Prologue"), else where it is.
  const chName = c => (c?.name || (c?.label ? (/^\d+$/.test(c.label) || /^[ivxlc]+$/i.test(c.label) ? `Chapter ${c.label}` : c.label) : null));
  const labelOf = (t, p) => {
    if (p.chapters && t.chapters?.length) {
      const a = t.chapters[p.chapters[0]], b = t.chapters[p.chapters[1]];
      const cont = a && p.start > a.start ? ' (cont.)' : '';
      if (a && b && a !== b) return `${chName(a)}${cont} to ${chName(b)}`;
      if (a?.label) return `${chName(a)}${cont}`;
    }
    return p.label || `part ${p.index + 1} of ${t.parts.length} (from ${Math.round((p.start / t.text.length) * 100)}%)`;
  };

  // Notes for one part, written once.
  const progress = new Map();   // userId → { done, total }
  async function notesFor(bookId, t, part, meta) {
    const { title, userId } = meta;
    const have = db.prepare('SELECT notes FROM book_story_notes WHERE book_id = ? AND copy_key = ? AND part = ?').get(String(bookId), t.key, part.index);
    if (have) return have.notes;
    if (!ai?.request || !modelFor) throw new Error('No AI model is set for Book Notes.');
    const model = modelFor(NOTE_TASK);
    const body = {
      model, max_tokens: 1200, ...noThinking(model),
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
    meta.onNote?.();
    return notes;
  }
  async function notesForAll(bookId, t, parts, meta) {
    const out = new Array(parts.length);
    let next = 0;
    const work = async () => { while (next < parts.length) { const i = next++; out[i] = await notesFor(bookId, t, parts[i], meta); } };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, parts.length) }, work));
    return out;
  }

  // A block of ARC_SIZE parts in a short summary, written once from their notes (counted as Book Notes).
  async function arcFor(bookId, t, k, parts, notes, { title, userId }) {
    const have = db.prepare('SELECT summary FROM book_story_arcs WHERE book_id = ? AND copy_key = ? AND arc = ?').get(String(bookId), t.key, k);
    if (have) return have.summary;
    const model = modelFor(NOTE_TASK);
    const label = `${labelOf(t, parts[0])} to ${labelOf(t, parts[parts.length - 1])}`.replace(/ \(cont\.\)/g, '');
    const body = {
      model, max_tokens: 900, ...noThinking(model),
      system: [{ type: 'text', text: `You condense private reading notes on a stretch of a book into one summary, used later to remind a reader of the story so far. Only what the notes say. 120 to 180 words of plain sentences, in order: the main events, who matters by full name and how they relate, what changed. No headings, no lists, no opinions.` }],
      messages: [{ role: 'user', content: `"${title}", ${label}:\n\n${notes.map((n, i) => `${labelOf(t, parts[i])}: ${n}`).join('\n\n')}` }],
    };
    const res = await ai.request(body, { timeout: 120000, task: NOTE_TASK, source: 'books-assistant' });
    try {
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, model_calls, kind, ok) VALUES (?,?,?,?,?,1,'books-notes',1)`)
        .run(String(userId || ''), new Date().toISOString().slice(0, 10), model, res.usage?.input_tokens || 0, res.usage?.output_tokens || 0);
    } catch { /* no usage table (tests) */ }
    const summary = String((res.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n')).trim().slice(0, 3000);
    if (!summary) throw new Error('Book Notes gave no answer.');
    db.prepare(`INSERT INTO book_story_arcs (book_id, copy_key, arc, label, summary, model) VALUES (?,?,?,?,?,?)
      ON CONFLICT(book_id, copy_key, arc) DO UPDATE SET summary = excluded.summary, label = excluded.label, model = excluded.model, created_at = datetime('now')`)
      .run(String(bookId), t.key, k, label, summary, model);
    return summary;
  }
  const storyless = n => /^\(no story in this part\)$/i.test(String(n || '').trim());

  // The story so far, in blocks: far back, a summary per ARC_SIZE parts; the last RECENT_PARTS parts before the place,
  // their notes; the part the reader is in, its text up to the place (its last RECENT characters). whole: the whole
  // book (a book the reader has finished). chapter: { label, within } (the reader's or the audiobook's chapter).
  async function storySoFar(bookId, { format, pageText, fraction, chapter, whole = false, userId = '', title = '' } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return { error: t.error };
    const cut = whole ? { at: t.text.length, by: 'whole' } : cutAt(t.text, { pageText, fraction, chapter }, t.chapters);
    const before = t.parts.filter(p => p.end <= cut.at);
    const current = whole ? null : t.parts.find(p => p.start < cut.at && p.end > cut.at) || null;
    const missing = before.filter(p => !db.prepare('SELECT 1 FROM book_story_notes WHERE book_id = ? AND copy_key = ? AND part = ?').get(String(bookId), t.key, p.index)).length;
    progress.set(userId, { done: 0, total: missing });
    let notes;
    try { notes = await notesForAll(bookId, t, before, { title, userId }); }
    finally { progress.delete(userId); }
    // Whole blocks of ARC_SIZE parts that end before the recent parts are summarised; the rest are given as notes.
    const recentFrom = Math.max(0, before.length - RECENT_PARTS);
    const arcs = Math.floor(recentFrom / ARC_SIZE);
    const earlier = [];
    for (let k = 0; k < arcs; k++) {
      const ps = before.slice(k * ARC_SIZE, (k + 1) * ARC_SIZE), ns = notes.slice(k * ARC_SIZE, (k + 1) * ARC_SIZE);
      if (ns.every(storyless)) continue;
      earlier.push({ parts: `${labelOf(t, ps[0])} to ${labelOf(t, ps[ps.length - 1])}`.replace(/ \(cont\.\)/g, ''), summary: await arcFor(bookId, t, k, ps, ns, { title, userId }) });
    }
    const detailFrom = arcs * ARC_SIZE;
    const textFrom = current ? Math.max(current.start, cut.at - RECENT) : cut.at;
    return {
      through: whole ? 'the whole book' : `${Math.round((cut.at / t.text.length) * 100)}% of the text${current ? `, in ${labelOf(t, current)}` : ''}`,
      place_found_by: cut.by,
      earlier: earlier.length ? earlier : undefined,
      parts: before.slice(detailFrom).map((p, i) => ({ part: labelOf(t, p), notes: notes[detailFrom + i] })).filter(p => !storyless(p.notes)),
      latest_pages: current && cut.at > current.start ? t.text.slice(textFrom, cut.at) : undefined,
      chapters: t.chapters.length ? `${t.chapters.length} chapters in the book's contents` : undefined,
      note: earlier.length ? 'Earlier stretches are summaries; story_detail gives a chapter\'s notes when the reader asks about it.' : undefined,
      written_now: missing,
    };
  }

  // One earlier chapter (or "12-15", a span) in detail: the notes of its parts before the place.
  async function storyDetail(bookId, query, { format, pageText, fraction, chapter, whole = false, userId = '', title = '' } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return { error: t.error };
    const cut = whole ? { at: t.text.length } : cutAt(t.text, { pageText, fraction, chapter }, t.chapters);
    const q = String(query || '').trim();
    const span = /^(\S+)\s*(?:-|–|to)\s*(\S+)$/i.exec(q);
    const hit = c => (n => (n != null ? numberOf(c.label) === n : labelKey(c.label).includes(labelKey(q))))(numberOf(q));
    let chs;
    if (span && numberOf(span[1]) != null && numberOf(span[2]) != null) chs = t.chapters.filter(c => numberOf(c.label) >= numberOf(span[1]) && numberOf(c.label) <= numberOf(span[2]));
    else chs = t.chapters.filter(c => c.label && hit(c));
    chs = chs.filter(c => c.start < cut.at);
    // A number the book uses more than once (each part counts again): the latest before the place.
    if (!span && numberOf(q) != null && chs.length > 1) chs = [chs[chs.length - 1]];
    if (!chs.length) return { note: `No chapter "${q}" before the reader's place. The contents: ${t.chapters.filter(c => c.start < cut.at).slice(0, 60).map(c => c.name || c.label).join('; ')}` };
    const ids = new Set(chs.map(c => c.index));
    const parts = t.parts.filter(p => p.end <= cut.at && p.chapters && ids.has(p.chapters[0]) || p.end <= cut.at && p.chapters && ids.has(p.chapters[1])).slice(0, DETAIL_PARTS);
    if (!parts.length) return { note: 'That chapter is the one the reader is in: story_so_far gives its text.' };
    const notes = await notesForAll(bookId, t, parts, { title, userId });
    return { chapters: chs.map(c => c.name || c.label).join('; '), parts: parts.map((p, i) => ({ part: labelOf(t, p), notes: notes[i] })).filter(p => !storyless(p.notes)) };
  }

  // Every part's notes, the whole book (chapter summaries, 2026-12-09; chapterSummaries.js): with each part's chapter
  // name (without "(cont.)"), whether it carries on the chapter before it, and its first chapter in the contents.
  // onTotal(n) says how many notes are still to write; onNote() follows each one written.
  async function chapterNotes(bookId, { format, userId = '', title = '', onTotal = null, onNote = null } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return { error: t.error };
    const missing = t.parts.filter(p => !db.prepare('SELECT 1 FROM book_story_notes WHERE book_id = ? AND copy_key = ? AND part = ?').get(String(bookId), t.key, p.index)).length;
    onTotal?.(missing);
    const notes = await notesForAll(bookId, t, t.parts, { title, userId, onNote });
    return {
      key: t.key, format: t.format, words: Math.round(t.text.length / 6),
      parts: t.parts.map((p, i) => {
        const a = p.chapters && t.chapters?.length ? t.chapters[p.chapters[0]] : null;
        const label = labelOf(t, p);
        return { label: label.replace(/ \(cont\.\)/g, ''), cont: / \(cont\.\)/.test(label), first: p.chapters ? p.chapters[0] : null,
          chapter: a ? true : false, notes: notes[i], storyless: storyless(notes[i]) };
      }),
    };
  }
  // The copy a book's text would be read from, as its notes are keyed (no reading).
  function keyOf(bookId, format) {
    const c = copyOf(bookId, format);
    return c ? keyFor(c) : null;
  }

  // Where a reader is, as a part of the text (the recap cache's key).
  async function placeOf(bookId, { format, pageText, fraction, chapter } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return null;
    const cut = cutAt(t.text, { pageText, fraction, chapter }, t.chapters);
    const p = t.parts.find(x => x.start < cut.at && x.end >= cut.at) || t.parts[t.parts.length - 1];
    return { key: t.key, part: p.index };
  }

  // A name or a phrase in the text the reader has read: its first mentions (where it was introduced) and its latest.
  async function passages(bookId, query, { format, pageText, fraction, chapter, width = 320 } = {}) {
    const t = await textOf(bookId, format);
    if (t.error) return { error: t.error };
    const q = squash(query);
    if (q.length < 2) return { error: 'Search for a name or a few words.' };
    const cut = cutAt(t.text, { pageText, fraction, chapter }, t.chapters);
    const hay = flat(t.text.slice(0, cut.at));
    const hits = [];
    for (let at = hay.indexOf(q); at >= 0 && hits.length < 400; at = hay.indexOf(q, at + q.length)) hits.push(at);
    const pick = hits.length <= 8 ? hits : [...hits.slice(0, 4), ...hits.slice(-4)];
    const snip = at => ({ where: labelOf(t, where(t, at)), at: `${Math.round((at / t.text.length) * 100)}%`,
      text: `${at - width > 0 ? '…' : ''}${t.text.slice(Math.max(0, at - width), Math.min(cut.at, at + q.length + width)).replace(/\s+/g, ' ').trim()}…` });
    return { query, mentions_so_far: hits.length, passages: pick.map(snip), note: hits.length > 8 ? 'The first four and the latest four mentions.' : undefined };
  }

  return { storySoFar, storyDetail, passages, placeOf, textOf, chapterNotes, keyOf, progressOf: userId => progress.get(userId) || null, partsOf, cutAt };
}

module.exports = { createBookStory, partsOf, cutAt, chaptersOf, numberOf, chapterSpot, NOTE_TASK, ARC_SIZE, RECENT_PARTS };
