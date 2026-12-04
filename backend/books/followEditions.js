'use strict';
// ─── A followed list: one record a book (2026-12-02) ───────────────────────────
// User (The Hollows, Kim Harrison): the followed series listed translations beside the books ("#1 Dead Witch Walking",
// "#1 Bruja mala nunca muere", "#1 Il bacio di mezzanotte"; "#0.5 Blutmagie"), another edition ("#7 White Witch, Black
// Curse: Library Edition"), the same book under a publisher's long subtitle ("#13 The Witch with No Name: A Witchy Urban
// Fantasy with a Twist of Mystery, …"), and another author's book ("#2 Gnade Deiner Seele", Lisa Unger).
// Hardcover keeps each of these as a book of its own, in the series, with the series number, and gives no language.
// The title alone cannot tell ("Blutmagie" has no little words to read), but the list can:
//   - a series has one book a number: the others at that number are editions or translations of it, or the book
//     under a working title ("#2 Will of Iron", 2023-01-01 and no jacket, beside "#2 Savage", 2024-06-25);
//   - the same title before its subtitle, twice, is one book;
//   - a book by none of the series' authors is not the series';
//   - a record hardly anyone reads, beside books many read, is not one of the series' books.
// extras(hits, { kind, since, name, skip }) → Map(hit → reason); name: the followed series' or author's name. Nothing is removed: an extra is hidden behind "Show extras",
// named with its reason, never wanted on its own, and can still be picked by hand (downloadMonitoring.js).
// hit: { title, position, readers, releaseDate, coverUrl, authors: [{ name, role }], sourceId } (hardcover.js groupBooks).
const { looksForeign } = require('./language');

const flat = t => String(t || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const short = t => flat(String(t || '').split(/\s*[:(]\s*/)[0]);
const num = p => (p == null || p === '' || !Number.isFinite(Number(p)) ? null : Number(p));
const readersOf = h => (h.readers == null ? null : Number(h.readers));
const median = list => (list.length ? list[Math.floor(list.length / 2)] : null);   // list sorted, most first
// The better-read half of a list (at least three, at most ten), sorted most first: the main books, so that dozens of
// translations, each with a handful of readers, do not pull the "usual" count down (user, 2026-12-04: The Wheel of
// Time on Hardcover has German, Swedish and Finnish volumes numbered up to #40, beside the 14 English books).
const betterHalf = list => list.slice(0, Math.max(3, Math.min(10, Math.ceil(list.length / 2))));
// Words that name an edition of a book, not a book.
const EDITION = /\b(?:(?:library|large[- ]print|audio(?:book)?|unabridged|abridged|special|collector'?s|deluxe|anniversary|illustrated|kindle|e-?book|digital|international|movie tie[- ]in|tie[- ]in|mass[- ]market|paperback|hardcover|\d+(?:st|nd|rd|th)) edition|large print|unabridged|audiobook)\b/i;
const WELL_READ = 500;
const LONG_SUBTITLE = 60;
// A part or volume of a book cut in two ("Part 1 of 2", "(2 of 2)", "Parte I", "Teil 1", "Tome 2", "Volume One").
const SPLIT = /\b(?:part|parte|partie|teil|tome|tomo|vol(?:ume)?|libro|livre)\.?\s*(?:\d+|[ivx]+|one|two|three)\b|\(\s*\d+\s*(?:of|de|von|di|z|av)\s*\d+\s*\)|\b\d+\s+of\s+\d+\b/i;   // a publisher's selling line ("A Witchy Urban Fantasy with a Twist of Mystery, Perfect for …")
const OTHER = 'Other edition or translation', EDITION_OF = 'Another edition', SAME_NUMBER = 'Other record at this number';
// A day of the year, not a year alone: Hardcover gives a book known only by its year the first of January.
const exactDate = h => /^\d{4}-\d\d-\d\d$/.test(h.releaseDate || '') && !/-01-01$/.test(h.releaseDate) && realYear(h.releaseDate);
// A year a printed book could have (user, Mario Puzo: "Omertà" dated 0020-01-01 on Hardcover).
const realYear = d => { const y = Number(String(d || '').slice(0, 4)); return y >= 1450 && y <= 2200 ? y : null; };
// How English a title reads: its common English words (to keep "The Godfather" over "Kummisetä", both one-wordish).
const ENGLISH_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'to', 'for', 'on', 'at', 'with', 'from', 'by', 'my', 'his', 'her', 'last', 'other']);
const englishness = t => flat(t).split(' ').filter(w => ENGLISH_WORDS.has(w)).length;

// The record to keep of one book's records: the plain title (no edition words, the shortest), then the most read.
const keeperOf = list => [...list].sort((a, b) => EDITION.test(a.title) - EDITION.test(b.title) || String(a.title || '').length - String(b.title || '').length ||
  (readersOf(b) ?? -1) - (readersOf(a) ?? -1) || String(a.sourceId).localeCompare(String(b.sourceId)))[0];
const clusters = list => { const m = new Map(); for (const h of list) { const k = short(h.title); if (k) (m.get(k) || m.set(k, []).get(k)).push(h); } return [...m.values()]; };
const mostRead = list => Math.max(-1, ...list.map(h => readersOf(h) ?? -1));

// The usual readers of the list's books (for "few readers beside the main books"). A series: of the best-read record
// at each number, so translations and editions (dozens, each with a handful of readers) do not pull it down.
function usualReaders(hits, kind) {
  const all = hits.map(readersOf).filter(n => n > 0).sort((a, b) => b - a);
  if (kind !== 'series') return all.length >= 3 ? median(betterHalf(all)) : null;
  const best = new Map();
  for (const h of hits) { const p = num(h.position), n = readersOf(h); if (p != null && n > 0) best.set(p, Math.max(best.get(p) || 0, n)); }
  const leaders = [...best.values()].sort((a, b) => b - a);
  return leaders.length >= 3 ? median(betterHalf(leaders)) : all.length >= 3 ? median(betterHalf(all)) : null;
}

function extras(hits, { kind, since = null, name = '', skip = () => false } = {}) {
  const marks = new Map();
  const live = () => hits.filter(h => !skip(h) && !marks.has(h));
  const mark = (h, why) => { if (!marks.has(h)) marks.set(h, why); };

  // 1. A series: a stray book by none of the series' authors (Lisa Unger's "Gnade Deiner Seele" at The Hollows' #2).
  //    The series' authors are those of most of its records. Another author's book is a stray when its number belongs
  //    to a book by the series' authors, or when that author has no other record in the list and the book has no whole
  //    number of its own (John Skipp's "Demons" at #6.1). Others who write many of the series' books stay (user, Dune:
  //    Brian Herbert and Kevin J. Anderson's sequels), and so does one book by another hand at a whole number of its own
  //    (a series finished by someone else, as Eoin Colfer's sixth Hitchhiker book).
  if (kind === 'series') {
    const authorsOf = h => (h.authors || []).filter(a => !a.role || a.role === 'author').map(a => flat(a.name)).filter(Boolean);
    const list = live(), count = new Map();
    for (const h of list) for (const a of new Set(authorsOf(h))) count.set(a, (count.get(a) || 0) + 1);
    const main = new Set([...count].filter(([, n]) => n > list.length / 2).map(([a]) => a));
    const theirs = new Set(list.filter(h => authorsOf(h).some(a => main.has(a))).map(h => num(h.position)).filter(p => p != null));
    if (main.size) for (const h of list) {
      const own = authorsOf(h);
      if (!own.length || own.some(a => main.has(a))) continue;
      const p = num(h.position), alone = own.every(a => (count.get(a) || 0) <= 1) && !(p != null && Number.isInteger(p)), taken = p != null && theirs.has(p);
      if (alone || taken) mark(h, 'Not by the series’ author');
    }
  }

  // 2. One book listed twice anywhere in the list: the same whole title; or the same title before a subtitle, where
  //    the other record names an edition, has a selling line or the series' name for a subtitle ("Invision: Chronicles
//    of Nick"), or came out the same day.
  for (const group of clusters(live())) {
    if (group.length < 2) continue;
    const keep = keeperOf(group);
    for (const h of group) {
      if (h === keep) continue;
      const rest = flat(h.title).slice(short(h.title).length).trim(), series = flat(name);
      if (flat(h.title) === flat(keep.title) || EDITION.test(h.title) || rest.length > LONG_SUBTITLE || (series && rest.includes(series)) ||
        (h.releaseDate && h.releaseDate === keep.releaseDate && num(h.position) === num(keep.position))) mark(h, EDITION_OF);
    }
  }

  // 3. A series has one book a number. At a number with several records: the same title before its subtitle is one
  //    book; of the rest, the most read is the book, and a record in another language, or with far fewer readers, is
  //    an edition or translation of it. At a whole number, of two records read alike (or not counted), the one with
  //    a jacket, else with a day for its date, is the book: a working title's record has neither. Where neither
  //    tells them apart both stay, as two well-read stories at "#1.5" do.
  if (kind === 'series') {
    const at = new Map();
    for (const h of live()) { const p = num(h.position); if (p != null) (at.get(p) || at.set(p, []).get(p)).push(h); }
    for (const group of at.values()) {
      if (group.length < 2) continue;
      const books = clusters(group).map(list => { const keep = keeperOf(list); for (const h of list) if (h !== keep) mark(h, EDITION_OF); return { keep, readers: mostRead(list) }; });
      if (books.length < 2) continue;
      const lead = [...books].sort((a, b) => b.readers - a.readers || looksForeign(a.keep.title) - looksForeign(b.keep.title) || String(a.keep.sourceId).localeCompare(String(b.keep.sourceId)))[0];
      for (const b of books) {
        if (b === lead) continue;
        if (looksForeign(b.keep.title)) mark(b.keep, 'Other-language title');
        else if (lead.readers > 0 && b.readers < lead.readers / 5) mark(b.keep, OTHER);
      }
      const left = books.filter(b => !marks.has(b.keep));
      if (left.length < 2 || !Number.isInteger(num(group[0].position))) continue;
      const rank = b => (b.keep.coverUrl ? 2 : 0) + (exactDate(b.keep) ? 1 : 0), top = Math.max(...left.map(rank));
      if (left.filter(b => rank(b) === top).length === 1) for (const b of left) if (rank(b) !== top) mark(b.keep, SAME_NUMBER);
    }
  }

  // 3b. A series: a novel cut in two volumes, listed between the series' numbers (user, Dune: "#1.1 Dune: Part 1 of
  //    2", "#1.2 Dune: Parte I", "#2.1 Dune Messiah (1 of 2)", "#1.3 The Prophet"). A record at x.1, x.2 … is a split
  //    edition of book x when its title is book x's with a part or volume ("Part 1 of 2", "(2 of 2)", "Parte I",
  //    "Teil 1", "Tome 2"), or when it came out before book x did (a story between books comes after it): a year
  //    before, or the same year with hardly any readers beside book x (under a fiftieth). A date known only by its year
  //    (Hardcover gives it 1 January) is not taken as earlier than a full date in the same year.
  if (kind === 'series') {
    const whole = new Map();
    for (const h of live()) { const p = num(h.position); if (p != null && Number.isInteger(p) && !whole.has(p)) whole.set(p, h); }
    for (const h of live()) {
      const p = num(h.position), book = p != null && !Number.isInteger(p) ? whole.get(Math.floor(p)) : null;
      if (!book) continue;
      const named = SPLIT.test(h.title) && (short(h.title) === short(book.title) || flat(h.title).startsWith(short(book.title) + ' '));
      const year = d => String(d || '').slice(0, 4), a = readersOf(h), b = readersOf(book);
      const earlier = !!(h.releaseDate && book.releaseDate) && (year(h.releaseDate) < year(book.releaseDate)
        || (year(h.releaseDate) === year(book.releaseDate) && h.releaseDate < book.releaseDate && a != null && b > 0 && a < b / 50));
      if (named || earlier) mark(h, 'Split edition');
    }
  }

  // 3c. A series: a record at a whole number that came out years before a book at a lower number did (2026-12-04,
  //    user: The Wheel of Time listed Finnish volumes — "#15 Mustan tornin miehet" 1994 … "#25 Käsipuoli" 2005 — after
  //    "#14 A Memory of Light", 2013). A series' next book comes after the ones before it; a record that does not is
  //    another edition numbered by a publisher's split. More than a year earlier than the latest book below it, and not
  //    read like the series' books (under a twentieth of the usual readers; any, when the counts are not known).
  if (kind === 'series') {
    const usual = usualReaders(hits.filter(h => !skip(h)), 'series');
    const yearOf = h => { const m = /^(\d{4})/.exec(h.releaseDate || ''); return m ? Number(m[1]) : null; };
    // From book 1 on: a prequel numbered 0 often came out later (New Spring, 2004, before The Eye of the World, 1990).
    const dated = live().filter(h => Number.isInteger(num(h.position)) && num(h.position) >= 1 && yearOf(h)).sort((a, b) => num(a.position) - num(b.position));
    let latest = null;
    for (const h of dated) {
      const p = num(h.position), y = yearOf(h);
      const before = latest && latest.position < p ? latest.year : null;
      const wellRead = usual && readersOf(h) != null && readersOf(h) >= usual / 20;
      if (before && y < before - 1 && !wellRead) { mark(h, 'Out of order (older than the books before it)'); continue; }
      if (!latest || y > latest.year) latest = { year: y, position: p };
    }
  }

  // 5. An author's list (2026-12-04, user: Mario Puzo — "Kummisetä" and "The Godfather", both 1969-03-10; "O Siciliano"
  //    and "The Sicilian", both 1984-11-01; "Los documentos de "El Padrino" y otras confesiones" beside "The Godfather
  //    Papers and Other Confessions", 1972; an anthology of men's-magazine stories he is one of many in; Hardcover
  //    records with neither a date nor a jacket):
  //    a. records out the same day (a full date, not a year alone) are one book: the most read, else the one that
  //       reads as English, stays; the others are its editions or translations;
  //    b. a title that reads as another language, in a year that has a record of the author's reading as English, is a
  //       translation;
  //    c. a record of three or more names where the author is not the first (an anthology, a book edited by someone
  //       else) is not one of the author's own books;
  //    d. a record with no date and no jacket is too thin to want.
  if (kind === 'author') {
    const byDay = new Map();
    for (const h of live()) if (exactDate(h)) (byDay.get(h.releaseDate) || byDay.set(h.releaseDate, []).get(h.releaseDate)).push(h);
    for (const group of byDay.values()) {
      if (group.length < 2) continue;
      const keep = [...group].sort((a, b) => (readersOf(b) ?? -1) - (readersOf(a) ?? -1) || looksForeign(a.title) - looksForeign(b.title) ||
        englishness(b.title) - englishness(a.title) || String(a.title).length - String(b.title).length)[0];
      for (const h of group) if (h !== keep && !(readersOf(h) > 0 && readersOf(keep) > 0 && readersOf(h) * 5 > readersOf(keep))) mark(h, OTHER);
    }
    // (b) not for a record read like the author's main books (a tenth of the median of the better-read half, at most ten): a book known
    //     by its own foreign title, as Le Morte d'Arthur, stays.
    const counted = live().map(readersOf).filter(n => n > 0).sort((a, b) => b - a);
    const usual = counted.length >= 3 ? median(betterHalf(counted)) : null;
    const englishYears = new Set(live().filter(h => !looksForeign(h.title) && realYear(h.releaseDate)).map(h => realYear(h.releaseDate)));
    for (const h of live()) if (looksForeign(h.title) && englishYears.has(realYear(h.releaseDate)) && !(usual && readersOf(h) >= usual / 10)) mark(h, 'Other-language title');
    const me = flat(name), mine = n => { const f = flat(n); return !!me && (f === me || f.split(' ').pop() === me.split(' ').pop()); };
    for (const h of live()) {
      const people = (h.authors || []).filter(a => a.name);
      if (me && people.length >= 3 && !mine(people[0].name)) mark(h, 'Anthology or another writer’s book');
    }
    for (const h of live()) if (!realYear(h.releaseDate) && !h.coverUrl) mark(h, 'Incomplete record (no date or jacket)');
  }

  // 4. A series: a record hardly anyone reads beside the series' books (a translation the rules above cannot read,
  //    alone at its number: "#0.5 Blutmagie"). Under a hundredth of the usual readers; under a twentieth when it has no
  //    release date either. Only in a series whose books are well read (WELL_READ): in a little-read series the counts
  //    say nothing. A new or coming book (dated since the follow began) is never marked: it has no readers yet.
  if (kind === 'series') {
    const usual = usualReaders(hits.filter(h => !skip(h)), 'series');
    if (usual >= WELL_READ) for (const h of live()) {
      const n = readersOf(h);
      if (n == null || (h.releaseDate && since && h.releaseDate >= since)) continue;
      if (n < Math.max(1, Math.floor(usual / 100)) || (!h.releaseDate && n < Math.floor(usual / 20))) mark(h, 'Little-read record');
    }
  }
  return marks;
}

module.exports = { extras, usualReaders, EDITION };
