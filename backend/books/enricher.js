'use strict';
// ─── Books: the book enricher — a reviewer of the evidence (AI; 2026-11-26, version 2) ───
// Like the comic enricher (series.json) it runs on its own ONCE for each newly imported book, and over the
// library only when an admin starts it; books are reviewed again only on a click (user, 2026-11-26).
// Version 2 (user, after the first test: "fix the metadata that gets pulled: fill gaps, check for errors like
// the wrong year, add to what is sparse; covers it can search for"). Per book:
//   1. Evidence: the sources are asked again (answers are cached 30 days), every record they return (other
//      editions too), and the book's own first pages (the title and copyright pages of an EPUB or PDF).
//   2. Covers, no AI: when the book has none, the covers of the other editions, Open Library by ISBN, Google's
//      large image — each must pass the cover checks (lookup.js).
//   3. The AI reviews the record field by field against that evidence: fills gaps, corrects errors, tidies the
//      description (publisher's text kept; review quotes and shouted taglines dropped), sorts genres, and picks
//      a record for books waiting for review. It must name its evidence for every value, and Omnibus checks it:
//      a value is used only when the named record (or the book's own pages) really holds it. Nothing from
//      memory is applied, except genres and a description written from the book's own pages.
//        fill an empty field: one piece of checked evidence
//        correct a filled field: the book's own pages, or two sources agreeing (one is enough when the value
//          came from the file name or an earlier AI answer); otherwise it waits on Metadata review
//   4. Web search for what is still missing (first published, series, cover), with the Web Search model
//      (Gemini by default: free up to a monthly allowance). Values must appear in what the pages said; only
//      empty fields are filled.
// Every change is applied with the source 'assistant' and can be undone (the book as it was is kept).
const crypto = require('crypto');
const path = require('path');
const N = require('./names');
const STD = require('./standard');
const G = require('./genres');
const { merge, fill } = require('./match');
const { epubText } = require('./sidecars');
const { pdfText } = require('./pdf');
const { mobiText, KINDLE } = require('./mobi');
const SER = require('./series');

const TASK = 'book_enricher';
// How tags are chosen (2026-12-01; user: nonfiction regions; earlier reviews put Cold War on books not about it).
const TAG_RULES = 'A period tag (Ancient, Medieval, Early modern, 19th century, 20th century, Contemporary) for the time a book is mainly about, or a historical novel is set in; Cold War only when the book is mainly about it. ' +
  'For nonfiction, add the region the book is mainly about, and its country when that country is on the list (a country brings its region); none for a book about the whole world or about no place. ' +
  'Fiction takes no region or country tags. Leave a tag out rather than pick a near miss.';
// 3 (2026-11-27): Kindle files and copyright pages at the back are read; genres and tags are two lists.
const REVIEW_VERSION = 3;      // books reviewed by an older version are backlog again (on a click only)
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const KINDS = new Set(['fiction', 'nonfiction']), AUDIENCES = new Set(['adult', 'young adult', 'children']);
const CONF = new Set(['sure', 'likely', 'none', 'unsure']);
const SRC = { hardcover: 'Hardcover', openlibrary: 'Open Library', google: 'Google Books' };
// Fields the AI may fill or correct (book record names).
const FIELDS = ['title', 'subtitle', 'authors', 'series', 'seriesIndex', 'firstPublished', 'year', 'publisher', 'language', 'pages', 'isbn'];
const WEAK = new Set(['file', 'assistant', undefined, null, '']);
const LOOKED_UP = new Set(['hardcover', 'openlibrary', 'google', 'review', 'edit']);   // series sources the AI does not replace
const EDITION = new Set(['isbn', 'publisher', 'pages', 'year']);   // facts of one edition, not of the work   // where a value came from when one source may correct it

// The first JSON object in a reply (models sometimes wrap it in a code fence or a sentence).
function parseAnswer(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch { /* look inside */ }
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s >= 0 && e > s) { try { return JSON.parse(t.slice(s, e + 1)); } catch { /* unreadable */ } }
  return null;
}
// An ISBN is kept only when it is written in the book's own text or file names.
function verifiedIsbn(isbn, haystack) {
  const i = STD.isbn13(isbn);
  if (!i) return null;
  return STD.isbnsInText(haystack).map(x => STD.isbn13(x)).includes(i) ? i : null;
}
const words = s => N.titleKey(s).split(' ').filter(w => w.length > 2);
// How much of a tidied description is the source's own words (a tidy keeps them; a rewrite does not).
function overlap(cleaned, source) {
  const src = new Set(words(source)), w = words(cleaned);
  return w.length ? w.filter(x => src.has(x)).length / w.length : 0;
}

// The same publisher, by name: "Tor UK" and "Tor", "Pan Macmillan" and "Macmillan Publishers" (country, company and
// imprint words aside).
const samePublisher = (a, b) => STD.samePublisher(a, b);   // standard.js
const RECENT_LOOKUP_MS = 14 * 24 * 3600 * 1000;   // a lookup this recent is not repeated by the review

// The value a field has, comparable across records.
function norm(field, v) {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null;
  switch (field) {
    case 'firstPublished': case 'year': return STD.validYear(v);
    case 'isbn': return STD.isbn13(v);
    case 'language': return STD.language(v);
    case 'pages': { const n = Number(v); return n > 0 ? Math.round(n) : null; }
    case 'seriesIndex': return STD.position(v);
    case 'authors': return [...new Set((Array.isArray(v) ? v : [v]).map(a => N.personKey(a?.name || a)).filter(Boolean))].sort().join('|') || null;
    case 'series': return N.titleKey(STD.seriesName(v)) || null;
    case 'publisher': return N.titleKey(String(v).replace(/\b(publishers?|publishing|books|press|ltd|limited|inc|llc|group|uk|usa)\b/gi, '')) || null;
    default: return N.titleKey(v) || null;
  }
}
// A record's series, lines and reading-order variants left out. → [{ name, position }]
const storyList = c => (c?.series || []).filter(s => s?.name && !SER.isOrderVariant(s.name) && !STD.isPublisherLine(s.name));
// A series and its number as ONE entry of one record (2026-11-27: Moreta got Open Library's "Dragonriders of Pern" with
// Hardcover's "Pern" number 7, and Pern split over two shelves).
// → the record's entry, or null. With no number given, the record's own number for that series is used.
function seriesPairHeld(cands, name, index) {
  const k = N.titleKey(STD.seriesName(name)), p = STD.position(index);
  if (!k) return null;
  const all = cands.flatMap(c => storyList(c)).filter(s => N.titleKey(STD.seriesName(s.name)) === k);
  return all.find(s => STD.position(s.position) === p) || (p == null ? all.find(s => STD.position(s.position)) || all[0] : null) || null;
}
// What a source record says for a field.
function candValue(c, field) {
  switch (field) {
    case 'title': return c.title; case 'subtitle': return c.subtitle;
    case 'authors': return (c.authors || []).filter(a => !a.role || a.role === 'author').map(a => a.name);
    // Every series the record lists (2026-11-27: Hardcover gives three for The White Dragon); reading-order variants
    // are not series. Name and number are checked as a pair after the changes (seriesPairHeld).
    case 'series': return storyList(c).map(s => s.name); case 'seriesIndex': return storyList(c).map(s => s.position);
    case 'firstPublished': return [c.firstPublished, c.editionDate];   // an edition's date can show the first year
    case 'year': return c.editionDate;
    case 'publisher': return c.publisher; case 'language': return c.language; case 'pages': return c.pages;
    case 'isbn': return [c.matchedIsbn, c.isbn13, c.isbn10, ...(c.isbns || [])];
    default: return null;
  }
}
function candHolds(c, field, value) {
  const want = norm(field, value);
  if (want == null) return false;
  const got = candValue(c, field);
  const list = Array.isArray(got) ? got.filter(Boolean) : [got];
  return list.some(g => {
    const n = norm(field, g);
    if (n == null) return false;
    if (field === 'pages') return Math.abs(n - want) <= Math.max(5, want * 0.05);
    if (field === 'publisher') return n === want || n.includes(want) || want.includes(n);
    return n === want;
  });
}
// Whether the book's own pages (or file names) hold a value.
const PUB_WORDS = /\b(?:editorial|ediciones|editions?|editora|edizioni|verlag|uitgeverij|publishing|publishers?|press|books?|group|ltd|limited|inc|llc|co|the|and|an|of|uk|us|usa)\b/g;
const pubKey = v => N.titleKey(String(v || '').replace(/&/g, ' and ')).replace(PUB_WORDS, ' ').replace(/\s+/g, ' ').trim();
function pageHolds(text, field, value) {
  if (!text) return false;
  const T = String(text);
  switch (field) {
    case 'firstPublished': case 'year': { const y = STD.validYear(value); return !!y && new RegExp(`\\b${y}\\b`).test(T); }
    case 'isbn': return !!verifiedIsbn(value, T);
    case 'authors': { const names = Array.isArray(value) ? value : [value]; const k = N.titleKey(T); return names.length > 0 && names.every(n => { const last = N.personKey(n).split(' ').pop(); return last && k.includes(last); }); }
    case 'language': case 'pages': case 'seriesIndex': return false;
    // A publisher by its own name: "Editorial Porrúa" in "…-Mexico-Porrua.pdf", "Tor" in "Tor, an imprint of …".
    case 'publisher': { const k = pubKey(value); return !!k && ` ${N.titleKey(T)} `.includes(` ${k} `); }
    // Whole words: "Tor" is not in "history".
    default: { const v = N.titleKey(value); return !!v && ` ${N.titleKey(T)} `.includes(` ${v} `); }
  }
}

const SYSTEM = 'You review the records of a home book library. You are given the record as it stands, the records the book sources returned for it, '
  + 'and text from the first pages of the book\'s own file. Find gaps and errors and fix them ONLY from that material: every value you give must be in one of '
  + 'the source records (name it as C1, C2…) or in the book\'s own pages (name it "page"). Do not use memory for facts. Reply with one JSON object and nothing else.';

function createBookEnricher({ db, lookup: L, ai, aiReady = () => false, callCost = () => 0, estimateCost = () => 0, modelFor = () => null, modelName = m => m,
  getSetting = () => null, setSetting = () => {}, logger = null, webLookup = null, afterRun = null, labelsByClassifier = () => false }) {

  // A title only the file name gave, which no source has confirmed since.
  const unidentified = b => !!b.junk_title || (b.identified_by === 'file name' && [undefined, 'file'].includes(parse(b.field_sources, {}).title));
  const row = id => db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM book_candidates c WHERE c.book_id = b.id) AS cand_count,
    (SELECT COUNT(*) FROM book_series_entries e WHERE e.book_id = b.id) AS series_count FROM books b WHERE b.id = ?`).get(id);
  // Gaps, for the backlog counts and the Metadata page (the review itself looks at every field).
  function needsOf(b) {
    if (!b) return {};
    return {
      lookup: !b.metadata_status,
      pick: ['review', 'none'].includes(b.metadata_status) && b.cand_count > 0,
      identify: unidentified(b),
      genres: !parse(b.genres, []).length,
      description: !String(b.description || '').trim(),
      cover: !b.cover_copy_id && !b.cover_file,
      firstPublished: !b.first_published,
      series: !b.series_count && !b.line && b.kind === 'fiction',
    };
  }

  // ── The book as it is, for Undo ──────────────────────────────────
  const COLS = ['title', 'subtitle', 'sort_title', 'description', 'language', 'year', 'publisher', 'isbn', 'pages', 'first_published', 'edition_date', 'genres', 'tags',
    'kind', 'audience', 'line', 'line_index', 'junk_title', 'field_sources', 'locked', 'metadata_status', 'cover_file', 'genre_version'];
  function snapshot(id) {
    return {
      book: db.prepare(`SELECT ${COLS.join(', ')} FROM books WHERE id = ?`).get(id),
      credits: db.prepare('SELECT c.person_id, c.role, c.position, p.name, p.sort_name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position').all(id),
      series: db.prepare('SELECT e.series_id, e.position, e.sort, e.main, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').all(id),
      identifiers: db.prepare('SELECT scheme, value FROM book_identifiers WHERE book_id = ?').all(id),
    };
  }
  function restore(id, snap) {
    db.transaction(() => {
      db.prepare(`UPDATE books SET ${COLS.map(c => `${c} = @${c}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`).run({ ...snap.book, id });
      db.prepare('DELETE FROM book_credits WHERE book_id = ?').run(id);
      for (const c of snap.credits) {
        db.prepare('INSERT INTO book_people (id, name, sort_name) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(c.person_id, c.name, c.sort_name);
        db.prepare('INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, ?, ?)').run(id, c.person_id, c.role, c.position);
      }
      db.prepare('DELETE FROM book_series_entries WHERE book_id = ?').run(id);
      for (const s of snap.series) {
        db.prepare('INSERT INTO book_series (id, name) VALUES (?, ?) ON CONFLICT(id) DO NOTHING').run(s.series_id, s.name);
        db.prepare('INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort, main) VALUES (?, ?, ?, ?, ?)').run(id, s.series_id, s.position, s.sort, s.main ?? 1);
      }
      db.prepare('DELETE FROM book_identifiers WHERE book_id = ?').run(id);
      for (const i of snap.identifiers) db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, ?, ?)').run(id, i.scheme, i.value);
      db.exec(`DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
        DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);`);
    })();
  }

  // ── Evidence ─────────────────────────────────────────────────────
  const copiesOf = id => db.prepare('SELECT path, format FROM book_copies WHERE book_id = ? ORDER BY format').all(id);
  async function bookText(id) {
    for (const c of copiesOf(id)) {
      try {
        if (c.format === 'epub') { const t = await epubText(c.path); if (t) return t; }
        if (c.format === 'pdf') { const t = await pdfText(c.path); if (t) return t; }
        if (KINDLE.has(c.format)) { const t = await mobiText(c.path); if (t) return t; }
      } catch { /* the next copy */ }
    }
    return '';
  }
  const savedCandidates = id => db.prepare('SELECT source, source_id, score, data FROM book_candidates WHERE book_id = ? ORDER BY score DESC LIMIT 15').all(id)
    .map(r => ({ ...parse(r.data, {}), source: r.source, sourceId: r.source_id }));
  // The records worth showing: same book (sure, or title and author agree), best first, at most 4 per source.
  // For a book waiting for review (loose): every possible match, so the AI can pick one.
  function evidenceOf(list, { loose = false } = {}) {
    const ok = list.filter(c => c && (c.sure || (loose ? (c.match?.score || 0) >= 0.5 : (c.match?.title >= 0.85 && c.match?.author >= 0.8))));
    const out = [], per = {};
    for (const c of ok.sort((a, b) => (b.sure ? 1 : 0) - (a.sure ? 1 : 0) || (b.match?.score || 0) - (a.match?.score || 0))) {
      per[c.source] = (per[c.source] || 0) + 1;
      if (per[c.source] <= 4 && out.length < 10) out.push(c);
    }
    return out;
  }
  const candLine = (c, i, isOwn = () => false) => [`C${i + 1}. ${SRC[c.source] || c.source}${c.sure ? ' (matched)' : ''}${isOwn(c) ? ' (same ISBN: this file\'s edition)' : ''}: "${c.title || '?'}${c.subtitle ? `: ${c.subtitle}` : ''}"`,
    (c.authors || []).map(a => a.name).join(', ') || null, c.firstPublished ? `first published ${String(c.firstPublished).slice(0, 10)}` : null,
    c.editionDate ? `edition ${String(c.editionDate).slice(0, 10)}` : null, c.publisher ? `publisher ${c.publisher}` : null, c.language ? `language ${c.language}` : null,
    c.pages ? `${c.pages} pages` : null, c.series?.length ? `series ${c.series.map(x => `${x.name}${x.position ? ` #${x.position}` : ''}`).join('; ')}` : null,
    c.isbn13 || c.matchedIsbn ? `ISBN ${c.matchedIsbn || c.isbn13}` : null, c.description && !STD.isPlaceholderDescription(c.description) ? `description: "${clip(c.description, 600)}"` : null].filter(Boolean).join(' · ');
  // The two lists, as the AI sees them: genres by kind, and each genre's tags; then the tags for any genre, and the
  // region and country tags (nonfiction only, 2026-12-01).
  const genreList = () => {
    const T = G.taxonomy();
    const tagsOf = g => T.tags.filter(t => t.genre === g).map(t => t.name);
    const lines = ['fiction', 'nonfiction'].map(k => `${k} genres: ${T.genres.filter(g => g.kind === k).map(g => `${g.name}${tagsOf(g.name).length ? ` [tags: ${tagsOf(g.name).join(', ')}]` : ''}`).join('; ')}`);
    const any = T.tags.filter(t => !t.genre && !t.group).map(t => t.name + (t.kind ? ` (${t.kind} only)` : ''));
    if (any.length) lines.push(`tags for any genre: ${any.join(', ')}`);
    for (const group of [...new Set(T.tags.filter(t => !t.genre && t.group).map(t => t.group))]) {
      const list = T.tags.filter(t => !t.genre && t.group === group);
      lines.push(`${group.toLowerCase()} tags (${list[0].kind ? `${list[0].kind} only` : 'fiction or nonfiction'}): ${list.map(t => t.name + (t.within ? ` [in ${t.within}]` : '')).join(', ')}`);
    }
    return lines.join('\n');
  };

  function recordBlock(id, b) {
    const f = L.facts(id) || {};
    const s = parse(b.field_sources, {});
    const at = k => (s[k] ? ` [from ${s[k] === 'file' ? 'the files' : SRC[s[k]] || s[k]}]` : '');
    const files = copiesOf(id).map(c => `${path.basename(path.dirname(c.path))}/${path.basename(c.path)}`);
    return [
      `title: ${b.title || '—'}${b.junk_title ? ' (a file name or placeholder, not the real title)' : ''}${at('title')}`,
      `subtitle: ${b.subtitle || '—'}${at('subtitle')}`,
      `authors: ${(f.authors || []).map(a => a.name + (a.role && a.role !== 'author' ? ` (${a.role})` : '')).join('; ') || '—'}${at('authors')}`,
      `series: ${f.series || '—'}${f.series && f.seriesIndex ? ` #${f.seriesIndex}` : ''}${at('series')}`,
      `firstPublished: ${b.first_published || '—'}${at('firstPublished')}`, `year (this edition): ${b.year || '—'}${at('year')}`,
      `publisher: ${b.publisher || '—'}${at('publisher')}`, `language: ${b.language || '—'}${at('language')}`, `pages: ${b.pages || '—'}${at('pages')}`,
      `isbn: ${b.isbn || '—'}${at('isbn')}`, `genres: ${parse(b.genres, []).join(', ') || '—'}`, `tags: ${parse(b.tags, []).join(', ') || '—'}`, `kind: ${b.kind || '—'}`, `audience: ${b.audience || '—'}`,
      `description: ${b.description ? `"${clip(b.description, 1200)}"` : '—'}${at('description')}`,
      `files: ${files.join(' · ') || '—'}`,
    ].join('\n');
  }

  function reviewPrompt(id, b, cands, text, { pick, isOwn = () => false }) {
    const parts = [`The record as it stands:\n${recordBlock(id, b)}`];
    parts.push(cands.length ? `Records the book sources returned (the same book; other editions too):\n${cands.map((c, i) => candLine(c, i, isOwn)).join('\n')}` : 'The book sources returned no records for it.');
    const names = copiesOf(id).map(c => path.basename(c.path));
    if (names.length) parts.push(`The book's file name${names.length === 1 ? '' : 's'} (named by its owner; may give this edition's publisher and year): ${names.join(' · ')}`);
    if (text) parts.push(`Text from the book's own file (its first pages, and its copyright page when that is further in; may be cut off):\n<<<\n${text}\n>>>`);
    // Genres and tags are the classifier's (classifier.js) while it classifies new books: not asked here (2026-12-02).
    const labels = !labelsByClassifier();
    if (labels) parts.push(`The genres and tags (names only from these lists):\n${genreList()}`);
    const ask = [
      '"changes": every field that is empty or wrong, with the right value and its evidence. Fields: title, subtitle, authors (list of names), series, seriesIndex, firstPublished (the year the work first came out, in any edition or country), year (this file\'s edition), publisher, language (2-letter code), pages, isbn. '
        + 'isbn, publisher, pages and year describe the edition of THIS file: give them only from the book\'s own pages (copyright page), its file name (evidence "file") or the record marked "same ISBN" — never from another edition; pages alone may come from a print record of the same publisher as this file (an ebook has no page count of its own). '
        + 'For firstPublished the earliest year any record or the pages show. A publisher\'s line (like "Very Short Introductions") is not a series, and its tagline ("A Very Short Introduction") is not a subtitle. '
        + 'A record may list several series, each with its own numbers: series and seriesIndex must be one name with its own number from one record, never a name from one list and a number from another; a reading order ("… (Chronological Order)") is not a series. Leave out fields that are right.',
      '"description": tidy the best description available: keep the publisher\'s text about the book; remove review quotes, praise and award lines, all-capital taglines, "about the author" and "about the series" text and links. '
        + 'action "clean" with "from" the record it came from (C1… or "current"); "write" only when no record and no current description exists: from the pages when they make clear what it is about ("from": "page"), else from what you know of this book ("from": "knowledge"; only when you are sure which book it is) — 2-4 plain, factual sentences, no spoilers, no praise; or "keep".',
      labels ? '"genres": 1 to 3 broad genres from the list, the main one first; "tags": up to 8 tags from the lists for what kind of book it is within them (subgenre, form; for nonfiction its topics and the region or country it is mainly about) — a tag\'s genre must be among the genres; ' +
      `${TAG_RULES} `
        + '"newTags": only when an important, well-known subgenre of this book is missing from the tag lists, up to 2 as {"name", "genre"} (an admin decides); usually []. '
        + 'Judge the book itself, not its catalogue subjects word for word. "kind" ("fiction"/"nonfiction"), "audience" ("adult"/"young adult"/"children").'
        : '"kind" ("fiction"/"nonfiction"), "audience" ("adult"/"young adult"/"children"); judge the book itself.',
    ];
    if (pick) ask.unshift('"pick": which record (C1, C2…) is this same book, or null if none is. confidence "sure" only when title and author clearly agree and nothing contradicts it; "likely" when probable.');
    if (unidentified(b)) ask.push('"identity": the real title, subtitle and authors as printed on the title page above, confidence "sure" only when printed plainly; null when the record is already right.');
    parts.push(`Answer:\n- ${ask.join('\n- ')}`);
    parts.push('Reply with JSON:\n{"pick": {"candidate": "C1", "confidence": "sure|likely|none", "reason": "…"} | null,\n'
      + ' "identity": {"title": "…", "subtitle": null, "authors": ["…"], "confidence": "sure|likely|unsure"} | null,\n'
      + ' "changes": [{"field": "firstPublished", "value": "2025", "evidence": ["page", "C3"], "reason": "…"}],\n'
      + ' "description": {"action": "keep|clean|write", "from": "C1|current|page", "text": "…"},\n'
      + (labels ? ' "genres": ["…"], "tags": ["…"], "newTags": [], ' : ' ') + '"kind": "fiction|nonfiction", "audience": "adult|young adult|children"}');
    return parts.join('\n\n');
  }

  function clean(a) {
    if (!a || typeof a !== 'object') return null;
    const s = v => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
    const conf = v => (CONF.has(v) ? v : 'unsure');
    const out = { changes: [] };
    if (a.pick && typeof a.pick === 'object') out.pick = { candidate: s(a.pick.candidate), confidence: conf(a.pick.confidence), reason: clip(a.pick.reason, 300) };
    if (a.identity && typeof a.identity === 'object' && s(a.identity.title)) {
      out.identity = { title: s(a.identity.title), subtitle: s(a.identity.subtitle), authors: (Array.isArray(a.identity.authors) ? a.identity.authors : []).map(s).filter(Boolean).slice(0, 6), confidence: conf(a.identity.confidence) };
    }
    for (const c of Array.isArray(a.changes) ? a.changes : []) {
      if (!c || !FIELDS.includes(c.field)) continue;
      const value = c.field === 'authors' ? (Array.isArray(c.value) ? c.value : [c.value]).map(s).filter(Boolean) : s(c.value);
      if (!value || (Array.isArray(value) && !value.length)) continue;
      out.changes.push({ field: c.field, value, evidence: (Array.isArray(c.evidence) ? c.evidence : [c.evidence]).map(s).filter(Boolean).slice(0, 6), reason: clip(c.reason, 240) });
    }
    if (a.description && typeof a.description === 'object') {
      const act = ['keep', 'clean', 'write'].includes(a.description.action) ? a.description.action : 'keep';
      out.description = { action: act, from: s(a.description.from), text: s(a.description.text) };   // from: C1… | current | page | knowledge
    }
    const T = G.taxonomy();
    const named = (list, of) => [...new Set((Array.isArray(list) ? list : []).map(s).map(n => n && of.get(n.toLowerCase())?.name).filter(Boolean))];
    out.genres = named(a.genres, T.genreOf).slice(0, G.MAX_GENRES);
    out.tags = named(a.tags, T.tagOf).slice(0, G.MAX_TAGS);
    out.newTags = (Array.isArray(a.newTags) ? a.newTags : []).filter(t => t && typeof t === 'object').map(t => ({ name: clip(s(t.name), 40), genre: T.genreOf.get(String(s(t.genre) || '').toLowerCase())?.name || null }))
      .filter(t => t.name && !T.tagOf.has(t.name.toLowerCase()) && !T.genreOf.has(t.name.toLowerCase())).slice(0, 2);
    out.kind = KINDS.has(a.kind) ? a.kind : null;
    out.audience = AUDIENCES.has(a.audience) ? a.audience : null;
    return out;
  }

  async function askAi(prompt, jobId, maxTokens = 2500) {
    const r = await ai.complete({ task: TASK, system: SYSTEM, prompt, maxTokens, thinking: 'off', source: 'books', jobId, timeout: 120000 });
    return { answer: clean(parseAnswer(r.text)), model: r.model, cost: callCost(r) || 0 };
  }

  // The record's current value of a field (book record names).
  function current(id, field) {
    const b = row(id), f = L.facts(id) || {};
    return { title: b.title, subtitle: b.subtitle, authors: (f.authors || []).map(a => a.name), series: f.series, seriesIndex: f.seriesIndex, firstPublished: b.first_published,
      year: b.year, publisher: b.publisher, language: b.language, pages: b.pages, isbn: b.isbn }[field];
  }
  const COL = { firstPublished: 'firstPublished', year: 'year', seriesIndex: 'series', authors: 'authors' };

  // The genres and tags to write from an answer: what changed, kept consistent (a tag brings its genre). A list an
  // admin edited (or locked) stays; the other is fitted to it. → { genres?: {value, was}, tags?: {value, was} }
  function labelsFor(b, answer, locked, srcOf) {
    // The classifier's labels (classifier.js, 2026-12-02) stand like an admin's: the enricher no longer changes them.
    const fixedG = locked.has('genres') || ['edit', 'classifier'].includes(srcOf.genres), fixedT = locked.has('tags') || ['edit', 'classifier'].includes(srcOf.tags);
    const oldG = parse(b.genres, []), oldT = parse(b.tags, []);
    if ((fixedG && fixedT) || (!answer.genres.length && !answer.tags.length)) return {};
    const T = G.taxonomy();
    let g = fixedG ? oldG : answer.genres.length ? answer.genres : oldG, t = fixedT ? oldT : answer.tags;
    if (fixedG) t = t.filter(n => { const p = T.tagOf.get(n.toLowerCase())?.genre; return !p || g.includes(p); });
    const out = G.settle(g, t);
    if (fixedG) out.genres = oldG;
    const r = {};
    if (!fixedG && out.genres.length && out.genres.join('|') !== oldG.join('|')) r.genres = { value: out.genres, was: oldG };
    if (!fixedT && out.tags.join('|') !== oldT.join('|')) r.tags = { value: out.tags, was: oldT };
    return r;
  }

  // ── Covers, no AI: other editions, Open Library by ISBN, Google's large image ──
  function coverList(b, cands) {
    const list = [];
    const add = (url, source) => { if (url && !list.some(x => x.url === url)) list.push({ url, source }); };
    for (const c of cands) { for (const u of c.coverUrls || []) add(u, c.source); add(c.coverUrl, c.source); }
    const isbns = [...new Set([b.isbn, ...db.prepare("SELECT value FROM book_identifiers WHERE book_id = ? AND scheme = 'isbn'").all(b.id).map(r => r.value),
      ...cands.flatMap(c => [c.matchedIsbn, c.isbn13])].filter(Boolean))].slice(0, 4);
    for (const i of isbns) add(`https://covers.openlibrary.org/b/isbn/${i}-L.jpg?default=false`, 'openlibrary');
    return list.slice(0, 12);
  }

  // ── Web search for what is still missing ─────────────────────────
  const webOn = () => { const v = getSetting('books_enricher_web'); if (v === '1') return true; if (v === '0') return false; return /^gemini:/.test(modelFor('web_lookup') || ''); };
  async function webFill(id, jobId, gaps) {
    const b = row(id), f = L.facts(id) || {};
    const who = (f.authors || []).map(a => a.name).join(', ');
    const asks = [gaps.firstPublished && 'the year it was first published (any edition or country)', gaps.series && 'whether it belongs to a series of novels, and its number in that series',
      gaps.cover && 'the web address (URL) of an image of its front cover on the publisher\'s or a library catalogue page'].filter(Boolean);
    const q = `the book "${b.title}${b.subtitle ? `: ${b.subtitle}` : ''}"${who ? ` by ${who}` : ''}${b.publisher ? ` (${b.publisher})` : ''}: ${asks.join('; ')}.`;
    const w = await webLookup.lookup(q, { detail: 'book', source: 'books', jobId, maxSources: 6 });
    let cost = w.cost || 0;
    if (!w.grounded || !w.notes) return { cost, found: {}, notes: null };
    const prompt = [`Notes from a web search about the book "${b.title}"${who ? ` by ${who}` : ''}:\n<<<\n${w.notes}\n>>>`,
      `Sources: ${w.sources.map(s => s.url).join(' · ') || '—'}`,
      'From these notes only, give: {"firstPublished": "YYYY" | null, "series": "name" | null, "seriesIndex": "n" | null, "coverUrl": "https://…jpg|png|webp" | null}. '
        + 'null for anything the notes do not state plainly. A publisher\'s line is not a series. Reply with that JSON only.'].join('\n\n');
    const r = await ai.complete({ task: TASK, prompt, maxTokens: 400, thinking: 'off', source: 'books', jobId, timeout: 60000 });
    cost += callCost(r) || 0;
    const a = parseAnswer(r.text) || {};
    const notes = `${w.notes}\n${w.sources.map(s => s.url).join('\n')}`;
    const found = {};
    const y = STD.validYear(a.firstPublished);
    if (gaps.firstPublished && y && new RegExp(`\\b${y}\\b`).test(w.notes)) found.firstPublished = y;
    if (gaps.series && typeof a.series === 'string' && a.series.trim() && N.titleKey(w.notes).includes(N.titleKey(a.series)) && !STD.isPublisherLine(a.series)) {
      found.series = STD.seriesName(a.series); found.seriesIndex = STD.position(a.seriesIndex);
    }
    if (gaps.cover && typeof a.coverUrl === 'string' && /^https:\/\/\S+\.(jpe?g|png|webp)(\?\S*)?$/i.test(a.coverUrl) && notes.includes(a.coverUrl)) found.coverUrl = a.coverUrl;
    return { cost, found, notes: clip(w.notes, 400), sources: w.sources.slice(0, 4) };
  }

  // ── One book ──────────────────────────────────────────────────────
  // reason: import (on its own, once) | backlog | manual. → { status, applied, suggestion, cost, answerId }
  async function enrichBook(id, { reason = 'manual', runId = null } = {}) {
    if (!row(id)) throw new Error('Book not found');
    const snap = snapshot(id);
    const applied = [], suggestion = {}, log = [];   // log: every proposed change and what became of it
    let cost = 0, model = null, answer = null, error = null, web = null;
    const jobId = crypto.randomUUID();
    const markAs = f => { if (!applied.includes(f)) applied.push(f); };
    try {
      // 1. Evidence: ask the sources again (cached answers); a book not settled yet takes a sure match.
      let lk = null;
      // A book looked up in the last fortnight (the overnight code pass, or Look up just before): its saved records
      // are the evidence, with no new requests (2026-11-27: the code pass and the AI pass are separate).
      const lookedAt = row(id).looked_up_at, saved = savedCandidates(id);
      const recent = lookedAt && saved.length && Date.parse(`${lookedAt.replace(' ', 'T')}Z`) > Date.now() - RECENT_LOOKUP_MS;
      if (!recent) try {
        lk = await L.lookup(id);
        if (lk.status === 'matched' && !['settled', 'edited'].includes(snap.book.metadata_status)) { await L.apply(id, lk.record, lk.from, { by: 'lookup' }); markAs('lookup'); }
        else if (lk.status === 'matched') {
          // A settled book: the fresh lookup refreshes only the fields a lookup (or the files) gave; what the AI,
          // the web or an admin set stays, and locked fields are never touched.
          const src = parse(snap.book.field_sources, {});
          const keyOf = k => ({ seriesIndex: 'series', lineIndex: 'line', coverUrl: 'cover', coverUrls: 'cover' }[k] || k);
          const refresh = Object.fromEntries(Object.entries(lk.record).filter(([k]) => k === 'identifiers' || !['assistant', 'web', 'edit', 'review'].includes(src[keyOf(k)])));
          if (refresh.coverUrl && snap.book.cover_file) { delete refresh.coverUrl; delete refresh.coverUrls; }
          const before = JSON.stringify(snapshot(id));
          await L.apply(id, refresh, lk.from, { by: 'lookup', keepStatus: true });
          if (JSON.stringify(snapshot(id)) !== before) { markAs('refresh'); log.push({ field: 'lookup', status: 'refreshed', reason: 'fields a lookup gave, from the fresh lookup' }); }
        }
      } catch (e) { log.push({ field: 'lookup', status: 'skipped', reason: e.message }); }
      let b = row(id);
      const loose = ['review', 'none'].includes(b.metadata_status);
      const cands = evidenceOf(lk && lk.status !== 'unavailable' ? Object.values(lk.bySource).flatMap(s => s.candidates || []) : recent ? saved : savedCandidates(id), { loose });
      const text = await bookText(id);
      const fileNames = copiesOf(id).map(c => path.basename(c.path)).join(' ');
      // The book's own ISBNs: printed in it or in its file names, or one a lookup took from the files (not one an
      // earlier review borrowed). A record is this file's edition only when it carries one of them.
      const srcIsbn = parse(b.field_sources, {}).isbn;
      const own = new Set([...STD.isbnsInText(`${text} ${fileNames}`).map(STD.isbn13), ...(b.isbn && !['assistant', 'web'].includes(srcIsbn) ? [STD.isbn13(b.isbn)] : [])].filter(Boolean));
      const ownEdition = c => [...own].some(i => candHolds(c, 'isbn', i));

      // 2. A cover from other editions, when the book has none.
      if (needsOf(b).cover && !parse(b.locked, []).includes('cover')) {
        await L.apply(id, { coverUrls: coverList(b, cands) }, {}, { by: 'assistant', keepStatus: true });
        if (row(id).cover_file) markAs('cover');
      }
      if (!aiReady()) throw new Error('No AI key for the Book Enricher\'s model (Settings › AI)');

      // 3. The review.
      const pick = ['review', 'none'].includes(b.metadata_status) && cands.length > 0;
      const q = await askAi(reviewPrompt(id, b, cands, text, { pick, isOwn: ownEdition }), jobId);
      answer = q.answer; model = q.model; cost += q.cost;
      if (!answer) throw new Error('The AI\'s reply could not be read');
      const label = l => cands[Number(String(l).replace(/\D/g, '')) - 1] || null;

      // A record for a book waiting for review.
      if (pick && answer.pick?.candidate) {
        const c = label(answer.pick.candidate);
        if (c && answer.pick.confidence === 'sure') {
          const full = fill(c, await L.sources[c.source]?.details(c).catch(() => null));
          const { record, from } = merge(L.facts(id), [{ ...full, match: c.match || {}, sure: true }]);
          await L.apply(id, record, from, { by: 'assistant' });
          markAs('pick');
        } else if (c && answer.pick.confidence === 'likely') suggestion.pick = { source: c.source, sourceId: c.sourceId, title: c.title, authors: (c.authors || []).map(a => a.name), reason: answer.pick.reason };
      }
      // A book known only by a file name: its title page.
      b = row(id);
      if (answer.identity && unidentified(b)) {
        const idn = answer.identity;
        const same = N.titleKey(idn.title) === N.titleKey(b.title) && (!idn.subtitle || N.titleKey(idn.subtitle) === N.titleKey(b.subtitle));
        if (!same && idn.confidence === 'sure' && pageHolds(`${text} ${fileNames}`, 'title', idn.title)) {
          await L.apply(id, { title: idn.title, ...(idn.subtitle ? { subtitle: idn.subtitle } : {}), ...(idn.authors.length && pageHolds(text, 'authors', idn.authors) ? { authors: idn.authors.map(name => ({ name, role: 'author' })) } : {}) },
            {}, { by: 'assistant', keepStatus: true });
          markAs('identity');
          // Ask the sources again with the real title.
          try { const r = await L.lookup(id); if (r.status === 'matched') { await L.apply(id, r.record, r.from, { by: 'lookup' }); markAs('lookup'); } } catch { /* keep the identity */ }
        } else if (!same && idn.confidence !== 'unsure') suggestion.identity = idn;
      }

      // Field by field: fill and correct, only with checked evidence.
      b = row(id);
      const locked = new Set(parse(b.locked, [])), srcOf = parse(b.field_sources, {});
      const rec = {};
      let editionFrom = null, lineFromSeries = false;
      // Pages last: a page count may come from the print edition of the same publisher (below), once the
      // publisher is settled.
      const ordered = [...answer.changes].sort((x, y) => (x.field === 'pages') - (y.field === 'pages'));
      for (const ch of ordered) {
        const field = ch.field, col = COL[field] || field;
        if (locked.has(col) || (field === 'seriesIndex' && locked.has('series'))) { log.push({ ...ch, status: 'locked' }); continue; }
        // The language read from the book's own text (textLanguage.js) is not the AI's to change (2026-12-01).
        if (field === 'language' && srcOf.language === 'text') { log.push({ ...ch, status: 'rejected', why: 'the language was read from the book\'s own text' }); continue; }
        // A publisher's line given as the series (2026-11-27: China and the Great War's "Studies in the Social and
        // Cultural History of Modern Warfare", from its series page): it becomes the book's line, on the same evidence.
        if (field === 'series' && STD.isPublisherLine(ch.value)) {
          const name = STD.seriesName(ch.value), had = row(id).line;
          if (locked.has('line')) { log.push({ ...ch, field: 'line', status: 'locked' }); continue; }
          if (had && N.titleKey(had) === N.titleKey(name)) continue;   // already the line
          const held = (ch.evidence.some(e => /^page$/i.test(e)) && pageHolds(text, 'series', ch.value)) || ch.evidence.map(label).some(c => c && candHolds(c, 'series', ch.value));
          if (!held) { log.push({ ...ch, field: 'line', status: 'rejected', why: 'no record or page holds it' }); continue; }
          if (had && !['file', undefined].includes(srcOf.line)) { log.push({ ...ch, field: 'line', status: 'rejected', why: `the book's line is already ${had}` }); continue; }
          rec.line = name; lineFromSeries = true;
          log.push({ ...ch, field: 'line', was: had || null, status: had ? 'corrected' : 'filled', why: 'a publisher\'s line, not a series' });
          markAs('line'); continue;
        }
        // The series comes from the matched records (series.js keeps all of them, each with its own number): the AI
        // fills a series only for a book that has none from a lookup (2026-11-27, user: tighten the AI review).
        if ((field === 'series' || field === 'seriesIndex') && LOOKED_UP.has(srcOf.series) && L.facts(id)?.series) {
          log.push({ ...ch, status: 'rejected', why: 'the series comes from the matched records' }); continue;
        }
        if (field === 'subtitle' && STD.lineFromSubtitle(ch.value)) { log.push({ ...ch, status: 'rejected', why: 'a publisher\'s line, not a subtitle' }); continue; }
        const now = current(id, field);
        if (norm(field, now) != null && norm(field, now) === norm(field, ch.value)) continue;   // already right
        // The file name counts as the book's own (2026-11-27: "…-2009-Derecho-Internacional-Mexico-Porrua.pdf" named
        // its publisher and year, and the review rejected Porrúa as another edition's).
        const inFileName = ['publisher', 'year', 'firstPublished'].includes(field) && pageHolds(fileNames, field, ch.value);
        const onPage = inFileName || (ch.evidence.some(e => /^(page|file)$/i.test(e)) && pageHolds(field === 'isbn' ? `${text} ${fileNames}` : text, field, ch.value));
        // Edition facts (2026-11-26, after Dark Agent got a US ISBN, a New Zealand publisher and a third edition's page
        // count): only from the book's own pages, or from the record of the book's own edition (its ISBN), and all
        // from that one record. An ISBN is never taken from a record.
        const edition = EDITION.has(field);
        if (field === 'isbn' && !onPage) { log.push({ ...ch, status: 'rejected', why: 'an ISBN only from the book\'s own pages or file name' }); continue; }
        // An ebook has no page count of its own: its print twin's counts, the record of the same publisher as this
        // file's (confirmed by its pages or its own record) (2026-11-27: Dark Agent's Tor UK record, 618 pages).
        const pub = rec.publisher || (['file', 'assistant', 'edit'].includes(srcOf.publisher) ? b.publisher : null);
        const twin = c => field === 'pages' && pub && samePublisher(c.publisher, pub);
        const usable = c => c && candHolds(c, field, ch.value) && (!edition || twin(c) || (ownEdition(c) && (!editionFrom || editionFrom === c)));
        const backing = ch.evidence.map(label).filter(usable);
        const backers = new Set(backing.map(c => c.source));
        if (edition && !onPage && !backing.length) { log.push({ ...ch, status: 'rejected', why: 'another edition\'s, not this file\'s' }); continue; }
        if (edition && !onPage && field !== 'pages') editionFrom = backing[0];
        const empty = norm(field, now) == null;
        const ok = empty ? (onPage || backers.size >= 1) : (onPage || backers.size >= 2 || (backers.size >= 1 && WEAK.has(srcOf[col])));
        if (!onPage && !backers.size) { log.push({ ...ch, status: 'rejected', why: 'no record or page holds it' }); continue; }
        if (!ok) { (suggestion.changes = suggestion.changes || {})[field] = { value: ch.value, evidence: ch.evidence, reason: ch.reason, was: now ?? null }; log.push({ ...ch, status: 'suggested' }); continue; }
        if (field === 'authors') rec.authors = ch.value.map(name => ({ name, role: 'author' }));
        else if (field === 'series') rec.series = STD.seriesName(ch.value);
        else if (field === 'seriesIndex') rec.seriesIndex = STD.position(ch.value);
        else if (field === 'firstPublished' || field === 'year' || field === 'pages') rec[field] = norm(field, ch.value);
        else if (field === 'isbn') rec.isbn = STD.isbn13(ch.value);
        else if (field === 'language') rec.language = STD.language(ch.value);
        else rec[field] = String(ch.value);
        log.push({ ...ch, was: now ?? null, status: empty ? 'filled' : 'corrected' });
        markAs(field);
      }
      // A number given with a series that was a line is the line's number; a number with no series at all (the
      // book has a line and no series) is the line's too.
      if (rec.seriesIndex != null && !rec.series && (lineFromSeries || (!L.facts(id)?.series && row(id).line))) {
        if (!rec.line) rec.line = row(id).line;
        rec.lineIndex = rec.seriesIndex; delete rec.seriesIndex;
        const i = applied.indexOf('seriesIndex'); if (i >= 0) applied.splice(i, 1, 'line');
      }
      if (rec.line && rec.lineIndex === undefined) rec.lineIndex = lineFromSeries ? null : row(id).line_index;
      if (rec.seriesIndex && !rec.series) rec.series = L.facts(id)?.series || undefined;
      if (rec.series && rec.seriesIndex === undefined) rec.seriesIndex = L.facts(id)?.seriesIndex ?? null;
      if (rec.series === undefined) delete rec.series;
      // A series and its number from one entry of one record (or a series with no number the record gives none for).
      if (rec.series !== undefined && rec.series && (applied.includes('series') || applied.includes('seriesIndex'))) {
        const held = seriesPairHeld(cands, rec.series, rec.seriesIndex);
        if (held) rec.seriesIndex = STD.position(held.position);
        else if (rec.seriesIndex == null && pageHolds(text, 'series', rec.series)) { /* named on the book's own pages, with no number */ }
        else {
          const how = `${rec.series}${rec.seriesIndex ? ` #${rec.seriesIndex}` : ''}`;
          log.push({ field: 'series', value: how, status: 'rejected', why: 'no record lists this series with this number' });
          delete rec.series; delete rec.seriesIndex;
          for (const f of ['series', 'seriesIndex']) { const i = applied.indexOf(f); if (i >= 0) applied.splice(i, 1); }
        }
      }

      // The description: tidied from a record (or the current one), or written from the pages when there is none anywhere.
      const d = answer.description;
      if (d && d.text && d.text.length >= 80 && d.action !== 'keep' && !locked.has('description')) {
        const fromC = d.from && /^c\d+$/i.test(d.from) ? label(d.from) : null;
        // The words are checked against the description it names, the book's own and every record's: the AI names
        // the wrong record now and then (2026-11-27: Dark Agent's tidy of Google's text said "C1", Hardcover's).
        // A real description: not a placeholder, and more than a line (Open Library's "history  the international law").
        const real = v => v && !STD.isPlaceholderDescription(v) && String(v).trim().length >= 80;
        const texts = [fromC?.description, b.description, ...cands.map(c => c.description)].filter(real);
        const source = texts.length ? texts.reduce((best, t) => (overlap(d.text, t) > overlap(d.text, best) ? t : best)) : null;
        if (d.action === 'clean' && source && overlap(d.text, source) >= 0.8 && N.titleKey(d.text) !== N.titleKey(b.description)) { rec.description = d.text.slice(0, 3000); markAs('description'); log.push({ field: 'description', status: 'tidied', from: d.from }); }
        // No record has a real description ("Publisher Description" is none, 2026-11-27): one written from the pages,
        // or the book's own blurb taken word for word from them (the AI may call that a tidy).
        else if (!real(b.description) && !cands.some(c => real(c.description)) && text.length > 400 && (d.action === 'write' || overlap(d.text, text) >= 0.8)) {
          rec.description = d.text.slice(0, 1500); markAs('description'); log.push({ field: 'description', status: overlap(d.text, text) >= 0.8 ? 'taken from the book\'s pages' : 'written from the pages' });
        }
        // Nothing anywhere and no pages to read: written from what the AI knows of the book (user, 2026-11-27: "okay
        // that it falls back to writing a description from memory"), only for a book whose identity is settled.
        // (A "tidy" whose words are in no record is the same thing: the AI wrote it. 2026-11-27, Derecho internacional.)
        else if (['write', 'clean'].includes(d.action) && !real(b.description) && !cands.some(c => real(c.description)) && ['settled', 'edited'].includes(b.metadata_status) && !unidentified(b)) {
          rec.description = d.text.slice(0, 1200); markAs('description'); log.push({ field: 'description', status: 'written by the AI from what it knows of the book' });
        }
        // A description the review already tidied is not tidied again: no "rejected" line for that (2026-11-27).
        else if (!(d.action === 'clean' && srcOf.description === 'assistant')) log.push({ field: 'description', status: 'rejected', why: d.action === 'clean' ? 'not the source\'s own words' : 'a source has one, or no pages to read' });
      }
      // Genres and tags: the AI's (from the lists) are the final ones over the word-matching of the lookup (user,
      // 2026-11-26), unless an admin set them. New tags it proposes wait for an admin (Metadata review).
      const labels = labelsByClassifier() ? {} : labelsFor(b, answer, locked, srcOf);
      for (const k of ['genres', 'tags']) if (labels[k]) { rec[k] = labels[k].value; markAs(k); log.push({ field: k, value: labels[k].value, was: labels[k].was, status: labels[k].was.length ? 'corrected' : 'filled' }); }
      if (answer.newTags.length && !labelsByClassifier()) suggestion.tags = answer.newTags;
      if (!b.kind && answer.kind && !locked.has('kind')) { rec.kind = answer.kind; markAs('kind'); }
      if (!b.audience && answer.audience && !locked.has('audience')) { rec.audience = answer.audience; markAs('audience'); }
      if (Object.keys(rec).length) await L.apply(id, rec, {}, { by: 'assistant', keepStatus: true });

      // 4. The web, for what is still missing.
      b = row(id);
      const gaps = needsOf(b);
      const want = { firstPublished: gaps.firstPublished && !locked.has('firstPublished'), series: gaps.series && !locked.has('series'), cover: gaps.cover && !locked.has('cover') };
      if (webLookup && webOn() && (want.firstPublished || want.series || want.cover)) {
        try {
          web = await webFill(id, jobId, want);
          cost += web.cost;
          const wf = web.found, wrec = {};
          if (wf.firstPublished) { wrec.firstPublished = wf.firstPublished; markAs('firstPublished'); log.push({ field: 'firstPublished', value: wf.firstPublished, status: 'filled from the web' }); }
          if (wf.series) { wrec.series = wf.series; wrec.seriesIndex = wf.seriesIndex; markAs('series'); log.push({ field: 'series', value: `${wf.series}${wf.seriesIndex ? ` #${wf.seriesIndex}` : ''}`, status: 'filled from the web' }); }
          if (Object.keys(wrec).length) await L.apply(id, wrec, Object.fromEntries(Object.keys(wrec).map(k => [k, 'web'])), { by: 'assistant', keepStatus: true });
          if (wf.coverUrl) { await L.apply(id, { coverUrls: [{ url: wf.coverUrl, source: 'web' }] }, {}, { by: 'assistant', keepStatus: true }); if (row(id).cover_file) { markAs('cover'); log.push({ field: 'cover', status: 'found on the web' }); } }
        } catch (e) { log.push({ field: 'web', status: 'skipped', reason: e.message }); }
      }
      return finish(applied.length ? 'applied' : Object.keys(suggestion).length ? 'suggested' : 'nothing');
    } catch (e) {
      error = e.message;
      if (applied.length) { try { restore(id, snap); } catch { /* keep what is there */ } }
      return finish('failed');
    }

    function finish(status) {
      db.prepare("UPDATE books SET ai_enriched_at = datetime('now'), ai_version = ? WHERE id = ?").run(status === 'failed' ? null : REVIEW_VERSION, id);
      const stored = answer ? { ...answer, log, ...(web ? { web: { notes: web.notes, sources: web.sources } } : {}) } : (log.length ? { log } : null);
      const info = db.prepare(`INSERT INTO book_ai_answers (book_id, run_id, job_id, kind, reason, model, answer, applied, suggestion, snapshot, status, cost, error)
        VALUES (?, ?, ?, 'enrich', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, runId, jobId, reason, model, stored ? JSON.stringify(stored) : null, JSON.stringify(status === 'failed' ? [] : applied),
        Object.keys(suggestion).length ? JSON.stringify(suggestion) : null, status === 'applied' ? JSON.stringify(snap) : null, status, cost || null, error);
      logger?.info?.('books-enricher', `Book enricher: "${snap.book?.title}" ${status}`, { id, applied, suggested: Object.keys(suggestion), error: error || undefined });
      return { status, applied: status === 'failed' ? [] : applied, suggestion, cost, answerId: Number(info.lastInsertRowid), jobId, error, log };
    }
  }

  // ── Genres retag (Library care › Genres): up to 4 genres from the list for a book, from its record ──
  async function retagBook(id, { runId = null } = {}) {
    const b = row(id);
    if (!b) throw new Error('Book not found');
    const snap = snapshot(id), jobId = crypto.randomUUID();
    let cost = 0, model = null, answer = null, error = null, status = 'nothing';
    try {
      if (!aiReady()) throw new Error('No AI key for the Book Enricher\'s model (Settings › AI)');
      const prompt = [`A book in the library:\n${recordBlock(id, b)}`,
        `The genres and tags:\n${genreList()}`,
        `Choose 1 to 3 broad genres from the list for this book (the main one first) and up to 8 tags from the lists (a tag's genre must be among the genres), and say whether it is fiction or nonfiction and who it is for. ${TAG_RULES}`,
        'Reply with JSON: {"genres": ["…"], "tags": ["…"], "kind": "fiction" | "nonfiction", "audience": "adult" | "young adult" | "children"}'].join('\n\n');
      const r = await ai.complete({ task: TASK, prompt, maxTokens: 400, thinking: 'off', source: 'books', jobId, timeout: 60000 });
      answer = clean(parseAnswer(r.text)); model = r.model; cost = callCost(r) || 0;
      if (!answer) throw new Error('The AI\'s reply could not be read');
      const labels = labelsFor(b, answer, new Set(parse(b.locked, [])), parse(b.field_sources, {}));
      if (labels.genres || labels.tags) {
        await L.apply(id, { ...(labels.genres ? { genres: labels.genres.value } : {}), ...(labels.tags ? { tags: labels.tags.value } : {}), ...(answer.kind && !parse(b.locked, []).includes('kind') ? { kind: answer.kind } : {}),
          ...(answer.audience && !b.audience ? { audience: answer.audience } : {}) }, {}, { by: 'assistant', keepStatus: true });
        status = 'applied';
      }
      db.prepare('UPDATE books SET genre_version = ? WHERE id = ?').run(G.genreVersion(), id);
    } catch (e) { error = e.message; status = 'failed'; }
    const info = db.prepare(`INSERT INTO book_ai_answers (book_id, run_id, job_id, kind, reason, model, answer, applied, snapshot, status, cost, error)
      VALUES (?, ?, ?, 'genres', 'backlog', ?, ?, ?, ?, ?, ?, ?)`).run(id, runId, jobId, model, answer ? JSON.stringify({ genres: answer.genres, tags: answer.tags, kind: answer.kind, audience: answer.audience }) : null,
      JSON.stringify(status === 'applied' ? ['genres'] : []), status === 'applied' ? JSON.stringify(snap) : null, status, cost || null, error);
    return { status, applied: status === 'applied' ? ['genres'] : [], cost, answerId: Number(info.lastInsertRowid), jobId, error };
  }

  // ── Runs: one at a time, in the background, with Stop ──────────────
  let job = null;
  const busy = () => !!job?.running;
  function aiRunOf(jobId) { try { return db.prepare('SELECT run_id FROM ai_calls WHERE job_id = ? AND run_id IS NOT NULL LIMIT 1').get(jobId)?.run_id || null; } catch { return null; } }
  async function run(ids, { kind = 'enrich', reason = 'backlog', label = null, userId = null } = {}) {
    if (busy()) throw new Error('The book enricher is already running');
    if (!aiReady()) throw new Error('No AI key for the Book Enricher\'s model (Settings › AI)');
    const runId = crypto.randomUUID();
    job = { running: true, kind, reason, runId, aiRunId: null, total: ids.length, done: 0, applied: 0, suggested: 0, nothing: 0, failed: 0, cost: 0, errors: [], current: null, stop: false,
      startedAt: new Date().toISOString(), finishedAt: null };
    const work = async () => {
      for (const id of ids) {
        if (job.stop) break;
        job.current = row(id)?.title || id;
        try {
          const r = kind === 'genres' ? await retagBook(id, { runId }) : await enrichBook(id, { reason, runId });
          job[r.status === 'applied' ? 'applied' : r.status === 'suggested' ? 'suggested' : r.status === 'failed' ? 'failed' : 'nothing']++;
          job.cost += r.cost || 0;
          if (r.error && job.errors.length < 50) job.errors.push(`${job.current}: ${r.error}`);
          if (!job.aiRunId && r.cost) job.aiRunId = aiRunOf(r.jobId);
          if (job.failed >= 3 && !job.applied && !job.suggested && !job.nothing) { job.errors.push('Stopped after 3 failures in a row.'); break; }
        } catch (e) { job.failed++; if (job.errors.length < 50) job.errors.push(`${job.current}: ${e.message}`); }
        job.done++;
      }
    };
    const label2 = label || (kind === 'genres' ? `Book genres retag: ${ids.length} book${ids.length === 1 ? '' : 's'}` : `Book enricher (${reason}): ${ids.length} book${ids.length === 1 ? '' : 's'}`);
    try { await (ai.run ? ai.run({ label: label2, userId }, work) : work()); }
    finally {
      Object.assign(job, { running: false, current: null, finishedAt: new Date().toISOString() });
      logger?.info?.('books-enricher', `${label2} finished`, { applied: job.applied, suggested: job.suggested, nothing: job.nothing, failed: job.failed, cost: Math.round(job.cost * 10000) / 100 + '¢' });
      // The books it changed are written when writing is on (metadataRoutes.js; 2026-11-27: a whole-library run
      // finished after the lookup run had written, and 294 books' files kept the lookup's record).
      if (afterRun && job.applied) { try { afterRun(job); } catch (e) { logger?.warn?.('books-enricher', 'After the run', e.message); } }
    }
    return job;
  }
  const stop = () => { if (job) job.stop = true; return job; };

  // ── The backlog: never reviewed, or reviewed by an older version (both only on a click) ──
  function perBook(kind = 'enrich') {
    const r = db.prepare("SELECT AVG(cost) AS c, COUNT(*) AS n FROM (SELECT cost FROM book_ai_answers WHERE kind = ? AND cost > 0 AND (kind = 'genres' OR answer LIKE '%\"log\"%') ORDER BY id DESC LIMIT 50)").get(kind);
    if (r?.n >= 10) return r.c;
    const model = modelFor(TASK);
    return model ? estimateCost(model, kind === 'genres' ? { input_tokens: 900, output_tokens: 60 } : { input_tokens: 5000, output_tokens: 700 }) || 0 : 0;
  }
  function backlog({ all = false } = {}) {
    const ids = db.prepare(`SELECT id FROM books WHERE ${all ? '1' : 'ai_enriched_at IS NULL OR COALESCE(ai_version, 1) < ?'} ORDER BY sort_title`).all(...(all ? [] : [REVIEW_VERSION])).map(r => r.id);
    const counts = { never: 0, older: 0, pick: 0, identify: 0, genres: 0, description: 0, cover: 0, firstPublished: 0 };
    for (const id of ids) {
      const b = row(id), n = needsOf(b);
      if (!b.ai_enriched_at) counts.never++; else counts.older++;
      for (const k of ['pick', 'identify', 'genres', 'description', 'cover', 'firstPublished']) if (n[k]) counts[k]++;
    }
    return { ids, total: ids.length, counts, perBook: perBook('enrich'), reviewed: db.prepare('SELECT COUNT(*) AS n FROM books WHERE ai_version >= ?').get(REVIEW_VERSION).n };
  }
  const genresPending = () => db.prepare('SELECT id FROM books WHERE genre_version IS NULL OR genre_version <> ? ORDER BY sort_title').all(G.genreVersion()).map(r => r.id);

  // New imports (on their own, once): books added since the enricher first saw the library.
  function sinceMark() {
    let since = getSetting('books_enricher_since');
    if (!since) { since = db.prepare("SELECT datetime('now') AS t").get().t; setSetting('books_enricher_since', since); return null; }
    return since;
  }
  function newImports() {
    const since = sinceMark();
    if (!since) return [];   // the first time: everything already there is backlog
    return db.prepare('SELECT id FROM books WHERE ai_enriched_at IS NULL AND created_at > ? ORDER BY created_at').all(since).map(r => r.id);
  }

  // ── Undo, accept, dismiss ─────────────────────────────────────────
  function undoAnswer(answerId) {
    const a = db.prepare('SELECT * FROM book_ai_answers WHERE id = ?').get(answerId);
    if (!a) throw new Error('Answer not found');
    if (a.status !== 'applied' && a.status !== 'accepted') return false;
    const snap = parse(a.snapshot, null);
    if (!snap?.book) return false;
    // Undo puts back the book as it was before this review. Once a lookup, an Apply or a reset has changed the
    // book since, that would bring back older data over the newer (2026-11-27: Dark Agent's review from before a
    // reset was undone after the new lookup, and its ISBN and publisher from the files went with it).
    const later = db.prepare("SELECT looked_up_at FROM books WHERE id = ?").get(a.book_id)?.looked_up_at;
    if (later && a.asked_at && later > a.asked_at) throw new Error('The book has been looked up since this review; Undo would bring back older data. Review it again instead.');
    restore(a.book_id, snap);
    db.prepare("UPDATE book_ai_answers SET status = 'undone' WHERE id = ?").run(answerId);
    return true;
  }
  function undoRun(runId) {
    const rows = db.prepare("SELECT id FROM book_ai_answers WHERE run_id = ? AND status IN ('applied', 'accepted') ORDER BY id DESC").all(runId);
    let n = 0;
    for (const r of rows) { try { if (undoAnswer(r.id)) n++; } catch { /* changed since: left as it is */ } }
    logger?.info?.('books-enricher', 'Book enricher run undone', { run: runId, books: n });
    return n;
  }
  // A suggestion taken by an admin (Metadata review): part = pick | identity | change:<field>.
  async function accept(answerId, part) {
    const a = db.prepare('SELECT * FROM book_ai_answers WHERE id = ?').get(answerId);
    if (!a) throw new Error('Answer not found');
    const sug = parse(a.suggestion, {});
    const snap = snapshot(a.book_id);
    if (part === 'pick' && sug.pick) {
      const c = savedCandidates(a.book_id).find(x => x.source === sug.pick.source && String(x.sourceId) === String(sug.pick.sourceId));
      if (!c) throw new Error('That record is no longer there; look the book up again');
      const full = fill(c, await L.sources[c.source]?.details(c).catch(() => null));
      const { record, from } = merge(L.facts(a.book_id), [{ ...full, match: c.match || {}, sure: true }]);
      await L.apply(a.book_id, record, from, { by: 'assistant' });
      delete sug.pick;
    } else if (part === 'identity' && sug.identity) {
      const i = sug.identity;
      await L.apply(a.book_id, { title: i.title, ...(i.subtitle ? { subtitle: i.subtitle } : {}), ...(i.authors?.length ? { authors: i.authors.map(name => ({ name, role: 'author' })) } : {}) },
        {}, { by: 'assistant', keepStatus: true });
      delete sug.identity;
    } else if (part.startsWith('change:') && sug.changes?.[part.slice(7)]) {
      const field = part.slice(7), v = sug.changes[field].value;
      // A series is taken with its own number from one record entry (series.js, 2026-11-27); older suggestions that
      // paired one list's name with another's number are refused.
      let pair = null;
      if (field === 'series' || field === 'seriesIndex') {
        const f = L.facts(a.book_id), src = parse(db.prepare('SELECT field_sources FROM books WHERE id = ?').get(a.book_id)?.field_sources, {}).series;
        if (f?.series && LOOKED_UP.has(src)) throw new Error('The series comes from the matched records; edit it on the book\'s metadata page to change it');
        pair = seriesPairHeld(savedCandidates(a.book_id), field === 'series' ? v : f?.series, field === 'series' ? null : v);
        if (!pair) throw new Error('No record lists this series with this number; the series stays as the records give it');
      }
      const rec = field === 'authors' ? { authors: (Array.isArray(v) ? v : [v]).map(name => ({ name, role: 'author' })) }
        : pair ? { series: STD.seriesName(pair.name), seriesIndex: STD.position(pair.position) }
        : { [field]: ['firstPublished', 'year', 'pages'].includes(field) ? norm(field, v) : field === 'isbn' ? STD.isbn13(v) : field === 'language' ? STD.language(v) : String(v) };
      await L.apply(a.book_id, rec, {}, { by: 'assistant', keepStatus: true });
      delete sug.changes[field];
      if (!Object.keys(sug.changes).length) delete sug.changes;
    } else if (part.startsWith('tag:') && (sug.tags || []).some(t => t.name === part.slice(4))) {
      // A new tag the AI proposed: onto the tag list, and onto this book.
      const t = sug.tags.find(x => x.name === part.slice(4));
      const T = G.lists();
      if (!T.tags.some(x => x.name.toLowerCase() === t.name.toLowerCase())) G.saveLists(db, setSetting, { genres: T.genres, tags: [...T.tags, { id: t.name, name: t.name, genre: t.genre, words: [] }] });
      const b = row(a.book_id), out = G.settle(parse(b.genres, []), [...parse(b.tags, []), t.name]);
      await L.apply(a.book_id, { genres: out.genres, tags: out.tags }, {}, { by: 'assistant', keepStatus: true });
      sug.tags = sug.tags.filter(x => x !== t);
      if (!sug.tags.length) delete sug.tags;
    } else throw new Error('Nothing to accept');
    db.prepare(`INSERT INTO book_ai_answers (book_id, run_id, job_id, kind, reason, model, answer, applied, snapshot, status) VALUES (?, ?, ?, 'enrich', 'accepted', ?, ?, ?, ?, 'accepted')`)
      .run(a.book_id, a.run_id, a.job_id, a.model, null, JSON.stringify([part.replace(/^(change|tag):/, '')]), JSON.stringify(snap));
    const left = Object.keys(sug).length;
    db.prepare('UPDATE book_ai_answers SET suggestion = ?, status = ? WHERE id = ?').run(left ? JSON.stringify(sug) : null, left ? a.status : 'accepted', answerId);
    return true;
  }
  function dismiss(answerId, part) {
    const a = db.prepare('SELECT suggestion, status FROM book_ai_answers WHERE id = ?').get(answerId);
    if (!a) throw new Error('Answer not found');
    const sug = parse(a.suggestion, {});
    if (!part) for (const k of Object.keys(sug)) delete sug[k];
    else if (part.startsWith('change:')) { if (sug.changes) delete sug.changes[part.slice(7)]; if (sug.changes && !Object.keys(sug.changes).length) delete sug.changes; }
    else if (part.startsWith('tag:')) { sug.tags = (sug.tags || []).filter(t => t.name !== part.slice(4)); if (!sug.tags.length) delete sug.tags; }
    else delete sug[part];
    const left = Object.keys(sug).length;
    db.prepare('UPDATE book_ai_answers SET suggestion = ?, status = ? WHERE id = ?').run(left ? JSON.stringify(sug) : null, left ? a.status : 'dismissed', answerId);
  }
  // The latest answers about a book (Metadata page) and the suggestions waiting (Metadata review).
  function answersOf(bookId, limit = 5) {
    // Reviews from before a reset are history only (status 'reset'): not shown, not undoable.
    return db.prepare("SELECT a.*, b.looked_up_at FROM book_ai_answers a JOIN books b ON b.id = a.book_id WHERE a.book_id = ? AND a.status <> 'reset' ORDER BY a.id DESC LIMIT ?").all(bookId, limit).map(viewOf);
  }
  function suggestions() {
    return db.prepare("SELECT a.*, b.title FROM book_ai_answers a JOIN books b ON b.id = a.book_id WHERE a.suggestion IS NOT NULL AND a.status = 'suggested' ORDER BY a.id DESC LIMIT 300").all().map(viewOf);
  }
  const viewOf = a => {
    const ans = parse(a.answer, null);
    return { id: a.id, bookId: a.book_id, title: a.title, runId: a.run_id, jobId: a.job_id, kind: a.kind, reason: a.reason, model: a.model ? modelName(a.model) : null, at: a.asked_at,
      status: a.status, applied: parse(a.applied, []), suggestion: parse(a.suggestion, null), log: ans?.log || [], web: ans?.web || null, cost: a.cost, error: a.error,
      undoable: !!a.snapshot && ['applied', 'accepted'].includes(a.status) && !(a.looked_up_at && a.asked_at && a.looked_up_at > a.asked_at) };
  };
  function runs(limit = 8) {
    return db.prepare(`SELECT run_id, MIN(asked_at) AS at, COUNT(*) AS books, SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) AS applied, SUM(CASE WHEN status = 'suggested' THEN 1 ELSE 0 END) AS suggested,
      SUM(CASE WHEN status = 'undone' THEN 1 ELSE 0 END) AS undone, SUM(COALESCE(cost, 0)) AS cost, MAX(kind) AS kind, MAX(reason) AS reason, MAX(job_id) AS job_id
      FROM book_ai_answers WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY at DESC LIMIT ?`).all(limit)
      .map(r => ({ runId: r.run_id, at: r.at, books: r.books, applied: r.applied, suggested: r.suggested, undone: r.undone, cost: r.cost, kind: r.kind, reason: r.reason, aiRunId: aiRunOf(r.job_id) }));
  }

  return { enrichBook, retagBook, run, stop, job: () => job, busy, backlog, genresPending, newImports, undoAnswer, undoRun, accept, dismiss, answersOf, suggestions, runs, perBook,
    ready: () => !!aiReady(), model: () => { const m = modelFor(TASK); return m ? modelName(m) : null; }, needsOf: id => needsOf(row(id)),
    web: () => ({ on: webOn(), available: !!webLookup, model: modelFor('web_lookup') ? modelName(modelFor('web_lookup')) : null, gemini: /^gemini:/.test(modelFor('web_lookup') || ''), setting: getSetting('books_enricher_web') }),
    version: REVIEW_VERSION };
}

module.exports = { samePublisher, createBookEnricher, parseAnswer, verifiedIsbn, candHolds, pageHolds, overlap, TASK, REVIEW_VERSION };
