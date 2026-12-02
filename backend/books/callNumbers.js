'use strict';
// ─── Books: Library of Congress call numbers (2026-12-02; from placement.js, retired in the cutover's step 4) ───
// The classifier reads a non-fiction book's call number as a check on its subject (scheme.js lccSubject). Call numbers
// come from Open Library's edition and work records that lookups already saved (no new requests), and from the homes
// the retired shelving stored (book_placement.call_number, kept: lookups' saved records can be refreshed away).

// "DS63.18 .I57 2009" → { text, cls: 'DS', num: 63.18 }. Not Library of Congress: MLC/MLCS stand-ins.
function parseLcc(text) {
  const t = String(text || '').trim();
  const m = t.replace(/\s+/g, '').match(/^([A-Z]{1,3})(\d+(?:\.\d+)?)/);
  if (!m || /^MLC/.test(m[1])) return null;
  return { text: t, cls: m[1], num: parseFloat(m[2]) };
}

function createCallNumbers(db) {
  const ids = db.prepare("SELECT scheme, value FROM book_identifiers WHERE book_id = ? AND scheme IN ('isbn', 'openlibrary_work', 'openlibrary_edition')");
  const cached = db.prepare("SELECT body FROM book_lookup_cache WHERE source = 'openlibrary' AND query = ?");
  let kept = null;
  try { kept = db.prepare('SELECT call_number FROM book_placement WHERE book_id = ?'); } catch { /* no retired homes on this install */ }
  // A book's call numbers: the one kept with its old home first, then Open Library's saved edition and work records.
  function callNumbersOf(book) {
    const out = [];
    const take = q => { try { const o = JSON.parse(cached.get(q)?.body || 'null'); for (const x of o?.lc_classifications || []) if (x && !out.includes(x)) out.push(x); } catch { /* not JSON */ } };
    for (const r of ids.all(book.id)) take(r.scheme === 'isbn' ? `/isbn/${r.value}.json` : r.scheme === 'openlibrary_work' ? `/works/${r.value}.json` : `/books/${r.value}.json`);
    if (book.isbn) take(`/isbn/${book.isbn}.json`);
    const stored = kept?.get(book.id)?.call_number;
    if (stored && !out.includes(stored)) out.unshift(stored);
    return out;
  }
  return { callNumbersOf };
}

module.exports = { parseLcc, createCallNumbers };
