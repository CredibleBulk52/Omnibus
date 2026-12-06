'use strict';
// ─── Books: is this candidate the book? and one record from the sure ones (2026-11-26) ───
// Design doc "Metadata standard", sections "Sources and who wins" and "Matching, review and editing".
//   Sure: the candidate's edition has one of the book's ISBNs; or title and first author both match and no
//         other book from that source is as close (other editions of the same book do not count); or it agrees
//         with a book already sure from another source (corroborates()). A junk title is sure only by ISBN.
//   (Fixes after the first real run, 2026-11-26: series tails in titles, thin Hardcover copies, agreement.)
//   Everything else is a possible match for the review list.
// merge() builds the standard record from the sure candidates, field by field in the agreed order, and
// says where each field came from.
const N = require('./names');
const STD = require('./standard');
const { mapSubjects } = require('./genres');
const SER = require('./series');
const { looksForeign } = require('./language');

const words = s => new Set(N.titleKey(s).split(' ').filter(w => w.length > 1));
// A series named inside the title ("Dark Agent: Time's Shadow Book 2", "Leviathan Wakes (The Expanse #1)",
// "Dune, Book 1") is not part of the title. Only a series-looking tail (a number with Book / Vol. / Part / #)
// is cut, so a real subtitle stays.
function stripSeries(t) {
  return String(t || '')
    .replace(/\s*[([][^)\]]*(#\s*\d|\bbook\s+\d|\bvol(?:ume)?\.?\s*\d)[^)\]]*[)\]]\s*$/i, '')
    .replace(/\s*(?::|,|\s[-\u2013\u2014])\s*[^:]{0,60}?\b(?:book|volume|vol\.?|part|no\.?)\s*\d+(?:\.\d+)?\s*$/i, '')
    .replace(/\s*:\s*[^:]{0,60}#\s*\d+(?:\.\d+)?\s*$/, '')
    .trim();
}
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
  const own = stripSeries(book.title) || book.title;
  const t = book.junkTitle ? 0 : Math.max(titleScore(own, [c.title, c.subtitle].filter(Boolean).join(': ')), titleScore(own, c.title), titleScore(own, stripSeries(c.title)));
  const a = authorScore(book.authors || [], c.authors || []);
  return { score: byIsbn ? 1 : +(0.6 * t + 0.4 * a).toFixed(3), byIsbn, title: t, author: a };
}

// Two candidates from one source that are the same book (other editions or copies): same title once a series
// tail is cut, and an author in common.
const mainKey = t => N.titleKey(stripSeries(t));
function sameWork(a, b) {
  if (!mainKey(a.title) || mainKey(a.title) !== mainKey(b.title)) return false;
  const ka = new Set((a.authors || []).map(p => N.personKey(p.name)));
  return !ka.size || !(b.authors || []).length || (b.authors || []).some(p => ka.has(N.personKey(p.name)));
}
// How complete a candidate's record is: a description, a cover and a series count; readers or editions break ties.
const fullness = c => (c.description ? 2 : 0) + (c.coverUrl ? 1 : 0) + (c.series?.length ? 1 : 0);

// Candidates from one source → each with its score and whether it is sure.
// Equal scores: the fuller record first (Hardcover keeps thin copies made by imports beside the main record).
// The lead a sure candidate needs is over the next candidate that is a different book, not over another
// edition of the same one.
// The book's text language decides (textLanguage.js, 2026-12-01: an English Antony and Cleopatra matched a Spanish
// edition by its ISBN). A candidate in another language is never sure and ranks below the rest; Hardcover gives no
// language, so a title in another language says it (only judged for English texts, language.js). A subtitle in
// another language is dropped (Hardcover's "Le Serpent d'Alexandrie" on the English book).
function otherLanguage(book, c) {
  const text = STD.language(book.textLanguage);
  if (!text) return null;
  const lang = STD.language(c.language);
  if (lang) return lang !== text ? lang : null;
  // (A book whose own title is in another language, "Les Misérables", keeps candidates with that title.)
  return text === 'en' && looksForeign(c.title) && !looksForeign(book.title) ? 'another language' : null;
}
function rank(book, candidates) {
  const scored = candidates.filter(c => c && !c.error).map(c => {
    const out = { ...c, match: scoreCandidate(book, c) };
    const other = otherLanguage(book, out);
    if (other) out.match = { ...out.match, score: Math.min(out.match.score, 0.45), byIsbn: false, wrongLanguage: other };
    // Junk subtitles (another language, the series again, a number, a review: STD.junkSubtitle, 2026-12-06) are dropped.
    if (out.subtitle && STD.junkSubtitle(out.subtitle, { title: out.title || book.title, series: out.series?.name || out.series || null, language: book.textLanguage || 'en' })) out.subtitle = null;
    return out;
  })
    .sort((a, b) => (b.match.score - a.match.score) || (fullness(b) - fullness(a)) || ((b.popularity || 0) - (a.popularity || 0)));
  scored.forEach((c, i) => {
    const next = scored.slice(i + 1).find(o => !sameWork(o, c))?.match.score ?? 0;
    c.sure = !c.match.wrongLanguage && (c.match.byIsbn || (!book.junkTitle && c.match.title >= 0.85 && c.match.author === 1 && i === 0 && c.match.score - next >= 0.1));
  });
  return scored;
}

// A source with no sure candidate of its own: its best one is taken as sure when it agrees with a book already
// sure from another source: title and author exactly the same, a score of at least 0.9, no other book from that
// source as close, and an ISBN in common or (when both give a year) no year that contradicts the other.
// A junk title never gets this (sure only by ISBN).
function corroborates(book, cand, others, sure) {
  if (book.junkTitle || !cand || cand.sure || !sure.length || cand.match?.wrongLanguage) return false;
  const m = cand.match;
  if (!(m.title === 1 && m.author === 1 && m.score >= 0.9)) return false;
  if (others.some(o => o !== cand && o.match.title === 1 && o.match.author === 1 && !sameWork(o, cand))) return false;
  const isbnsOf = c => [c.matchedIsbn, c.isbn13, STD.isbn13(c.isbn10), ...(c.isbns || [])].filter(Boolean);
  const known = new Set([...(book.isbns || []), ...sure.flatMap(isbnsOf)]);
  const mine = isbnsOf(cand);
  if (mine.some(i => known.has(i))) return true;
  const firstYears = sure.map(c => STD.validYear(c.firstPublished)).filter(Boolean);
  const fp = firstYears.length ? Math.min(...firstYears) : null;
  const cy = STD.validYear(cand.firstPublished), ey = STD.validYear(cand.editionDate);
  if (fp && cy && Math.abs(cy - fp) > 2) return false;    // two first-publication years far apart
  if (fp && ey && ey < fp - 1) return false;              // an edition before the book was first published
  return true;
}

// A search candidate filled with what its details call found; nothing the search had is lost to an empty answer.
function fill(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (k === 'identifiers' || k === 'raw') { out[k] = { ...(base[k] || {}), ...v }; continue; }
    out[k] = v;
  }
  return out;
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
  // The book's own values (from its files, not from an earlier lookup): its edition facts win (user, 2026-11-26).
  let fileSrc = {}; try { fileSrc = typeof file.field_sources === 'string' ? JSON.parse(file.field_sources || '{}') : (file.field_sources || {}); } catch { /* none */ }
  // The text's own language (textLanguage.js) is the book's. When the record's language says otherwise, its edition
  // facts (ISBN, publisher, dates, pages) describe another edition, a translation: they are not the book's own and
  // are cleared unless a sure edition gives them (2026-12-01).
  const textLang = STD.language(file.text_language ?? file.textLanguage);
  const otherEdition = !!textLang && !!STD.language(file.language) && STD.language(file.language) !== textLang;
  const own = (k, v) => !otherEdition && v != null && v !== '' && [undefined, null, 'file'].includes(fileSrc[k]);
  // The edition with the book's ISBN gives the edition facts (publisher, date, pages, language, ISBN) the files lack.
  const ed = sure.find(c => c.match?.byIsbn && c.source !== 'hardcover') || sure.find(c => c.match?.byIsbn) || null;

  // Story series vs publisher's lines (2026-11-26: Hardcover lists "Very Short Introductions #578" as a series).
  const entries = sure.flatMap(c => (c.series || []).map(x => ({ ...x, source: c.source })));
  // Reading-order variants ("Pern (Chronological Order)") are another order of a series, not a series (series.js).
  const story = ORDER.series.map(src => entries.find(x => x.source === src && x.name && !STD.isPublisherLine(x.name) && !SER.isOrderVariant(x.name))).find(Boolean) || null;
  const lineEntry = ['hardcover', 'openlibrary', 'google'].map(src => entries.find(x => x.source === src && x.name && STD.isPublisherLine(x.name) && x.position))
    .find(Boolean) || entries.find(x => x.name && STD.isPublisherLine(x.name)) || null;
  const fileSeriesIsLine = file.series && STD.isPublisherLine(file.series);
  const seriesName = story ? STD.seriesName(story.name) : (!fileSeriesIsLine && file.series) || null;
  let lineName = lineEntry ? STD.seriesName(lineEntry.name) : null, lineFrom = lineEntry?.source || null;
  const t = firstWith(sure, ORDER.title, c => c.title);
  if (t) {
    const n = STD.normalizeTitle(t.title, { subtitle: t.subtitle, series: seriesName, line: lineName });
    set('title', n.title, t.source); set('subtitle', n.subtitle, t.source);
    // The file's own subtitle when it is junk (another language, the series, a number, a review; 2026-12-06) goes too.
    const foreignSub = !!file.subtitle && (!!(textLang === 'en' && looksForeign(file.subtitle))
      || (!file.omnibus && !!STD.junkSubtitle(file.subtitle, { title: n.title, series: seriesName, line: lineName, language: textLang || null })));
    if (!n.subtitle && !n.line && file.subtitle && !foreignSub && !STD.lineFromSubtitle(file.subtitle) && N.titleKey(file.title) === N.titleKey(n.title)) set('subtitle', file.subtitle, 'file');
    if (!n.subtitle && foreignSub && rec.subtitle === undefined) { rec.subtitle = null; from.subtitle = 'text'; }
    if (!n.subtitle && t.subtitle && rec.subtitle === undefined) { rec.subtitle = null; from.subtitle = t.source; }   // a line or a series tail, not a subtitle
    if (n.line && !lineName) { lineName = n.line; lineFrom = t.source; }
  }
  if (file.subtitle && STD.lineFromSubtitle(file.subtitle)) {
    // The files' subtitle is a line's tagline ("A Very Short Introduction"): it goes; the line takes its place.
    if (!lineName) { lineName = STD.lineFromSubtitle(file.subtitle); lineFrom = 'file'; }
    if (rec.subtitle === undefined) { rec.subtitle = null; from.subtitle = lineFrom; }
  }
  if (!lineName && fileSeriesIsLine) { lineName = STD.seriesName(file.series); lineFrom = 'file'; }
  const au = firstWith(sure, ORDER.authors, c => c.authors?.length);
  // Authors, editors, translators and illustrators; narrators belong to audiobooks, "other" roles are left out.
  // The catalog's narrators (2026-12-06): kept apart, for an audiobook whose files name none (audio.js audioOf).
  const nar = firstWith(sure, ORDER.authors, c => c.authors?.some(p => p.role === 'narrator'));
  if (nar) set('narrators', [...new Set(nar.authors.filter(p => p.role === 'narrator').map(p => STD.normalizePerson(p.name)?.name || p.name).filter(Boolean))].slice(0, 6), nar.source);
  if (au) set('authors', STD.normalizePeople(au.authors.filter(p => !['other', 'narrator'].includes(p.role)).map(p => (p.role && p.role !== 'author' ? `${p.name} (${p.role})` : p.name))), au.source);
  if (story) {
    set('series', seriesName, story.source); set('seriesIndex', STD.position(story.position), story.source);
    // Every series the record lists, each with its own number (2026-11-27: The White Dragon is Dragonriders of Pern #3
    // and Pern #5). lookup.apply keeps them all and makes the author's widest one the main series.
    const list = SER.storySeries(entries.filter(x => x.source === story.source), [rec.title, file.title, t?.title]);
    if (list.length) rec.seriesList = list;   // lookup.apply picks the main one (a single wide series may not be)
    // Its only "series" was the book itself (Unfinished Tales): none.
    if (!list.length) { rec.series = null; rec.seriesIndex = null; }
    else if (list.length === 1) { rec.series = list[0].name; rec.seriesIndex = list[0].position; }
  }
  else if (fileSeriesIsLine) { rec.series = null; from.series = lineFrom || 'file'; }   // the files called a line a series
  if (lineName) {
    set('line', lineName, lineFrom);
    const idx = STD.position(lineEntry && STD.seriesName(lineEntry.name) === lineName ? lineEntry.position : null) || (fileSeriesIsLine ? STD.position(file.seriesIndex) : null);
    set('lineIndex', idx, lineFrom);
  }
  const fp = firstWith(sure, ORDER.firstPublished, c => STD.validYear(c.firstPublished));
  if (fp) set('firstPublished', STD.validYear(fp.firstPublished), fp.source);
  if (ed) {
    if (!own('publisher', file.publisher)) set('publisher', ed.publisher ? STD.publisherName(ed.publisher) : null, ed.source);
    if (!own('editionDate', file.edition_date ?? file.editionDate)) set('editionDate', ed.editionDate ? STD.isoDate(ed.editionDate) : null, ed.source);
    if (!own('pages', file.pages)) set('pages', ed.pages, ed.source);
    if (!own('language', file.language)) set('language', STD.language(ed.language), ed.source);
    if (!own('isbn', file.isbn)) set('isbn', STD.isbn13(ed.matchedIsbn || ed.isbn13 || ed.isbn10), ed.source);
    if (!rec.firstPublished && !own('year', file.year)) set('year', STD.validYear(ed.editionDate), ed.source);
  }
  // A file with no ISBN of its own, whose edition no source can name: when every sure source gives the same
  // publisher (and the same year), that is the book's (2026-11-27: Crisis, Simon & Schuster 2003 from all three,
  // was left without either). Sources that disagree (Dark Agent: Tor, Simon & Schuster) leave them empty.
  const noIsbn = !file.isbn && !(file.isbns || []).length;
  if (!ed && noIsbn) {
    const pubs = sure.filter(c => c.publisher);
    if (pubs.length >= 2 && pubs.every(c => STD.samePublisher(c.publisher, pubs[0].publisher)) && !own('publisher', file.publisher))
      set('publisher', STD.publisherName(pubs[0].publisher), pubs.map(c => c.source).join('+'));
    // The year: each source's edition date, else its first publication (Hardcover gives only that); all the same.
    const yearOf = c => STD.validYear(c.editionDate) || STD.validYear(c.firstPublished);
    const years = sure.map(yearOf).filter(Boolean);
    if (years.length >= 2 && years.every(y => y === years[0]) && !own('year', file.year)) set('year', years[0], sure.filter(yearOf).map(c => c.source).join('+'));
  }
  // Language belongs to the text more than the edition: the text's own when it could be read; else any sure source's,
  // when neither the files nor the edition gave one.
  if (textLang) { rec.language = textLang; from.language = 'text'; }
  else if (!rec.language && !own('language', file.language)) { const lc = sure.find(c => STD.language(c.language)); if (lc) set('language', STD.language(lc.language), lc.source); }
  // Another edition's facts that no sure edition replaced: cleared.
  if (otherEdition) for (const k of ['isbn', 'publisher', 'editionDate', 'year', 'pages']) if (rec[k] === undefined) { rec[k] = null; from[k] = 'text'; }
  // No first publication from any source: the earliest edition any sure source lists stands in as the first
  // published year (an upper bound, usually right). The year of this file's edition is not guessed (2026-11-26:
  // edition facts only from the book's own pages or the edition with its ISBN).
  if (!rec.firstPublished) {
    const dated = sure.flatMap(c => [STD.validYear(c.editionDate), ...(c.editionYears || [])].filter(Boolean).map(y => ({ y, s: c.source }))).sort((a, b) => a.y - b.y)[0];
    if (dated) set('firstPublished', dated.y, dated.s);
  }
  // A description: the first in order with a couple of sentences (120+ characters, not a placeholder such as
  // "Publisher Description"). When no source has one, the files' own description stays; only a book with none
  // takes a shorter one (2026-11-26).
  const usable = c => !STD.isPlaceholderDescription(c.description) && STD.cleanDescription(c.description);
  const desc = firstWith(sure, ORDER.description, c => (usable(c) || '').length >= 120)
    || (!String(file.description || '').trim() || STD.isPlaceholderDescription(file.description) ? firstWith(sure, ORDER.description, c => (usable(c) || '').length >= 40) : null);
  if (desc) set('description', STD.cleanDescription(desc.description), desc.source);
  // Covers: every sure source's, in order (each may offer a larger size first); apply() keeps the first that is
  // a real cover, large enough, and better than the files' own.
  const covers = [];
  for (const s of ORDER.cover) for (const c of sure.filter(x => x.source === s)) for (const url of [...(c.coverUrls || []), c.coverUrl]) if (url && !covers.some(x => x.url === url)) covers.push({ url, source: s });
  if (covers.length) { set('coverUrl', covers[0].url, covers[0].source); rec.coverUrls = covers; }
  // Genres (1-3) and tags (up to 6) from every sure source's subjects together, the files' own genres and tags
  // too, mapped onto the two lists (genres.js, 2026-11-27). Subjects that map to neither are dropped: Open
  // Library's are many languages and catalogue markup ("Werbung", "series:The Expanse").
  const subjects = [...sure.flatMap(c => c.subjects || []), ...(file.genres || []), ...(file.tags || [])];
  const g = mapSubjects(subjects);
  const tags = g.tags;
  const subjectSources = [...new Set(sure.filter(c => c.subjects?.length).map(c => c.source))].join('+') || 'file';
  set('genres', g.genres, subjectSources); set('kind', g.kind, subjectSources); set('audience', g.audience, subjectSources);
  // A source answered about subjects: its genres and tags replace earlier ones even when empty (an old
  // "kindle-import" tag from an earlier lookup does not stay).
  if (subjectSources !== 'file') { rec.genres = g.genres; rec.tags = tags; from.genres = from.tags = subjectSources; }
  // Identifiers from every sure source.
  const ids = {};
  for (const c of sure) for (const [k, v] of Object.entries(c.identifiers || {})) if (v && !ids[k]) ids[k] = String(v);
  rec.identifiers = ids;
  return { record: rec, from };
}

// Tags worth keeping: no catalogue markup, no near-duplicates (one a cut-off of another), not a genre or kind
// word again, at most 8.
function cleanTags(list, genres = []) {
  const out = [];
  const gk = new Set(genres.map(N.titleKey));
  for (const raw of list || []) {
    const t = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!t || /^[a-z_]+:/i.test(t) || /[<>{}|]/.test(t) || t.length > 60 || /^(fiction|nonfiction|non-fiction|general|english|ebook|e-book|kindle|books?)$/i.test(t)) continue;
    const k = N.titleKey(t);
    if (!k || gk.has(k)) continue;
    const dupe = out.findIndex(o => { const ok = N.titleKey(o); return ok === k || ok.startsWith(k) || k.startsWith(ok); });
    if (dupe >= 0) { if (t.length > out[dupe].length) out[dupe] = t; continue; }
    out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

module.exports = { titleScore, authorScore, scoreCandidate, rank, merge, ORDER, stripSeries, sameWork, corroborates, fill, cleanTags };
