'use strict';
// ─── The bookseller's second opinion (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md round 3) ───
// User: "reviewing a monitored card or book record or even a release might be good considering some of the weirdness
// we've had with languages or unfinished works … it might work better as a reviewer than initiating the download
// process." An admin asks, on one of three things, and Mortimer answers with a verdict and flags:
//   follow  — a followed series' or author's book list (translations, unfinished works, anthologies, continuations
//             by another writer, companions, duplicates, wrong numbers, books of another series);
//   release — the releases offered for a wanted book (wrong book or edition, another language, abridged, a box set,
//             a sample, an odd size or format). Only indexer releases (torrent, usenet) are reviewed;
//   record  — a book's record against its own first pages (title, authors, series and number, first published,
//             language, fiction or non-fiction). The user chose one-click fixes here: each flag on a fixable field
//             carries the edit an admin applies with the existing Manage book edit (fields are then locked).
// He only advises: nothing here starts, stops or changes a download. One call to Long Answers (web search allowed,
// at most 2), on an admin's click. The latest review of each thing is kept and shown again.
const path = require('path');
const crypto = require('crypto');
const { recordFor } = require('./writer');
const { sampleText } = require('./textLanguage');

const REVIEWED_PROTOCOLS = new Set(['torrent', 'usenet']);
const FIXABLE = ['title', 'subtitle', 'authors', 'series', 'seriesIndex', 'firstPublished', 'language', 'kind'];
const MAX_TURNS = 4;
const clean = (v, n = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

const VERDICT = { name: 'verdict', description: 'Your second opinion. Always end with this.',
  input_schema: { type: 'object', additionalProperties: false, required: ['verdict', 'summary', 'flags'], properties: {
    verdict: { type: 'string', enum: ['fine', 'check', 'problem'], description: 'fine: nothing wrong; check: worth a look; problem: something is wrong.' },
    summary: { type: 'string', description: 'Two to four sentences, in character, for the admin.' },
    flags: { type: 'array', maxItems: 40, items: { type: 'object', additionalProperties: false, required: ['target', 'label', 'note'], properties: {
      target: { type: 'string', description: 'What the flag is about: a book id (follow), a release id (release), or a field name or "other" (record).' },
      label: { type: 'string', description: 'A word or two: Translation, Unfinished, Anthology, Continuation, Companion, Duplicate, Wrong number, Other series, Wrong book, Other language, Abridged, Box set, Sample, Best, Wrong field…' },
      note: { type: 'string', description: 'One or two plain sentences: what is wrong and how you know, and how sure you are.' },
      suggested: { type: 'string', description: 'Record only: the corrected value for the field.' } } } } } } };

const GUIDE = {
  follow: 'Review the book list of a followed series or author against what you know (search the web when unsure). Flag books that are translations or other-language editions; unfinished, abandoned or unpublished works; anthologies, collections, box sets or omnibuses; continuations by another writer; companions, guides, short stories or novellas outside the main sequence; duplicates of another listed book; wrong numbers or order; books that belong to another series. target = the book\'s id. Books marked extra are already set aside; mention them only if one is wrongly set aside.',
  release: 'Review the releases offered for the wanted book. Flag a release that is the wrong book or edition, in another language, abridged or an audiobook, a box set or collection posing as one book, a sample, by the wrong author, or an odd size or format for an ebook. target = the release id. When one release is clearly the right one, add a flag with label "Best" for it. Only what the titles, sizes and formats support.',
  record: 'Review the book\'s record against its own first pages (FROM THE FILE) and what you know: title, subtitle, authors, series and number, first published year, language, fiction or non-fiction. Flag only what looks wrong. For a fixable field give target = the field (one of title, subtitle, authors, series, seriesIndex, firstPublished, language, kind) and suggested = the corrected value: authors as "Name; Name", series as the series name (empty to remove it), seriesIndex as a number, firstPublished as a year, language as a two-letter code, kind as fiction or nonfiction. Anything else: target "other", no suggested.',
};

function systemText(name) {
  return `You are ${name}, the bookseller who keeps the back room of the reading room in Omnibus, a private ebook library. The library's admin has asked for your second opinion. You advise; the admin decides. You never start, stop or change a download and never suggest you will.
Accuracy above everything: flag only what you have a reason for, say how sure you are, and say plainly when all is well (an empty flag list is a fine answer). Never invent a book, edition or fact; when you are unsure, search, or say you are unsure.
Your summary is in character: weary, superior, precise, brief (two to four sentences); "Well, actually…" before a correction and "Sigh… very well." are yours to use. Flag notes are plain and factual, no jokes.
Finish with the verdict tool.`;
}

function createReviewer({ db, callModel, cfg, logger = null, monitor = null, getRoot = () => '/books', readText = sampleText, today = () => new Date().toISOString().slice(0, 10) }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_assistant_reviews (subject TEXT NOT NULL, item TEXT NOT NULL, result TEXT NOT NULL, model TEXT,
    created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (subject, item))`);
  const inRoot = file => { const root = path.resolve(getRoot()), f = path.resolve(file); return f === root || f.startsWith(root + path.sep); };

  // ── What he is shown ──
  async function material(subject, id, body) {
    if (subject === 'follow') {
      const f = db.prepare('SELECT id, kind, name, language FROM book_download_follows WHERE id = ?').get(String(id));
      if (!f || !monitor?.membersOf) return { error: 'That follow was not found.' };
      const members = monitor.membersOf(f.id).slice(0, 120).map(m => ({ id: String(m.id ?? m.work), title: clean(m.title, 200), authors: (m.authors || []).map(a => clean(typeof a === 'string' ? a : a?.name, 80)).filter(Boolean),
        number: m.position ?? undefined, released: m.released || undefined, language: m.language || undefined, extra: m.extra || undefined, owned: m.owned ? true : undefined }));
      if (!members.length) return { error: 'This follow has no books listed yet. Check it first.' };
      return { ids: new Set(members.map(m => m.id)), text: `FOLLOWED ${f.kind.toUpperCase()}: "${f.name}"${f.language ? ` (language wanted: ${f.language})` : ''}\nBOOKS (${members.length}):\n${JSON.stringify(members)}` };
    }
    if (subject === 'release') {
      const w = db.prepare('SELECT id, book, language FROM book_download_wanted WHERE id = ?').get(String(id));
      if (!w) return { error: 'That book is not on Wanted.' };
      let book = {}; try { book = JSON.parse(w.book); } catch { /* none */ }
      const rows = (Array.isArray(body?.releases) ? body.releases : []).filter(r => REVIEWED_PROTOCOLS.has(String(r?.protocol))).slice(0, 40)
        .map(r => ({ id: clean(r.id, 200), title: clean(r.title, 300), format: clean(r.format, 10) || undefined, size: Number(r.size) > 0 ? Math.round(Number(r.size) / 1024) + ' KB' : undefined,
          protocol: r.protocol, source: clean(r.indexer, 60) || undefined, seeders: Number.isFinite(Number(r.seeders)) ? Number(r.seeders) : undefined, language: clean(r.languageName, 40) || undefined,
          checks: [...(Array.isArray(r.why) ? r.why : []), ...(Array.isArray(r.doubts) ? r.doubts : [])].slice(0, 6).map(x => clean(x, 120)) }));
      if (!rows.length) return { error: 'No torrent or Usenet releases to review.' };
      const wanted = { title: clean(book.title, 200), authors: (book.authors || []).map(a => clean(typeof a === 'string' ? a : a?.name, 80)), series: clean(book.series, 120) || undefined,
        number: book.position ?? book.seriesIndex ?? undefined, published: clean(book.date || book.released, 20) || undefined, language: w.language || book.language || undefined, pages: book.pages || undefined };
      return { ids: new Set(rows.map(r => r.id)), text: `WANTED BOOK: ${JSON.stringify(wanted)}\nRELEASES OFFERED (${rows.length}):\n${JSON.stringify(rows)}` };
    }
    if (subject === 'record') {
      const r = recordFor(db, String(id));
      if (!r) return { error: 'Book not found.' };
      const rec = { title: r.title, subtitle: r.subtitle || undefined, authors: r.people.filter(p => ['author', 'editor'].includes(p.role)).map(p => p.name), translators: r.people.filter(p => p.role === 'translator').map(p => p.name),
        series: r.series || undefined, seriesIndex: r.seriesIndex ?? undefined, otherSeries: r.seriesAlso?.map(s => `${s.name}${s.position ? ` #${s.position}` : ''}`), firstPublished: r.firstPublished || undefined,
        editionYear: r.year || undefined, publisher: r.publisher || undefined, language: r.language || undefined, kind: r.kind || undefined, genres: r.genres, isbn: r.isbn || undefined,
        description: clean(r.description, 1200) || undefined, locked: r.locked.length ? r.locked : undefined };
      const copy = r.copies.filter(c => ['epub', 'azw3', 'mobi', 'azw', 'pdf'].includes(String(c.format).toLowerCase()) && inRoot(c.path))[0];
      let pages = '';
      if (copy) { try { pages = String(await readText(copy) || '').slice(0, 6000); } catch { /* unreadable */ } }
      return { record: r, ids: new Set([...FIXABLE, 'other']), text: `BOOK RECORD: ${JSON.stringify(rec)}\nFROM THE FILE (${copy ? copy.format : 'no readable file'}, the first pages):\n${pages || '(none)'}` };
    }
    return { error: 'Review a follow, a release or a record.' };
  }

  // A record flag's fix: the Manage book edit for that field (PUT /api/admin/bookshelf/books/:id { fields }).
  function fixFor(record, flag) {
    const v = String(flag.suggested ?? '').trim();
    switch (flag.target) {
      case 'title': return v ? { title: v.slice(0, 300) } : null;
      case 'subtitle': return { subtitle: v.slice(0, 300) || null };
      case 'authors': { const names = v.split(/\s*;\s*/).map(x => x.trim()).filter(Boolean).slice(0, 8); return names.length ? { authors: names.map(name => ({ name, role: 'author' })) } : null; }
      case 'series': case 'seriesIndex': {
        const name = flag.target === 'series' ? v : record.series, position = flag.target === 'seriesIndex' ? v : record.seriesIndex;
        if (flag.target === 'seriesIndex' && !/^\d+(\.\d+)?$/.test(v)) return null;
        const also = (record.seriesAlso || []).map(s => ({ name: s.name, position: s.position, main: false }));
        return { seriesList: name ? [{ name, position: position ?? null, main: true }, ...also] : also.map((s, i) => ({ ...s, main: i === 0 })) };
      }
      case 'firstPublished': return /^\d{3,4}$/.test(v) ? { firstPublished: v } : null;
      case 'language': return /^[a-z]{2,3}$/i.test(v) ? { language: v.toLowerCase() } : null;
      case 'kind': return ['fiction', 'nonfiction'].includes(v.toLowerCase().replace('-', '')) ? { kind: v.toLowerCase().replace('-', '') } : null;
      default: return null;
    }
  }

  async function review({ subject, id, body = {}, userId = '' }) {
    const c = cfg();
    const m = await material(subject, id, body);
    if (m.error) return { status: 400, body: { error: m.error } };
    const tools = [VERDICT];
    if (c.webSearch) tools.unshift({ type: 'web_search_20250305', name: 'web_search', max_uses: 2, openai_search_context: 'low' });
    const jobId = crypto.randomUUID();
    let convo = [{ role: 'user', content: `${GUIDE[subject]}\nToday is ${today()}.\n\n${m.text}` }];
    const usage = { input_tokens: 0, output_tokens: 0, model_calls: 0, web_searches: 0 };
    let out = null;
    try {
      for (let turn = 0; turn < MAX_TURNS && !out; turn++) {
        const last = turn === MAX_TURNS - 1;
        const data = await callModel({ model: c.longModel, max_tokens: 4000, system: [{ type: 'text', text: systemText(c.name) }], tools,
          messages: last ? [...convo, { role: 'user', content: 'Give your verdict now with the verdict tool.' }] : convo, tool_choice: { type: 'auto' } },
        { task: 'long_answer', source: 'books-review', jobId });
        usage.model_calls++; usage.input_tokens += data.usage?.input_tokens || 0; usage.output_tokens += data.usage?.output_tokens || 0;
        usage.web_searches += data.usage?.server_tool_use?.web_search_requests || 0;
        const blocks = Array.isArray(data.content) ? data.content : [];
        const v = blocks.find(b => b.type === 'tool_use' && b.name === 'verdict');
        if (v) { out = v.input || {}; break; }
        const other = blocks.filter(b => b.type === 'tool_use');
        convo = [...convo, { role: 'assistant', content: blocks }, ...(other.length ? [{ role: 'user', content: other.map(u => ({ type: 'tool_result', tool_use_id: u.id, content: 'Use the verdict tool.' })) }] : [])];
        if (!other.length) convo.push({ role: 'user', content: 'Give your verdict with the verdict tool.' });
      }
    } catch (e) {
      logger?.error?.('books-assistant', 'Second opinion failed', { subject, error: e.message });
      return { status: 502, body: { error: `${c.name} could not review it: ${e.response?.data?.error?.message || e.message}` } };
    }
    if (!out) return { status: 502, body: { error: `${c.name} gave no verdict. Try again.` } };
    const flags = (Array.isArray(out.flags) ? out.flags : []).filter(f => m.ids.has(String(f?.target))).slice(0, 40).map(f => {
      const flag = { target: String(f.target), label: clean(f.label, 40), note: clean(f.note, 600) };
      if (subject === 'record' && f.suggested != null && FIXABLE.includes(flag.target)) {
        flag.suggested = clean(f.suggested, 300);
        const fix = fixFor(m.record, { ...flag, suggested: f.suggested });
        if (fix) flag.fix = fix;
      }
      return flag;
    });
    const result = { subject, id: String(id), verdict: ['fine', 'check', 'problem'].includes(out.verdict) ? out.verdict : flags.length ? 'check' : 'fine',
      summary: clean(out.summary, 1200), flags, at: new Date().toISOString(), model: c.longModel };
    db.prepare(`INSERT INTO book_assistant_reviews (subject, item, result, model, created_at) VALUES (?,?,?,?, datetime('now'))
      ON CONFLICT(subject, item) DO UPDATE SET result = excluded.result, model = excluded.model, created_at = excluded.created_at`).run(subject, String(id), JSON.stringify(result), c.longModel);
    try {
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, model_calls, web_searches, kind, ok) VALUES (?,?,?,?,?,?,?,'books-review',1)`)
        .run(userId, today(), c.longModel, usage.input_tokens, usage.output_tokens, usage.model_calls, usage.web_searches);
    } catch { /* usage table absent (tests) */ }
    logger?.info?.('books-assistant', 'Second opinion', { subject, id: String(id), verdict: result.verdict, flags: flags.length, web: usage.web_searches });
    return { status: 200, body: result };
  }
  const latest = (subject, id) => { const r = db.prepare('SELECT result FROM book_assistant_reviews WHERE subject = ? AND item = ?').get(String(subject), String(id)); return r ? JSON.parse(r.result) : null; };
  return { review, latest, fixFor, material };
}

module.exports = { createReviewer, REVIEWED_PROTOCOLS, FIXABLE };
