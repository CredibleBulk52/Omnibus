'use strict';
// ─── Books: words in each book, for reading times (2026-12-04; claude/BOOKS_NEXT_UP.md, hover cards) ───
// User chose a count of the words over a guess from pages (page counts vary by edition and many books have none).
// Each book is counted once from one of its files — EPUB first, then Kindle (MOBI/AZW3, uncompressed or PalmDOC),
// then PDF (pdftotext; a scan with no text layer counts 0 and is left to its pages) — and counted again only when
// that file changes. A slow background pass works through the library a few books at a time (every 10 minutes,
// started 2 minutes after the server), so new imports get a count within minutes and the backlog never loads the
// server. Reading time: 250 words a minute (an adult's usual pace for fiction).
const fs = require('fs');
const path = require('path');
const { epubWordCount, countWords } = require('./sidecars');
const { pdfWordCount } = require('./pdf');
const mobi = require('./mobi');

const WPM = 250;
const ORDER = ['epub', 'azw3', 'mobi', 'azw', 'pdf'];
const BATCH = 8;

function ensureColumns(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(books)').all().map(c => c.name));
  if (!cols.has('word_count')) db.exec('ALTER TABLE books ADD COLUMN word_count INTEGER');
  if (!cols.has('word_count_of')) db.exec('ALTER TABLE books ADD COLUMN word_count_of TEXT');   // "<copy id>:<mtime>" counted
}

// Minutes to read `words` at WPM; null when unknown.
const minutesFor = words => (words > 0 ? Math.max(1, Math.round(words / WPM)) : null);

function createWordCounter({ db, logger = null, getRoot = () => '/books', counters = {} }) {
  ensureColumns(db);
  const count = {
    epub: counters.epub || epubWordCount,
    pdf: counters.pdf || pdfWordCount,
    kindle: counters.kindle || (async file => { const buf = await fs.promises.readFile(file); const { h } = mobi.parseHeader(buf); return countWords(mobi.textOf(buf, h, { maxRecords: 100000 })); }),
  };
  const copyOf = id => db.prepare('SELECT id, format, path, mtime FROM book_copies WHERE book_id = ?').all(id)
    .filter(c => ORDER.includes(String(c.format).toLowerCase()))
    .sort((a, b) => ORDER.indexOf(String(a.format).toLowerCase()) - ORDER.indexOf(String(b.format).toLowerCase()))[0] || null;
  const inRoot = file => { const root = path.resolve(getRoot()), f = path.resolve(file); return f === root || f.startsWith(root + path.sep); };

  // Count one book; → { words } or { skipped } (no file, outside the books folder, unreadable).
  async function countBook(id) {
    const c = copyOf(id);
    if (!c) return { skipped: 'no ebook file' };
    const key = `${c.id}:${c.mtime || ''}`;
    // Not opened, and not asked again until the file changes.
    if (!inRoot(c.path)) { db.prepare('UPDATE books SET word_count_of = ? WHERE id = ?').run(key, id); return { skipped: 'outside the books folder' }; }
    let words = null;
    try {
      const f = String(c.format).toLowerCase();
      words = f === 'epub' ? await count.epub(c.path) : f === 'pdf' ? await count.pdf(c.path) : await count.kindle(c.path);
    } catch (e) { logger?.warn?.('books-words', 'A book could not be counted', { id, error: e.message }); }
    // A failure is remembered too (as -1), so the same file is not tried again until it changes.
    db.prepare('UPDATE books SET word_count = ?, word_count_of = ? WHERE id = ?').run(Number.isFinite(words) ? words : -1, key, id);
    return { words };
  }
  // Books with no count, or whose counted file has changed.
  function due(limit = BATCH) {
    const rows = db.prepare(`SELECT b.id, b.word_count_of, c.id AS copy, c.mtime FROM books b JOIN book_copies c ON c.book_id = b.id
      WHERE lower(c.format) IN ('epub','azw3','mobi','azw','pdf')`).all();
    const best = new Map();
    for (const r of rows) if (!best.has(r.id)) best.set(r.id, r);
    const out = [];
    for (const [id, r] of best) {
      const c = copyOf(id);
      if (c && r.word_count_of !== `${c.id}:${c.mtime || ''}`) out.push(id);
      if (out.length >= limit) break;
    }
    return out;
  }
  let running = false;
  async function pass(limit = BATCH) {
    if (running) return 0;
    running = true;
    let n = 0;
    try { for (const id of due(limit)) { await countBook(id); n++; } }
    finally { running = false; }
    if (n) logger?.info?.('books-words', `Counted the words of ${n} book${n === 1 ? '' : 's'}`, {});
    return n;
  }
  function startTimer() {
    const tick = () => { pass().catch(e => logger?.warn?.('books-words', 'Word count pass failed', { error: e.message })); };
    const first = setTimeout(tick, 2 * 60 * 1000); first.unref?.();
    const t = setInterval(tick, 10 * 60 * 1000); t.unref?.();
  }
  return { countBook, due, pass, startTimer };
}

module.exports = { createWordCounter, minutesFor, ensureColumns, WPM };
