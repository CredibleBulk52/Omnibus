'use strict';
// ─── Books: Library of Congress call numbers (2026-12-02; from placement.js, retired in the cutover's step 4) ───
// The classifier reads a non-fiction book's call number as a check on its subject (scheme.js lccSubject). Call numbers
// come from Open Library's edition and work records that lookups already saved (no new requests), and from
// book_call_numbers: the ones the retired shelving had stored (kept: lookups' saved records can be refreshed away).
// The retired table itself (book_placement) is dropped once its call numbers are copied (2026-12-02; user: yes).

// "DS63.18 .I57 2009" → { text, cls: 'DS', num: 63.18 }. Not Library of Congress: MLC/MLCS stand-ins.
function parseLcc(text) {
  const t = String(text || '').trim();
  const m = t.replace(/\s+/g, '').match(/^([A-Z]{1,3})(\d+(?:\.\d+)?)/);
  if (!m || /^MLC/.test(m[1])) return null;
  return { text: t, cls: m[1], num: parseFloat(m[2]) };
}

function createCallNumbers(db, logger = null) {
  db.exec('CREATE TABLE IF NOT EXISTS book_call_numbers (book_id TEXT PRIMARY KEY, call_number TEXT NOT NULL)');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'book_placement'").get()) {
    const copied = db.transaction(() => {
      const n = db.prepare(`INSERT OR IGNORE INTO book_call_numbers (book_id, call_number)
        SELECT book_id, TRIM(call_number) FROM book_placement WHERE call_number IS NOT NULL AND TRIM(call_number) <> ''`).run().changes;
      db.exec('DROP TABLE book_placement');
      return n;
    })();
    logger?.info?.('books-classifier', 'Retired shelving table removed; its call numbers kept', { callNumbers: copied });
  }
  const ids = db.prepare("SELECT scheme, value FROM book_identifiers WHERE book_id = ? AND scheme IN ('isbn', 'openlibrary_work', 'openlibrary_edition')");
  const cached = db.prepare("SELECT body FROM book_lookup_cache WHERE source = 'openlibrary' AND query = ?");
  const kept = db.prepare('SELECT call_number FROM book_call_numbers WHERE book_id = ?');
  // A book's call numbers: the kept one first, then Open Library's saved edition and work records.
  function callNumbersOf(book) {
    const out = [];
    const take = q => { try { const o = JSON.parse(cached.get(q)?.body || 'null'); for (const x of o?.lc_classifications || []) if (x && !out.includes(x)) out.push(x); } catch { /* not JSON */ } };
    for (const r of ids.all(book.id)) take(r.scheme === 'isbn' ? `/isbn/${r.value}.json` : r.scheme === 'openlibrary_work' ? `/works/${r.value}.json` : `/books/${r.value}.json`);
    if (book.isbn) take(`/isbn/${book.isbn}.json`);
    const stored = kept.get(book.id)?.call_number;
    if (stored && !out.includes(stored)) out.unshift(stored);
    return out;
  }
  return { callNumbersOf };
}

module.exports = { parseLcc, createCallNumbers };
