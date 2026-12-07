'use strict';
// ─── Books: additional tags (2026-12-07; claude/BOOKS_TAGGING_V2.md) ───
// A book's descriptive terms, apart from the scheme: never used to shelve; for "More like this", search, filters and
// Discover. Step 1 carries over what the scheme held that is not a shelf: a non-fiction book's topics (Cold War,
// Human Rights …) and fiction's any-genre tags (Adventure, War, Coming of Age …; Science Fantasy stays in the scheme),
// from the classifier's rows, as source 'scheme'. The classifier writes its own from step 3.
// Terms are kept as written and matched without case; an alias names the term another spelling stands for.
const S = require('./scheme');

const KEEP_IN_SCHEME = new Set(['Science Fantasy']);
const parse = (v, d) => { try { const x = v ? JSON.parse(v) : d; return x ?? d; } catch { return d; } };

// → true when the tables were made now (an existing library is then carried over once).
function ensure(db) {
  const had = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'book_extra_tags'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS book_extra_tags (
      book_id TEXT NOT NULL, term TEXT NOT NULL COLLATE NOCASE, weight INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL,                     -- scheme (carried over) | classifier | edit
      PRIMARY KEY (book_id, term));
    CREATE INDEX IF NOT EXISTS book_extra_tags_term ON book_extra_tags (term);
    CREATE TABLE IF NOT EXISTS book_extra_tag_aliases (alias TEXT PRIMARY KEY COLLATE NOCASE, term TEXT NOT NULL);`);
  return !had;
}

// The terms a classifier row held that become additional tags.
function carriedFrom(row) {
  if (!row) return [];
  const tags = parse(row.tags, []).filter(t => typeof t === 'string' && t.trim());
  if (row.kind === 'nonfiction') return tags;   // non-fiction: the row's tags are its topics
  const any = new Set(S.FICTION_ANY.filter(t => !KEEP_IN_SCHEME.has(t)).map(t => t.toLowerCase()));
  return tags.filter(t => any.has(t.toLowerCase()));
}

// The carried-over terms follow the book's row (written again, or gone); terms from other sources are left alone.
function carryOver(db, bookId, row) {
  db.prepare("DELETE FROM book_extra_tags WHERE book_id = ? AND source = 'scheme'").run(bookId);
  const add = db.prepare("INSERT OR IGNORE INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, 2, 'scheme')");
  for (const t of carriedFrom(row)) add.run(bookId, t);
}

// A book's terms, strongest first.
function termsOf(db, bookId) {
  return db.prepare('SELECT term, weight, source FROM book_extra_tags WHERE book_id = ? ORDER BY weight DESC, term').all(bookId);
}

module.exports = { ensure, carriedFrom, carryOver, termsOf };
