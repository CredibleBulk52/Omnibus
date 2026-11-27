'use strict';
// ─── Books: one name per author (2026-11-27) ───
// The sources and the files spell people differently ("Henry A. Kissinger" and "Henry Kissinger", "J.R.R. Tolkien"
// and "J. R. R. Tolkien", "Cesar Sepulveda" and "César Sepúlveda"), and since books are filed by author each
// spelling became its own folder. Here names that are the same person are joined under one spelling:
//   same      the same words once punctuation, spacing, case, accents, suffixes and "Last, First" order are set
//             aside ................................................................. joined on their own
//   likely    the same first and last name, one with a middle name or initial the other lacks or abbreviates
//             ("Joanne K. Price" / "Joanne Kirkpatrick Price"), and something more in common: a publisher, a
//             series or line, or a source record of one's book that names the other ...... joined on their own
//   possible  one first name is only the other's initial ("S. A. Smith" / "Stephen Smith"), or a likely pair with
//             nothing else in common ..................................... listed for an admin (Manage library › Authors)
// The spelling kept: the one on more books, else the one with accents, else the fuller one. A joined name is
// remembered (book_person_aliases) so a later scan or lookup that brings the other spelling back gets the kept
// one; every join is logged (book_person_merges) and can be undone.
const crypto = require('crypto');
const N = require('./names');
const STD = require('./standard');

const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const idFor = name => 'bp_' + sha(N.personKey(name));
const SUFFIX = /^(jr|sr|ii|iii|iv)$/;
const plain = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '');

// A name's parts: first, middles, last (accents, dots and suffixes aside; "Kissinger, Henry" turned round).
function parts(name) {
  let s = plain(name).trim();
  const comma = /^([^,]+),\s*([^,]+?)(?:,\s*(jr\.?|sr\.?|ii|iii|iv))?$/i.exec(s);
  if (comma && !/\s/.test(comma[1].trim()) && !/^(jr|sr|ii|iii|iv)\.?$/i.test(comma[2].trim())) s = `${comma[2]} ${comma[1]}`;   // "Kissinger, Henry"
  // "J.R.R." → J R R; "J. R. R." → J R R
  const all = s.toLowerCase().replace(/\./g, ' ').replace(/[^a-z\s'-]/g, ' ').split(/\s+/).filter(Boolean);
  const suffix = all.filter(w => SUFFIX.test(w)).join(' '), words = all.filter(w => !SUFFIX.test(w));
  if (!words.length) return null;
  return { first: words[0], middle: words.slice(1, -1), last: words.length > 1 ? words[words.length - 1] : '', words, suffix };
}
const initialOf = w => w[0];
// One list of middle names is the other's with some left out or shortened to an initial.
function middlesFit(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let j = 0;
  for (const w of short) {
    while (j < long.length && !(long[j] === w || (w.length === 1 && initialOf(long[j]) === w) || (long[j].length === 1 && initialOf(w) === long[j]))) j++;
    if (j >= long.length) return false;
    j++;
  }
  return true;
}

// → { level: 'same' | 'likely' | 'possible', why } or null
function compare(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y || !x.last || !y.last || x.last !== y.last) return null;
  if (x.suffix && y.suffix && x.suffix !== y.suffix) return null;   // Jr and Sr: two people
  if (x.words.join(' ') === y.words.join(' ')) return x.suffix === y.suffix ? { level: 'same', why: 'the same name, written differently' } : { level: 'likely', why: 'Jr. left out', expands: false };
  const firstSame = x.first === y.first, firstInitial = !firstSame && (x.first.length === 1 || y.first.length === 1) && initialOf(x.first) === initialOf(y.first);
  if (firstSame && middlesFit(x.middle, y.middle)) {
    const expands = x.middle.length === y.middle.length && x.middle.length > 0;   // "K." and "Kirkpatrick"
    return { level: 'likely', why: expands ? 'a middle initial written out' : 'a middle name or initial left out', expands };
  }
  if (firstInitial && middlesFit(x.middle, y.middle)) return { level: 'possible', why: 'a first name given only as an initial' };
  return null;
}
// The spelling to keep.
function better(a, b) {
  if (a.books !== b.books) return a.books > b.books ? a : b;
  const accents = s => (s.name !== plain(s.name) ? 1 : 0);
  if (accents(a) !== accents(b)) return accents(a) > accents(b) ? a : b;
  const full = s => (parts(s.name)?.words || []).join('').length;
  if (full(a) !== full(b)) return full(a) > full(b) ? a : b;
  return a.name.localeCompare(b.name) <= 0 ? a : b;
}

// A name as the catalogue should have it: its own, or the one it was joined to. → { id, name }
const STMTS = new WeakMap();
function resolvePerson(db, name) {
  let q = STMTS.get(db);
  if (!q) {
    try { q = { alias: db.prepare('SELECT person_id, name FROM book_person_aliases WHERE alias_key = ?') }; } catch { q = { alias: null }; }
    STMTS.set(db, q);
  }
  const hit = q.alias?.get(N.personKey(name));
  return hit ? { id: hit.person_id, name: hit.name } : { id: idFor(name), name };
}

function createPeople({ db, logger = null }) {
  const people = () => db.prepare(`SELECT p.id, p.name, p.sort_name, COUNT(DISTINCT c.book_id) AS books FROM book_people p JOIN book_credits c ON c.person_id = p.id GROUP BY p.id`).all();
  const dismissed = () => new Set(db.prepare('SELECT key FROM book_person_dismissed').all().map(r => r.key));
  const pairKey = (a, b) => [a, b].sort().join('|');

  // Something more two names have in common: a publisher, a series or line, or a saved source record of one
  // name's book that names the other spelling.
  function sharedContext(a, b) {
    const facts = id => db.prepare(`SELECT b.publisher, b.line, (SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = b.id ORDER BY e.main DESC LIMIT 1) AS series
      FROM book_credits c JOIN books b ON b.id = c.book_id WHERE c.person_id = ?`).all(id);
    const fa = facts(a.id), fb = facts(b.id);
    const set = (rows, k) => new Set(rows.map(r => N.titleKey(r[k] || '')).filter(Boolean));
    if (fa.some(x => x.publisher && fb.some(y => y.publisher && STD.samePublisher(x.publisher, y.publisher)))) return 'the same publisher';
    for (const k of ['series', 'line']) { const s = set(fa, k); if ([...set(fb, k)].some(v => s.has(v))) return `the same ${k}`; }
    const named = (from, other) => db.prepare('SELECT d.data FROM book_credits c JOIN book_candidates d ON d.book_id = c.book_id WHERE c.person_id = ?').all(from.id)
      .some(r => { try { return (JSON.parse(r.data).authors || []).some(x => N.personKey(x.name) === N.personKey(other.name)); } catch { return false; } });
    if (named(a, b) || named(b, a)) return 'a source names the book by the other spelling';
    return null;
  }

  // Groups of names that may be one person. → [{ key, people: [{ id, name, books }], keep, level, why, auto }]
  function groups() {
    const all = people(), byLast = new Map(), skip = dismissed(), out = [];
    for (const p of all) { const k = parts(p.name)?.last; if (k) (byLast.get(k) || byLast.set(k, []).get(k)).push(p); }
    for (const list of byLast.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j], c = compare(a.name, b.name);
        if (!c || skip.has(pairKey(a.id, b.id))) continue;
        const ctx = c.level === 'likely' && !c.expands ? sharedContext(a, b) : null;
        const auto = c.level === 'same' || (c.level === 'likely' && (c.expands || !!ctx));
        const keep = better(a, b);
        out.push({ key: pairKey(a.id, b.id), people: [a, b], keep: keep.id, level: auto ? c.level : 'possible', why: ctx ? `${c.why}; ${ctx}` : c.why, auto });
      }
    }
    return out.sort((x, y) => x.people[0].name.localeCompare(y.people[0].name));
  }

  // Join `fromId` into `toId`: its books are credited to the kept spelling, and the name is remembered.
  function merge(fromId, toId, { auto = false, why = null } = {}) {
    if (fromId === toId) throw new Error('Choose two different names');
    const from = db.prepare('SELECT * FROM book_people WHERE id = ?').get(fromId), to = db.prepare('SELECT * FROM book_people WHERE id = ?').get(toId);
    if (!from || !to) throw new Error('That name is no longer in the library; refresh the list');
    const credits = db.prepare('SELECT book_id, role, position FROM book_credits WHERE person_id = ?').all(fromId);
    db.transaction(() => {
      for (const c of credits) {
        db.prepare('INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, ?, ?)').run(c.book_id, toId, c.role, c.position);
        db.prepare('DELETE FROM book_credits WHERE book_id = ? AND person_id = ?').run(c.book_id, fromId);
        db.prepare("UPDATE books SET updated_at = datetime('now') WHERE id = ?").run(c.book_id);
      }
      db.prepare('DELETE FROM book_people WHERE id = ?').run(fromId);
      const alias = db.prepare('INSERT OR REPLACE INTO book_person_aliases (alias_key, person_id, name) VALUES (?, ?, ?)');
      alias.run(N.personKey(from.name), toId, to.name);
      // Names already joined to the one going now follow it.
      db.prepare('UPDATE book_person_aliases SET person_id = ?, name = ? WHERE person_id = ?').run(toId, to.name, fromId);
      db.prepare('INSERT INTO book_person_merges (from_id, from_name, from_sort, to_id, to_name, credits, auto, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(fromId, from.name, from.sort_name, toId, to.name, JSON.stringify(credits), auto ? 1 : 0, why);
    })();
    logger?.info?.('books-people', `${auto ? 'Joined on its own' : 'Joined'}: "${from.name}" → "${to.name}"`, { books: credits.length, why });
    return { from: from.name, to: to.name, books: credits.length };
  }
  // Undo a join: the name comes back with its books.
  function undo(mergeId) {
    const m = db.prepare('SELECT * FROM book_person_merges WHERE id = ? AND undone = 0').get(mergeId);
    if (!m) throw new Error('That join is not there, or was undone already');
    const credits = JSON.parse(m.credits || '[]');
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO book_people (id, name, sort_name) VALUES (?, ?, ?)').run(m.from_id, m.from_name, m.from_sort);
      for (const c of credits) {
        db.prepare('DELETE FROM book_credits WHERE book_id = ? AND person_id = ?').run(c.book_id, m.to_id);
        db.prepare('INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, ?, ?)').run(c.book_id, m.from_id, c.role, c.position);
        db.prepare("UPDATE books SET updated_at = datetime('now') WHERE id = ?").run(c.book_id);
      }
      db.prepare('DELETE FROM book_person_aliases WHERE alias_key = ?').run(N.personKey(m.from_name));
      db.prepare('INSERT OR IGNORE INTO book_person_dismissed (key) VALUES (?)').run(pairKey(m.from_id, m.to_id));   // not joined again on its own
      db.prepare('UPDATE book_person_merges SET undone = 1 WHERE id = ?').run(mergeId);
    })();
    logger?.info?.('books-people', `Join undone: "${m.from_name}" is its own name again`, { books: credits.length });
    return { name: m.from_name, books: credits.length };
  }
  // The sure and likely ones, joined on their own (after a scan or a run). → number joined
  function autoMerge() {
    let n = 0;
    for (let round = 0; round < 5; round++) {
      const g = groups().filter(x => x.auto);
      if (!g.length) break;
      const done = new Set();
      for (const x of g) {
        const other = x.people.find(p => p.id !== x.keep);
        if (done.has(other.id) || done.has(x.keep)) continue;
        try { merge(other.id, x.keep, { auto: true, why: x.why }); done.add(other.id); n++; } catch { /* changed meanwhile */ }
      }
    }
    return n;
  }
  const dismiss = key => db.prepare('INSERT OR IGNORE INTO book_person_dismissed (key) VALUES (?)').run(key);
  const history = (limit = 30) => db.prepare('SELECT id, from_name, to_name, credits, auto, why, at, undone FROM book_person_merges ORDER BY id DESC LIMIT ?').all(limit)
    .map(r => ({ id: r.id, from: r.from_name, to: r.to_name, books: JSON.parse(r.credits || '[]').length, auto: !!r.auto, why: r.why, at: r.at, undone: !!r.undone }));
  return { groups, merge, undo, autoMerge, dismiss, history };
}

module.exports = { createPeople, resolvePerson, compare, parts, idFor };
