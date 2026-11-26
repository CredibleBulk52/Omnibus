'use strict';
// ─── Books: the book enricher (AI; 2026-11-26) ───
// Like the comic enricher (series.json): it runs on its own ONCE for each newly imported book (after the
// lookups), and over the existing library only when an admin starts it (Library care › Metadata checks).
// One AI call per book (two when it first has to identify the book), task 'book_enricher' (Settings › AI).
// What it may do (user, 2026-11-26: all five):
//   1. pick   – choose among the records the sources returned (Metadata review) or say none fits
//   2. identify – read the book's first pages (EPUB/PDF) when its title says nothing or came from the file name;
//                 the normal lookup then runs again with what it found
//   3. genres – sort the book into the genre list when the sources gave none (and the Genres retag)
//   4. series – a series the sources did not give; applied only when a source record names the same series
//   5. description – a short, spoiler-free description when no source has one
// Sure answers are applied with the source 'assistant' and can be undone (the book as it was is kept);
// likely ones are only suggested (Metadata review). It never writes an ISBN the book's own text or file
// names do not contain. Every call goes through the shared AI client, so it shows in the AI activity feed.
const crypto = require('crypto');
const path = require('path');
const N = require('./names');
const STD = require('./standard');
const { GENRES, GENRE_VERSION } = require('./genres');
const { merge, fill } = require('./match');
const { epubText } = require('./sidecars');
const { pdfText } = require('./pdf');

const TASK = 'book_enricher';
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const GENRE_NAMES = new Set(GENRES.map(g => g[0]));
const KINDS = new Set(['fiction', 'nonfiction']), AUDIENCES = new Set(['adult', 'young adult', 'children']);
const CONF = new Set(['sure', 'likely', 'none', 'unsure']);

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

const SYSTEM = 'You keep the records of a home book library accurate. Work only from the material given and from well-established knowledge of published books. '
  + 'Never invent an ISBN, a date, a series or a publisher. When you are not sure, say so with the confidence values. Reply with one JSON object and nothing else.';

function createBookEnricher({ db, lookup: L, ai, aiReady = () => false, callCost = () => 0, estimateCost = () => 0, modelFor = () => null, modelName = m => m,
  getSetting = () => null, setSetting = () => {}, logger = null }) {

  // ── What a book still lacks ──────────────────────────────────────
  const row = id => db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM book_candidates c WHERE c.book_id = b.id) AS cand_count,
    (SELECT COUNT(*) FROM book_series_entries e WHERE e.book_id = b.id) AS series_count FROM books b WHERE b.id = ?`).get(id);
  function needsOf(b) {
    const genres = parse(b.genres, []);
    return {
      lookup: !b.metadata_status,
      pick: ['review', 'none'].includes(b.metadata_status) && b.cand_count > 0,
      identify: !!b.junk_title || b.identified_by === 'file name' || (b.metadata_status === 'none' && !b.cand_count),
      genres: !genres.length,
      series: !b.series_count && !b.line && b.kind !== 'nonfiction',
      description: !String(b.description || '').trim(),
    };
  }
  const anyNeed = n => n.pick || n.identify || n.genres || n.series || n.description;

  // ── The book as it is, for Undo ──────────────────────────────────
  const COLS = ['title', 'subtitle', 'sort_title', 'description', 'language', 'year', 'publisher', 'isbn', 'pages', 'first_published', 'edition_date', 'genres', 'tags',
    'kind', 'audience', 'line', 'line_index', 'junk_title', 'field_sources', 'locked', 'metadata_status', 'cover_file', 'genre_version'];
  function snapshot(id) {
    const b = db.prepare(`SELECT ${COLS.join(', ')} FROM books WHERE id = ?`).get(id);
    return {
      book: b,
      credits: db.prepare('SELECT c.person_id, c.role, c.position, p.name, p.sort_name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position').all(id),
      series: db.prepare('SELECT e.series_id, e.position, e.sort, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ?').all(id),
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
        db.prepare('INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort) VALUES (?, ?, ?, ?)').run(id, s.series_id, s.position, s.sort);
      }
      db.prepare('DELETE FROM book_identifiers WHERE book_id = ?').run(id);
      for (const i of snap.identifiers) db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, ?, ?)').run(id, i.scheme, i.value);
      db.exec(`DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
        DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);`);
    })();
  }

  // ── What the AI is shown ─────────────────────────────────────────
  const copiesOf = id => db.prepare('SELECT path, format FROM book_copies WHERE book_id = ? ORDER BY format').all(id);
  async function bookText(id) {
    for (const c of copiesOf(id)) {
      try {
        if (c.format === 'epub') { const t = await epubText(c.path); if (t) return t; }
        if (c.format === 'pdf') { const t = await pdfText(c.path); if (t) return t; }
      } catch { /* the next copy */ }
    }
    return '';
  }
  const candidatesOf = id => db.prepare('SELECT source, source_id, score, data FROM book_candidates WHERE book_id = ? ORDER BY score DESC LIMIT 8').all(id)
    .map(r => ({ ...parse(r.data, {}), source: r.source, sourceId: r.source_id, score: r.score }));
  const SRC = { hardcover: 'Hardcover', openlibrary: 'Open Library', google: 'Google Books' };
  const candLine = (c, i) => [`C${i + 1}. ${SRC[c.source] || c.source}: "${c.title || '?'}${c.subtitle ? `: ${c.subtitle}` : ''}"`,
    (c.authors || []).map(a => a.name).join(', ') || null, STD.validYear(c.firstPublished) || STD.validYear(c.editionDate) || null, c.publisher || null,
    c.series?.length ? `series ${c.series[0].name}${c.series[0].position ? ` #${c.series[0].position}` : ''}` : null,
    c.isbn13 ? `ISBN ${c.isbn13}` : null, c.description ? `"${clip(c.description, 220)}"` : null].filter(Boolean).join(' — ');
  const genreList = () => ['fiction', 'nonfiction'].map(k => `${k}: ${GENRES.filter(g => g[1] === k).map(g => g[0]).join(', ')}`).join('\n');

  function bookBlock(id, b) {
    const f = L.facts(id) || {};
    const files = copiesOf(id).map(c => `${path.basename(path.dirname(c.path))}/${path.basename(c.path)}`);
    return [
      `Title: ${b.title || '?'}${b.junk_title ? ' (this title is a file name or placeholder, not the real title)' : ''}`,
      b.subtitle ? `Subtitle: ${b.subtitle}` : null,
      `Authors: ${(f.authors || []).map(a => a.name).join('; ') || 'unknown'}`,
      f.series ? `Series: ${f.series}${f.seriesIndex ? ` #${f.seriesIndex}` : ''}` : null,
      f.isbns?.length ? `ISBNs: ${f.isbns.join(', ')}` : null,
      b.first_published || b.year ? `Year: ${b.first_published || b.year}` : null,
      b.publisher ? `Publisher: ${b.publisher}` : null,
      b.language ? `Language: ${b.language}` : null,
      `Files: ${files.join(' · ') || '—'}`,
      `Genres now: ${parse(b.genres, []).join(', ') || 'none'}`,
      b.description ? `Description now: "${clip(b.description, 400)}"` : 'Description now: none',
    ].filter(Boolean).join('\n');
  }

  function enrichPrompt(id, b, need, cands, text) {
    const parts = [`A book in the library:\n${bookBlock(id, b)}`];
    if (need.pick && cands.length) parts.push(`Records the book sources returned for it (Hardcover, Open Library, Google Books):\n${cands.map(candLine).join('\n')}`);
    if (text) parts.push(`Text from the first pages of the book's own file (front matter first; it may be cut off):\n<<<\n${text}\n>>>`);
    parts.push(`The genre list (use these names only, at most 4, most specific first):\n${genreList()}`);
    const ask = [];
    if (need.pick) ask.push('"pick": which record (C1, C2…) is this same book (the same work; any edition will do), or null if none is. confidence "sure" only when title and author clearly agree and nothing contradicts it; "likely" when probable; "none" when no record fits. Give a short reason.');
    if (need.identify) ask.push('"identity": the book\'s real title, subtitle and authors as printed in the text above (title page, copyright page) or, failing that, the file names. "isbn": only an ISBN printed in the text, else null. confidence "sure" only when the text names them plainly.');
    if (need.genres) ask.push('"genres": up to 4 names from the genre list; "kind": "fiction" or "nonfiction"; "audience": "adult", "young adult" or "children".');
    if (need.series) ask.push('"series": the story series this book belongs to and its number (e.g. {"name":"The Expanse","position":"3"}), only when you know it; a publisher\'s line (like "Very Short Introductions") is not a series. null when it stands alone or you do not know.');
    if (need.description) ask.push('"description": 2 to 4 plain sentences on what the book is about (its premise or subject), no spoilers beyond the opening, no praise or marketing words, not starting with "This book". Only when the text above or your knowledge of this exact book makes clear what it is about; else null.');
    parts.push(`Answer these:\n- ${ask.join('\n- ')}`);
    parts.push('Reply with JSON of this shape (use null for anything not asked or not known):\n'
      + '{"pick": {"candidate": "C1" | null, "confidence": "sure" | "likely" | "none", "reason": "…"} | null,\n'
      + ' "identity": {"title": "…", "subtitle": null, "authors": ["…"], "isbn": null, "confidence": "sure" | "likely" | "unsure"} | null,\n'
      + ' "genres": ["…"], "kind": "fiction" | "nonfiction" | null, "audience": "adult" | "young adult" | "children" | null,\n'
      + ' "series": {"name": "…", "position": "…", "confidence": "sure" | "likely" | "unsure"} | null,\n'
      + ' "description": "…" | null}');
    return parts.join('\n\n');
  }

  // Only well-formed parts of an answer are used.
  function clean(a) {
    if (!a || typeof a !== 'object') return null;
    const s = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const conf = v => (CONF.has(v) ? v : 'unsure');
    const out = {};
    if (a.pick && typeof a.pick === 'object') out.pick = { candidate: s(a.pick.candidate), confidence: conf(a.pick.confidence), reason: clip(a.pick.reason, 300) };
    if (a.identity && typeof a.identity === 'object' && s(a.identity.title)) {
      out.identity = { title: s(a.identity.title), subtitle: s(a.identity.subtitle), authors: (Array.isArray(a.identity.authors) ? a.identity.authors : []).map(s).filter(Boolean).slice(0, 6),
        isbn: s(a.identity.isbn), confidence: conf(a.identity.confidence) };
    }
    out.genres = [...new Set((Array.isArray(a.genres) ? a.genres : []).map(s).filter(g => g && GENRE_NAMES.has(g)))].slice(0, 4);
    out.kind = KINDS.has(a.kind) ? a.kind : null;
    out.audience = AUDIENCES.has(a.audience) ? a.audience : null;
    if (a.series && typeof a.series === 'object' && s(a.series.name)) out.series = { name: s(a.series.name), position: STD.position(a.series.position), confidence: conf(a.series.confidence) };
    const d = s(a.description);
    out.description = d && d.length >= 80 ? d.slice(0, 1500) : null;
    return out;
  }

  async function askAi(prompt, jobId, maxTokens = 1500) {
    const r = await ai.complete({ task: TASK, system: SYSTEM, prompt, maxTokens, thinking: 'off', source: 'books', jobId, timeout: 90000 });
    return { answer: clean(parseAnswer(r.text)), model: r.model, cost: callCost(r) || 0, raw: r.text };
  }

  // ── One book ──────────────────────────────────────────────────────
  // reason: import (on its own, once) | backlog | manual. → { status, applied, suggestion, cost, answerId }
  async function enrichBook(id, { reason = 'manual', runId = null } = {}) {
    if (!row(id)) throw new Error('Book not found');
    const snap = snapshot(id);
    const applied = [], suggestion = {};
    let cost = 0, model = null, answer = null, error = null;
    const jobId = crypto.randomUUID();
    const markAs = f => { if (!applied.includes(f)) applied.push(f); };
    try {
      // The sources first, when the book was never looked up.
      if (!row(id).metadata_status) {
        const r = await L.lookup(id);
        if (r.status === 'matched') { await L.apply(id, r.record, r.from, { by: 'lookup' }); markAs('lookup'); }
      }
      let b = row(id);
      const need = needsOf(b);
      if (!anyNeed(need)) return finish(applied.length ? 'applied' : 'nothing');
      if (!aiReady()) throw new Error('No AI key for the Book Enricher\'s model (Settings › AI)');
      const text = need.identify || need.description ? await bookText(id) : '';
      const fileNames = copiesOf(id).map(c => path.basename(c.path)).join(' ');
      let cands = need.pick ? candidatesOf(id) : [];
      const q = await askAi(enrichPrompt(id, b, need, cands, text), jobId);
      answer = q.answer; model = q.model; cost += q.cost;
      if (!answer) throw new Error('The AI\'s reply could not be read');

      // 2. Identify: a sure identity replaces the title the files gave, then the sources are asked again.
      if (need.identify && answer.identity) {
        const idn = answer.identity;
        const isbn = verifiedIsbn(idn.isbn, `${text} ${fileNames}`);
        if (idn.confidence === 'sure') {
          await L.apply(id, { title: idn.title, ...(idn.subtitle ? { subtitle: idn.subtitle } : {}), ...(idn.authors.length ? { authors: idn.authors.map(name => ({ name, role: 'author' })) } : {}),
            ...(isbn ? { isbn } : {}) }, {}, { by: 'assistant', keepStatus: true });
          markAs('identity');
          const r = await L.lookup(id);
          if (r.status === 'matched') { await L.apply(id, r.record, r.from, { by: 'lookup' }); markAs('lookup'); }
          else if (r.status === 'review') {
            // One more question: which of the new records is it.
            b = row(id); cands = candidatesOf(id);
            if (cands.length) {
              const q2 = await askAi(enrichPrompt(id, b, { pick: true }, cands, ''), jobId, 600);
              cost += q2.cost;
              if (q2.answer?.pick) answer.pick = q2.answer.pick;
            }
          }
        } else if (idn.confidence === 'likely') suggestion.identity = { ...idn, isbn };
      }

      // 1. Pick a record.
      if (answer.pick?.candidate) {
        const c = cands[Number(String(answer.pick.candidate).replace(/\D/g, '')) - 1];
        if (c && answer.pick.confidence === 'sure') {
          const full = fill(c, await L.sources[c.source]?.details(c).catch(() => null));
          const { record, from } = merge(L.facts(id), [{ ...full, match: c.match || {}, sure: true }]);
          await L.apply(id, record, from, { by: 'assistant' });
          markAs('pick');
        } else if (c && answer.pick.confidence === 'likely') {
          suggestion.pick = { source: c.source, sourceId: c.sourceId, title: c.title, authors: (c.authors || []).map(a => a.name), reason: answer.pick.reason };
        }
      }

      // 3–5: only what is still missing after the pick.
      b = row(id);
      const now = needsOf(b);
      const fill2 = {};
      // Fields locked by an edit are never touched (apply() skips them too; here they are not reported).
      const locked = new Set(parse(b.locked, []));
      const open = f => !locked.has(f);
      if (now.genres && answer.genres.length && open('genres')) { fill2.genres = answer.genres; markAs('genres'); }
      if (!b.kind && answer.kind && open('kind')) { fill2.kind = answer.kind; markAs('kind'); }
      if (!b.audience && answer.audience && open('audience')) { fill2.audience = answer.audience; markAs('audience'); }
      if (now.series && answer.series && open('series')) {
        // A series only when a source record names it too (the AI alone is not enough).
        const key = N.titleKey(STD.seriesName(answer.series.name));
        const seen = candidatesOf(id).flatMap(c => c.series || []).find(s => N.titleKey(STD.seriesName(s.name)) === key);
        if (seen && answer.series.confidence !== 'unsure') { fill2.series = STD.seriesName(seen.name); fill2.seriesIndex = STD.position(seen.position) || answer.series.position || null; markAs('series'); }
        else if (answer.series.confidence !== 'unsure') suggestion.series = answer.series;
      }
      if (now.description && answer.description && open('description')) { fill2.description = answer.description; markAs('description'); }
      if (Object.keys(fill2).length) await L.apply(id, fill2, {}, { by: 'assistant', keepStatus: true });
      return finish(applied.length ? 'applied' : Object.keys(suggestion).length ? 'suggested' : 'nothing');
    } catch (e) {
      error = e.message;
      if (applied.length) { try { restore(id, snap); } catch { /* keep what is there */ } }
      return finish('failed');
    }

    function finish(status) {
      db.prepare("UPDATE books SET ai_enriched_at = datetime('now') WHERE id = ?").run(id);
      const info = db.prepare(`INSERT INTO book_ai_answers (book_id, run_id, job_id, kind, reason, model, answer, applied, suggestion, snapshot, status, cost, error)
        VALUES (?, ?, ?, 'enrich', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, runId, jobId, reason, model, answer ? JSON.stringify(answer) : null, JSON.stringify(status === 'failed' ? [] : applied),
        Object.keys(suggestion).length ? JSON.stringify(suggestion) : null, status === 'applied' ? JSON.stringify(snap) : null, status, cost || null, error);
      if (status !== 'nothing' || cost) logger?.info?.('books-enricher', `Book enricher: "${snap.book?.title}" ${status}`, { id, applied, suggested: Object.keys(suggestion), error: error || undefined });
      return { status, applied: status === 'failed' ? [] : applied, suggestion, cost, answerId: Number(info.lastInsertRowid), jobId, error };
    }
  }

  // ── Genres retag (Library care › Genres): up to 4 genres from the list for a book, from its record ──
  async function retagBook(id, { runId = null } = {}) {
    const b = row(id);
    if (!b) throw new Error('Book not found');
    const snap = snapshot(id), jobId = crypto.randomUUID();
    let cost = 0, model = null, answer = null, error = null, status = 'nothing';
    const tags = parse(b.tags, []);
    try {
      if (!aiReady()) throw new Error('No AI key for the Book Enricher\'s model (Settings › AI)');
      const prompt = [`A book in the library:\n${bookBlock(id, b)}${tags.length ? `\nSubjects from the sources: ${tags.slice(0, 15).join(', ')}` : ''}`,
        `The genre list:\n${genreList()}`,
        'Choose up to 4 genres from the list for this book, most specific first, and say whether it is fiction or nonfiction and who it is for.',
        'Reply with JSON: {"genres": ["…"], "kind": "fiction" | "nonfiction", "audience": "adult" | "young adult" | "children"}'].join('\n\n');
      const q = await askAi(prompt, jobId, 400);
      answer = q.answer; model = q.model; cost = q.cost;
      if (!answer) throw new Error('The AI\'s reply could not be read');
      if (answer.genres.length) {
        await L.apply(id, { genres: answer.genres, ...(answer.kind ? { kind: answer.kind } : {}), ...(answer.audience && !b.audience ? { audience: answer.audience } : {}) }, {}, { by: 'assistant', keepStatus: true });
        status = parse(row(id).genres, []).join() === parse(snap.book.genres, []).join() ? 'nothing' : 'applied';
      }
      db.prepare('UPDATE books SET genre_version = ? WHERE id = ?').run(GENRE_VERSION, id);
    } catch (e) { error = e.message; status = 'failed'; }
    const info = db.prepare(`INSERT INTO book_ai_answers (book_id, run_id, job_id, kind, reason, model, answer, applied, snapshot, status, cost, error)
      VALUES (?, ?, ?, 'genres', 'backlog', ?, ?, ?, ?, ?, ?, ?)`).run(id, runId, jobId, model, answer ? JSON.stringify(answer) : null, JSON.stringify(status === 'applied' ? ['genres'] : []),
      status === 'applied' ? JSON.stringify(snap) : null, status, cost || null, error);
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
          // Three failures in a row with nothing done (no key, provider down): stop rather than fail every book.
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
    }
    return job;
  }
  const stop = () => { if (job) job.stop = true; return job; };

  // ── The backlog: books never looked at by the enricher, by what they lack ──
  function perBook(kind = 'enrich') {
    const r = db.prepare("SELECT AVG(cost) AS c, COUNT(*) AS n FROM (SELECT cost FROM book_ai_answers WHERE kind = ? AND cost > 0 ORDER BY id DESC LIMIT 50)").get(kind);
    if (r?.n >= 10) return r.c;
    const model = modelFor(TASK);
    return model ? estimateCost(model, kind === 'genres' ? { input_tokens: 900, output_tokens: 60 } : { input_tokens: 3200, output_tokens: 450 }) || 0 : 0;
  }
  function backlog() {
    const ids = db.prepare('SELECT id FROM books WHERE ai_enriched_at IS NULL ORDER BY sort_title').all().map(r => r.id);
    const counts = { notLookedUp: 0, pick: 0, identify: 0, genres: 0, series: 0, description: 0 };
    const todo = [];
    for (const id of ids) {
      const n = needsOf(row(id));
      if (n.lookup) counts.notLookedUp++;
      if (n.pick) counts.pick++;
      if (n.identify) counts.identify++;
      if (n.genres) counts.genres++;
      if (n.series) counts.series++;
      if (n.description) counts.description++;
      if (n.lookup || anyNeed(n)) todo.push(id);
    }
    return { ids: todo, total: todo.length, counts, perBook: perBook('enrich') };
  }
  const genresPending = () => db.prepare('SELECT id FROM books WHERE genre_version IS NULL OR genre_version <> ? ORDER BY sort_title').all(GENRE_VERSION).map(r => r.id);

  // New imports (on its own, once): books added since the enricher first saw the library.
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
    restore(a.book_id, snap);
    db.prepare("UPDATE book_ai_answers SET status = 'undone' WHERE id = ?").run(answerId);
    return true;
  }
  function undoRun(runId) {
    const rows = db.prepare("SELECT id FROM book_ai_answers WHERE run_id = ? AND status IN ('applied', 'accepted') ORDER BY id DESC").all(runId);
    let n = 0;
    for (const r of rows) if (undoAnswer(r.id)) n++;
    logger?.info?.('books-enricher', 'Book enricher run undone', { run: runId, books: n });
    return n;
  }
  // A suggestion taken by an admin (Metadata review): the same steps as a sure answer.
  async function accept(answerId, part) {
    const a = db.prepare('SELECT * FROM book_ai_answers WHERE id = ?').get(answerId);
    if (!a) throw new Error('Answer not found');
    const sug = parse(a.suggestion, {});
    const snap = snapshot(a.book_id);
    if (part === 'pick' && sug.pick) {
      const c = candidatesOf(a.book_id).find(x => x.source === sug.pick.source && String(x.sourceId) === String(sug.pick.sourceId));
      if (!c) throw new Error('That record is no longer there; look the book up again');
      const full = fill(c, await L.sources[c.source]?.details(c).catch(() => null));
      const { record, from } = merge(L.facts(a.book_id), [{ ...full, match: c.match || {}, sure: true }]);
      await L.apply(a.book_id, record, from, { by: 'assistant' });
    } else if (part === 'identity' && sug.identity) {
      const i = sug.identity;
      await L.apply(a.book_id, { title: i.title, ...(i.subtitle ? { subtitle: i.subtitle } : {}), ...(i.authors?.length ? { authors: i.authors.map(name => ({ name, role: 'author' })) } : {}), ...(i.isbn ? { isbn: i.isbn } : {}) },
        {}, { by: 'assistant', keepStatus: true });
    } else if (part === 'series' && sug.series) {
      await L.apply(a.book_id, { series: STD.seriesName(sug.series.name), seriesIndex: sug.series.position || null }, {}, { by: 'assistant', keepStatus: true });
    } else throw new Error('Nothing to accept');
    delete sug[part];
    db.prepare(`INSERT INTO book_ai_answers (book_id, run_id, job_id, kind, reason, model, answer, applied, snapshot, status) VALUES (?, ?, ?, 'enrich', 'accepted', ?, ?, ?, ?, 'accepted')`)
      .run(a.book_id, a.run_id, a.job_id, a.model, a.answer, JSON.stringify([part]), JSON.stringify(snap));
    db.prepare('UPDATE book_ai_answers SET suggestion = ?, status = ? WHERE id = ?').run(Object.keys(sug).length ? JSON.stringify(sug) : null, Object.keys(sug).length ? a.status : 'accepted', answerId);
    return true;
  }
  function dismiss(answerId, part) {
    const a = db.prepare('SELECT suggestion, status FROM book_ai_answers WHERE id = ?').get(answerId);
    if (!a) throw new Error('Answer not found');
    const sug = parse(a.suggestion, {});
    if (part) delete sug[part]; else for (const k of Object.keys(sug)) delete sug[k];
    db.prepare('UPDATE book_ai_answers SET suggestion = ?, status = ? WHERE id = ?').run(Object.keys(sug).length ? JSON.stringify(sug) : null, Object.keys(sug).length ? a.status : 'dismissed', answerId);
  }
  // The latest answers about a book (Metadata page) and the suggestions waiting (Metadata review).
  function answersOf(bookId, limit = 5) {
    return db.prepare('SELECT * FROM book_ai_answers WHERE book_id = ? ORDER BY id DESC LIMIT ?').all(bookId, limit).map(viewOf);
  }
  function suggestions() {
    return db.prepare("SELECT a.*, b.title FROM book_ai_answers a JOIN books b ON b.id = a.book_id WHERE a.suggestion IS NOT NULL AND a.status = 'suggested' ORDER BY a.id DESC LIMIT 300").all().map(viewOf);
  }
  const viewOf = a => ({ id: a.id, bookId: a.book_id, title: a.title, runId: a.run_id, jobId: a.job_id, kind: a.kind, reason: a.reason, model: a.model ? modelName(a.model) : null, at: a.asked_at,
    status: a.status, applied: parse(a.applied, []), suggestion: parse(a.suggestion, null), answer: parse(a.answer, null), cost: a.cost, error: a.error, undoable: !!a.snapshot && ['applied', 'accepted'].includes(a.status) });
  function runs(limit = 8) {
    return db.prepare(`SELECT run_id, MIN(asked_at) AS at, COUNT(*) AS books, SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) AS applied, SUM(CASE WHEN status = 'suggested' THEN 1 ELSE 0 END) AS suggested,
      SUM(CASE WHEN status = 'undone' THEN 1 ELSE 0 END) AS undone, SUM(COALESCE(cost, 0)) AS cost, MAX(kind) AS kind, MAX(reason) AS reason, MAX(job_id) AS job_id
      FROM book_ai_answers WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY at DESC LIMIT ?`).all(limit)
      .map(r => ({ runId: r.run_id, at: r.at, books: r.books, applied: r.applied, suggested: r.suggested, undone: r.undone, cost: r.cost, kind: r.kind, reason: r.reason, aiRunId: aiRunOf(r.job_id) }));
  }

  return { enrichBook, retagBook, run, stop, job: () => job, busy, backlog, genresPending, newImports, undoAnswer, undoRun, accept, dismiss, answersOf, suggestions, runs, perBook,
    ready: () => !!aiReady(), model: () => { const m = modelFor(TASK); return m ? modelName(m) : null; }, needsOf: id => needsOf(row(id)) };
}

module.exports = { createBookEnricher, parseAnswer, verifiedIsbn, TASK };
