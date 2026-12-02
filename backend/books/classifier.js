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
const VERSION = 2;   // 2 (2026-12-01): relations between places, one second spot ("also"), tighter topics, a reason about the book
const LIMITS = { fictionTags: 6, places: 3, periods: 2, topics: 3, propose: 3 };
const TRIAL_SIZE = 30;
// Books the user named when the plan was made (2026-12-01): always in the trial when the library has them.
const NAMED = ['Impossible Exodus', 'Elder Race', 'Dragonflight', 'The Space Between', 'Seven Stones to Stand or Fall', 'A Fugitive Green'];
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const firstJson = text => {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch { /* look inside */ }
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s >= 0 && e > s) { try { return JSON.parse(t.slice(s, e + 1)); } catch { /* unreadable */ } }
  return null;
};

// ── The vocabulary, as the classifier reads it ──
function vocabulary() {
  const T = G.taxonomy();
  const note = x => (x.note ? ` — ${x.note}` : '');
  const tagsOf = g => T.tags.filter(t => t.genre === g);
  const fictionAny = T.tags.filter(t => !t.genre && !t.group && t.kind !== 'nonfiction');
  const periods = T.tags.filter(t => t.group === 'Period');
  const regions = T.tags.filter(t => t.group === 'Region'), countries = T.tags.filter(t => t.group === 'Country');
  const lines = ['FICTION home genres (choose exactly one):'];
  for (const g of T.genres.filter(x => x.kind === 'fiction')) {
    lines.push(`- ${g.name}${note(g)}`);
    for (const t of tagsOf(g.name)) lines.push(`    tag ${t.name}${note(t)}`);
  }
  lines.push('Fiction tags for any home genre:', ...fictionAny.map(t => `- ${t.name}${note(t)}`));
  lines.push('Periods (fiction: only a historical setting; non-fiction: the time it is mainly about):', ...periods.map(t => `- ${t.name}${note(t)}`));
  lines.push('', 'NON-FICTION subjects (choose the one a library would class it under), each with its topics:');
  for (const g of T.genres.filter(x => x.kind === 'nonfiction')) {
    lines.push(`- ${g.name}${note(g)}`);
    for (const t of tagsOf(g.name)) lines.push(`    topic ${t.name}${note(t)}`);
  }
  lines.push(`Regions: ${regions.map(t => t.name).join(', ')}`);
  lines.push(`Countries (each in one region): ${countries.map(t => `${t.name} [${t.within}]${t.note ? ` (${t.note})` : ''}`).join(', ')}`);
  return lines.join('\n');
}
const RULES = [
  'Decide first whether the book is fiction or non-fiction.',
  'Fiction: exactly one home genre, the section a good bookshop would shelve it in. A book that crosses genres keeps one home and says the rest with tags (Science Fantasy, Love Story, Time Travel…). Tags only from its home genre\'s list and the list for any home genre, at most 6; a period only for a historical setting.',
  'Non-fiction: the one subject; mainPlace, the one country (when it is on the list) or else region the book is mainly about, or null for the whole world or no place; places, at most 3; periods, 1 or 2 for the time it is mainly about.',
  'Topics: only what the book is mainly about, usually 1 or 2, at most 3; at most one from another subject than the book\'s, and only when it is central (a book on Iraqi Jews in Israel: Migration & Diaspora and Judaism; a book on a lobby\'s influence on foreign policy: International Relations, not Political Economy or Religion & Politics).',
  'relations: true when the book is mainly about relations between places in different regions (one country\'s policy toward another region, a war between two regions); a region\'s own politics or its states\' relations with each other are not. Then mainPlace is the place the policy is about.',
  'also: at most one second spot where readers would also look, only when the book truly belongs there too: {"place": "<region or country>"} for a book about relations, or {"topic": "<a central topic from another subject>"}; otherwise null. Most books have none.',
  'Use only names from the lists and follow each note. Leave a term out rather than pick a near miss. The book sites\' subjects are reader tags: hints, often wrong.',
  'reason: one sentence on what the book is about and why that subject (or home genre); never name shelves.',
  'confidence: "sure" only when the description makes the answer plain; "likely" when it is a judgement; "unsure" when you are guessing.',
  'propose: up to 3 terms missing from the lists that readers would browse by, each with why; an empty list is normal.',
].join('\n');
const SHAPE = 'Reply with JSON only: {"kind": "fiction" | "nonfiction", "home": "<fiction home genre>" | null, "tags": ["…"], "subject": "<non-fiction subject>" | null, ' +
  '"mainPlace": "…" | null, "places": ["…"], "periods": ["…"], "topics": ["…"], "relations": true | false, "also": {"place": "…"} | {"topic": "…"} | null, ' +
  '"confidence": "sure" | "likely" | "unsure", "reason": "<one sentence>", "propose": [{"term": "…", "why": "…"}]}';

// ── An answer, checked against the lists and the limits ──
function cleanAnswer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const T = G.taxonomy(), dropped = [];
  const tag = n => T.tagOf.get(String(n || '').trim().toLowerCase()) || null;
  const genre = n => T.genreOf.get(String(n || '').trim().toLowerCase()) || null;
  const list = (v, ok, max) => {
    const out = [];
    for (const n of Array.isArray(v) ? v : []) {
      const t = tag(n);
      if (t && ok(t) && !out.includes(t.name)) { if (out.length < max) out.push(t.name); } else if (n && !(t && (out.includes(t.name) || t.group === 'Period'))) dropped.push(String(n));
    }
    return out;
  };
  const kind = raw.kind === 'fiction' || raw.kind === 'nonfiction' ? raw.kind : null;
  const conf = ['sure', 'likely', 'unsure'].includes(raw.confidence) ? raw.confidence : 'unsure';
  const propose = (Array.isArray(raw.propose) ? raw.propose : []).filter(p => p && p.term).slice(0, LIMITS.propose).map(p => ({ term: clip(p.term, 40), why: clip(p.why, 160) }));
  const base = { kind, confidence: conf, reason: clip(raw.reason, 300), propose, dropped };
  if (kind === 'fiction') {
    const home = genre(raw.home)?.kind === 'fiction' ? genre(raw.home).name : null;
    if (raw.home && !home) dropped.push(String(raw.home));
    const tags = list(raw.tags, t => (t.genre ? t.genre === home : !t.group && t.kind !== 'nonfiction'), LIMITS.fictionTags);
    const periods = list([...(raw.periods || []), ...(raw.tags || []).filter(n => tag(n)?.group === 'Period')], t => t.group === 'Period', 1);
    return { ...base, home, tags, periods };
  }
  if (kind === 'nonfiction') {
    const subject = genre(raw.subject)?.kind === 'nonfiction' ? genre(raw.subject).name : null;
    if (raw.subject && !subject) dropped.push(String(raw.subject));
    const placeOk = t => t.group === 'Region' || t.group === 'Country';
    let places = list(raw.places, placeOk, LIMITS.places);
    const main = tag(raw.mainPlace) && placeOk(tag(raw.mainPlace)) ? tag(raw.mainPlace).name : null;
    if (main && !places.includes(main)) places = [main, ...places].slice(0, LIMITS.places);
    // Topics: the subject's own, and at most one from another subject (user, 2026-12-01: a topic brings its subject).
    let foreign = 0;
    const topics = list(raw.topics, t => {
      if (!t.genre || G.taxonomy().genreOf.get(t.genre.toLowerCase())?.kind !== 'nonfiction') return false;
      if (t.genre === subject) return true;
      return ++foreign <= 1;
    }, LIMITS.topics);
    // One second spot: a place (relations) or a central topic of another subject.
    let also = null;
    const a = raw.also && typeof raw.also === 'object' ? raw.also : null;
    if (a?.place && tag(a.place) && placeOk(tag(a.place))) also = { place: tag(a.place).name };
    else if (a?.topic && tag(a.topic)?.genre && tag(a.topic).genre !== subject && G.taxonomy().genreOf.get(tag(a.topic).genre.toLowerCase())?.kind === 'nonfiction') also = { topic: tag(a.topic).name };
    else if (a && (a.place || a.topic)) dropped.push(String(a.place || a.topic));
    if (also?.topic && !topics.includes(also.topic)) topics.push(also.topic);
    return { ...base, subject, mainPlace: main, places, periods: list(raw.periods, t => t.group === 'Period', LIMITS.periods), topics: topics.slice(0, LIMITS.topics),
      relations: raw.relations === true, also };
  }
  return { ...base, home: null, tags: [] };
}

// The labels and home an answer gives (rules only). callNumbers: the book's; flags: what a person should look at.
function proposalOf(answer, { callNumbers = [], description = '' } = {}) {
  if (!answer?.kind) return { flags: ['The reply did not say fiction or non-fiction'] };
  const flags = [];
  if (answer.confidence !== 'sure') flags.push(answer.confidence === 'likely' ? 'Likely, not sure' : 'Unsure');
  if (String(description || '').trim().length < 80) flags.push('No description to read');
  if (answer.kind === 'fiction') {
    if (!answer.home) return { kind: 'fiction', flags: [...flags, 'No home genre from the list'] };
    const s = G.settle([answer.home], [...answer.tags, ...answer.periods], { kind: 'fiction', maxGenres: 1 });
    return { kind: 'fiction', genres: s.genres, tags: s.tags, home: { section: answer.home, shelf: null }, flags };
  }
  if (!answer.subject) return { kind: 'nonfiction', flags: [...flags, 'No subject from the list'] };
  const tags = [...answer.places, ...answer.periods, ...answer.topics];
  const byRules = P.placeBook({ genres: [answer.subject], tags }, callNumbers, { mainPlace: answer.mainPlace });
  let home = byRules;
  // Relations between places in different regions stand in International Relations (user, 2026-12-01), whatever the
  // call number says (E183.8, US foreign relations, files under US history); the place they are about is a second spot.
  if (answer.relations) {
    home = { section: P.POLITICS, shelf: 'International Relations', source: 'classifier', reason: 'About relations between places in different regions' };
    if (byRules.source === 'lcc' && byRules.section !== P.POLITICS) flags.push(`Call number ${byRules.callNumber} would shelve it in ${byRules.section} › ${byRules.shelf}`);
  } else if (byRules.source === 'lcc') {
    const bySubject = P.placeBook({ genres: [answer.subject], tags }, [], { mainPlace: answer.mainPlace });
    if (bySubject.section !== byRules.section) flags.push(`Call number says ${byRules.section}; the classifier says ${bySubject.section}`);
  }
  // The genres: the home section's subject first, so the shelf and the genre list agree.
  const homeGenre = home.section === P.HISTORY ? 'History' : home.section === P.OTHER ? null : home.section;
  const s = G.settle([...new Set([homeGenre, answer.subject].filter(Boolean))], tags, { kind: 'nonfiction' });
  // The one second spot, shelved by the same rules; dropped when it is the home itself.
  let also = null;
  if (answer.also?.place) { const x = P.placeBook({ genres: ['History'], tags: [answer.also.place] }, [], { mainPlace: answer.also.place }); also = { section: x.section, shelf: x.shelf, why: `Also about ${answer.also.place}` }; }
  else if (answer.also?.topic) { const g = G.taxonomy().tagOf.get(answer.also.topic.toLowerCase())?.genre; const x = P.placeBook({ genres: [g], tags: [answer.also.topic] }, []); also = { section: x.section, shelf: x.shelf, why: `Also about ${answer.also.topic}` }; }
  if (also && also.section === home.section && also.shelf === home.shelf) also = null;
  return { kind: 'nonfiction', genres: s.genres, tags: s.tags, home: { section: home.section, shelf: home.shelf, source: home.source, reason: home.reason }, also, flags };
}

function createClassifier({ db, ai = null, aiReady = () => false, callCost = () => 0, estimateCost = () => 0, modelFor = () => null, modelName = m => m, logger = null, placement = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_classify_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, book_ids TEXT NOT NULL, run_id TEXT, trial INTEGER NOT NULL DEFAULT 0,
    input_hash TEXT, model TEXT, answer TEXT, proposal TEXT, confidence TEXT, cost REAL, error TEXT,
    status TEXT NOT NULL DEFAULT 'proposed', created_at TEXT DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX IF NOT EXISTS book_classify_item ON book_classify_answers(item, input_hash)');
  const PL = placement || P.createPlacement(db);
  const book = id => db.prepare('SELECT id, title, subtitle, kind, genres, tags, description, first_published, year, publisher, line, isbn FROM books WHERE id = ?').get(id);
  const authorsOf = id => db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position").all(id).map(r => r.name);
  const subjectsOf = id => {
    const out = [];
    try { for (const r of db.prepare('SELECT data FROM book_candidates WHERE book_id = ? AND score >= 0.9').all(id)) for (const s of parse(r.data, {}).subjects || []) { const t = clip(s, 60); if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t); } } catch { /* none */ }
    return out.slice(0, 25);
  };
  const mainSeries = id => db.prepare('SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1').get(id) || null;
  const seriesBooks = sid => db.prepare('SELECT e.book_id AS id, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, b.sort_title').all(sid);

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
      ...(short ? [] : [`first published: ${b.first_published || b.year || '—'}`, `publisher${b.line ? ' and line' : ''}: ${[b.publisher, b.line].filter(Boolean).join(' · ') || '—'}`,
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
        const r = await ai.complete({ task: TASK, system: 'You are a careful librarian classifying books with a fixed vocabulary.', prompt: [promptOf(it), `The vocabulary:\n${vocabulary()}`, RULES, SHAPE].join('\n\n'),
          maxTokens: 700, thinking: 'off', source: 'books', jobId, timeout: 90000 });
        model = r.model; cost = callCost(r) || 0;
        answer = cleanAnswer(firstJson(r.text));
        if (!answer) throw new Error('The AI\'s reply could not be read');
      } catch (e) { error = e.message; }
    }
    const proposal = answer ? proposalOf(answer, { callNumbers: cn, description: first.description }) : null;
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
    const home = id => PL.homeOf(id)?.section || 'Other';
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

module.exports = { createClassifier, registerClassifierRoutes, cleanAnswer, proposalOf, vocabulary, LIMITS };
