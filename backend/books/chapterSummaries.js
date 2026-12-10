'use strict';
// ─── Books: chapter summaries, as a PDF (2026-12-09; claude/BOOKS_CHAPTER_SUMMARIES.md) ───
// A reader asked for downloadable summaries of non-fiction books by chapter; the user chose short ones (a paragraph a
// chapter), for fiction too, written on a click by anyone allowed to download, from the book's page or by asking
// Mortimer. Built on the recap notes (bookStory.js): each part of the book gets its notes once (kept for every
// reader); the summaries are written from those notes in batches, plus a paragraph on the whole book, and kept per
// book file. The PDF is drawn on request from what is kept.
//
// Copyright: summaries in the model's own words, no quotation beyond a few words; for the household's own books.
const fs = require('fs');
const path = require('path');
const { NOTE_TASK } = require('./bookStory');
const { providerOf } = require('../ai/aiClient');

// One chapter per call (2026-12-11, Between Muslims): with every chapter's notes in one call, Haiku lost count, gave
// chapter 2's second half as chapter 3's summary and skipped the real chapter 3. Four calls at a time.
const AT_ONCE = 4;
// Kept with each set: sets written before this version show Write again.
const SUMMARIES_V = 2;
const clean = (v, n = 4000) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Parts in chapters: a part that carries on its chapter joins it; front and back matter (no story) is left out.
// Parts without a chapter name (2026-12-10): before the first chapter, one "Opening pages"; in a book with no chapters
// found, "Section 1", "Section 2"…
const UNNAMED = /^part \d+ of \d+ \(from \d+%\)$/i;
// Front and back matter, found here rather than by the model (2026-12-10: asked to leave such chapters empty, Haiku
// left every chapter of The autumn of dictatorship empty): a part named so, or short notes that say so.
const MATTER_LABEL = /^(?:contents|table of contents|copyright|title page|dedication|acknowledg(?:e)?ments?|index|bibliography|references|notes|endnotes|about the authors?|also by|list of (?:tables|figures|illustrations|abbreviations))\b/i;
const MATTER_NOTES = /\b(?:title page|copyright|table of contents|contents page|dedication|acknowledg(?:e)?ments|an? index|bibliograph|endnotes|front matter|back matter|no (?:narrative|story|substantive|argument)\b)/i;
// An index's letters as chapter names ("A", "G to K"): back matter too (2026-12-11, Between Muslims).
const INDEX_LETTERS = /^[A-Z](?:\s*(?:to|[–—-])\s*[A-Z])?(?: \(cont\.\))?$/;
const isMatter = p => INDEX_LETTERS.test(String(p.label || '').trim()) || MATTER_LABEL.test(String(p.label || '').trim()) || (clean(p.notes).length < 700 && MATTER_NOTES.test(String(p.notes || '')));
function chaptersFrom(parts) {
  const out = [];
  const isUnnamed = p => UNNAMED.test(String(p.label || '')) || !p.label;
  const anyNamed = (parts || []).some(p => !p.storyless && !isUnnamed(p));
  for (const p of parts || []) {
    if (p.storyless || !clean(p.notes) || isMatter(p)) continue;
    const last = out[out.length - 1];
    const unnamed = isUnnamed(p);
    if (p.cont && last && last.first != null && last.first === p.first) { last.notes.push(p.notes); continue; }
    if (unnamed && anyNamed && last?.unnamed && !out.some(c => !c.unnamed)) { last.notes.push(p.notes); continue; }   // the opening pages, together
    out.push({ label: clean(p.label, 160), first: p.first, notes: [p.notes], unnamed });
  }
  return out;
}
function nameUnnamed(chapters) {
  const anyNamed = chapters.some(c => !c.unnamed);
  let n = 0;
  for (const c of chapters) if (c.unnamed) c.label = anyNamed ? 'Opening pages' : `Section ${++n}`;
  return chapters;
}

// The model's answer: a JSON array of strings (or { summaries: [...] }), else numbered lines.
function parseList(text, n) {
  const t = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const j = JSON.parse(t.slice(t.indexOf(t.trim().startsWith('{') ? '{' : '['), Math.max(t.lastIndexOf(']'), t.lastIndexOf('}')) + 1));
    const arr = Array.isArray(j) ? j : Array.isArray(j?.summaries) ? j.summaries : null;
    if (arr) return arr.map(x => clean(typeof x === 'string' ? x : x?.summary, 1500));
  } catch { /* numbered lines */ }
  const lines = t.split(/\n(?=\s*\d+[.)]\s)/).map(l => clean(l.replace(/^\s*\d+[.)]\s*/, ''), 1500)).filter(Boolean);
  return lines.length === n ? lines : null;
}

// The summaries as a tool's input, each with its chapter's number (2026-12-10: a JSON array in the text came back twice
// in a shape that could not be read for The autumn of dictatorship). A text answer is still read as before.
const SUMMARIES_TOOL = {
  name: 'summaries',
  description: 'The chapter summaries: one entry per chapter, with its number as given.',
  input_schema: { type: 'object', additionalProperties: false, required: ['summaries'], properties: {
    summaries: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'summary'], properties: {
      n: { type: 'integer', description: 'The chapter\'s number as given.' }, summary: { type: 'string' } } } } } },
};
// An answer → Map(n → summary): the tool's entries, else a JSON array (strings in order, or { n, summary }), else
// numbered lines.
function summariesOf(r) {
  const out = new Map();
  const put = (n, v) => { const t = clean(v, 1500); if (Number.isFinite(n) && n > 0 && t) out.set(n, t); };
  const list = r.tool?.summaries;
  if (Array.isArray(list)) { list.forEach((x, i) => put(Number(x?.n ?? i + 1), x?.summary)); if (out.size) return out; }
  const t = String(r.text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const a = t.indexOf('['), b = t.lastIndexOf(']');
    const j = JSON.parse(a >= 0 && b > a ? t.slice(a, b + 1) : t);
    const arr = Array.isArray(j) ? j : Array.isArray(j?.summaries) ? j.summaries : [];
    arr.forEach((x, i) => put(Number(typeof x === 'object' && x ? x.n ?? i + 1 : i + 1), typeof x === 'string' ? x : x?.summary));
    if (out.size) return out;
  } catch { /* numbered lines */ }
  for (const m of t.matchAll(/(?:^|\n)\s*(\d{1,3})[.)]\s+([\s\S]*?)(?=\n\s*\d{1,3}[.)]\s|$)/g)) put(Number(m[1]), m[2]);
  return out;
}

// Say what the chapter says, not what it is about (2026-12-11, user: the Between Muslims summaries "discuss the
// structure of the chapter but don't really summarize contents").
const SUMMARY_RULES = `The summary: 2 to 4 plain sentences, 50 to 90 words, covering the whole chapter, not only its opening.
For non-fiction: what the chapter argues or finds, and the main evidence or examples behind it, stated as claims ("Bush argues that…", "Nineteenth-century poets used…"). Never only name topics: no "it discusses…", "it examines…", "it covers…", "it explores…", "it also looks at…"; when the notes give a point, say what the point is.
For fiction: what happens, to whom, and what changes.
Your own words: never copy sentences from the notes or the book, and quote nothing longer than a few words. Only what the notes say; nothing from outside the book. No headings, no lists, no opinions; do not start with "This chapter".
Never leave the summary empty.`;

function createChapterSummaries({ db, story, ai, modelFor, logger = null, coverDir = null, fontDir = null, today = () => new Date().toISOString().slice(0, 10) }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_chapter_summaries (
    book_id TEXT NOT NULL, copy_key TEXT NOT NULL, data TEXT NOT NULL, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
    created_by TEXT, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (book_id, copy_key))`);
  const jobs = new Map();            // bookId → { stage, done, total, error, startedBy }

  function bookOf(id) {
    const b = db.prepare('SELECT id, title, subtitle, kind, first_published, year FROM books WHERE id = ?').get(String(id));
    if (!b) return null;
    let authors = [];
    try { authors = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`).all(b.id).map(r => r.name); } catch { /* no credits table (tests) */ }
    return { ...b, authors };
  }
  function kept(bookId) {
    const r = db.prepare('SELECT copy_key, data, created_at FROM book_chapter_summaries WHERE book_id = ? ORDER BY created_at DESC LIMIT 1').get(String(bookId));
    if (!r) return null;
    try { return { key: r.copy_key, at: r.created_at, ...JSON.parse(r.data) }; } catch { return null; }
  }
  function status(bookId) {
    const k = kept(bookId), job = jobs.get(String(bookId)) || null;
    const key = story?.keyOf ? story.keyOf(bookId) : null;
    return {
      ready: !!k, writtenAt: k?.at || null, chapters: k?.chapters?.length || 0, overview: k?.overview || null,
      list: k ? k.chapters.map(c => ({ label: c.label, summary: c.summary })) : [],
      older: !!(k && key && k.key !== key),          // the book's file changed since
      outdated: !!(k && (k.v || 1) < SUMMARIES_V),    // written by an earlier version of this
      readable: !!key,                                // an ebook to read
      running: job && !job.error ? { stage: job.stage, done: job.done, total: job.total } : null,
      error: job?.error || null,
    };
  }

  async function call(system, content, maxTokens, userId, usage, extra = {}) {
    const model = modelFor(NOTE_TASK);
    const res = await ai.request({ model, max_tokens: maxTokens, ...(providerOf(model) === 'anthropic' ? { thinking: { type: 'disabled' } } : {}),
      system: [{ type: 'text', text: system }], messages: [{ role: 'user', content }], ...extra },
      { timeout: 180000, task: NOTE_TASK, source: 'books-summaries' });
    try {
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, model_calls, kind, ok) VALUES (?,?,?,?,?,1,'books-summaries',1)`)
        .run(String(userId || ''), today(), model, res.usage?.input_tokens || 0, res.usage?.output_tokens || 0);
    } catch { /* no usage table (tests) */ }
    usage.input_tokens += res.usage?.input_tokens || 0; usage.output_tokens += res.usage?.output_tokens || 0;
    const tool = (res.content || []).find(x => x.type === 'tool_use' && x.name === SUMMARIES_TOOL.name)?.input || null;
    return { model, tool, stop: res.stop_reason || null, text: (res.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n') };
  }

  async function write(bookId, userId) {
    const id = String(bookId), job = jobs.get(id), usage = { input_tokens: 0, output_tokens: 0 };
    const b = bookOf(id);
    if (!b) throw Object.assign(new Error('Book not found'), { status: 404 });
    const fiction = b.kind === 'fiction' ? 'a novel (fiction)' : b.kind === 'nonfiction' ? 'non-fiction' : 'a book';
    const head = `"${b.title}"${b.authors.length ? ` by ${b.authors.join(', ')}` : ''}, ${fiction}`;
    job.stage = 'notes';
    const n = await story.chapterNotes(id, { userId, title: b.title, onTotal: t => { job.total = t; job.done = 0; }, onNote: () => { job.done++; } });
    if (n.error) throw Object.assign(new Error(n.error), { status: 422 });
    let chapters = chaptersFrom(n.parts);
    if (!chapters.length) throw Object.assign(new Error('No chapters with text were found in this book.'), { status: 422 });
    job.stage = 'summaries'; job.total = chapters.length; job.done = 0;
    let model = null;
    const system = `You write a short summary of one chapter of ${head}, for its readers, from private reading notes on that chapter.
${SUMMARY_RULES}
Give it with the summaries tool, as entry 1.`;
    // Each chapter in its own call, asked again once if the answer is empty.
    const one = async c => {
      for (let attempt = 0; attempt < 2 && !c.summary; attempt++) {
        const r = await call(system, `1. ${c.label}:\n${c.notes.join('\n')}`, 1500, userId, usage, { tools: [SUMMARIES_TOOL], tool_choice: { type: 'tool', name: SUMMARIES_TOOL.name } });
        model = r.model;
        const got = summariesOf(r);
        c.summary = got.get(1) || (got.size === 1 ? [...got.values()][0] : '') || '';
        if (!c.summary) logger?.warn?.('books-summaries', 'A chapter summary came back empty', { book: id, chapter: c.label, stop: r.stop, tool: !!r.tool, start: String(r.text || JSON.stringify(r.tool || '')).slice(0, 300) });
      }
      job.done++;
    };
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, chapters.length) }, async () => { while (next < chapters.length) await one(chapters[next++]); }));
    chapters = nameUnnamed(chapters.filter(c => c.summary));
    if (!chapters.length) throw Object.assign(new Error('The summaries came back empty. Try again.'), { status: 502 });
    job.stage = 'overview';
    const r = await call(`You write the opening paragraph of a set of chapter summaries of ${head}: what the whole book is about, in 80 to 120 words of plain sentences, from the chapter summaries given. For non-fiction: its subject, its argument and how it is built. For fiction: the premise, the main characters and where the story goes, ending included. Your own words; no quotations, no opinions, no heading.`,
      chapters.map(c => `${c.label}: ${c.summary}`).join('\n'), 1000, userId, usage);
    const overview = clean(r.text, 2000);
    const data = { title: b.title, subtitle: b.subtitle || null, authors: b.authors, kind: b.kind || null, year: String(b.first_published || b.year || '').slice(0, 4) || null,
      v: SUMMARIES_V, format: n.format, words: n.words, overview, chapters: chapters.map(c => ({ label: c.label, summary: c.summary })) };
    db.prepare(`INSERT INTO book_chapter_summaries (book_id, copy_key, data, model, input_tokens, output_tokens, created_by) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(book_id, copy_key) DO UPDATE SET data = excluded.data, model = excluded.model, input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens, created_by = excluded.created_by, created_at = datetime('now')`)
      .run(id, n.key, JSON.stringify(data), model, usage.input_tokens, usage.output_tokens, String(userId || ''));
    logger?.info?.('books-summaries', 'Chapter summaries written', { book: id, chapters: chapters.length });
    return data;
  }

  // Starts writing (once per book at a time); the page asks for the status until it is done.
  function start(bookId, userId) {
    if (!ai?.request || !modelFor || !story) throw Object.assign(new Error('No AI model is set for Book Notes.'), { status: 503 });
    const id = String(bookId);
    if (!bookOf(id)) throw Object.assign(new Error('Book not found'), { status: 404 });
    const job = jobs.get(id);
    if (job && !job.error) return status(id);
    jobs.set(id, { stage: 'notes', done: 0, total: 0, error: null, startedBy: String(userId || '') });
    // One run for the whole job (2026-12-10, user: one entry in the AI menu for the notes, the summaries and the book in
    // brief, with their total cost), of its own even when Mortimer starts it during a question.
    const title = bookOf(id)?.title || id;
    const work = () => write(id, userId);
    (ai.run ? ai.run({ label: `Chapter summaries: ${title}`, userId: userId || null, fresh: true }, work) : work()).then(() => jobs.delete(id), e => {
      logger?.warn?.('books-summaries', 'Chapter summaries failed', { book: id, error: e.message });
      const j = jobs.get(id); if (j) j.error = e.message;
      setTimeout(() => { if (jobs.get(id)?.error) jobs.delete(id); }, 10 * 60 * 1000).unref?.();
    });
    return status(id);
  }
  // Waits for a write in progress (Mortimer's tool), up to `ms`.
  async function wait(bookId, ms = 170000) {
    const id = String(bookId), until = Date.now() + ms;
    while (jobs.get(id) && !jobs.get(id).error && Date.now() < until) await new Promise(r => setTimeout(r, 1500));
    return status(id);
  }

  // ── The PDF ──
  function fonts() {
    const dir = fontDir || path.join(__dirname, '../../frontend/build/foliate/vendor/pdfjs/standard_fonts');
    const f = name => path.join(dir, name);
    const have = ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf', 'LiberationSans-Italic.ttf'].every(n => fs.existsSync(f(n)));
    return have ? { regular: f('LiberationSans-Regular.ttf'), bold: f('LiberationSans-Bold.ttf'), italic: f('LiberationSans-Italic.ttf'), unicode: true }
      : { regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique', unicode: false };
  }
  // The standard PDF fonts know only Western European letters: other characters become their plain form, or go.
  const latin = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e -ÿ–—‘’“”…\n]/g, '');
  function coverOf(bookId) {
    if (!coverDir) return null;
    try {
      const pre = `${String(bookId).replace(/[^\w-]/g, '')}-`;
      const files = fs.readdirSync(coverDir).filter(f => f.startsWith(pre) && f.endsWith('.jpg'))
        .map(f => ({ f: path.join(coverDir, f), t: fs.statSync(path.join(coverDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      return files[0]?.f || null;
    } catch { return null; }
  }
  function pdf(bookId) {
    const k = kept(bookId);
    if (!k) return Promise.resolve(null);
    const PDFDocument = require('pdfkit');
    const F = fonts(), T = F.unicode ? s => String(s || '') : latin;
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 72, bottom: 72, left: 72, right: 72 }, bufferPages: true,
      info: { Title: `${k.title}: chapter summaries`, Author: (k.authors || []).join(', '), Creator: 'Omnibus' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
    const W = doc.page.width - 144;
    const ink = '#1d1b18', soft = '#6b6458', accent = '#8a5a14';
    // Title page.
    const cover = coverOf(bookId);
    if (cover) { try { doc.image(cover, 72 + (W - 160) / 2, 96, { fit: [160, 240], align: 'center' }); doc.y = 96 + 250; } catch { doc.y = 140; } }
    else doc.y = 180;
    doc.font(F.bold).fontSize(26).fillColor(ink).text(T(k.title), 72, doc.y, { width: W, align: 'center' });
    if (k.subtitle) doc.moveDown(0.3).font(F.italic).fontSize(14).fillColor(soft).text(T(k.subtitle), { width: W, align: 'center' });
    if (k.authors?.length) doc.moveDown(0.6).font(F.regular).fontSize(14).fillColor(ink).text(T(k.authors.join(', ')), { width: W, align: 'center' });
    doc.moveDown(1.2).font(F.bold).fontSize(12).fillColor(accent).text('CHAPTER SUMMARIES', { width: W, align: 'center', characterSpacing: 2 });
    doc.moveDown(0.4).font(F.regular).fontSize(10).fillColor(soft)
      .text(`${k.chapters.length} chapter${k.chapters.length === 1 ? '' : 's'}${k.year ? ` · first published ${k.year}` : ''}`, { width: W, align: 'center' });
    doc.font(F.italic).fontSize(9).fillColor(soft).text(T(`Written by AI from the book's own text for readers of this library, in its own words. The summaries cover the whole book, ${k.kind === 'fiction' ? 'the ending included' : 'to the last chapter'}. Made with Omnibus on ${String(k.at || '').slice(0, 10)}.`),
      72, doc.page.height - 72 - 40, { width: W, align: 'center' });
    // The book in brief, then each chapter.
    doc.addPage();
    if (k.overview) {
      doc.font(F.bold).fontSize(16).fillColor(ink).text('The book in brief', { width: W });
      doc.moveDown(0.4).font(F.regular).fontSize(11).fillColor(ink).text(T(k.overview), { width: W, lineGap: 3 });
      doc.moveDown(1.2);
    }
    for (const c of k.chapters) {
      if (doc.y > doc.page.height - 72 - 90) doc.addPage();
      doc.font(F.bold).fontSize(12).fillColor(accent).text(T(c.label), { width: W });
      doc.moveDown(0.25).font(F.regular).fontSize(10.5).fillColor(ink).text(T(c.summary), { width: W, lineGap: 2.5 });
      doc.moveDown(0.9);
    }
    // Page numbers and the running title (not on the title page).
    const range = doc.bufferedPageRange();
    for (let i = 1; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const y = doc.page.height - 48, bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;   // below the margin, without starting a new page
      doc.font(F.regular).fontSize(8.5).fillColor(soft)
        .text(T(`${k.title} · chapter summaries`), 72, y, { width: W / 2, lineBreak: false })
        .text(String(i + 1), 72 + W / 2, y, { width: W / 2, align: 'right', lineBreak: false });
      doc.page.margins.bottom = bottom;
    }
    doc.end();
    return done;
  }
  const fileName = bookId => {
    const k = kept(bookId);
    const base = String(k?.title || 'Book').replace(/[^\p{L}\p{N} _.-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Book';
    return `${base} - chapter summaries.pdf`;
  };

  // ── The book's contents (2026-12-10, user: "a tab … to view books table of contents"): the chapters as the reader
  // and the summaries find them (an EPUB's table of contents, a PDF's outline, else headings in the text), each with
  // how far into the text it starts, for opening the reader there. No AI. Kept per book file. ──
  const contentsCache = new Map();
  async function contents(bookId) {
    const key = story?.keyOf ? story.keyOf(bookId) : null;
    if (!key) return { readable: false, entries: [] };
    if (contentsCache.has(key)) return contentsCache.get(key);
    const t = await story.textOf(bookId);
    if (t.error) return { readable: true, entries: [], error: t.error };
    const len = t.text.length || 1, entries = [];
    const chs = t.chapters || [];
    // An index's letter dividers ("A", "D", "G" … or "A–C"), listed in some books' contents (2026-12-11, Between
    // Muslims): a run of three or more in order becomes one "Index" entry at the first letter.
    const letter = c => { const m = /^([A-Z])(?:\s*[–—-]\s*([A-Z]))?$/.exec(clean(c.label, 10)); return m ? m[1] : null; };
    const indexRun = i => {
      let j = i;
      while (j < chs.length && letter(chs[j]) && (j === i || letter(chs[j]) > letter(chs[j - 1]))) j++;
      const run = chs.slice(i, j).map(letter);
      return j - i >= 3 && run.some(x => !/^[IVXLC]$/.test(x)) ? j : i;
    };
    for (let i = 0; i < chs.length; i++) {
      const c = chs[i], end = c.name ? i : indexRun(i);
      let label;
      if (end > i) { label = 'Index'; i = end - 1; }
      else {
        // Named as the summaries name it (bookStory's labelOf): a bare number is "Chapter 3".
        const raw = clean(c.label, 200);
        label = clean(c.name, 200) || (/^\d+$/.test(raw) || /^[ivxlc]+$/i.test(raw) ? `Chapter ${raw}` : raw);
      }
      // The cover, title page and the contents page itself add nothing to a contents list.
      if (!label || /^(?:(?:front )?cover(?: page)?|title page|half title|(?:table of )?contents)$/i.test(label)) continue;
      if (entries[entries.length - 1]?.label === label) continue;
      entries.push({ label, at: Math.round((c.start / len) * 1000) / 1000 });
    }
    const out = { readable: true, format: t.format, entries };
    contentsCache.set(key, out);
    while (contentsCache.size > 50) contentsCache.delete(contentsCache.keys().next().value);
    return out;
  }

  return { status, start, wait, pdf, fileName, kept, chaptersFrom, contents };
}

// Routes: the status and the PDF for any signed-in reader; writing for those allowed to download (the user's choice).
function registerChapterSummaryRoutes({ app, requireAuth, canDownload, summaries }) {
  app.get('/api/bookshelf/books/:id/contents', requireAuth, async (req, res) => {
    try { res.json(await summaries.contents(req.params.id)); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/bookshelf/books/:id/summaries', requireAuth, (req, res) => {
    res.json({ ...summaries.status(req.params.id), canWrite: !!canDownload(req) });
  });
  app.post('/api/bookshelf/books/:id/summaries', requireAuth, (req, res) => {
    if (!canDownload(req)) return res.status(403).json({ error: 'Only readers who may download can have summaries written.' });
    try { res.json({ ...summaries.start(req.params.id, req.user?.sub || req.user?.id), canWrite: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.get('/api/bookshelf/books/:id/summaries.pdf', requireAuth, async (req, res) => {
    try {
      const buf = await summaries.pdf(req.params.id);
      if (!buf) return res.status(404).json({ error: 'No summaries yet.' });
      const name = summaries.fileName(req.params.id);
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.set('Cache-Control', 'private, no-cache');
      res.send(buf);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { createChapterSummaries, registerChapterSummaryRoutes, chaptersFrom, nameUnnamed, parseList, summariesOf };
