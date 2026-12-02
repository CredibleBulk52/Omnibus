'use strict';
// ─── Books: the classifier (2026-12-01; claude/BOOKS_METADATA_PLAN.md, step 2) ───
// One AI call per book, or per series (decided once for all its books), reading what a librarian would: title, authors,
// description, the Library of Congress call number when there is one, and the book sites' subjects as hints only. It
// answers from the vocabulary (genres.js, with scope notes):
//   fiction      one home genre (user: no second genres), tags from that genre and the any-fiction list (crossovers such
//                as Science Fantasy), a period only for a historical setting
//   non-fiction  the subject a library would class it under, its main place, places, periods and topics
// plus a confidence and a one-line reason, and terms it thinks are missing (collected, never added on their own).
// From an answer the proposal follows by rules: genres and tags settled on the lists, and for non-fiction the home
// (placement.js: the call number first, else the subject; the region from the call number, else the main place).
// Step 2 is a trial: answers and proposals are stored and shown beside today's labels; nothing is applied. An answer
// is kept and reused while the book's facts and the vocabulary are the same (stable answers).
const crypto = require('crypto');
const G = require('./genres');
const P = require('./placement');

const TASK = 'book_enricher';          // the Book Enricher's model (Settings › AI): one AI setting for Books
const VERSION = 4;   // 3 (2026-12-01): the revised scheme (scheme.js): standard subjects, an earned second subject or genre, Regional Studies
                     // 4 (2026-12-01, first v3 trial): History › Surveys; topics from the second subject too; places only for
                     // books about the place; a series' audience is its main one; fewer call-number flags; shorter reasons
                     // (2026-12-01, second trial: forgiving JSON, one retry, Science Fantasy only on SF or Fantasy: no new version,
                     // since the questions are unchanged)
const LIMITS = { fictionTags: 3, topics: 2, propose: 3 };
const S = require('./scheme');
const TRIAL_SIZE = 30;
// Books the user named when the plan was made (2026-12-01): always in the trial when the library has them.
const NAMED = ['Impossible Exodus', 'The Israel Lobby and U.S. Foreign Policy', 'Elder Race', 'Dragonflight', 'The Space Between', 'Antony and Cleopatra'];
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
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
  'Fiction: genre, the section a good bookshop would shelve it in; secondGenre only as above, never Science Fiction with Fantasy (a book that mixes them keeps one and takes the tag Science Fantasy). tags: 1 to 3, only from its genres\' tags and the tags for any genre, following each note strictly (Classics only for a recognised classic more than 50 years old). period: only for a story set in a real past. form: Novella, Short Stories or Anthology for this book, else null; for a series always null.',
  'Non-fiction: subject, the section a good bookshop would shelve it in, and shelf, one of that subject\'s shelves. History\'s shelf is the period the book is mainly about, by the years in the period notes (1949–51 is 20th century, whenever the book was written); Surveys when it spans several periods. topics: 0 to 2 topics of its subject or its second subject; second: {"subject", "shelf"} only as above.',
  'History as a second subject only for a history of events; a history of ideas, of a field or of diplomacy as a practice stays with its own subject.',
  'mainPlace: only when the book is about a place itself (its history, politics, society, culture or art); a thinker\'s ideas or a technology are not about a place because of where they began (an introduction to Nietzsche has no place). Name the country when it is on the list, else its region (Tibet: East Asia); null for the whole world or no single place. secondPlace: only for a book about two places (relations between them). A place mentioned in passing is not the book\'s place.',
  'audience: for a series, the main audience of the series as a whole (adult when only some of its books are for younger readers).',
  'Use only names from the lists. Leave a term out rather than pick a near miss. The book sites\' subjects are reader tags: hints, often wrong.',
  'reason: one short sentence (at most 35 words) on what the book is about and why that genre or subject; never name shelves.',
  'confidence: "sure" only when the description makes the answer plain; "likely" when it is a judgement; "unsure" when you are guessing.',
  'propose: up to 3 terms missing from the lists that readers would browse by, each with why; an empty list is normal.',
].join('\n');
const SHAPE = 'Reply with JSON only: {"kind": "fiction" | "nonfiction", "audience": "adult" | "young adult" | "children", ' +
  '"genre": "…" | null, "secondGenre": "…" | null, "tags": ["…"], "period": "…" | null, "form": "…" | null, ' +
  '"subject": "…" | null, "shelf": "…" | null, "topics": ["…"], "second": {"subject": "…", "shelf": "…"} | null, "mainPlace": "…" | null, "secondPlace": "…" | null, ' +
  '"confidence": "sure" | "likely" | "unsure", "reason": "<one sentence>", "propose": [{"term": "…", "why": "…"}]}';

// ── An answer, held to the scheme and the limits; every name left out is listed ──
function cleanAnswer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const dropped = [];
  const keep = (v, ok) => { if (v && ok) return ok; if (v) dropped.push(String(v)); return null; };
  const kind = raw.kind === 'fiction' || raw.kind === 'nonfiction' ? raw.kind : null;
  const audience = ['adult', 'young adult', 'children'].includes(raw.audience) ? raw.audience : 'adult';
  const conf = ['sure', 'likely', 'unsure'].includes(raw.confidence) ? raw.confidence : 'unsure';
  const propose = (Array.isArray(raw.propose) ? raw.propose : []).filter(p => p && p.term).slice(0, LIMITS.propose).map(p => ({ term: clip(p.term, 40), why: clip(p.why, 160) }));
  const base = { kind, audience, confidence: conf, reason: clip(raw.reason, 300), propose, dropped };
  const { regions, countries } = S.places();
  const place = n => keep(n, S.named([...regions, ...countries.map(c => c.name)], n));
  if (kind === 'fiction') {
    const genre = keep(raw.genre, S.fiction(raw.genre)?.[0]);
    let second = keep(raw.secondGenre, S.fiction(raw.secondGenre)?.[0]);
    if (second === genre) second = null;
    const allowed = [...(S.fiction(genre)?.[2] || []), ...(S.fiction(second)?.[2] || []), ...S.FICTION_ANY];
    const tags = [];
    for (const t of Array.isArray(raw.tags) ? raw.tags : []) { const n = S.named(allowed, t); if (n && !tags.includes(n)) { if (tags.length < LIMITS.fictionTags) tags.push(n); } else if (!n) dropped.push(String(t)); }
    return { ...base, genre, second, tags, period: keep(raw.period, S.named(S.PERIODS, raw.period)), form: keep(raw.form, S.named(S.FORMS, raw.form)) };
  }
  if (kind === 'nonfiction') {
    const subj = S.subject(raw.subject);
    const shelfOf = (sb, sh) => (sb && sb[2].length ? S.named(sb[2], sh) : null);
    const shelf = subj && subj[2].length ? keep(raw.shelf, shelfOf(subj, raw.shelf)) : null;
    let second = null, sb = null;
    if (raw.second && typeof raw.second === 'object' && raw.second.subject) {
      sb = S.subject(raw.second.subject);
      if (sb && sb[0] !== subj?.[0]) second = { subject: sb[0], shelf: shelfOf(sb, raw.second.shelf) };
      else { if (!sb) dropped.push(String(raw.second.subject)); sb = null; }
    }
    // Topics of the home subject or of the second (Impossible Exodus: History, with Migration & Diaspora from Society).
    const topics = [], allowed = [...(subj?.[3] || []), ...(sb?.[3] || [])];
    for (const t of Array.isArray(raw.topics) ? raw.topics : []) { const n = S.named(allowed, t); if (n && !topics.includes(n)) { if (topics.length < LIMITS.topics) topics.push(n); } else if (!n) dropped.push(String(t)); }
    return { ...base, subject: keep(raw.subject, subj?.[0]), shelf, topics, second, mainPlace: place(raw.mainPlace), secondPlace: place(raw.secondPlace) };
  }
  return { ...base };
}

// What an answer gives, by the scheme's rules. firstYear: the earliest first-published year (Classics needs 50 years);
// callNumbers: the book's (a check); forms: each book's form for a series ([{ id, title, form }]).
const LCC_REGIONAL = new Set(['Politics and Social Sciences', 'Biography and Autobiography', 'Memoir', 'Journalism and True Crime', 'Travel Writing']);
function proposalOf(answer, { callNumbers = [], description = '', firstYear = null, forms = null } = {}) {
  if (!answer?.kind) return { flags: ['The reply did not say fiction or non-fiction'] };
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
    if (genres.includes('Romance')) tags = tags.filter(t => t !== 'Love Story');
    // Science Fantasy says a science fiction or fantasy book mixes the two; on any other genre it is a mistake (Outlander).
    if (tags.includes('Science Fantasy') && !genres.some(g => g === 'Science Fiction' || g === 'Fantasy')) { tags = tags.filter(t => t !== 'Science Fantasy'); flags.push('Science Fantasy left off: neither Science Fiction nor Fantasy'); }
    const year = Number(firstYear);
    if (tags.includes('Classics') && Number.isFinite(year) && year > new Date().getFullYear() - 50) { tags = tags.filter(t => t !== 'Classics'); flags.push(`Classics left off: first published ${year}`); }
    const period = answer.period && (genres.some(g => S.PERIOD_GENRES.has(g)) || tags.includes('Alternate History')) ? answer.period : null;
    return { kind: 'fiction', home: { genre: answer.genre }, second: second ? { genre: second } : null, tags: tags.slice(0, 4), period, form: forms ? null : answer.form, forms, copies, flags };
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
  if (lcc && !regional && lcc !== answer.subject && lcc !== answer.second?.subject) flags.push(`Call number ${c.text} says ${lcc}`);
  return { kind: 'nonfiction', home: { subject: answer.subject, shelf: shelf || null }, second: answer.second, topics: answer.topics, mainPlace: answer.mainPlace, secondPlace: answer.secondPlace,
    regions, copies, callNumber: c?.text || null, flags };
}

function createClassifier({ db, ai = null, aiReady = () => false, callCost = () => 0, estimateCost = () => 0, modelFor = () => null, modelName = m => m, logger = null, placement = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_classify_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, book_ids TEXT NOT NULL, run_id TEXT, trial INTEGER NOT NULL DEFAULT 0,
    input_hash TEXT, model TEXT, answer TEXT, proposal TEXT, confidence TEXT, cost REAL, error TEXT,
    status TEXT NOT NULL DEFAULT 'proposed', created_at TEXT DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX IF NOT EXISTS book_classify_item ON book_classify_answers(item, input_hash)');
  const PL = placement || P.createPlacement(db);
  const book = id => db.prepare('SELECT id, title, subtitle, kind, genres, tags, description, first_published, year, publisher, line, isbn, pages FROM books WHERE id = ?').get(id);
  const authorsOf = id => db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position").all(id).map(r => r.name);
  const subjectsOf = id => {
    const out = [];
    try { for (const r of db.prepare('SELECT data FROM book_candidates WHERE book_id = ? AND score >= 0.9').all(id)) for (const s of parse(r.data, {}).subjects || []) { const t = clip(s, 60); if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t); } } catch { /* none */ }
    return out.slice(0, 25);
  };
  const mainSeries = id => db.prepare('SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1').get(id) || null;
  const seriesBooks = sid => db.prepare('SELECT e.book_id AS id, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, b.sort_title').all(sid);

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
    const b = book(id), cn = PL.callNumbersOf(b, null);
    return [`title: ${b.title}${b.subtitle ? `: ${b.subtitle}` : ''}`, `authors: ${authorsOf(id).join('; ') || '—'}`,
      ...(short ? [] : [`first published: ${b.first_published || b.year || '—'}`, `pages: ${b.pages || '—'}`, `publisher${b.line ? ' and line' : ''}: ${[b.publisher, b.line].filter(Boolean).join(' · ') || '—'}`,
        `Library of Congress call number: ${cn[0] || '—'}`, `the book sites' subjects (hints only): ${subjectsOf(id).join('; ') || '—'}`]),
      `description: ${b.description ? `"${clip(b.description, short ? 500 : 1500)}"` : '— (none)'}`].join('\n');
  }
  function promptOf(it) {
    if (!it.seriesId) return `A book to classify for a library's shelves:\n${blockOf(it.bookIds[0])}`;
    const picks = [...new Set([it.bookIds[0], it.bookIds[Math.floor(it.bookIds.length / 2)], it.bookIds[it.bookIds.length - 1]])];
    const titles = seriesBooks(it.seriesId).map(x => `${x.position ? `#${x.position} ` : ''}${book(x.id)?.title}`).join('; ');
    return `A fiction series to classify as a whole (every book in it gets this answer): ${it.name}, ${it.bookIds.length} books: ${clip(titles, 900)}\n\n` +
      picks.map((id, i) => `Book ${i + 1}:\n${blockOf(id, { short: i > 0 })}`).join('\n\n');
  }
  const hashOf = it => crypto.createHash('sha1').update(`${VERSION}|${G.genreVersion()}|${promptOf(it)}`).digest('hex').slice(0, 16);

  async function classify(it, { runId, trial, again = false }) {
    const hash = hashOf(it);
    const kept = !again && db.prepare("SELECT * FROM book_classify_answers WHERE item = ? AND input_hash = ? AND error IS NULL AND answer IS NOT NULL ORDER BY id DESC LIMIT 1").get(it.item, hash);
    const first = book(it.bookIds[0]), cn = PL.callNumbersOf(first, null);
    let answer = null, model = null, cost = 0, error = null;
    if (kept) { answer = parse(kept.answer, null); model = kept.model; }
    else {
      const jobId = crypto.randomUUID();
      try {
        // An unreadable reply is asked once more, within the same run the admin started.
        for (let attempt = 1; attempt <= 2 && !answer; attempt++) {
          const r = await ai.complete({ task: TASK, system: 'You are a careful librarian classifying books with a fixed vocabulary.', prompt: [promptOf(it), `The vocabulary:\n${vocabulary()}`, RULES, SHAPE].join('\n\n'),
            maxTokens: 1200, thinking: 'off', source: 'books', jobId, timeout: 90000 });
          model = r.model; cost += callCost(r) || 0;
          answer = cleanAnswer(firstJson(r.text));
          if (!answer && attempt === 2) { const t = String(r.text || '').trim(); throw new Error(`The AI's reply could not be read, twice (${t.length} characters${t ? `, ending "${clip(t.slice(-80), 80)}"` : ''})`); }
        }
      } catch (e) { error = e.message; }
    }
    const years = it.bookIds.map(id => parseInt(String(book(id)?.first_published || book(id)?.year || '').slice(0, 4), 10)).filter(Number.isFinite);
    const forms = it.seriesId ? it.bookIds.map(id => ({ id, title: book(id)?.title, form: formOf(id) })).filter(x => x.form) : null;
    const proposal = answer ? proposalOf(answer, { callNumbers: cn, description: first.description, firstYear: years.length ? Math.min(...years) : null, forms }) : null;
    db.prepare(`INSERT INTO book_classify_answers (item, book_ids, run_id, trial, input_hash, model, answer, proposal, confidence, cost, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(it.item, JSON.stringify(it.bookIds), runId, trial ? 1 : 0, hash, model, answer ? JSON.stringify(answer) : null, proposal ? JSON.stringify(proposal) : null, answer?.confidence || null, cost || null, error);
    return { answer, proposal, cost, error, reused: !!kept };
  }

  // ── The trial: the named books, then a spread of fiction series and non-fiction sections ──
  function pickTrial(n = TRIAL_SIZE) {
    const all = db.prepare('SELECT id, title, kind FROM books ORDER BY id').all();
    const chosen = [];
    for (const t of NAMED) { const b = all.find(x => x.title.toLowerCase() === t.toLowerCase()); if (b) chosen.push(b.id); }
    const fiction = all.filter(b => b.kind === 'fiction'), nonfiction = all.filter(b => b.kind === 'nonfiction');
    const seriesSeen = new Set(chosen.map(id => mainSeries(id)?.id).filter(Boolean));
    for (const b of fiction) {   // one book from each fiction series and some stand-alones, up to a third of the trial
      if (itemsFor(chosen).length >= Math.round(n / 3)) break;
      const s = mainSeries(b.id);
      if (s && seriesSeen.has(s.id)) continue;
      if (s) seriesSeen.add(s.id);
      chosen.push(b.id);
    }
    const home = id => S.FROM_GENRE[parse(book(id)?.genres, [])[0]] || 'Other';
    const bySection = new Map();
    for (const b of nonfiction) { const k = home(b.id); (bySection.get(k) || bySection.set(k, []).get(k)).push(b.id); }
    const queues = [...bySection.values()];
    for (let i = 0; itemsFor(chosen).length < n && queues.some(q => q.length); i++) { const q = queues[i % queues.length]; const id = q.shift(); if (id && !chosen.includes(id)) chosen.push(id); }
    return itemsFor(chosen).slice(0, n);
  }

  let job = null;
  function runTrial({ again = false, userId = null } = {}) {
    if (job?.running) throw Object.assign(new Error('The classifier is already running'), { status: 409 });
    if (!aiReady()) throw Object.assign(new Error('No AI key for the Book Enricher\'s model (Settings › AI)'), { status: 400 });
    const items = pickTrial(), runId = crypto.randomUUID();
    job = { running: true, runId, total: items.length, done: 0, failed: 0, reused: 0, cost: 0, current: null, errors: [], stop: false, startedAt: new Date().toISOString(), finishedAt: null };
    const work = async () => {
      for (const it of items) {
        if (job.stop) break;
        job.current = it.name;
        const r = await classify(it, { runId, trial: true, again });
        job.cost += r.cost || 0; if (r.reused) job.reused++;
        if (r.error) { job.failed++; if (job.errors.length < 30) job.errors.push(`${it.name}: ${r.error}`); if (job.failed >= 3 && job.done < 3) { job.errors.push('Stopped after 3 failures in a row.'); break; } }
        job.done++;
      }
    };
    const label = `Book classifier trial: ${items.length} books and series`;
    (async () => {
      try { await (ai.run ? ai.run({ label, userId }, work) : work()); }
      catch (e) { job.errors.push(e.message); }
      finally { Object.assign(job, { running: false, current: null, finishedAt: new Date().toISOString() }); logger?.info?.('books-classifier', `${label} finished`, { failed: job.failed, reused: job.reused, cost: Math.round(job.cost * 10000) / 100 + '¢' }); }
    })();
    return job;
  }
  const stop = () => { if (job) job.stop = true; return job; };

  // What the trial found, beside today's labels and home.
  function trialResults() {
    const last = db.prepare("SELECT run_id FROM book_classify_answers WHERE trial = 1 ORDER BY id DESC LIMIT 1").get()?.run_id;
    if (!last) return [];
    return db.prepare('SELECT * FROM book_classify_answers WHERE run_id = ? ORDER BY id').all(last).map(r => {
      const ids = parse(r.book_ids, []), b = book(ids[0]) || {};
      const s = r.item.startsWith('series:') ? db.prepare('SELECT name FROM book_series WHERE id = ?').get(r.item.slice(7))?.name : null;
      return { item: r.item, bookId: ids[0], title: s ? `${s} (series, ${ids.length} book${ids.length === 1 ? '' : 's'})` : b.title, books: ids.length, model: r.model ? modelName(r.model) : null, error: r.error,
        now: { kind: b.kind, genres: parse(b.genres, []), tags: parse(b.tags, []), home: b.kind === 'nonfiction' ? PL.homeOf(ids[0]) : null },
        answer: parse(r.answer, null), proposal: parse(r.proposal, null), cost: r.cost };
    });
  }
  function perItem() {
    const r = db.prepare('SELECT AVG(cost) AS c, COUNT(*) AS n FROM (SELECT cost FROM book_classify_answers WHERE cost > 0 ORDER BY id DESC LIMIT 50)').get();
    if (r?.n >= 5) return r.c;
    const m = modelFor(TASK);
    return m ? estimateCost(m, { input_tokens: 3200, output_tokens: 250 }) || 0 : 0;
  }
  return { classify, itemsFor, pickTrial, runTrial, stop, trialResults, perItem, job: () => job, ready: () => !!aiReady(), model: () => { const m = modelFor(TASK); return m ? modelName(m) : null; } };
}

function registerClassifierRoutes({ app, db, requireAdmin, logger = null, ...deps }) {
  const C = createClassifier({ db, logger, ...deps });
  const send = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The classifier failed. Please try again.' }); if (!e.status) logger?.warn?.('books-classifier', e.message); }
  };
  app.get('/api/admin/bookshelf/classify', requireAdmin, send(() => {
    const items = C.pickTrial();
    return { ready: C.ready(), model: C.model(), trial: { items: items.length, books: items.reduce((n, it) => n + it.bookIds.length, 0), estimate: items.length * C.perItem() },
      job: C.job(), results: C.trialResults() };
  }));
  app.post('/api/admin/bookshelf/classify/trial', requireAdmin, send(req => ({ job: C.runTrial({ again: !!req.body?.again, userId: req.user?.sub || null }) })));
  app.post('/api/admin/bookshelf/classify/stop', requireAdmin, send(() => ({ job: C.stop() })));
  return C;
}

module.exports = { createClassifier, registerClassifierRoutes, cleanAnswer, proposalOf, vocabulary, firstJson, LIMITS };
