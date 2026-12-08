'use strict';
// ─── Books: shelving by code from a book's labels (2026-12-07, tagging v2 step 2; claude/BOOKS_TAGGING_V2.md) ───
// The book's own genres and tags are the record; the shelves follow from them by these rules, with no AI and no home
// among them, so editing a book's labels moves it and a library tagged elsewhere shelves itself.
//   fiction      each genre of the scheme is a shelf (sub-genres stay filters inside it); a period tag is its period
//   non-fiction  each subject of the scheme among its genres; within a subject, each of the subject's shelves named
//                in its tags. History by period: Surveys when tagged so or when the book spans 3 periods or more,
//                else each period tagged. A subject with shelves but none tagged stands on its General shelf; a
//                subject without shelves is one shelf. A shelf counts only under a subject the book has.
//   regions      non-fiction only: each region tagged, and a tagged country's region (Regional Studies)
// At most 3 shelves, in the order of the labels; no limit for a book changed by hand (byHand).
const S = require('./scheme');

const MAX_SHELVES = 3;
const list = v => {
  if (Array.isArray(v)) return v.filter(x => typeof x === 'string');
  try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x.filter(y => typeof y === 'string') : []; } catch { return []; }
};

// A book whose genres or tags an admin changed by hand stands on every shelf its labels name, with no limit (user,
// 2026-12-08: "No limit by hand"; The Abrahamic Religions on Comparative Religion, Judaism, Christianity and Islam).
const byHand = locked => list(locked).some(f => f === 'genres' || f === 'tags');

// book: { kind, genres, tags, locked } (arrays or JSON text) → { subjects, shelves: [{ subject, shelf }], periods,
// regions, over: the shelves its labels name past the limit (not stood on) }
function shelve(book) {
  const none = { subjects: [], shelves: [], periods: [], regions: [], over: [] };
  if (!book || (book.kind !== 'fiction' && book.kind !== 'nonfiction')) return none;
  const genres = list(book.genres), tags = list(book.tags), cap = byHand(book.locked) ? Infinity : MAX_SHELVES;
  if (book.kind === 'fiction') {
    const all = [...new Set(genres.map(g => S.fiction(g)?.[0]).filter(Boolean))], names = all.slice(0, cap);
    return { subjects: names, shelves: names.map(subject => ({ subject, shelf: null })), periods: [...new Set(tags.map(t => S.named(S.PERIODS, t)).filter(Boolean))], regions: [],
      over: all.slice(names.length).map(subject => ({ subject, shelf: null })) };
  }
  const subjects = [...new Set(genres.map(g => S.subject(g)?.[0]).filter(Boolean))];
  const shelves = [];
  let periods = [];
  for (const name of subjects) {
    const own = S.subject(name)[2];
    if (!own.length) { shelves.push({ subject: name, shelf: null }); continue; }
    let named = [...new Set(tags.map(t => S.named(own, t)).filter(Boolean))];
    if (name === 'History') {
      periods = named.filter(n => S.PERIODS.includes(n));
      const survey = named.includes('Surveys') || periods.length >= 3;
      named = survey ? ['Surveys', ...named.filter(n => n !== 'Surveys' && !S.PERIODS.includes(n))] : named.filter(n => n !== 'Surveys');
    }
    if (!named.length) shelves.push({ subject: name, shelf: null });
    for (const shelf of named) shelves.push({ subject: name, shelf });
  }
  const kept = shelves.slice(0, cap);
  const regions = [];
  for (const t of tags) { const r = S.regionOf(t); if (r && !regions.includes(r)) regions.push(r); }
  return { subjects: [...new Set(kept.map(s => s.subject))], shelves: kept, periods, regions, over: shelves.slice(kept.length) };
}

const sameShelves = (a, b) => a.length === b.length && a.every(x => b.some(y => y.subject === x.subject && (y.shelf || null) === (x.shelf || null)));

module.exports = { shelve, sameShelves, byHand, MAX_SHELVES };
