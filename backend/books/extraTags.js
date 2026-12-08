'use strict';
// ─── Books: additional tags (2026-12-07; claude/BOOKS_TAGGING_V2.md) ───
// A book's descriptive terms, apart from the scheme: never used to shelve; for "More like this", search, filters and
// Discover. Step 1 carries over what the scheme held that is not a shelf: a non-fiction book's topics (Cold War,
// Human Rights …) and fiction's any-genre tags (Adventure, War, Coming of Age …; Science Fantasy stays in the scheme),
// from the classifier's rows, as source 'scheme'. The classifier gives its own from version 7 (step 3, source
// 'classifier').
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
    CREATE TABLE IF NOT EXISTS book_extra_tag_aliases (alias TEXT PRIMARY KEY COLLATE NOCASE, term TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS book_extra_tag_parents (term TEXT PRIMARY KEY COLLATE NOCASE, parent TEXT NOT NULL);`);
  return !had;
}

// ── Broader tags (2026-12-08, user: "Broader tag"): a tag grouped under a broader one (Imperial Rome, Roman Republic,
// Roman Army under Ancient Rome). Each keeps its own books; a book with any of them also counts under the broader tag in
// search, the Tag filter, the tag's page and the book page. One level: a broader tag is not grouped itself. ──
function parentsMap(db) {
  try { return new Map(db.prepare('SELECT term, parent FROM book_extra_tag_parents').all().map(r => [r.term.toLowerCase(), r.parent])); }
  catch { return new Map(); }
}
const childrenOf = (db, parent) => { try { return db.prepare('SELECT term FROM book_extra_tag_parents WHERE parent = ? COLLATE NOCASE ORDER BY term').all(String(parent)).map(r => r.term); } catch { return []; } };
function group(db, term, parent) {
  const t = String(term || '').trim(), p = String(parent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const fail = m => Object.assign(new Error(m), { status: 400 });
  if (!t || !p) throw fail('Which tag, and under which broader tag?');
  if (t.toLowerCase() === p.toLowerCase()) throw fail('A tag cannot be grouped under itself');
  const pm = parentsMap(db);
  if (pm.has(p.toLowerCase())) throw fail(`"${p}" is itself grouped under "${pm.get(p.toLowerCase())}": choose that one`);
  if (childrenOf(db, t).length) throw fail(`"${t}" already groups other tags`);
  const same = db.prepare('SELECT parent FROM book_extra_tag_parents WHERE parent = ? COLLATE NOCASE LIMIT 1').get(p)?.parent;   // keep one spelling
  db.prepare('INSERT OR REPLACE INTO book_extra_tag_parents (term, parent) VALUES (?, ?)').run(t, same || p);
  return { term: t, parent: same || p };
}
const ungroup = (db, term) => ({ removed: db.prepare('DELETE FROM book_extra_tag_parents WHERE term = ?').run(String(term || '').trim()).changes });
// The broader tags: each with the tags under it and how many books any of them is on.
function broaderList(db) {
  let rows = [];
  try { rows = db.prepare('SELECT term, parent FROM book_extra_tag_parents ORDER BY parent, term').all(); } catch { return []; }
  const by = new Map();
  for (const r of rows) (by.get(r.parent.toLowerCase()) || by.set(r.parent.toLowerCase(), { parent: r.parent, terms: [] }).get(r.parent.toLowerCase())).terms.push(r.term);
  const count = db.prepare('SELECT COUNT(DISTINCT book_id) AS n FROM book_extra_tags WHERE term IN (SELECT value FROM json_each(?))');
  const one = db.prepare('SELECT COUNT(*) AS n FROM book_extra_tags WHERE term = ?');
  return [...by.values()].map(g => ({ parent: g.parent, books: count.get(JSON.stringify([g.parent, ...g.terms])).n,
    terms: g.terms.map(term => ({ term, books: one.get(term).n })) }));
}
// A list of a book's terms with the broader tags they fall under added (once, after its own).
function withBroader(terms, pm) {
  const seen = new Set(terms.map(t => String(t).toLowerCase())), out = [...terms];
  for (const t of terms) { const p = pm.get(String(t).toLowerCase()); if (p && !seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); out.push(p); } }
  return out;
}
// The terms a broader tag stands for (itself and those under it); a plain tag stands for itself.
const termsFor = (db, name) => [String(name), ...childrenOf(db, name)];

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
  if (editedByHand(db, bookId)) return;
  db.prepare("DELETE FROM book_extra_tags WHERE book_id = ? AND source = 'scheme'").run(bookId);
  const add = db.prepare("INSERT OR IGNORE INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, 2, 'scheme')");
  for (const t of carriedFrom(row)) add.run(bookId, t);
}

// Every name of the scheme a book's labels carry (genres, sub-genres, subjects, shelves, periods, places, forms): none
// is an additional tag (a tag added to the scheme as a shelf or sub-genre leaves the additional tags, 2026-12-08).
function schemeNames() {
  const { regions, countries } = S.places();
  return new Set([...S.FICTION.flatMap(g => [g[0], ...g[2]]), 'Science Fantasy', ...S.SUBJECTS.flatMap(x => [x[0], ...x[2]]), ...S.PERIODS, ...S.FORMS,
    ...regions, ...countries.map(c => c.name)].map(n => n.toLowerCase()));
}

// ── Hidden tags (2026-12-08, user: "a hide list"): terms an admin hid are taken off every book, never written again
// and named in the classifier's question as not to be used. A settings row; none in a database without settings. ──
const HIDDEN = 'books_extra_hidden';
function hiddenList(db) {
  try { const v = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(HIDDEN)?.value || '[]'); return Array.isArray(v) ? v.filter(t => typeof t === 'string') : []; }
  catch { return []; }
}
const hiddenSet = db => new Set(hiddenList(db).map(t => t.toLowerCase()));
const putHidden = (db, list) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(HIDDEN, JSON.stringify(list));
// → how many books lost it
function hide(db, term) {
  const t = String(term || '').trim();
  if (!t) throw Object.assign(new Error('Which tag?'), { status: 400 });
  const list = hiddenList(db);
  if (!list.some(x => x.toLowerCase() === t.toLowerCase())) putHidden(db, [...list, t].slice(-500));
  return db.prepare('DELETE FROM book_extra_tags WHERE term = ?').run(t).changes;
}
function unhide(db, term) {
  const k = String(term || '').trim().toLowerCase();
  putHidden(db, hiddenList(db).filter(x => x.toLowerCase() !== k));
  return { hidden: hiddenList(db) };
}

// ── Merge (2026-12-08): one spelling into another ("Pandemic" into "Pandemics"); an alias keeps later answers merged.
// A book with both keeps the stronger weight. ──
function merge(db, from, into) {
  const a = String(from || '').trim(), b = String(into || '').trim();
  if (!a || !b || a.toLowerCase() === b.toLowerCase()) throw Object.assign(new Error('Choose two different tags'), { status: 400 });
  let moved = 0;
  db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO book_extra_tag_aliases (alias, term) VALUES (?, ?)').run(a, b);
    db.prepare('UPDATE book_extra_tag_aliases SET term = ? WHERE term = ?').run(b, a);   // aliases that pointed at it follow
    for (const r of db.prepare('SELECT book_id, weight, source FROM book_extra_tags WHERE term = ?').all(a)) {
      const has = db.prepare('SELECT weight FROM book_extra_tags WHERE book_id = ? AND term = ?').get(r.book_id, b);
      if (has) { if (r.weight > has.weight) db.prepare('UPDATE book_extra_tags SET weight = ? WHERE book_id = ? AND term = ?').run(r.weight, r.book_id, b); }
      else db.prepare('INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, ?, ?)').run(r.book_id, b, r.weight, r.source);
      moved++;
    }
    db.prepare('DELETE FROM book_extra_tags WHERE term = ?').run(a);
    try {   // its broader tag follows it; tags grouped under it follow too
      db.prepare('INSERT OR IGNORE INTO book_extra_tag_parents (term, parent) SELECT ?, parent FROM book_extra_tag_parents WHERE term = ?').run(b, a);
      db.prepare('DELETE FROM book_extra_tag_parents WHERE term = ?').run(a);
      db.prepare('UPDATE book_extra_tag_parents SET parent = ? WHERE parent = ? COLLATE NOCASE').run(b, a);
    } catch { /* no broader tags yet */ }
  })();
  return { moved };
}

// The classifier's own terms (version 7, kept on its row as book_class.extra) follow the row the same way, through the
// aliases; a term an admin wrote (source 'edit') is never replaced; hidden terms and scheme names are left out.
function fromRow(db, bookId, row) {
  if (editedByHand(db, bookId)) return;
  db.prepare("DELETE FROM book_extra_tags WHERE book_id = ? AND source = 'classifier'").run(bookId);
  const list = parse(row?.extra, []);
  if (!list.length) return;
  const alias = db.prepare('SELECT term FROM book_extra_tag_aliases WHERE alias = ?');
  const add = db.prepare(`INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, ?, 'classifier')
    ON CONFLICT (book_id, term) DO UPDATE SET weight = excluded.weight, source = 'classifier' WHERE source = 'scheme'`);
  const skip = new Set([...hiddenSet(db), ...schemeNames()]);
  for (const x of list) {
    let term = String(x?.term || '').trim();
    if (!term) continue;
    term = alias.get(term)?.term || term;
    if (skip.has(term.toLowerCase())) continue;
    const w = Number(x.weight);
    add.run(bookId, term, w >= 1 && w <= 3 ? Math.round(w) : 2);
  }
}

// The terms in use, the most used first, for the classifier to reuse: [{ term, books }].
function inUse(db, limit = 150) {
  const hidden = hiddenSet(db);
  return db.prepare(`SELECT e.term, COUNT(*) AS books FROM book_extra_tags e JOIN books b ON b.id = e.book_id
    GROUP BY e.term COLLATE NOCASE ORDER BY books DESC, e.term LIMIT ?`).all(limit + hidden.size).filter(x => !hidden.has(x.term.toLowerCase())).slice(0, limit);
}

// ── Hand edits (2026-12-08, user: "additional tag edits for series and books, either choose from existing or custom
// add"). A book whose additional tags an admin set is marked 'extra' in books.locked; the classifier then leaves its
// terms alone (carryOver and fromRow skip it) until the book is handed back. ──
const lockedOf = (db, bookId) => parse(db.prepare('SELECT locked FROM books WHERE id = ?').get(String(bookId))?.locked, []);
const editedByHand = (db, bookId) => { const l = lockedOf(db, bookId); return Array.isArray(l) && l.includes('extra'); };

// A term as it is kept: trimmed, through the aliases, and the existing spelling when the term is in use.
// → { term } or { term, refused: 'hidden' | 'scheme' }
function cleanTerm(db, raw) {
  let term = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!term) return null;
  term = db.prepare('SELECT term FROM book_extra_tag_aliases WHERE alias = ?').get(term)?.term || term;
  term = db.prepare('SELECT term FROM book_extra_tags WHERE term = ? LIMIT 1').get(term)?.term || term;
  if (hiddenSet(db).has(term.toLowerCase())) return { term, refused: 'hidden' };
  if (schemeNames().has(term.toLowerCase())) return { term, refused: 'scheme' };
  return { term };
}
const weightOf = w => { const n = Math.round(Number(w)); return n >= 1 && n <= 3 ? n : 2; };

// Sets a book's additional tags by hand: [{ term, weight }] replaces them all. → { terms, refused: [{ term, why }] }
function setByHand(db, bookId, list) {
  const id = String(bookId);
  if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(id)) throw Object.assign(new Error('Book not found'), { status: 404 });
  const keep = new Map(), refused = [];
  for (const x of Array.isArray(list) ? list : []) {
    const c = cleanTerm(db, typeof x === 'string' ? x : x?.term);
    if (!c) continue;
    if (c.refused) { refused.push({ term: c.term, why: c.refused }); continue; }
    keep.set(c.term.toLowerCase(), { term: c.term, weight: weightOf(x?.weight) });
  }
  db.transaction(() => {
    db.prepare('DELETE FROM book_extra_tags WHERE book_id = ?').run(id);
    const add = db.prepare("INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, ?, 'edit')");
    for (const t of keep.values()) add.run(id, t.term, t.weight);
    const l = lockedOf(db, id), locked = Array.isArray(l) ? l : [];
    if (!locked.includes('extra')) db.prepare("UPDATE books SET locked = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify([...locked, 'extra']), id);
  })();
  return { terms: termsOf(db, id), refused };
}

// Adds and removes terms across books (a series): each book keeps its other terms. → { books, refused }
function changeByHand(db, bookIds, { add = [], remove = [] } = {}) {
  const gone = new Set((remove || []).map(t => String(t || '').trim().toLowerCase()).filter(Boolean));
  const refused = [], adding = [];
  for (const x of add || []) {
    const c = cleanTerm(db, typeof x === 'string' ? x : x?.term);
    if (c?.refused) refused.push({ term: c.term, why: c.refused });
    else if (c) adding.push({ term: c.term, weight: weightOf(x?.weight) });
  }
  db.transaction(() => {
    for (const id of bookIds) {
      const mine = new Set(adding.map(a => a.term.toLowerCase()));
      const now = termsOf(db, id).filter(t => !gone.has(t.term.toLowerCase()) && !mine.has(t.term.toLowerCase())).map(t => ({ term: t.term, weight: t.weight }));
      setByHand(db, id, [...now, ...adding]);
    }
  })();
  return { books: bookIds.length, refused };
}

// Hands a book's additional tags back to the classifier: the hand-written terms stay until it classifies the book
// again, then its own replace them.
function handBack(db, bookId, { unlock = false } = {}) {
  db.prepare("UPDATE book_extra_tags SET source = 'classifier' WHERE book_id = ? AND source = 'edit'").run(String(bookId));
  if (!unlock) return;
  const l = lockedOf(db, bookId);
  if (Array.isArray(l) && l.includes('extra')) db.prepare("UPDATE books SET locked = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(l.filter(f => f !== 'extra')), String(bookId));
}

// A book's terms, strongest first.
function termsOf(db, bookId) {
  return db.prepare('SELECT term, weight, source FROM book_extra_tags WHERE book_id = ? ORDER BY weight DESC, term').all(bookId);
}

module.exports = { ensure, carriedFrom, carryOver, fromRow, inUse, termsOf, schemeNames, hiddenList, hiddenSet, hide, unhide, merge,
  parentsMap, childrenOf, group, ungroup, broaderList, withBroader, termsFor, editedByHand, cleanTerm, setByHand, changeByHand, handBack };
