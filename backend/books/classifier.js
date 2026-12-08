'use strict';
// ─── Books: the classifier (2026-12-01; claude/BOOKS_METADATA_PLAN.md) ───
// One AI call per book, or per fiction series (decided once for all its books), reading what a librarian would: title,
// authors, description, the Library of Congress call number when there is one, and the book sites' subjects as hints
// only. It answers from the Omnibus scheme (scheme.js, user 2026-12-01):
//   fiction      a home genre, at most one second genre that earns its place (never Science Fiction with Fantasy),
//                a few tags, a period only for a story set in a real past, a form decided per book
//   non-fiction  a subject and one of its shelves, at most one earned second subject, topics, the main place (and a
//                second place for a book about two), which file second copies in Regional Studies
// plus the audience (Young Adult and Children's second copies), a confidence, a short reason and suggested terms.
// The model is its own setting (task book_classifier; Sonnet). An answer is kept and reused while the book's facts
// and the scheme are the same. (The 30-book trial that chose Sonnet was retired in the cutover's step 4.) A run (the backlog, on a click) applies
// sure and likely answers without conflicts to book_class with Undo, and sends the rest to the review list.
// Since step 2 of the cutover (2026-12-02) book_class is the source of truth: each row is written onto the book's
// genres (home and second), tags and audience (projectBook, field source 'classifier'), which lookups and the
// enricher no longer change; the library pages read the rows for shelves, second copies and Regional Studies.
const crypto = require('crypto');
const G = require('./genres');
const P = require('./callNumbers');
const ET = require('./extraTags');
const SH = require('./shelving');

const TASK = 'book_classifier';       // its own model setting (Settings › AI, user 2026-12-02: Sonnet; the enricher stays on Haiku)
const VERSION = 7;   // 3 (2026-12-01): the revised scheme (scheme.js): standard subjects, an earned second subject or genre, Regional Studies
                     // 4 (2026-12-01, first v3 trial): History › Surveys; topics from the second subject too; places only for
                     // books about the place; a series' audience is its main one; fewer call-number flags; shorter reasons
                     // (2026-12-01, second trial: forgiving JSON, one retry, Science Fantasy only on SF or Fantasy: no new version,
                     // since the questions are unchanged)
                     // 5 (2026-12-02): History may carry Society's topics (scheme.js SOCIAL); answers are applied (book_class)
                     // 6 (2026-12-02): the second may be another shelf of the same subject; Comparative Religion
                     // 7 (2026-12-07, tagging v2 step 3; claude/BOOKS_TAGGING_V2.md): up to three shelves with no home among
                     // them; sub-genres; topics and any-genre tags leave the scheme for additional tags (extraTags), which
                     // reuse the terms in use
const LIMITS = { subgenres: 3, shelves: 3, extra: 12, propose: 3 };   // extra: 12 after the trial (2026-12-07; was 15)
const S = require('./scheme');
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// A reply's JSON, read forgivingly: a quotation mark inside a string that does not end it ("a so-called "pious" life")
// is taken as part of the text, and raw line breaks inside strings are allowed (2026-12-01: Between Muslims).
function repairJson(t) {
  let out = '', inStr = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (inStr && ch === '\\') { out += ch + (t[i + 1] || ''); i++; continue; }
    if (ch === '"') {
      if (!inStr) { inStr = true; out += ch; continue; }
      const next = t.slice(i + 1).match(/^\s*(.)/)?.[1];
      if (!next || ',:}]'.includes(next)) { inStr = false; out += ch; } else out += '\\"';
      continue;
    }
    if (inStr && (ch === '\n' || ch === '\r' || ch === '\t')) { out += ch === '\t' ? '\\t' : ' '; continue; }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}
const firstJson = text => {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch { /* look inside */ }
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  const body = t.slice(s, e + 1);
  try { return JSON.parse(body); } catch { /* repair */ }
  try { return JSON.parse(repairJson(body)); } catch { return null; }
};
const vocabulary = () => S.vocabulary();

const RULES = [
  'Decide first whether the book is fiction or non-fiction, and who it is for (audience).',
  'A second genre or subject must earn its place: give one only when a reader browsing it would expect to find this book there (Outlander: Historical Fiction and Romance; a biography of a political figure: Biography and Autobiography, and Politics and Social Sciences). Most books have none.',
  'Fiction: genre, the section a good bookshop would shelve it in; secondGenre only as above, never Science Fiction with Fantasy (a book that mixes them keeps one and takes the sub-genre Science Fantasy). subgenres: 0 to 3, only from its genres\' sub-genres and Science Fantasy, following each note strictly. period: only for a story set in a real past. form: Novella, Short Stories or Anthology for this book, else null; for a series always null.',
  'Non-fiction: subject, the section a good bookshop would shelve it in; secondSubject only as above. shelves: 1 to 3 shelves of those subjects, each {"subject", "shelf"}, every one a reader browsing that shelf would expect to find this book on (Christian Ethics: Ethics and Christianity; a book on Islam and Christianity side by side: Comparative Religion, Islam and Christianity); usually one. A subject without shelves takes {"subject", "shelf": null}. History\'s shelves are the periods the book is mainly about, by the years in the period notes (1949–51 is 20th century, whenever the book was written); Surveys when it spans three periods or more, or tells a country\'s, people\'s or theme\'s history across the centuries.',
  'History as a second subject only for a history of events; a history of ideas, of a field or of diplomacy as a practice stays with its own subject.',
  'mainPlace: only when the book is about a place itself (its history, politics, society, culture or art); a thinker\'s ideas or a technology are not about a place because of where they began (an introduction to Nietzsche has no place). Name the country when it is on the list, else its region (Tibet: East Asia); null for the whole world or no single place. secondPlace: only for a book about two places: relations between them, or one country\'s dealings with another (a history of American diplomacy in the 1973 Arab-Israeli war: United States and Israel & Palestine). A place mentioned in passing is not the book\'s place.',
  'audience: for a series, the main audience of the series as a whole (adult when only some of its books are for younger readers).',
  'extraTags: 8 to 12 terms a reader might search or browse by to find this book, or books like it: its themes, setting, subjects, the kind of story or argument, real people or events it is about ("Generation Ship", "Unreliable Narrator", "Ottoman Collapse", "Oil Politics", "Shostakovich"). Not the names given above (genres, sub-genres, subjects, shelves, periods, places); not the author or the book\'s own title; no fictional characters; no institutions (the author\'s university, the publisher); no awards, prizes, bestseller lists, film or TV adaptations, or words for the book\'s form ("Short Introduction", "Textbook", "Dialogue Format"). Love Story only when a love story matters to the plot. Each with a weight: 3 what the book is about, 2 important in it, 1 present. Reuse a term from the additional tags in use whenever one fits; write a new one only when none does. Short (1 to 4 words), in Title Case ("Clash of Cultures"). For a series, terms true of the series as a whole.',
  'When the book\'s shelves now are given, keep them (genres and sub-genres, or subjects and shelves, and places). Remove one only when the description shows it is wrong; add one only when the book is mainly about that too, as much as about the ones it has. A different answer that would be as fair is not a reason to change. extraTags are always written fresh.',
  'Use only names from the lists for genres, sub-genres, subjects, shelves, periods and places. Leave a name out rather than pick a near miss. The book sites\' subjects are reader tags: hints, often wrong, but a good source of extraTags.',
  'reason: one short sentence (at most 35 words) on what the book is about and why that genre or subject; never name shelves.',
  'confidence: "sure" only when the description makes the answer plain; "likely" when it is a judgement; "unsure" when you are guessing.',
  'propose: up to 3 genres, sub-genres, subjects or shelves missing from the lists that readers would browse by, each with why; an empty list is normal.',
].join('\n');
const SHAPE = 'Reply with JSON only: {"kind": "fiction" | "nonfiction", "audience": "adult" | "young adult" | "children", ' +
  '"genre": "…" | null, "secondGenre": "…" | null, "subgenres": ["…"], "period": "…" | null, "form": "…" | null, ' +
  '"subject": "…" | null, "secondSubject": "…" | null, "shelves": [{"subject": "…", "shelf": "…" | null}], "mainPlace": "…" | null, "secondPlace": "…" | null, ' +
  '"extraTags": [{"term": "…", "weight": 3}], "confidence": "sure" | "likely" | "unsure", "reason": "<one sentence>", "propose": [{"term": "…", "why": "…"}]}';

// Every name of the scheme that a book's labels carry: none of them is an additional tag (extraTags.js).
const schemeNames = () => ET.schemeNames();
// Title Case with the short words small (the trial, 2026-12-07: "Clash Of Cultures" beside "Prayer and Worship");
// acronyms and names as written.
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'versus', 'vs', 'with']);
const titleCase = t => t.split(' ').map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : i === 0 && /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
// Not additional tags (the trial): awards and lists, adaptations, formats.
const NOT_EXTRA = /\b(awards?|prizes?|nominee|winner|bestsell\w*|best[- ]seller|adaptations?|short introduction|textbook|very short|format)\b/i;
// Additional tags from a reply: [{ term, weight }], at most LIMITS.extra; a term in plain words, 1 to 3 (2 when not said).
function cleanExtra(list, taken = schemeNames()) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const term = titleCase(clip(typeof x === 'string' ? x : x?.term, 40).replace(/^[#"'\s]+|["'\s.;,]+$/g, ''));
    const key = term.toLowerCase();
    if (term.length < 2 || taken.has(key) || NOT_EXTRA.test(term) || out.some(t => t.term.toLowerCase() === key)) continue;
    const w = Math.round(Number(x && typeof x === 'object' ? x.weight : 2));
    out.push({ term, weight: w >= 1 && w <= 3 ? w : 2 });
    if (out.length >= LIMITS.extra) break;
  }
  return out;
}

// ── An answer, held to the scheme and the limits; every name left out is listed. Version 7's shape, and the earlier
// one (tags, topics, a second {subject, shelf}) read the same way: topics and any-genre tags become additional tags. ──
function cleanAnswer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const dropped = [];
  const keep = (v, ok) => { if (v && ok) return ok; if (v) dropped.push(String(v)); return null; };
  const arr = v => (Array.isArray(v) ? v : []);
  const kind = raw.kind === 'fiction' || raw.kind === 'nonfiction' ? raw.kind : null;
  const audience = ['adult', 'young adult', 'children'].includes(raw.audience) ? raw.audience : 'adult';
  const conf = ['sure', 'likely', 'unsure'].includes(raw.confidence) ? raw.confidence : 'unsure';
  const propose = arr(raw.propose).filter(p => p && p.term).slice(0, LIMITS.propose).map(p => ({ term: clip(p.term, 40), why: clip(p.why, 160) }));
  const base = { kind, audience, confidence: conf, reason: clip(raw.reason, 300), propose, dropped };
  const { regions, countries } = S.places();
  const place = n => keep(n, S.named([...regions, ...countries.map(c => c.name)], n));
  const extra = arr(raw.extraTags);
  if (kind === 'fiction') {
    const genre = keep(raw.genre, S.fiction(raw.genre)?.[0]);
    let second = keep(raw.secondGenre, S.fiction(raw.secondGenre)?.[0]);
    if (second === genre) second = null;
    const allowed = [...(S.fiction(genre)?.[2] || []), ...(S.fiction(second)?.[2] || []), 'Science Fantasy'];
    const tags = [], moved = [];
    for (const t of [...arr(raw.subgenres), ...arr(raw.tags)]) {
      const n = S.named(allowed, t);
      if (n) { if (!tags.includes(n) && tags.length < LIMITS.subgenres) tags.push(n); }
      else if (S.named(S.FICTION_ANY, t)) moved.push({ term: S.named(S.FICTION_ANY, t), weight: 2 });   // the earlier any-genre tags
      else if (t) dropped.push(String(t));
    }
    return { ...base, genre, second, tags, period: keep(raw.period, S.named(S.PERIODS, raw.period)), form: keep(raw.form, S.named(S.FORMS, raw.form)),
      extra: cleanExtra([...extra, ...moved]) };
  }
  if (kind === 'nonfiction') {
    const subj = S.subject(raw.subject);
    const old = raw.second && typeof raw.second === 'object' ? raw.second : null;
    let sb = S.subject(raw.secondSubject) || (old ? S.subject(old.subject) : null);
    if (!sb && raw.secondSubject) dropped.push(String(raw.secondSubject));
    if (sb && subj && sb[0] === subj[0]) sb = null;
    // The shelves: version 7's list, else the earlier home shelf and second.
    const asked = arr(raw.shelves).length ? arr(raw.shelves) : [{ subject: raw.subject, shelf: raw.shelf }, ...(old ? [old] : [])];
    const shelves = [];
    for (const x of asked) {
      const want = typeof x === 'string' ? { shelf: x } : x || {};
      let sx = S.subject(want.subject) || [subj, sb].find(y => y && S.named(y[2], want.shelf)) || null;
      if (sx && !sb && subj && sx[0] !== subj[0]) sb = sx;   // a shelf of another subject brings it as the second
      if (!sx || (sx[0] !== subj?.[0] && sx[0] !== sb?.[0])) { if (want.subject || want.shelf) dropped.push(String(want.shelf || want.subject)); continue; }
      const sh = sx[2].length ? S.named(sx[2], want.shelf) : null;
      if (sx[2].length && !sh) { if (want.shelf) dropped.push(String(want.shelf)); continue; }
      if (!shelves.some(y => y.subject === sx[0] && y.shelf === sh) && shelves.length < LIMITS.shelves) shelves.push({ subject: sx[0], shelf: sh });
    }
    // A subject without shelves is one shelf; the home subject's shelves first.
    for (const sx of [sb, subj]) if (sx && !sx[2].length && !shelves.some(y => y.subject === sx[0])) shelves.unshift({ subject: sx[0], shelf: null });
    shelves.sort((a, b) => (a.subject === subj?.[0] ? 0 : 1) - (b.subject === subj?.[0] ? 0 : 1));
    // History: Surveys, or periods, never both (the trial: A History of the Modern Middle East had both).
    const surveyed = shelves.some(y => y.subject === 'History' && y.shelf === 'Surveys');
    const kept = shelves.filter(y => !(surveyed && y.subject === 'History' && S.PERIODS.includes(y.shelf))).slice(0, LIMITS.shelves);
    const own = kept.filter(y => y.subject === subj?.[0]), other = kept.filter(y => y.subject !== subj?.[0]);
    const second = other.length ? { subject: other[0].subject, shelf: other[0].shelf } : own.length > 1 ? { subject: own[1].subject, shelf: own[1].shelf } : null;
    return { ...base, subject: keep(raw.subject, subj?.[0]), shelf: own[0]?.shelf || null, second, shelves: kept, topics: [],
      mainPlace: place(raw.mainPlace), secondPlace: place(raw.secondPlace), extra: cleanExtra([...extra, ...arr(raw.topics).map(t => ({ term: t, weight: 2 }))]) };
  }
  return { ...base };
}

// What an answer gives, by the scheme's rules. firstYear: the earliest first-published year (Classics needs 50 years);
// callNumbers: the book's (a check); forms: each book's form for a series ([{ id, title, form }]).
const LCC_REGIONAL = new Set(['Politics and Social Sciences', 'Biography and Autobiography', 'Memoir', 'Journalism and True Crime', 'Travel Writing']);
// names: the books' titles, the series' name and the authors; none of them is an additional tag (the trial, 2026-12-07:
// "Henry Kissinger" on his own books, "Christian Ethics" on Christian Ethics).
function proposalOf(answer, { callNumbers = [], description = '', firstYear = null, forms = null, names = [] } = {}) {
  if (!answer?.kind) return { flags: ['The reply did not say fiction or non-fiction'] };
  const echo = new Set(names.filter(Boolean).flatMap(n => [n, String(n).split(':')[0]]).map(n => String(n).trim().toLowerCase()).filter(Boolean));
  const ownExtra = (answer.extra || []).filter(t => !echo.has(t.term.toLowerCase()));
  const flags = [];
  if (answer.confidence !== 'sure') flags.push(answer.confidence === 'likely' ? 'Likely, not sure' : 'Unsure');
  if (String(description || '').trim().length < 80) flags.push('No description to read');
  const copies = [];
  if (S.AUDIENCE_VIEWS[answer.audience]) copies.push({ view: S.AUDIENCE_VIEWS[answer.audience] });
  if (answer.kind === 'fiction') {
    if (!answer.genre) return { kind: 'fiction', flags: [...flags, 'No genre from the list'] };
    let second = answer.second, tags = [...answer.tags];
    // Science fiction and fantasy never pair (user): the mix is said by the tag.
    if (second && S.neverPair(answer.genre, second)) { second = null; if (!tags.includes('Science Fantasy')) tags.push('Science Fantasy'); }
    const genres = [answer.genre, second].filter(Boolean);
    // (Love Story and Classics are additional tags since version 7; the rules hold for both places.)
    let extra = [...ownExtra];
    const drop = term => { tags = tags.filter(t => t !== term); extra = extra.filter(t => t.term !== term); };
    const has = term => tags.includes(term) || extra.some(t => t.term === term);
    if (genres.includes('Romance')) drop('Love Story');
    // Science Fantasy says a science fiction or fantasy book mixes the two; on any other genre it is a mistake (Outlander).
    if (tags.includes('Science Fantasy') && !genres.some(g => g === 'Science Fiction' || g === 'Fantasy')) { tags = tags.filter(t => t !== 'Science Fantasy'); flags.push('Science Fantasy left off: neither Science Fiction nor Fantasy'); }
    const year = Number(firstYear);
    if (has('Classics') && Number.isFinite(year) && year > new Date().getFullYear() - 50) {
      drop('Classics');
      flags.push(`Classics left off: first published ${year}`);
    }
    const period = answer.period && (genres.some(g => S.PERIOD_GENRES.has(g)) || tags.includes('Alternate History')) ? answer.period : null;
    return { kind: 'fiction', home: { genre: answer.genre }, second: second ? { genre: second } : null, shelves: genres.map(g => ({ subject: g, shelf: null })),
      tags: tags.slice(0, LIMITS.subgenres + 1), period, form: forms ? null : answer.form, forms, extra, copies, flags };
  }
  if (!answer.subject) return { kind: 'nonfiction', flags: [...flags, 'No subject from the list'] };
  const subj = S.subject(answer.subject);
  let shelf = answer.shelf;
  if (!shelf && subj[2].length) flags.push(`No shelf in ${answer.subject}`);
  // Regional Studies: the main place's region, and a second place's only for a book about two places.
  const regions = [...new Set([S.regionOf(answer.mainPlace), S.regionOf(answer.secondPlace)].filter(Boolean))];
  for (const r of regions) copies.push({ view: 'Regional Studies', shelf: r });
  const c = callNumbers.map(P.parseLcc).find(Boolean) || null, lcc = S.lccSubject(c);
  // LC files a country's politics and its statesmen's lives under its history (D, E, F): no disagreement there.
  const regional = lcc === 'History' && /^[DEF]/.test(c.cls) && LCC_REGIONAL.has(answer.subject);
  // Every shelf of the answer (version 7), else the home shelf and the second; the call number is checked against all.
  const shelves = answer.shelves?.length ? answer.shelves : [{ subject: answer.subject, shelf: shelf || null }, ...(answer.second ? [answer.second] : [])];
  if (lcc && !regional && !shelves.some(x => x.subject === lcc)) flags.push(`Call number ${c.text} says ${lcc}`);
  return { kind: 'nonfiction', home: { subject: answer.subject, shelf: shelf || null }, second: answer.second, shelves, topics: answer.topics || [], mainPlace: answer.mainPlace, secondPlace: answer.secondPlace,
    regions, copies, callNumber: c?.text || null, extra: ownExtra, flags };
}

function createClassifier({ db, ai = null, aiReady = () => false, callCost = () => 0, estimateCost = () => 0, modelFor = () => null, modelName = m => m, logger = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_classify_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, book_ids TEXT NOT NULL, run_id TEXT,
    input_hash TEXT, model TEXT, answer TEXT, proposal TEXT, confidence TEXT, cost REAL, error TEXT,
    status TEXT NOT NULL DEFAULT 'proposed', created_at TEXT DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX IF NOT EXISTS book_classify_item ON book_classify_answers(item, input_hash)');
  // The 30-book trial's answers and their marker go (2026-12-02; user: yes): the trial was retired in the cutover.
  if (db.prepare('PRAGMA table_info(book_classify_answers)').all().some(c => c.name === 'trial')) {
    const gone = db.prepare('DELETE FROM book_classify_answers WHERE trial = 1').run().changes;
    db.exec('ALTER TABLE book_classify_answers DROP COLUMN trial');
    logger?.info?.('books-classifier', 'Trial answers removed', { answers: gone });
  }
  const PL = P.createCallNumbers(db, logger);
  // Terms an admin added from the suggestions, and the ones dismissed (2026-12-05): read once at start.
  const settingOf = k => { try { return db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null; } catch { return null; } };
  const putSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  const DISMISSED = 'books_scheme_dismissed';
  const addedList = () => G.readAdded(settingOf);
  const dismissedSet = () => { try { return new Set(JSON.parse(settingOf(DISMISSED) || '[]').map(t => String(t).toLowerCase())); } catch { return new Set(); } };
  S.setAdded(addedList());
  const book = id => db.prepare('SELECT id, title, subtitle, kind, genres, tags, audience, description, first_published, year, publisher, line, isbn, pages, locked, field_sources FROM books WHERE id = ?').get(id);
  // Fiction or non-fiction decided by an admin (an edit, a lock, or a placement on the book page): the classifier keeps it
  // (2026-12-05; user: Three Early Modern Utopias is non-fiction, the AI kept answering Literary Fiction).
  const kindDecided = b => !!b && (b.kind === 'fiction' || b.kind === 'nonfiction') && (parse(b.locked, []).includes('kind') || parse(b.field_sources, {}).kind === 'edit');
  const authorsOf = id => db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position").all(id).map(r => r.name);
  const subjectsOf = id => {
    const out = [];
    try {
      for (const r of db.prepare('SELECT data FROM book_candidates WHERE book_id = ? AND score >= 0.9').all(id))
        for (const s of parse(r.data, {}).subjects || []) {
          const t = clip(s, 60);
          if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t);
        }
    } catch {
      /* none */
    }
    return out.slice(0, 25);
  };
  const mainSeries = id => db.prepare('SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1').get(id) || null;
  const seriesBooks = sid => db.prepare('SELECT e.book_id AS id, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title').all(sid);

  // A book's form, by rule (a series' answer never decides it: user, 2026-12-01, Novella was on every Expanse book):
  // what the book sites say, else a short length.
  function formOf(id) {
    const b = book(id); if (!b) return null;
    const words = [b.title, b.subtitle, ...subjectsOf(id)].join(' | ').toLowerCase();
    if (/\bnovellas?\b/.test(words)) return 'Novella';
    if (/short stories|short fiction/.test(words)) return 'Short Stories';
    if (/antholog/.test(words)) return 'Anthology';
    return b.kind === 'fiction' && b.pages > 0 && b.pages <= 120 ? 'Novella' : null;
  }
  // The units of work: a book, or a fiction series (one answer for all its books).
  function itemsFor(ids) {
    const items = [], seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) continue;
      const b = book(id); if (!b) continue;
      const s = b.kind === 'fiction' ? mainSeries(id) : null;
      if (s) {
        const books = seriesBooks(s.id).map(x => x.id);
        books.forEach(x => seen.add(x));
        items.push({ item: `series:${s.id}`, seriesId: s.id, name: s.name, bookIds: books });
      } else { seen.add(id); items.push({ item: id, bookIds: [id], name: b.title }); }
    }
    return items;
  }
  function blockOf(id, { short = false } = {}) {
    const b = book(id), cn = PL.callNumbersOf(b);
    return [
      `title: ${b.title}${b.subtitle ? `: ${b.subtitle}` : ''}`,
      `authors: ${authorsOf(id).join('; ') || '—'}`,
      ...(kindDecided(b)
        ? [
            `fiction or non-fiction: ${b.kind === 'fiction' ? 'fiction' : 'non-fiction'} (decided by the librarian: keep it, and classify the book as ${b.kind === 'fiction' ? 'fiction' : 'non-fiction'})`,
          ]
        : []),
      ...(short
        ? []
        : [
            `first published: ${b.first_published || b.year || '—'}`,
            `pages: ${b.pages || '—'}`,
            `publisher${b.line ? ' and line' : ''}: ${[b.publisher, b.line].filter(Boolean).join(' · ') || '—'}`,
            `Library of Congress call number: ${cn[0] || '—'}`,
            `the book sites' subjects (hints only): ${subjectsOf(id).join('; ') || '—'}`,
          ]),
      `description: ${b.description ? `"${clip(b.description, short ? 500 : 1500)}"` : '— (none)'}`,
    ].join('\n');
  }
  function promptOf(it) {
    if (!it.seriesId) return `A book to classify for a library's shelves:\n${blockOf(it.bookIds[0])}`;
    const picks = [...new Set([it.bookIds[0], it.bookIds[Math.floor(it.bookIds.length / 2)], it.bookIds[it.bookIds.length - 1]])];
    const titles = seriesBooks(it.seriesId).map(x => `${x.position ? `#${x.position} ` : ''}${book(x.id)?.title}`).join('; ');
    return `A fiction series to classify as a whole (every book in it gets this answer): ${it.name}, ${it.bookIds.length} books: ${clip(titles, 900)}\n\n` +
      picks.map((id, i) => `Book ${i + 1}:\n${blockOf(id, { short: i > 0 })}`).join('\n\n');
  }
  // Where the item stands now, by code from its labels (2026-12-08, user: "keep shelves unless wrong"; Sonnet 5.5 takes
  // no temperature, and a dry run moved 5 of 19 between fair answers). Not part of the item's hash: applying an answer
  // changes it. null for a book not shelved yet.
  function shelvedNow(it) {
    const b = book(it.bookIds[0]), c = classOf(it.bookIds[0]);
    const kind = b?.kind === 'fiction' || b?.kind === 'nonfiction' ? b.kind : c?.kind;
    const placed = b ? SH.shelve({ kind, genres: b.genres, tags: b.tags, locked: b.locked }) : null;
    if (!placed?.shelves.length) return null;
    const tags = parse(b.tags, []).filter(t => typeof t === 'string');
    if (kind === 'fiction') {
      const subs = [...new Set(tags.map(t => S.named([...placed.subjects.flatMap(g => S.fiction(g)?.[2] || []), 'Science Fantasy'], t)).filter(Boolean))];
      return `Shelved now (fiction): ${placed.subjects.join(', ')}${subs.length ? `; sub-genres ${subs.join(', ')}` : ''}${placed.periods.length ? `; period ${placed.periods.join(', ')}` : ''}.`;
    }
    const { regions, countries } = S.places();
    const where = [...new Set(tags.map(t => S.named([...countries.map(x => x.name), ...regions], t)).filter(Boolean))];
    return `Shelved now (non-fiction): ${placed.shelves.map(x => (x.shelf ? `${x.subject} › ${x.shelf}` : x.subject)).join('; ')}${where.length ? `; places ${where.join(', ')}` : ''}.`;
  }
  // The additional tags in use, for the classifier to reuse (version 7): the most used first, then the scheme's former
  // topics and any-genre fiction tags not in use yet (the vocabulary's first terms).
  const termsInUse = () => {
    const used = ET.inUse(db, 150).map(x => x.term), seen = new Set(used.map(t => t.toLowerCase()));
    const seeds = [...S.SUBJECTS.flatMap(x => x[3]), ...S.FICTION_ANY.filter(t => t !== 'Science Fantasy')].filter(t => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
    const all = [...used, ...seeds];
    const hidden = ET.hiddenList(db);
    return [all.length ? `Additional tags in use (reuse one whenever it fits): ${all.join('; ')}` : '',
      hidden.length ? `Never use these as additional tags (the librarian hid them): ${hidden.join('; ')}` : ''].filter(Boolean).join('\n');
  };
  const hashOf = it => crypto.createHash('sha1').update(`${VERSION}|${G.genreVersion()}|${promptOf(it)}`).digest('hex').slice(0, 16);

  // The question in two parts (2026-12-08, prompt caching): the same instructions every time (vocabulary, rules, reply
  // shape) as the system prompt, cached in a run of several (later calls read them at a tenth of the price); then the
  // book, any note from the librarian and the terms in use. A single book is not cached (a cache write costs a quarter more).
  const instructions = cache => [{ type: 'text', text: 'You are a careful librarian classifying books with a fixed vocabulary.' },
    { type: 'text', text: [`The vocabulary:\n${vocabulary()}`, RULES, SHAPE].join('\n\n'), ...(cache ? { cache_control: { type: 'ephemeral' } } : {}) }];
  // One item asked (no reuse, nothing stored): the cleaned answer, the model, the cost and the tokens (for dry runs too).
  async function askItem(it, { hint = null, cache = false } = {}) {
    let answer = null, model = null, cost = 0, error = null, calls = 0;
    const usage = { input_tokens: 0, output_tokens: 0, cache_read: 0, cache_write: 0 };
    const jobId = crypto.randomUUID();
    try {
      // An unreadable reply is asked once more, within the same run the admin started.
      for (let attempt = 1; attempt <= 2 && !answer; attempt++) {
        const r = await ai.complete({
          task: TASK,
          system: instructions(cache),
          prompt: [promptOf(it), shelvedNow(it), hint, termsInUse(), 'Classify it by the rules above. Reply with JSON only, in the shape given.'].filter(Boolean).join('\n\n'),
          maxTokens: 1800,
          thinking: 'off',
          // The same answer to the same question where the model takes it (2026-12-08: dry runs flipped 3 of 19
          // shelves between two runs). Sonnet 5.5 refuses a temperature and is asked without (aiClient.js).
          temperature: 0,
          source: 'books',
          jobId,
          timeout: 90000,
        });
        calls++; model = r.model; cost += callCost(r) || 0;
        const u = r.usage || {};
        usage.input_tokens += u.input_tokens || 0; usage.output_tokens += u.output_tokens || 0;
        usage.cache_read += u.cache_read_input_tokens || 0; usage.cache_write += u.cache_creation_input_tokens || 0;
        answer = cleanAnswer(firstJson(r.text));
        if (!answer && attempt === 2) {
          const t = String(r.text || '').trim();
          throw new Error(`The AI's reply could not be read, twice (${t.length} characters${t ? `, ending "${clip(t.slice(-80), 80)}"` : ''})`);
        }
      }
    } catch (e) { error = e.message; }
    return { answer, model, cost, error, usage, calls };
  }
  // What an answer gives for an item's books, with the scheme's rules and the checks.
  function proposalFor(it, answer) {
    if (!answer) return null;
    const first = book(it.bookIds[0]), cn = PL.callNumbersOf(first);
    const years = it.bookIds.map(id => parseInt(String(book(id)?.first_published || book(id)?.year || '').slice(0, 4), 10)).filter(Number.isFinite);
    const forms = it.seriesId ? it.bookIds.map(id => ({ id, title: book(id)?.title, form: formOf(id) })).filter(x => x.form) : null;
    const names = [...it.bookIds.map(id => book(id)?.title), it.seriesId ? it.name : null, ...new Set(it.bookIds.flatMap(id => authorsOf(id)))];
    const proposal = proposalOf(answer, { callNumbers: cn, description: first.description, firstYear: years.length ? Math.min(...years) : null, forms, names });
    // Hidden tags never come back (2026-12-08).
    const hidden = ET.hiddenSet(db);
    if (proposal?.extra?.length && hidden.size) proposal.extra = proposal.extra.filter(t => !hidden.has(String(t.term).toLowerCase()));
    // Fiction or non-fiction decides the library folder: a disagreement waits for an admin (2026-12-02).
    const kindName = k => (k === 'fiction' ? 'fiction' : 'non-fiction');
    if (proposal && answer.kind && ['fiction', 'nonfiction'].includes(first.kind) && answer.kind !== first.kind)
      proposal.flags = [...(proposal.flags || []), `The classifier says ${kindName(answer.kind)}; the book is filed as ${kindName(first.kind)}`];
    return proposal;
  }
  async function classify(it, { runId, again = false, hint = null, cache = false }) {
    const hash = hashOf(it);
    const kept = !again && db.prepare("SELECT * FROM book_classify_answers WHERE item = ? AND input_hash = ? AND error IS NULL AND answer IS NOT NULL ORDER BY id DESC LIMIT 1").get(it.item, hash);
    let answer = null, model = null, cost = 0, error = null;
    if (kept) { answer = parse(kept.answer, null); model = kept.model; }
    else ({ answer, model, cost, error } = await askItem(it, { hint, cache }));
    const proposal = proposalFor(it, answer);
    const ins = db
      .prepare(
        `INSERT INTO book_classify_answers (item, book_ids, run_id, input_hash, model, answer, proposal, confidence, cost, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        it.item,
        JSON.stringify(it.bookIds),
        runId,
        hash,
        model,
        answer ? JSON.stringify(answer) : null,
        proposal ? JSON.stringify(proposal) : null,
        answer?.confidence || null,
        cost || null,
        error
      );
    return { id: Number(ins.lastInsertRowid), answer, proposal, cost, error, reused: !!kept };
  }

  // ── Applied classifications (step 1 of the cutover, 2026-12-02): stored per book; nothing else reads them yet ──
  // A run (the backlog on a click, later each new import) applies "sure" and "likely" answers without conflicts, with
  // Undo; the rest wait in the review list. A book changed by hand (genres or tags locked) is never classified again.
  db.exec(`CREATE TABLE IF NOT EXISTS book_class (
      book_id TEXT PRIMARY KEY, kind TEXT NOT NULL, home TEXT NOT NULL, shelf TEXT, second TEXT, second_shelf TEXT,
      tags TEXT NOT NULL DEFAULT '[]',          -- fiction: tags; non-fiction: topics
      period TEXT, form TEXT, audience TEXT, main_place TEXT, second_place TEXT, regions TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL,                     -- classifier | admin
      answer_id INTEGER, run_id TEXT, confidence TEXT, updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS book_class_runs (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id TEXT, model TEXT, started_at TEXT, finished_at TEXT,
      items INTEGER NOT NULL DEFAULT 0, applied INTEGER NOT NULL DEFAULT 0, review INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, undone_at TEXT);
    CREATE TABLE IF NOT EXISTS book_class_undo (run_id TEXT NOT NULL, book_id TEXT NOT NULL, before TEXT, PRIMARY KEY (run_id, book_id));`);
  // Step 2: the book's own labels before a run wrote them, so Undo puts them back too.
  if (!db.prepare('PRAGMA table_info(book_class_undo)').all().some(c => c.name === 'book_before')) db.exec('ALTER TABLE book_class_undo ADD COLUMN book_before TEXT');
  // The classifier's additional tags on the row (version 7, 2026-12-07): [{ term, weight }] (extraTags.js keeps them).
  if (!db.prepare('PRAGMA table_info(book_class)').all().some(c => c.name === 'extra')) db.exec('ALTER TABLE book_class ADD COLUMN extra TEXT');
  const COLS = ['book_id', 'kind', 'home', 'shelf', 'second', 'second_shelf', 'tags', 'period', 'form', 'audience', 'main_place', 'second_place', 'regions', 'source', 'answer_id', 'run_id', 'confidence', 'extra'];
  const classOf = id => db.prepare('SELECT * FROM book_class WHERE book_id = ?').get(id) || null;
  const putClass = db.prepare(`INSERT OR REPLACE INTO book_class (${COLS.join(', ')}, updated_at) VALUES (${COLS.map(() => '?').join(', ')}, datetime('now'))`);
  // ── Tagging v2, step 1 (2026-12-07; claude/BOOKS_TAGGING_V2.md): no home among a book's shelves. Each row also lists
  // every shelf the book stands on, and the pages read the lists: subjects (or genres), shelves [{ subject, shelf }]
  // (shelf null for a genre or a subject without shelves) and periods. Until the classifier gives the lists itself
  // (step 3) they are made from home and second whenever a row is written. What the row held that is not a shelf
  // (topics; fiction's any-genre tags) is carried over as the book's additional tags (extraTags.js). ──
  const classCols = new Set(db.prepare('PRAGMA table_info(book_class)').all().map(c => c.name));
  for (const c of ['subjects', 'shelves', 'periods']) if (!classCols.has(c)) db.exec(`ALTER TABLE book_class ADD COLUMN ${c} TEXT NOT NULL DEFAULT '[]'`);
  const freshExtras = ET.ensure(db);
  function listsOf(r) {
    const all = [{ subject: r.home, shelf: r.shelf || null }, ...(r.second ? [{ subject: r.second, shelf: r.second_shelf || null }] : [])];
    const shelves = all.filter((x, i) => all.findIndex(y => y.subject === x.subject && y.shelf === x.shelf) === i);
    const periods = r.kind === 'fiction' ? [r.period].filter(Boolean) : shelves.filter(x => x.subject === 'History' && S.PERIODS.includes(x.shelf)).map(x => x.shelf);
    return { subjects: [...new Set(shelves.map(x => x.subject))], shelves, periods };
  }
  const putLists = db.prepare('UPDATE book_class SET subjects = ?, shelves = ?, periods = ? WHERE book_id = ?');
  // shelves: the row's own list when it has more than home and second can hold (an admin's choice of three, step 2).
  function syncRow(id, shelves = null) {
    const r = classOf(id);
    if (r) {
      const l = listsOf(r), own = Array.isArray(shelves) && shelves.length ? shelves : null;
      const list = own || l.shelves, periods = own ? own.filter(x => x.subject === 'History' && S.PERIODS.includes(x.shelf)).map(x => x.shelf) : l.periods;
      putLists.run(JSON.stringify([...new Set(list.map(x => x.subject))]), JSON.stringify(list), JSON.stringify(r.kind === 'fiction' ? l.periods : periods), id);
    }
    ET.carryOver(db, id, r);
    ET.fromRow(db, id, r);
  }
  const putRow = (values, shelves = null) => { putClass.run(...values); syncRow(values[0], shelves); };
  const dropRow = id => { db.prepare('DELETE FROM book_class WHERE book_id = ?').run(id); ET.carryOver(db, id, null); ET.fromRow(db, id, null); };
  // Once for a library classified before: every row's lists and its carried-over terms.
  db.transaction(() => { for (const r of db.prepare(`SELECT book_id FROM book_class${freshExtras ? '' : " WHERE shelves = '[]'"}`).all()) syncRow(r.book_id); })();
  const handLocked = id => { const l = parse(db.prepare('SELECT locked FROM books WHERE id = ?').get(id)?.locked, []); return Array.isArray(l) && (l.includes('genres') || l.includes('tags')); };
  // The flags that send an answer to the review list (the others only inform).
  const CONFLICT = /^(Call number .+ says|No shelf in|No genre from|No subject from|No description to read|The reply did not say|The classifier says)/;
  const routeOf = (answer, proposal) => (!answer || !proposal?.home ? 'review' : answer.confidence === 'unsure' ? 'review' : (proposal.flags || []).some(f => CONFLICT.test(f)) ? 'review' : 'apply');
  // One book's row from an item's proposal (a series' books share it; each book keeps its own form).
  function rowOf(id, answer, proposal, { answerId, runId }) {
    const p = proposal;
    if (p.kind === 'fiction') {
      const form = p.forms ? p.forms.find(f => f.id === id)?.form || null : p.form || null;
      return [id, 'fiction', p.home.genre, null, p.second?.genre || null, null, JSON.stringify(p.tags || []), p.period || null, form, answer.audience || 'adult',
        null, null, '[]', 'classifier', answerId, runId, answer.confidence, p.extra?.length ? JSON.stringify(p.extra) : null];
    }
    return [id, 'nonfiction', p.home.subject, p.home.shelf || null, p.second?.subject || null, p.second?.shelf || null, JSON.stringify(p.topics || []), null, null, answer.audience || 'adult',
      p.mainPlace || null, p.secondPlace || null, JSON.stringify(p.regions || []), 'classifier', answerId, runId, answer.confidence, p.extra?.length ? JSON.stringify(p.extra) : null];
  }
  // Apply one answer to its books (those not locked by hand); the rows as they were are kept for Undo.
  function applyAnswer(answerId, runId, { setKind = false, override = null } = {}) {   // override: a Set of book ids whose admin choice gives way
    const a = db.prepare('SELECT * FROM book_classify_answers WHERE id = ?').get(answerId);
    const answer = parse(a?.answer, null), proposal = parse(a?.proposal, null);
    if (!answer || !proposal?.home) return { applied: 0, skipped: 0 };
    let applied = 0, skipped = 0;
    db.transaction(() => {
      for (const id of parse(a.book_ids, [])) {
        const was = classOf(id);
        // An admin's choice stays, unless the admin asked to classify the book again (override).
        if (handLocked(id) || (was?.source === 'admin' && !override?.has?.(id)) || !book(id)) { skipped++; continue; }
        db.prepare('INSERT OR IGNORE INTO book_class_undo (run_id, book_id, before, book_before) VALUES (?, ?, ?, ?)').run(runId, id, was ? JSON.stringify(was) : null, JSON.stringify(labelsOf(id)));
        putRow(rowOf(id, answer, proposal, { answerId, runId }), proposal.shelves || null);
        // An admin's Apply settles fiction or non-fiction; a book with no kind yet (a new import) takes the classifier's.
        const filed = book(id).kind, kindLocked = parse(db.prepare('SELECT locked FROM books WHERE id = ?').get(id)?.locked, []).includes('kind');
        if (!kindLocked && filed !== answer.kind && (setKind || !['fiction', 'nonfiction'].includes(filed))) db.prepare('UPDATE books SET kind = ? WHERE id = ?').run(answer.kind, id);
        projectBook(id);
        applied++;
      }
      db.prepare("UPDATE book_classify_answers SET status = 'applied' WHERE id = ?").run(answerId);
    })();
    return { applied, skipped };
  }
  // ── The book's own labels from its row (step 2): genres = home and second; tags = fiction's tags, form and period,
  // or non-fiction's shelves, topics, places (a country brings its region); audience. Locked fields stay. ──
  const labelsOf = id => {
    const b = db.prepare('SELECT genres, tags, audience, kind, field_sources FROM books WHERE id = ?').get(id);
    return b ? { genres: b.genres, tags: b.tags, audience: b.audience, kind: b.kind, field_sources: b.field_sources } : null;
  };
  function labelsFrom(c) {
    const T = G.taxonomy(), onList = n => T.tagOf.get(String(n).toLowerCase())?.name;
    const placeTags = p => { if (!p) return []; const r = S.regionOf(p); return r && r !== p ? [p, r] : [p]; };
    // Every shelf of the row (step 2: up to three), else home and second.
    const shelves = parse(c.shelves, []).filter(x => x?.subject);
    const all = shelves.length ? shelves : [{ subject: c.home, shelf: c.shelf }, { subject: c.second, shelf: c.second_shelf }].filter(x => x.subject);
    const raw = c.kind === 'fiction' ? [...parse(c.tags, []), c.form, c.period]
      : [...all.map(x => x.shelf), ...parse(c.tags, []), ...placeTags(c.main_place), ...placeTags(c.second_place)];
    return { genres: [...new Set(all.map(x => x.subject))], tags: [...new Set(raw.filter(Boolean).map(onList).filter(Boolean))] };
  }
  function projectBook(id) {
    const c = classOf(id), b = db.prepare('SELECT locked, field_sources FROM books WHERE id = ?').get(id);
    if (!c || !b) return false;
    const locked = new Set(parse(b.locked, [])), src = parse(b.field_sources, {}), set = {}, out = labelsFrom(c);
    if (!locked.has('genres')) { set.genres = JSON.stringify(out.genres); src.genres = 'classifier'; }
    if (!locked.has('tags')) { set.tags = JSON.stringify(out.tags); src.tags = 'classifier'; }
    if (!locked.has('audience') && c.audience) { set.audience = c.audience; src.audience = 'classifier'; }
    const cols = Object.keys(set);
    db.prepare(
      `UPDATE books SET ${[...cols.map(k => `${k} = @${k}`), 'field_sources = @src', "updated_at = datetime('now')"].join(', ')} WHERE id = @id`
    ).run({ ...set, src: JSON.stringify(src), id });
    return true;
  }
  // Once, at the cutover (2026-12-02): every classified book takes its row's labels.
  const CUTOVER = 'books_class_cutover', CUTOVER_VERSION = '2026-12-02';
  function cutoverOnce() {
    let done = null;
    try { done = db.prepare('SELECT value FROM settings WHERE key = ?').get(CUTOVER)?.value; } catch { return null; }   // no settings table (tests)
    if (done === CUTOVER_VERSION) return null;
    let n = 0, moved = 0;
    db.transaction(() => {
      // Step 1 applied answers without checking fiction against non-fiction: such a row waits for an admin instead.
      for (const r of db.prepare(`SELECT c.book_id, c.kind, c.answer_id, b.kind AS filed FROM book_class c JOIN books b ON b.id = c.book_id
          WHERE c.source = 'classifier' AND b.kind IN ('fiction', 'nonfiction') AND b.kind <> c.kind`).all()) {
        dropRow(r.book_id);
        const a = r.answer_id ? db.prepare('SELECT proposal FROM book_classify_answers WHERE id = ?').get(r.answer_id) : null;
        if (a) {
          const p = parse(a.proposal, {}), flag = `The classifier says ${r.kind === 'fiction' ? 'fiction' : 'non-fiction'}; the book is filed as ${r.filed === 'fiction' ? 'fiction' : 'non-fiction'}`;
          if (!(p.flags || []).includes(flag)) p.flags = [...(p.flags || []), flag];
          db.prepare("UPDATE book_classify_answers SET status = 'review', proposal = ? WHERE id = ?").run(JSON.stringify(p), r.answer_id);
        }
        moved++;
      }
      for (const r of db.prepare('SELECT book_id FROM book_class').all()) if (projectBook(r.book_id)) n++;
    })();
    if (moved) logger?.info?.('books-classifier', 'Cutover: fiction and non-fiction disagreements sent for review', { books: moved });
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(CUTOVER, CUTOVER_VERSION);
    logger?.info?.('books-classifier', 'Cutover: classified books take their labels', { books: n });
    return n;
  }
  // ── An admin's choice on the book page: up to three shelves (2026-12-07, tagging v2 step 2; before, home and second);
  // kept until sent back to the classifier ──
  function schemeFor() {
    return { fiction: S.FICTION.map(g => g[0]), subjects: S.SUBJECTS.map(([name, , shelves]) => ({ name, shelves })), regions: S.places().regions, maxShelves: SH.MAX_SHELVES };
  }
  // kind (2026-12-05; user: Three Utopias belongs in Philosophy, the classifier keeps making it Literary Fiction): an
  // admin may move a book between fiction and non-fiction here; the book's kind follows and is kept as an edit.
  // shelves: [{ subject, shelf }] (a genre's shelf is null); home, shelf, second and secondShelf are still read.
  function setByAdmin(id, { shelves: asked = null, home = null, shelf = null, second = null, secondShelf = null, kind: askedKind = null } = {}) {
    const b = book(id);
    if (!b) throw Object.assign(new Error('Book not found'), { status: 404 });
    const kind = askedKind === 'fiction' || askedKind === 'nonfiction' ? askedKind : b.kind === 'fiction' || b.kind === 'nonfiction' ? b.kind : null;
    if (!kind) throw Object.assign(new Error('Say first whether the book is fiction or non-fiction'), { status: 400 });
    const fail = m => Object.assign(new Error(m), { status: 400 });
    const wanted = Array.isArray(asked) ? asked : [{ subject: home, shelf }, ...(second ? [{ subject: second, shelf: secondShelf }] : [])];
    if (wanted.length > SH.MAX_SHELVES) throw fail(`At most ${SH.MAX_SHELVES} shelves`);
    const shelves = [];
    for (const w of wanted) {
      if (kind === 'fiction') {
        const g = S.fiction(w?.subject)?.[0];
        if (!g) throw fail('Choose a fiction genre');
        if (!shelves.some(x => x.subject === g)) shelves.push({ subject: g, shelf: null });
        continue;
      }
      const sb = S.subject(w?.subject);
      if (!sb) throw fail('Choose a subject');
      const sh = sb[2].length ? S.named(sb[2], w.shelf) : null;
      if (sb[2].length && !sh) throw fail(`Choose a shelf in ${sb[0]}`);
      if (shelves.some(x => x.subject === sb[0] && x.shelf === sh)) throw fail(`Each shelf once: choose another shelf of ${sb[0]}, or another subject`);
      shelves.push({ subject: sb[0], shelf: sh });
    }
    if (!shelves.length) throw fail(kind === 'fiction' ? 'Choose a fiction genre' : 'Choose a subject');
    if (kind === 'fiction' && shelves.some(x => shelves.some(y => S.neverPair(x.subject, y.subject)))) throw fail('Science Fiction and Fantasy are never paired: tag the book Science Fantasy instead');
    let row = classOf(id);
    // A row of the other kind (the book was moved between fiction and non-fiction) keeps none of its descriptors.
    if (row && row.kind !== kind) row = { ...row, tags: '[]', regions: '[]', main_place: null, second_place: null, period: null, form: null };
    row = { ...(row || { tags: '[]', regions: '[]', audience: b.audience || 'adult' }), kind, home: shelves[0].subject, shelf: shelves[0].shelf,
      second: shelves[1]?.subject || null, second_shelf: shelves[1]?.shelf || null };
    putRow(COLS.map(c => (c === 'book_id' ? id : c === 'source' ? 'admin' : row[c] ?? null)), shelves);
    // The admin's placement settles fiction or non-fiction too, so classifying again keeps it.
    const src = parse(db.prepare('SELECT field_sources FROM books WHERE id = ?').get(id)?.field_sources, {});
    if (kind !== b.kind || src.kind !== 'edit') {
      src.kind = 'edit';
      db.prepare("UPDATE books SET kind = ?, field_sources = ?, updated_at = datetime('now') WHERE id = ?").run(kind, JSON.stringify(src), id);
    }
    projectBook(id);
    // Labels changed by hand stay locked, but the shelves are the admin's choice now: in them the scheme's subjects
    // (or genres) and shelves give way to the chosen ones; every other label stays.
    const locked = new Set(parse(b.locked, []));
    if (locked.has('genres') || locked.has('tags')) {
      const inScheme = g => (kind === 'fiction' ? S.fiction(g) : S.subject(g)), shelfName = t => S.SUBJECTS.some(x => S.named(x[2], t));
      const now = db.prepare('SELECT genres, tags FROM books WHERE id = ?').get(id), set = {};
      if (locked.has('genres')) set.genres = JSON.stringify([...new Set([...shelves.map(x => x.subject), ...parse(now.genres, []).filter(g => !inScheme(g))])]);
      if (locked.has('tags') && kind === 'nonfiction') set.tags = JSON.stringify([...new Set([...shelves.map(x => x.shelf).filter(Boolean), ...parse(now.tags, []).filter(t => !shelfName(t))])]);
      const cols = Object.keys(set);
      if (cols.length) db.prepare(`UPDATE books SET ${cols.map(c => `${c} = @${c}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`).run({ ...set, id });
    }
    return viewOf(id);
  }
  // ── Step 2's check (2026-12-07): each book's shelves by code from its labels against the classifier's lists. A
  // difference is a label changed since (by hand or by a lookup), or a book labelled from the scheme but not classified. ──
  function shelvingCheck() {
    const rows = db.prepare(`SELECT b.id, b.title, b.kind, b.genres, b.tags, b.locked, c.shelves AS cls FROM books b
      LEFT JOIN book_class c ON c.book_id = b.id ORDER BY b.sort_title`).all();
    let same = 0;
    const differ = [];
    for (const r of rows) {
      const code = SH.shelve(r).shelves, cls = parse(r.cls, []);
      if (!r.cls && !code.length) continue;
      if (r.cls && SH.sameShelves(code, cls)) { same++; continue; }
      differ.push({ id: r.id, title: r.title, kind: r.kind, classifier: r.cls ? cls : null, labels: code, edited: parse(r.locked, []).some(f => f === 'genres' || f === 'tags') });
    }
    return { books: rows.length, same, differ };
  }
  // Back to the classifier's last answer (or unclassified when there was none).
  function clearAdmin(id) {
    const row = classOf(id);
    if (!row || row.source !== 'admin') return viewOf(id);
    const a = row.answer_id ? db.prepare('SELECT * FROM book_classify_answers WHERE id = ?').get(row.answer_id) : null;
    const answer = parse(a?.answer, null), proposal = parse(a?.proposal, null);
    if (answer && proposal?.home) { putRow(rowOf(id, answer, proposal, { answerId: a.id, runId: row.run_id }), proposal.shelves || null); projectBook(id); }
    else dropRow(id);
    return viewOf(id);
  }
  // How the book page shows a book's place.
  // Its shelves come from the book's own genres and tags by code (step 2, shelving.js), as the library pages place it;
  // a book never classified but labelled from the scheme is shelved too (source 'tags').
  function viewOf(id) {
    const c = classOf(id), b = book(id);
    const placed = b ? SH.shelve({ kind: b.kind || c?.kind, genres: b.genres, tags: b.tags, locked: b.locked }) : null;
    if (!c && !placed?.shelves.length) return null;
    // over: shelf names in its labels past the limit of three (not stood on); hand: its labels were changed by hand (no limit).
    const hand = SH.byHand(b?.locked), over = placed?.over || [];
    if (!c) return { kind: b.kind, shelves: placed.shelves, subjects: placed.subjects, regions: placed.regions, places: [], audience: b.audience || null, source: hand ? 'hand' : 'tags',
      over, view: S.AUDIENCE_VIEWS[b.audience] || null };
    return { kind: c.kind, home: c.home, shelf: c.shelf, second: c.second, secondShelf: c.second_shelf, shelves: placed?.shelves.length ? placed.shelves : parse(c.shelves, []),
      subjects: placed?.shelves.length ? placed.subjects : parse(c.subjects, []), classified: parse(c.shelves, []),
      regions: placed?.shelves.length ? placed.regions : parse(c.regions, []), places: [c.main_place, c.second_place].filter(Boolean),
      audience: c.audience, period: c.period, form: c.form, source: hand ? 'hand' : c.source, confidence: c.confidence, over, view: S.AUDIENCE_VIEWS[c.audience] || null };
  }
  function undoRun(runId) {
    const run = db.prepare('SELECT * FROM book_class_runs WHERE id = ?').get(runId);
    if (!run) throw Object.assign(new Error('No such run'), { status: 404 });
    if (run.undone_at) throw Object.assign(new Error('That run was already undone'), { status: 409 });
    if (job?.running) throw Object.assign(new Error('Wait for the classifier to finish'), { status: 409 });
    let restored = 0, kept = 0;
    db.transaction(() => {
      for (const u of db.prepare('SELECT * FROM book_class_undo WHERE run_id = ?').all(runId)) {
        const now = classOf(u.book_id);
        if (now && now.run_id !== runId) { kept++; continue; }   // changed again since: left as it is
        if (u.before) { const b = parse(u.before, {}); putRow(COLS.map(c => b[c] ?? null), parse(b.shelves, null)); projectBook(u.book_id); }
        else {
          dropRow(u.book_id);
          const was = parse(u.book_before, null);   // the book's labels as they were before the run
          if (was)
            db.prepare('UPDATE books SET genres = ?, tags = ?, audience = ?, kind = ?, field_sources = ? WHERE id = ?').run(
              was.genres,
              was.tags,
              was.audience,
              was.kind,
              was.field_sources,
              u.book_id
            );
        }
        restored++;
      }
      db.prepare("UPDATE book_classify_answers SET status = 'undone' WHERE run_id = ? AND status = 'applied'").run(runId);
      db.prepare("UPDATE book_class_runs SET undone_at = datetime('now') WHERE id = ?").run(runId);
    })();
    return { restored, kept };
  }

  // ── Jobs: runs that apply (the backlog on a click, new imports) ──
  let job = null, running = null;   // running: the job's promise (the post-processor waits for it)
  // A dry run going (classifierDryRun.js, 2026-12-08) holds real runs back, so its "now" stays as it was.
  let busyElsewhere = () => false;
  function startJob(items, { kind, again = false, userId = null, label, runId: given = null, override = null, hint = null }) {
    if (job?.running) throw Object.assign(new Error('The classifier is already running'), { status: 409 });
    if (busyElsewhere()) throw Object.assign(new Error('Wait for the dry run to finish'), { status: 409 });
    if (!aiReady(TASK)) throw Object.assign(new Error('No AI key for the Book Classifier\'s model (Settings › AI)'), { status: 400 });
    if (!items.length) throw Object.assign(new Error('Every book is classified already'), { status: 409 });
    const runId = given || crypto.randomUUID();
    // A run for new imports has its own row already (runImports); the others get one here.
    if (!given) db.prepare("INSERT INTO book_class_runs (id, kind, user_id, model, started_at, items) VALUES (?, ?, ?, ?, datetime('now'), ?)").run(runId, kind, userId, modelFor(TASK), items.length);
    job = {
      kind,
      running: true,
      runId,
      total: items.length,
      done: 0,
      failed: 0,
      reused: 0,
      applied: 0,
      review: 0,
      skipped: 0,
      cost: 0,
      current: null,
      errors: [],
      stop: false,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    const j = job;
    const work = async () => {
      for (const it of items) {
        if (j.stop) break;
        j.current = it.name;
        const r = await classify(it, { runId, again, hint, cache: items.length > 1 });
        j.cost += r.cost || 0; if (r.reused) j.reused++;
        if (r.error) { j.failed++; if (j.errors.length < 30) j.errors.push(`${it.name}: ${r.error}`); if (j.failed >= 3 && j.done < 3) { j.errors.push('Stopped after 3 failures in a row.'); break; } }
        else {
          if (routeOf(r.answer, r.proposal) === 'apply') { const x = applyAnswer(r.id, runId, { override }); j.applied += x.applied; j.skipped += x.skipped; }
          else { db.prepare("UPDATE book_classify_answers SET status = 'review' WHERE id = ?").run(r.id); j.review += it.bookIds.length; }
          // An item asked again: its older answers waiting for review give way to this one.
          db.prepare("UPDATE book_classify_answers SET status = 'superseded' WHERE item = ? AND status = 'review' AND id <> ?").run(it.item, r.id);
        }
        j.done++;
        db.prepare('UPDATE book_class_runs SET applied = ?, review = ?, skipped = ?, failed = ?, cost = ? WHERE id = ?').run(j.applied, j.review, j.skipped, j.failed, j.cost, runId);
      }
    };
    running = (async () => {
      try { await (ai.run ? ai.run({ label, userId }, work) : work()); }
      catch (e) { j.errors.push(e.message); }
      finally {
        Object.assign(j, { running: false, current: null, finishedAt: new Date().toISOString() });
        db.prepare("UPDATE book_class_runs SET finished_at = datetime('now') WHERE id = ?").run(runId);
        logger?.info?.('books-classifier', `${label} finished`, {
          applied: j.applied,
          review: j.review,
          skipped: j.skipped,
          failed: j.failed,
          reused: j.reused,
          cost: Math.round(j.cost * 10000) / 100 + '¢',
        });
      }
    })();
    return job;
  }
  // The backlog: every book not classified yet and not changed by hand; a series is one item.
  function backlogItems() {
    const done = new Set(db.prepare('SELECT book_id FROM book_class').all().map(r => r.book_id));
    const waiting = new Set(db.prepare("SELECT book_ids FROM book_classify_answers WHERE status = 'review'").all().flatMap(r => parse(r.book_ids, [])));
    const ids = db.prepare('SELECT id FROM books ORDER BY sort_title').all().map(r => r.id).filter(id => !done.has(id) && !waiting.has(id) && !handLocked(id));
    return itemsFor(ids);
  }
  const runBacklog = ({ userId = null } = {}) => { const items = backlogItems(); return startJob(items, { kind: 'backlog', userId, label: `Book classifier: ${items.length} books and series` }); };
  // ── The retag (tagging v2 step 5, 2026-12-08): the whole library asked again on an admin's click ──
  // Every book not changed by hand and not placed by an admin; a series once. Answers apply as in any run (sure and
  // likely; the rest wait for review), shelf changes too (user: "Apply all, with Undo"); the question carries each
  // book's shelves now, to keep unless wrong. A stopped retag continues: items answered since it began are not asked again.
  const RETAG = 'books_retag_since';
  const retagSince = () => { try { return db.prepare('SELECT value FROM settings WHERE key = ?').get(RETAG)?.value || null; } catch { return null; } };
  function retagItems(since = retagSince()) {
    const ids = db.prepare('SELECT id FROM books ORDER BY sort_title').all().map(r => r.id).filter(id => !handLocked(id) && classOf(id)?.source !== 'admin');
    const items = itemsFor(ids);
    if (!since) return { all: items, left: items };
    const answered = new Set(db.prepare('SELECT DISTINCT item FROM book_classify_answers WHERE created_at >= ? AND error IS NULL AND answer IS NOT NULL').all(since).map(r => r.item));
    return { all: items, left: items.filter(it => !answered.has(it.item)) };
  }
  function retagStatus() {
    const since = retagSince(), { all, left } = retagItems(since), per = perItem();
    return { since, items: all.length, books: all.reduce((n, it) => n + it.bookIds.length, 0), left: left.length, estimate: (since && left.length ? left.length : all.length) * per };
  }
  // fresh: begin again (after a finished retag); otherwise continue the one begun.
  function runRetag({ userId = null, fresh = false } = {}) {
    let since = retagSince();
    if (fresh || !since || !retagItems(since).left.length) {
      since = db.prepare("SELECT datetime('now') AS t").get().t;
      try { db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(RETAG, since); } catch { /* no settings table (tests) */ }
    }
    const { left } = retagItems(since);
    return startJob(left, { kind: 'retag', again: true, userId, label: `Book classifier: the whole library again (${left.length} books and series)` });
  }
  // ── Classify again (2026-12-02), on an admin's click: one book from its page (its series with it), or the books that
  // suggested a term. The AI is asked afresh; the answer is applied or waits for review as in any run, and Undo covers it.
  // From the book page an admin's earlier choice gives way to the new answer (the admin asked); a term's books keep it.
  const itemOf = key => (String(key).startsWith('series:')
    ? itemsFor(db.prepare('SELECT book_id FROM book_series_entries WHERE series_id = ? AND main = 1 LIMIT 1').all(String(key).slice(7)).map(r => r.book_id))[0]
    : itemsFor([String(key)])[0]) || null;
  async function classifyBookAgain(bookId, { userId = null } = {}) {
    const it = itemOf(bookId);
    if (!it) throw Object.assign(new Error('Book not found'), { status: 404 });
    if (job?.running) await running;
    startJob([it], { kind: 'again', again: true, override: new Set([String(bookId)]), userId, hint: hintFor(proposedBy(it.item)), label: `Book classifier: ${it.name} again` });
    await running;
    const out = { applied: job.applied, review: job.review, failed: job.failed, error: job.errors[0] || null, cost: job.cost, books: it.bookIds.length };
    return { ...out, shelving: viewOf(bookId) };
  }
  // Hand a book back to the classifier (2026-12-08, user: books changed by hand could not be cleared): its genres and tags
  // are no longer locked, so later runs may change them; again: ask the classifier about it now (its shelves today go
  // with the question). Its labels stay as they are until then.
  async function handBack(bookId, { again = false, userId = null } = {}) {
    const b = db.prepare('SELECT locked FROM books WHERE id = ?').get(String(bookId));
    if (!b) throw Object.assign(new Error('Book not found'), { status: 404 });
    const left = parse(b.locked, []).filter(f => f !== 'genres' && f !== 'tags' && f !== 'extra');
    db.prepare("UPDATE books SET locked = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(left), String(bookId));
    ET.handBack(db, String(bookId));
    if (!again) return { shelving: viewOf(bookId) };
    return classifyBookAgain(String(bookId), { userId });
  }
  // The terms an item's latest answer suggested.
  const proposedBy = item =>
    (
      parse(
        db.prepare('SELECT answer FROM book_classify_answers WHERE item = ? AND answer IS NOT NULL ORDER BY id DESC LIMIT 1').get(item)
          ?.answer,
        {}
      ).propose || []
    ).map(p => String(p.term || ''));
  // A note for the prompt when terms a book suggested have since been added to the scheme.
  function hintFor(terms) {
    const want = new Set(terms.map(t => String(t).toLowerCase()));
    const added = addedList().filter(a => want.has(a.term.toLowerCase()));
    if (!added.length) return null;
    const what = a =>
      a.as === 'subject'
        ? 'a non-fiction subject'
        : a.as === 'shelf'
          ? `a shelf in ${a.parent}`
          : a.as === 'topic'
            ? `a topic in ${a.parent}`
            : a.as === 'tag'
              ? `a tag in ${a.parent}`
              : 'a tag for any fiction genre';
    return `NOTE FROM THE LIBRARIAN: ${added.map(a => `"${a.term}" (${what(a)}${a.note ? `: ${a.note}` : ''})`).join('; ')} ${added.length > 1 ? 'were' : 'was'} added to the vocabulary because this book asked for ${added.length > 1 ? 'them' : 'it'}. Use ${added.length > 1 ? 'them' : 'it'} when the book belongs there: a term that describes the book closely is a better home than a general subject such as Reference.`;
  }
  // term: the books that suggested a term an admin has since added (2026-12-05; user: the classifier kept its own
  // answers, Reference for The New Complete Dog Book after Pets & Animals was added): the prompt says so.
  function classifyItemsAgain(keys, { userId = null, label = null, term = null, override = null } = {}) {
    const items = [...new Map([...new Set((Array.isArray(keys) ? keys : []).map(String))].slice(0, 50).map(itemOf).filter(Boolean).map(it => [it.item, it])).values()];
    if (!items.length) throw Object.assign(new Error('No books to classify again'), { status: 400 });
    const hint = hintFor(term ? [term] : items.flatMap(it => proposedBy(it.item)));
    return startJob(items, { kind: 'again', again: true, userId, hint, override, label: label || `Book classifier: ${items.length} again` });
  }
  const stop = () => { if (job) job.stop = true; return job; };

  // ── New imports (cutover step 3, 2026-12-02): the post-processor's classifier, once for each new book ──
  // After the lookups and the enricher (metadataRoutes.runFlow), each book added since the mark is classified once:
  // a new book in a series already classified takes the series' answer with no AI call (its own form by rule); the
  // rest are asked, a new series once for all its books. Books already in the library are only classified on a click.
  const SINCE = 'books_classify_since';
  function sinceMark() {
    try {
      const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(SINCE)?.value;
      if (v) return v;
      const now = db.prepare("SELECT datetime('now') AS t").get().t;
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(SINCE, now);
      return null;   // the first time: everything already there is the backlog's
    } catch { return null; }
  }
  const askedIds = () => new Set(db.prepare("SELECT DISTINCT j.value AS id FROM book_classify_answers a, json_each(a.book_ids) j").all().map(r => r.id));
  function importIds() {
    const since = sinceMark();
    if (!since) return [];
    const asked = askedIds();
    return db.prepare('SELECT id FROM books WHERE created_at > ? AND id NOT IN (SELECT book_id FROM book_class) ORDER BY created_at').all(since)
      .map(r => r.id).filter(id => !asked.has(id) && !handLocked(id));
  }
  // A fiction book whose series is classified: the series' row, with this book's own form. → true when copied
  function fromSeries(id, runId) {
    const b = book(id), s = b?.kind !== 'nonfiction' ? mainSeries(id) : null;
    if (!s) return false;
    const mate = db.prepare(`SELECT c.* FROM book_class c JOIN book_series_entries e ON e.book_id = c.book_id
      WHERE e.series_id = ? AND e.main = 1 AND c.kind = 'fiction' AND c.book_id <> ? ORDER BY c.source = 'classifier' DESC, c.updated_at DESC LIMIT 1`).get(s.id, id);
    if (!mate) return false;
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO book_class_undo (run_id, book_id, before, book_before) VALUES (?, ?, NULL, ?)').run(runId, id, JSON.stringify(labelsOf(id)));
      if (!['fiction', 'nonfiction'].includes(b.kind)) db.prepare("UPDATE books SET kind = 'fiction' WHERE id = ?").run(id);
      putRow(COLS.map(c => (c === 'book_id' ? id : c === 'source' ? 'classifier' : c === 'run_id' ? runId : c === 'form' ? formOf(id) : mate[c] ?? null)), parse(mate.shelves, null));
      projectBook(id);
    })();
    return true;
  }
  // → { books, fromSeries, asked, applied, review, failed, cost } (null when nothing was new)
  async function runImports({ userId = null } = {}) {
    if (job?.running) await running;
    const ids = importIds();
    if (!ids.length) return null;
    const runId = crypto.randomUUID();
    db.prepare("INSERT INTO book_class_runs (id, kind, user_id, model, started_at, items) VALUES (?, 'import', ?, ?, datetime('now'), 0)").run(runId, userId, modelFor(TASK));
    let copied = 0;
    const left = [];
    for (const id of ids) { if (fromSeries(id, runId)) copied++; else left.push(id); }
    const out = { books: ids.length, fromSeries: copied, asked: 0, applied: copied, review: 0, failed: 0, cost: 0 };
    const items = itemsFor(left);
    if (items.length && aiReady(TASK)) {
      startJob(items, { kind: 'import', userId, runId, label: `Book classifier: ${plural(left.length, 'new book')}` });
      await running;
      Object.assign(out, { asked: items.length, applied: copied + job.applied, review: job.review, failed: job.failed, cost: job.cost });
    } else if (items.length) out.waiting = left.length;   // no AI key: classified later on a click
    db.prepare("UPDATE book_class_runs SET items = ?, applied = ?, review = ?, failed = ?, cost = ?, finished_at = datetime('now') WHERE id = ?")
      .run(items.length + copied, out.applied, out.review, out.failed, out.cost, runId);
    logger?.info?.('books-classifier', 'New books classified', out);
    return out;
  }

  // ── What the screens show ──
  const titleOf = (item, ids) => {
    const s = item.startsWith('series:') ? db.prepare('SELECT name FROM book_series WHERE id = ?').get(item.slice(7))?.name : null;
    return s ? `${s} (series, ${ids.length} book${ids.length === 1 ? '' : 's'})` : book(ids[0])?.title;
  };
  const rowView = r => {
    const ids = parse(r.book_ids, []), b = book(ids[0]) || {};
    return { id: r.id, item: r.item, bookId: ids[0], bookIds: ids, title: titleOf(r.item, ids), books: ids.length, model: r.model ? modelName(r.model) : null, error: r.error,
      // Where the book stands now (2026-12-08, the Catalog after tagging v2): its shelves by code and its additional tags.
      now: { kind: b.kind, genres: parse(b.genres, []), tags: parse(b.tags, []), home: null,
        shelves: SH.shelve({ kind: b.kind || classOf(ids[0])?.kind, genres: b.genres, tags: b.tags, locked: b.locked }).shelves, extra: b.id ? ET.termsOf(db, b.id).map(t => t.term) : [] },
      answer: parse(r.answer, null), proposal: parse(r.proposal, null), cost: r.cost };
  };

  // The shelves an answer gives: fiction its genres; non-fiction its shelves (an earlier answer: home and second).
  function shelvesOfProposal(p) {
    if (!p?.home) return null;
    if (p.kind === 'fiction') return [p.home.genre, p.second?.genre].filter(Boolean).map(subject => ({ subject, shelf: null }));
    const list = p.shelves?.length ? p.shelves : [p.home, p.second].filter(Boolean);
    return list.map(x => ({ subject: x.subject, shelf: x.shelf || null }));
  }
  // A run's answers with each book's labels and shelves before it (from its Undo record; as they stand when the answer
  // was not applied), for checking a run such as the trial (2026-12-07).
  function runAnswers(runId) {
    const undo = new Map(db.prepare('SELECT book_id, before, book_before FROM book_class_undo WHERE run_id = ?').all(runId).map(u => [u.book_id, u]));
    return db.prepare('SELECT * FROM book_classify_answers WHERE run_id = ? ORDER BY id').all(runId).map(r => {
      const v = rowView(r), id = parse(r.book_ids, [])[0], u = undo.get(id);
      const was = u ? parse(u.book_before, null) : null, wasRow = u ? parse(u.before, null) : null;
      const labels = was ? { kind: was.kind, genres: parse(was.genres, []), tags: parse(was.tags, []) } : { kind: v.now.kind, genres: v.now.genres, tags: v.now.tags };
      const extra = u ? (wasRow ? [...ET.carriedFrom(wasRow), ...parse(wasRow.extra, []).map(t => t.term)] : []) : ET.termsOf(db, id).map(t => t.term);
      // Applied with no Undo record: the book's labels were changed by hand, so the answer was not written onto it.
      const status = r.status === 'applied' && !u ? 'kept' : r.status;
      const before = SH.shelve(labels).shelves, after = shelvesOfProposal(v.proposal);
      return { ...v, status, now: { ...labels, home: null, shelves: before, extra }, shelvesChanged: !!after && !SH.sameShelves(before, after) };
    });
  }
  // ── Shelves changed by a run (2026-12-08, after the retag; user: "Keep or Put back"): each book whose shelves differ
  // from before the run, by code from its labels then and now, until an admin keeps it or puts it back. ──
  db.exec(`CREATE TABLE IF NOT EXISTS book_class_move_reviews (run_id TEXT NOT NULL, book_id TEXT NOT NULL, status TEXT NOT NULL,
    at TEXT DEFAULT (datetime('now')), PRIMARY KEY (run_id, book_id))`);
  const latestWholeRun = () => db.prepare("SELECT id FROM book_class_runs WHERE kind = 'retag' AND undone_at IS NULL ORDER BY started_at DESC LIMIT 1").get()?.id || null;
  function moves(runId = latestWholeRun()) {
    const run = runId ? db.prepare('SELECT id, kind, started_at, finished_at, undone_at FROM book_class_runs WHERE id = ?').get(runId) : null;
    if (!run) return { run: null, rows: [], kept: 0, putBack: 0 };
    const reviewed = new Map(db.prepare('SELECT book_id, status FROM book_class_move_reviews WHERE run_id = ?').all(runId).map(r => [r.book_id, r.status]));
    const answerOf = new Map();
    for (const a of db.prepare('SELECT book_ids, answer, confidence FROM book_classify_answers WHERE run_id = ?').all(runId)) for (const id of parse(a.book_ids, [])) answerOf.set(id, a);
    const rows = [];
    for (const u of db.prepare('SELECT u.book_id, u.book_before, b.title, b.kind, b.genres, b.tags, b.locked FROM book_class_undo u JOIN books b ON b.id = u.book_id WHERE u.run_id = ? ORDER BY b.sort_title').all(runId)) {
      if (reviewed.has(u.book_id)) continue;
      const was = parse(u.book_before, null);
      if (!was) continue;
      const kindNow = u.kind || classOf(u.book_id)?.kind;
      const before = SH.shelve({ kind: was.kind || kindNow, genres: was.genres, tags: was.tags }).shelves, now = SH.shelve({ kind: kindNow, genres: u.genres, tags: u.tags, locked: u.locked }).shelves;
      if (SH.sameShelves(before, now)) continue;
      const a = answerOf.get(u.book_id), c = classOf(u.book_id);
      const kb = new Set(before.map(x => `${x.subject}|${x.shelf || ''}`)), kn = new Set(now.map(x => `${x.subject}|${x.shelf || ''}`));
      const added = [...kn].some(k => !kb.has(k)), lost = [...kb].some(k => !kn.has(k));
      rows.push({ bookId: u.book_id, title: u.title, kind: kindNow, before, now, confidence: a?.confidence || null, reason: parse(a?.answer, {})?.reason || null,
        change: added && lost ? 'swapped' : lost ? 'lost' : 'added', changedSince: !!c && c.run_id !== runId });
    }
    // The riskier changes first (user, 2026-12-08): a shelf swapped, then a shelf lost, then shelves only added.
    const ORDER = { swapped: 0, lost: 1, added: 2 };
    rows.sort((x, y) => ORDER[x.change] - ORDER[y.change]);
    const n = st => [...reviewed.values()].filter(x => x === st).length;
    return { run, rows, kept: n('kept'), putBack: n('put_back') };
  }
  function keepMoves(runId, bookIds) {
    const ins = db.prepare("INSERT OR REPLACE INTO book_class_move_reviews (run_id, book_id, status) VALUES (?, ?, 'kept')");
    db.transaction(() => { for (const id of bookIds) ins.run(runId, String(id)); })();
    return { kept: bookIds.length };
  }
  // One book back as it was before the run: its row and labels (its new additional tags stay); not when the book was
  // changed again since.
  function putBack(runId, bookId) {
    const u = db.prepare('SELECT * FROM book_class_undo WHERE run_id = ? AND book_id = ?').get(runId, bookId);
    if (!u) throw Object.assign(new Error('That book was not changed by this run'), { status: 404 });
    if (job?.running) throw Object.assign(new Error('Wait for the classifier to finish'), { status: 409 });
    const now = classOf(bookId);
    if (now && now.run_id !== runId) throw Object.assign(new Error('The book was changed again since this run: change it on its page'), { status: 409 });
    db.transaction(() => {
      if (u.before) {
        const b = parse(u.before, {});
        b.extra = now?.extra ?? b.extra;
        putRow(COLS.map(c => b[c] ?? null), parse(b.shelves, null));
        projectBook(bookId);
      } else {
        const was = parse(u.book_before, null);
        if (was) db.prepare("UPDATE books SET genres = ?, tags = ?, audience = ?, kind = ?, field_sources = ?, updated_at = datetime('now') WHERE id = ?")
          .run(was.genres, was.tags, was.audience, was.kind, was.field_sources, bookId);
      }
      db.prepare("INSERT OR REPLACE INTO book_class_move_reviews (run_id, book_id, status) VALUES (?, ?, 'put_back')").run(runId, bookId);
    })();
    return { ok: true, shelving: viewOf(bookId) };
  }
  const reviewList = () => db.prepare("SELECT * FROM book_classify_answers WHERE status = 'review' ORDER BY id").all().map(rowView);
  function applyReview(answerId, userId = null) {
    const a = db.prepare("SELECT * FROM book_classify_answers WHERE id = ? AND status = 'review'").get(answerId);
    if (!a) throw Object.assign(new Error('That answer is not waiting for review'), { status: 404 });
    if (!parse(a.proposal, null)?.home) throw Object.assign(new Error('That answer has no home to apply'), { status: 400 });
    const runId = crypto.randomUUID();
    db.prepare("INSERT INTO book_class_runs (id, kind, user_id, model, started_at, finished_at, items) VALUES (?, 'review', ?, ?, datetime('now'), datetime('now'), 1)").run(runId, userId, a.model);
    const x = applyAnswer(answerId, runId, { setKind: true });   // an admin's Apply also settles fiction or non-fiction
    db.prepare('UPDATE book_class_runs SET applied = ?, skipped = ? WHERE id = ?').run(x.applied, x.skipped, runId);
    return x;
  }
  function dismissReview(answerId) {
    const r = db.prepare("UPDATE book_classify_answers SET status = 'dismissed' WHERE id = ? AND status = 'review'").run(answerId);
    if (!r.changes) throw Object.assign(new Error('That answer is not waiting for review'), { status: 404 });
    return { ok: true };
  }
  // The last 12 runs, and the latest whole-library run however old (2026-12-08).
  const runs = () => {
    const list = db.prepare('SELECT * FROM book_class_runs ORDER BY started_at DESC, rowid DESC LIMIT 12').all();
    const whole = db.prepare("SELECT * FROM book_class_runs WHERE kind = 'retag' ORDER BY started_at DESC LIMIT 1").get();
    if (whole && !list.some(r => r.id === whole.id)) list.push(whole);
    return list.map(r => ({ ...r, model: r.model ? modelName(r.model) : null }));
  };
  // Where the books stand (2026-12-08, the Catalog after tagging v2; replaces "By home"): every fiction genre and
  // non-fiction subject of the scheme with the books on it and on each of its shelves or sub-genres, by code from the
  // books' own labels (shelving.js); a book stands on up to 3 shelves, so the counts add up to more than the books.
  const kindOfRow = b => (b.kind === 'fiction' || b.kind === 'nonfiction' ? b.kind : classOf(b.id)?.kind || null);
  function standing() {
    const fic = new Map(S.FICTION.map(g => [g[0], { name: g[0], note: g[1], books: 0, parts: new Map([...g[2], 'Science Fantasy'].map(n => [n, 0])) }]));
    const sub = new Map(S.SUBJECTS.map(x => [x[0], { name: x[0], note: x[1], books: 0, parts: new Map([...(x[2].length ? ['General'] : []), ...x[2]].map(n => [n, 0])) }]));
    const regions = new Map(S.places().regions.map(r => [r, 0])), countries = new Map();
    const countryNames = new Set(S.places().countries.map(c => c.name));
    for (const b of db.prepare('SELECT id, kind, genres, tags, locked FROM books').all()) {
      const kind = kindOfRow(b), placed = SH.shelve({ kind, genres: b.genres, tags: b.tags, locked: b.locked });
      if (!placed.shelves.length) continue;
      const tags = parse(b.tags, []);
      if (kind === 'fiction') {
        for (const g of placed.subjects) {
          const e = fic.get(g); if (!e) continue;
          e.books++;
          for (const t of tags) if (e.parts.has(t)) e.parts.set(t, e.parts.get(t) + 1);
        }
      } else {
        for (const name of placed.subjects) { const e = sub.get(name); if (e) e.books++; }
        for (const x of placed.shelves) { const e = sub.get(x.subject), k = x.shelf || 'General'; if (e?.parts.has(k)) e.parts.set(k, e.parts.get(k) + 1); }
        for (const r of placed.regions) regions.set(r, (regions.get(r) || 0) + 1);
        for (const t of tags) if (countryNames.has(t)) countries.set(t, (countries.get(t) || 0) + 1);
      }
    }
    const out = m => [...m.values()].map(e => ({ name: e.name, note: e.note, books: e.books, parts: [...e.parts].map(([name, books]) => ({ name, books })) }));
    return { fiction: out(fic), subjects: out(sub), regions: [...regions].map(([name, books]) => ({ name, books })),
      countries: [...countries].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, books]) => ({ name, books, region: S.regionOf(name) || null })), countryCount: countryNames.size };
  }
  function summary() {
    const total = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
    const views = { regional: db.prepare("SELECT COUNT(*) AS n FROM book_class WHERE regions != '[]'").get().n,
      youngAdult: db.prepare("SELECT COUNT(*) AS n FROM book_class WHERE audience = 'young adult'").get().n, children: db.prepare("SELECT COUNT(*) AS n FROM book_class WHERE audience = 'children'").get().n };
    const locked = db.prepare('SELECT id FROM books').all().filter(b => handLocked(b.id)).length;
    // Only books still in the library (2026-12-08: the screen said "439 books of 438").
    // The books not classified, each with why (2026-12-08, user: "one book not classified but i can't tell which").
    const waiting = new Set(db.prepare("SELECT book_ids FROM book_classify_answers WHERE status = 'review'").all().flatMap(r => parse(r.book_ids, [])));
    const notClassified = db.prepare('SELECT b.id, b.title FROM books b LEFT JOIN book_class c ON c.book_id = b.id WHERE c.book_id IS NULL ORDER BY b.sort_title LIMIT 200').all()
      .map(b => ({ id: b.id, title: b.title, why: handLocked(b.id) ? 'hand' : waiting.has(b.id) ? 'waiting' : 'new' }));
    return { total, classified: db.prepare('SELECT COUNT(*) AS n FROM book_class c JOIN books b ON b.id = c.book_id').get().n, locked, views, standing: standing(), notClassified };
  }
  // The books on one genre or subject (part: one of its shelves or sub-genres), with all their shelves.
  function booksOn(name, part = null) {
    const out = [];
    for (const b of db.prepare('SELECT id, title, kind, genres, tags, locked FROM books ORDER BY sort_title').all()) {
      const kind = kindOfRow(b), placed = SH.shelve({ kind, genres: b.genres, tags: b.tags, locked: b.locked });
      if (!placed.subjects.includes(name)) continue;
      const tags = parse(b.tags, []);
      if (part && (kind === 'fiction' ? !tags.includes(part) : !placed.shelves.some(x => x.subject === name && (x.shelf || 'General') === part))) continue;
      const c = classOf(b.id);
      out.push({ id: b.id, title: b.title, kind, shelves: placed.shelves, tags: tags.filter(t => !placed.shelves.some(x => x.shelf === t)), extra: ET.termsOf(db, b.id).length,
        confidence: c?.confidence || null, source: handLocked(b.id) ? 'hand' : c?.source || null });
    }
    return out;
  }
  function perItem() {
    const m = modelFor(TASK);
    const r = m ? db.prepare('SELECT AVG(cost) AS c, COUNT(*) AS n FROM (SELECT cost FROM book_classify_answers WHERE cost > 0 AND model = ? ORDER BY id DESC LIMIT 50)').get(m) : null;
    if (r?.n >= 5) return r.c;
    return m ? estimateCost(m, { input_tokens: 4500, output_tokens: 300 }) || 0 : 0;
  }
  cutoverOnce();
  // Terms the classifier suggested (cutover step 4, 2026-12-02; user: suggested terms are added in a new version):
  // each with how many books or series asked for it, from the latest answer of each item.
  function suggestedTerms({ all = false } = {}) {
    const latest = db.prepare(`SELECT a.* FROM book_classify_answers a WHERE a.answer IS NOT NULL
      AND a.id = (SELECT MAX(b.id) FROM book_classify_answers b WHERE b.item = a.item AND b.answer IS NOT NULL) ORDER BY a.id`).all();
    const T = G.taxonomy(), terms = new Map(), gone = dismissedSet();
    for (const r of latest) {
      const ids = parse(r.book_ids, []);
      for (const p of parse(r.answer, {}).propose || []) {
        const term = clip(p.term, 40), k = term.toLowerCase();
        if (!term || (!all && (T.tagOf.has(k) || T.genreOf.has(k) || gone.has(k)))) continue;   // already on the lists, or dismissed
        const t = terms.get(k) || terms.set(k, { term, count: 0, books: [], items: [], why: p.why || '' }).get(k);
        t.count++; t.items.push(r.item);
        if (t.books.length < 6) t.books.push({ id: ids[0], title: titleOf(r.item, ids) });
      }
    }
    return [...terms.values()].sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
  }
  // ── Accepting a suggested term (2026-12-05; user: "a way to accept and add them to the dictionary"). An admin
  // places it: a new non-fiction subject, a shelf or a topic in a subject, a tag in a fiction genre, or a tag for any
  // fiction genre, with a short note the classifier reads. Nothing is asked of the AI here: "Classify again" is its own
  // click. A dismissed term stops showing among the suggestions.
  function addTerm({ term, as, parent = null, note = '' } = {}) {
    const fail = m => Object.assign(new Error(m), { status: 400 });
    const name = clip(String(term || '').replace(/\s+/g, ' ').trim(), 40), k = name.toLowerCase();
    if (!name) throw fail('Which term?');
    // Topics and any-genre tags are additional tags since version 7 (2026-12-08): a term is added as a subject, a
    // shelf or a fiction sub-genre.
    if (!['subject', 'shelf', 'tag'].includes(as)) throw fail('Add it as a subject, a shelf in a subject, or a sub-genre in a fiction genre.');
    const T = G.taxonomy();
    // A former topic or any-genre tag (Cold War, Time Travel) may become a shelf or sub-genre (2026-12-08, Grow the
    // scheme); a name that already shelves books may not.
    if (schemeNames().has(k) || T.genreOf.has(k) || S.subject(name) || S.fiction(name)) throw fail(`"${name}" is already on the lists.`);
    if (as === 'subject' && T.tagOf.has(k)) throw fail(`"${name}" is already on the lists.`);
    let p = null;
    if (as === 'shelf' || as === 'topic') { p = S.subject(parent)?.[0]; if (!p) throw fail('Which subject does it belong to?'); }
    if (as === 'tag') { p = S.fiction(parent)?.[0]; if (!p) throw fail('Which fiction genre does it belong to?'); }
    const entry = { term: name, as, ...(p ? { parent: p } : {}), note: clip(String(note || '').replace(/\s+/g, ' ').trim(), 160), at: new Date().toISOString() };
    const list = [...addedList(), entry];
    putSetting(G.ADDED_SETTING, JSON.stringify(list));
    S.setAdded(list);
    logger?.info?.('books-classifier', 'A suggested term was added to the scheme', { term: name, as, parent: p });
    return { added: entry, terms: suggestedTerms(), scheme: schemeFor() };
  }
  // ── A tag made part of the scheme (2026-12-08, Grow the scheme; tagging v2 promotion): the books with it as an
  // additional tag and on that subject or genre take it as a label, by code with no AI call; a run with Undo. Books
  // changed by hand are left; a non-fiction book already on three shelves is listed instead. ──
  // preview: who would take it, nothing written (each with its shelves now and how strongly it carries the tag: 3 what
  // the book is about, 2 important in it, 1 present). only: the books an admin left ticked.
  function labelWith(term, as, parent, { preview = false, only = null } = {}) {
    const name = String(term || '').trim(), k = name.toLowerCase();
    if (!['shelf', 'tag'].includes(as)) throw Object.assign(new Error('A tag becomes a shelf or a sub-genre'), { status: 400 });
    const runId = preview ? null : crypto.randomUUID();
    const out = { runId, labelled: [], atCap: [], locked: [], left: [] };
    const tagged = db.prepare('SELECT book_id, MAX(weight) AS weight FROM book_extra_tags WHERE term = ? GROUP BY book_id').all(name);
    const keep = only ? new Set(only.map(String)) : null;
    const view = (b, placed, weight) => ({ id: b.id, title: b.title, shelves: placed.shelves, weight });
    const write = () => {
      if (runId) db.prepare("INSERT INTO book_class_runs (id, kind, model, started_at, finished_at, items) VALUES (?, 'promote', NULL, datetime('now'), datetime('now'), ?)").run(runId, tagged.length);
      for (const { book_id: id, weight } of tagged) {
        const b = book(id); if (!b) continue;
        const kind = b.kind === 'fiction' || b.kind === 'nonfiction' ? b.kind : classOf(id)?.kind;
        const placed = SH.shelve({ kind, genres: b.genres, tags: b.tags });
        if (!placed.subjects.includes(parent) || (as === 'tag') !== (kind === 'fiction')) continue;
        if (handLocked(id)) { out.locked.push(view(b, placed, weight)); continue; }
        const tags = parse(b.tags, []);
        if (tags.some(t => String(t).toLowerCase() === k)) continue;
        if (as === 'shelf' && placed.shelves.length >= SH.MAX_SHELVES && !placed.shelves.some(x => x.subject === parent && !x.shelf)) { out.atCap.push(view(b, placed, weight)); continue; }
        if (preview) { out.labelled.push(view(b, placed, weight)); continue; }
        if (keep && !keep.has(id)) { out.left.push(view(b, placed, weight)); continue; }
        const c = classOf(id);
        db.prepare('INSERT OR IGNORE INTO book_class_undo (run_id, book_id, before, book_before) VALUES (?, ?, ?, ?)').run(runId, id, c ? JSON.stringify(c) : null, JSON.stringify(labelsOf(id)));
        const src = parse(b.field_sources, {}); src.tags = 'promotion';
        const next = [...tags, name];
        db.prepare("UPDATE books SET tags = ?, field_sources = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(next), JSON.stringify(src), id);
        if (c) {
          if (kind === 'fiction') db.prepare('UPDATE book_class SET tags = ?, run_id = ? WHERE book_id = ?').run(JSON.stringify([...parse(c.tags, []), name]), runId, id);
          else db.prepare('UPDATE book_class SET run_id = ? WHERE book_id = ?').run(runId, id);
          syncRow(id, kind === 'nonfiction' ? SH.shelve({ kind, genres: b.genres, tags: next }).shelves : null);
        }
        db.prepare('DELETE FROM book_extra_tags WHERE book_id = ? AND term = ?').run(id, name);
        out.labelled.push(view(b, placed, weight));
      }
      if (runId) db.prepare('UPDATE book_class_runs SET items = ?, applied = ?, skipped = ? WHERE id = ?').run(out.labelled.length, out.labelled.length, out.atCap.length + out.locked.length + out.left.length, runId);
    };
    if (preview) write(); else db.transaction(write)();
    const byTitle = (a, b) => b.weight - a.weight || a.title.localeCompare(b.title);
    for (const l of [out.labelled, out.atCap, out.locked, out.left]) l.sort(byTitle);
    if (!preview) logger?.info?.('books-classifier', 'A tag became part of the scheme', { term: name, as, parent, labelled: out.labelled.length, atCap: out.atCap.length, left: out.left.length });
    return out;
  }
  function dismissTerm(term) {
    const k = String(term || '').trim().toLowerCase();
    if (!k) throw Object.assign(new Error('Which term?'), { status: 400 });
    const gone = dismissedSet(); gone.add(k);
    putSetting(DISMISSED, JSON.stringify([...gone].slice(-500)));
    return { terms: suggestedTerms() };
  }
  // The added terms, each with the books that asked for it (for "Classify its books again").
  function added() {
    const asks = new Map(suggestedTerms({ all: true }).map(t => [t.term.toLowerCase(), t]));
    return addedList().map(a => { const t = asks.get(a.term.toLowerCase()); return { ...a, count: t?.count || 0, items: t?.items || [] }; });
  }
  return {
    addTerm,
    dismissTerm,
    added,
    classify,
    itemsFor,
    runBacklog,
    backlogItems,
    stop,
    suggestedTerms,
    reviewList,
    applyReview,
    dismissReview,
    undoRun,
    runs,
    summary,
    booksOn,
    classOf,
    perItem,
    projectBook,
    labelsFrom,
    setByAdmin,
    classifyBookAgain,
    classifyItemsAgain,
    clearAdmin,
    viewOf,
    shelvingCheck,
    runAnswers,
    askItem,
    proposalFor,
    retagItems,
    retagStatus,
    runRetag,
    moves,
    keepMoves,
    putBack,
    labelWith,
    handBack,
    holdWhile: fn => { busyElsewhere = fn; },
    schemeFor,
    cutoverOnce,
    runImports,
    importIds,
    busy: () => !!job?.running,
    job: () => job,
    ready: () => !!aiReady(TASK),
    model: () => {
      const m = modelFor(TASK);
      return m ? modelName(m) : null;
    },
  };
}

function registerClassifierRoutes({ app, db, requireAdmin, logger = null, ...deps }) {
  const C = createClassifier({ db, logger, ...deps });
  const send = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The classifier failed. Please try again.' }); if (!e.status) logger?.warn?.('books-classifier', e.message); }
  };
  const user = req => req.user?.sub || null;
  app.get('/api/admin/bookshelf/classify', requireAdmin, send(() => {
    const backlog = C.backlogItems(), per = C.perItem();
    return { ready: C.ready(), model: C.model(),
      backlog: { items: backlog.length, books: backlog.reduce((n, it) => n + it.bookIds.length, 0), estimate: backlog.length * per },
      retag: C.retagStatus(),
      job: C.job(), review: C.reviewList(), runs: C.runs(), summary: C.summary(), terms: C.suggestedTerms(), added: C.added(), scheme: C.schemeFor(),
      // The post-processor's switch (cutover step 3): new books classified once each after a scan.
      auto: (() => { try { return db.prepare("SELECT value FROM settings WHERE key = 'books_auto_classify'").get()?.value !== '0'; } catch { return true; } })() };
  }));
  app.get('/api/admin/bookshelf/classify/on', requireAdmin, send(req => ({ books: C.booksOn(String(req.query.name || ''), req.query.part ? String(req.query.part) : null) })));
  app.get('/api/admin/bookshelf/classify/shelving', requireAdmin, send(() => C.shelvingCheck()));
  app.post('/api/admin/bookshelf/classify/backlog', requireAdmin, send(req => ({ job: C.runBacklog({ userId: user(req) }) })));
  // Grow the scheme (2026-12-08; schemeGrowth.js): one row per term, the classifier's requests and the tags on 5+ books
  // or series in one subject or genre; Add to the scheme (a tag's books labelled by code), Hide, Unhide, Merge.
  const SG = require('./schemeGrowth');
  app.get('/api/admin/bookshelf/classify/grow', requireAdmin, send(() => ({ ...SG.growList(db, { suggested: C.suggestedTerms() }), added: C.added() })));
  app.post('/api/admin/bookshelf/classify/grow/add', requireAdmin, send(req => {
    const { term, as, parent = null, note = '', books = null } = req.body || {};
    const { added } = C.addTerm({ term, as, parent, note });
    const labelled = as === 'shelf' || as === 'tag' ? C.labelWith(added.term, as, added.parent, { only: Array.isArray(books) ? books.slice(0, 5000) : null }) : null;
    return { added, labelled };
  }));
  // The books a shelf or sub-genre would be given to, before anything is added.
  app.post('/api/admin/bookshelf/classify/grow/preview', requireAdmin, send(req => {
    const { term, as, parent } = req.body || {};
    return C.labelWith(String(term || ''), as, String(parent || ''), { preview: true });
  }));
  app.post('/api/admin/bookshelf/classify/grow/hide', requireAdmin, send(req => ({ removed: ET.hide(db, req.body?.term) })));
  app.post('/api/admin/bookshelf/classify/grow/unhide', requireAdmin, send(req => ET.unhide(db, req.body?.term)));
  app.post('/api/admin/bookshelf/classify/grow/merge', requireAdmin, send(req => ET.merge(db, req.body?.from, req.body?.into)));
  // Broader tags (2026-12-08): group a tag under a broader one (Imperial Rome under Ancient Rome), or take it out.
  app.post('/api/admin/bookshelf/classify/grow/group', requireAdmin, send(req => ET.group(db, req.body?.term, req.body?.parent)));
  app.post('/api/admin/bookshelf/classify/grow/ungroup', requireAdmin, send(req => ET.ungroup(db, req.body?.term)));
  // Shelves changed by the latest whole-library run (or ?run=): Keep, or Put back one book (2026-12-08).
  app.get('/api/admin/bookshelf/classify/moves', requireAdmin, send(req => C.moves(req.query.run ? String(req.query.run) : undefined)));
  app.post('/api/admin/bookshelf/classify/moves/keep', requireAdmin, send(req => C.keepMoves(String(req.body?.run || ''), (Array.isArray(req.body?.books) ? req.body.books : []).slice(0, 2000))));
  app.post('/api/admin/bookshelf/classify/moves/put-back', requireAdmin, send(req => C.putBack(String(req.body?.run || ''), String(req.body?.book || ''))));
  app.post('/api/admin/bookshelf/classify/retag', requireAdmin, send(req => ({ job: C.runRetag({ userId: user(req), fresh: !!req.body?.fresh }) })));
  app.post('/api/admin/bookshelf/classify/stop', requireAdmin, send(() => ({ job: C.stop() })));
  app.post('/api/admin/bookshelf/classify/review/:id/apply', requireAdmin, send(req => C.applyReview(Number(req.params.id), user(req))));
  app.post('/api/admin/bookshelf/classify/review/:id/dismiss', requireAdmin, send(req => C.dismissReview(Number(req.params.id))));
  app.post('/api/admin/bookshelf/classify/runs/:id/undo', requireAdmin, send(req => C.undoRun(String(req.params.id))));
  app.get('/api/admin/bookshelf/classify/runs/:id/answers', requireAdmin, send(req => ({ answers: C.runAnswers(String(req.params.id)) })));
  // Classify again: one book from its page (waits for the answer), or the books that suggested a term (in the background).
  app.post('/api/admin/bookshelf/books/:id/hand-back', requireAdmin, send(req => C.handBack(String(req.params.id), { again: !!req.body?.again, userId: user(req) })));
  app.post('/api/admin/bookshelf/books/:id/classify-again', requireAdmin, send(req => C.classifyBookAgain(String(req.params.id), { userId: user(req) })));
  app.post(
    '/api/admin/bookshelf/classify/again',
    requireAdmin,
    send(req => ({
      job: C.classifyItemsAgain(req.body?.items, {
        userId: user(req),
        term: req.body?.term || null,
        label: req.body?.term ? `Book classifier: the books that suggested "${String(req.body.term).slice(0, 40)}"` : null,
      }),
    }))
  );
  // Suggested terms (2026-12-05): add one to the scheme, or dismiss it.
  app.post('/api/admin/bookshelf/classify/terms', requireAdmin, send(req => C.addTerm(req.body || {})));
  app.post('/api/admin/bookshelf/classify/terms/dismiss', requireAdmin, send(req => C.dismissTerm(req.body?.term)));
  // The book page (step 2): where a book stands, changed by an admin, or sent back to the classifier.
  app.get('/api/admin/bookshelf/classify/scheme', requireAdmin, send(() => C.schemeFor()));
  app.put('/api/admin/bookshelf/books/:id/class', requireAdmin, send(req => ({ shelving: C.setByAdmin(String(req.params.id), req.body || {}) })));
  app.delete('/api/admin/bookshelf/books/:id/class', requireAdmin, send(req => ({ shelving: C.clearAdmin(String(req.params.id)) })));
  return C;
}

module.exports = { createClassifier, registerClassifierRoutes, cleanAnswer, proposalOf, vocabulary, firstJson, LIMITS, VERSION };
