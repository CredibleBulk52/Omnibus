'use strict';
// ─── Books: is this candidate the book? and one record from the sure ones (2026-11-26) ───
// Design doc "Metadata standard", sections "Sources and who wins" and "Matching, review and editing".
//   Sure: the candidate's edition has one of the book's ISBNs; or title and first author both match and no
//         other candidate from that source is as close. A junk title ("admin", a slug) is sure only by ISBN.
//   Everything else is a possible match for the review list.
// merge() builds the standard record from the sure candidates, field by field in the agreed order, and
// says where each field came from.
const N = require('./names');
const STD = require('./standard');
const { mapSubjects } = require('./genres');

const words = s => new Set(N.titleKey(s).split(' ').filter(w => w.length > 1));
function titleScore(a, b) {
  const x = N.titleKey(a), y = N.titleKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.startsWith(y + ' ') || y.startsWith(x + ' ')) return 0.85;   // one has the subtitle in it
  const A = words(a), B = words(b); let both = 0; for (const w of A) if (B.has(w)) both++;
  return both / Math.max(A.size, B.size, 1) * 0.8;
}
const lastName = n => N.personKey(n).split(' ').pop();
function authorScore(bookAuthors, candAuthors) {
  if (!bookAuthors.length) return 0.5;   // nothing to compare with
  if (!candAuthors.length) return 0.3;
  const keys = new Set(bookAuthors.map(a => N.personKey(a.name || a)));
  if (candAuthors.some(a => keys.has(N.personKey(a.name)))) return 1;
  const lasts = new Set(bookAuthors.map(a => lastName(a.name || a)));
  return candAuthors.some(a => lasts.has(lastName(a.name))) ? 0.8 : 0;
}

// book: { title, authors:[{name}], isbns:[…], junkTitle } → { score 0–1, byIsbn, title, author }
function scoreCandidate(book, c) {
  const isbns = new Set(book.isbns || []);
  const candIsbns = [c.matchedIsbn, c.isbn13, STD.isbn13(c.isbn10), ...(c.isbns || [])].filter(Boolean);
  const byIsbn = candIsbns.some(i => isbns.has(i));
  const t = book.junkTitle ? 0 : titleScore(book.title, [c.title, c.subtitle].filter(Boolean).join(': ')) || titleScore(book.title, c.title);
  const a = authorScore(book.authors || [], c.authors || []);
  return { score: byIsbn ? 1 : +(0.6 * t + 0.4 * a).toFixed(3), byIsbn, title: t, author: a };
}

// Candidates from one source → each with its score and whether it is sure.
function rank(book, candidates) {
  const scored = candidates.filter(c => c && !c.error).map(c => ({ ...c, match: scoreCandidate(book, c) })).sort((a, b) => b.match.score - a.match.score);
  scored.forEach((c, i) => {
    const next = scored[i + 1]?.match.score ?? 0;
    c.sure = c.match.byIsbn || (!book.junkTitle && c.match.title >= 0.85 && c.match.author === 1 && i === 0 && c.match.score - next >= 0.1);
  });
  return scored;
}

// Field order (design doc): first source that has the field wins; the files' own value is the last resort.
const ORDER = {
  title: ['hardcover', 'openlibrary', 'google'], authors: ['hardcover', 'openlibrary', 'google'], series: ['hardcover'],
  firstPublished: ['hardcover', 'openlibrary'], description: ['hardcover', 'google', 'openlibrary'], cover: ['hardcover', 'openlibrary', 'google'],
};
const firstWith = (cands, order, has) => { for (const s of order) { const c = cands.find(x => x.source === s && has(x)); if (c) return c; } return null; };

// The sure candidates (at most one per source) + the book as the files describe it → the standard record and
// where each field came from. Fields no source has keep the file's value.
function merge(file, sure) {
  const rec = {}, from = {};
  const set = (k, v, src) => { if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) { rec[k] = v; from[k] = src; } };
  // The edition with the book's ISBN gives the edition facts (publisher, date, pages, language, ISBN).
  const ed = sure.find(c => c.match?.byIsbn && c.source !== 'hardcover') || sure.find(c => c.match?.byIsbn) || null;

  const t = firstWith(sure, ORDER.title, c => c.title);
  const series = firstWith(sure, ORDER.series, c => c.series?.length);
  const seriesName = series ? STD.seriesName(series.series[0].name) : file.series || null;
  if (t) {
    const { title, subtitle } = STD.normalizeTitle(t.title, { subtitle: t.subtitle, series: seriesName });
    set('title', title, t.source); set('subtitle', subtitle, t.source);
    if (!subtitle && file.subtitle && N.titleKey(file.title) === N.titleKey(title)) set('subtitle', file.subtitle, 'file');
  }
  const au = firstWith(sure, ORDER.authors, c => c.authors?.length);
  // Authors, editors, translators and illustrators; narrators belong to audiobooks, "other" roles are left out.
  if (au) set('authors', STD.normalizePeople(au.authors.filter(p => !['other', 'narrator'].includes(p.role)).map(p => (p.role && p.role !== 'author' ? `${p.name} (${p.role})` : p.name))), au.source);
  if (series) { set('series', seriesName, series.source); set('seriesIndex', STD.position(series.series[0].position), series.source); }
  const fp = firstWith(sure, ORDER.firstPublished, c => STD.validYear(c.firstPublished));
  if (fp) set('firstPublished', STD.validYear(fp.firstPublished), fp.source);
  if (ed) {
    set('publisher', ed.publisher, ed.source); set('editionDate', ed.editionDate, ed.source); set('pages', ed.pages, ed.source);
    set('language', STD.language(ed.language), ed.source); set('isbn', STD.isbn13(ed.matchedIsbn || ed.isbn13 || ed.isbn10), ed.source);
    if (!rec.firstPublished) set('year', STD.validYear(ed.editionDate), ed.source);
  }
  // A description worth showing: the first in order with at least a couple of sentences.
  const desc = firstWith(sure, ORDER.description, c => (STD.cleanDescription(c.description) || '').length >= 120) || firstWith(sure, ORDER.description, c => c.description);
  if (desc) set('description', STD.cleanDescription(desc.description), desc.source);
  const cov = firstWith(sure, ORDER.cover, c => c.coverUrl);
  if (cov) set('coverUrl', cov.coverUrl, cov.source);
  // Genres and tags from every sure source's subjects together; the files' subjects count too.
  const subjects = [...sure.flatMap(c => c.subjects || []), ...(file.genres || [])];
  const g = mapSubjects(subjects);
  const subjectSources = [...new Set(sure.filter(c => c.subjects?.length).map(c => c.source))].join('+') || 'file';
  set('genres', g.genres, subjectSources); set('tags', g.tags, subjectSources); set('kind', g.kind, subjectSources); set('audience', g.audience, subjectSources);
  // A publisher's line the edition names (Open Library: "Very short introductions ; 87") when no story series.
  const line = sure.flatMap(c => c.series || []).find(s => STD.isPublisherLine(s.name));
  if (line && !rec.series) { set('line', STD.seriesName(line.name), 'openlibrary'); set('lineIndex', STD.position(line.position), 'openlibrary'); }
  // Identifiers from every sure source.
  const ids = {};
  for (const c of sure) for (const [k, v] of Object.entries(c.identifiers || {})) if (v && !ids[k]) ids[k] = String(v);
  rec.identifiers = ids;
  return { record: rec, from };
}

module.exports = { titleScore, authorScore, scoreCandidate, rank, merge, ORDER };
