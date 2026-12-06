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
const STD = require('./standard');

const REVIEWED_PROTOCOLS = new Set(['torrent', 'usenet']);
const FIXABLE = ['title', 'subtitle', 'authors', 'series', 'seriesIndex', 'firstPublished', 'language', 'kind'];
const MAX_TURNS = 4;
// Web search's citation markers (private-use characters, or their text when those are lost) never reach the page.
const uncite = t => String(t ?? '').replace(/\uE200cite(?:\uE202[^\uE200\uE201\uE202]*)+\uE201/g, '').replace(/[\uE200-\uE2FF]/g, '')
  .replace(/\bcite(?:turn\d+(?:search|news|view|fetch)\d+)+/g, '').replace(/<\/?(antml:)?cite[^>]*>/gi, '');
const clean = (v, n = 300) => uncite(v).replace(/\s+/g, ' ').replace(/\s+([.,;:])/g, '$1').trim().slice(0, n);

const VERDICT = { name: 'verdict', description: 'Your second opinion. Always end with this.',
  input_schema: { type: 'object', additionalProperties: false, required: ['verdict', 'summary', 'flags'], properties: {
    verdict: { type: 'string', enum: ['fine', 'check', 'problem'], description: 'fine: nothing wrong; check: worth a look; problem: something is wrong.' },
    summary: { type: 'string', description: 'Two to four sentences, in character, for the admin.' },
    flags: { type: 'array', maxItems: 40, items: { type: 'object', additionalProperties: false, required: ['target', 'label', 'note'], properties: {
      target: { type: 'string', description: 'What the flag is about: a book id (follow), a release id (release), or a field name or "other" (record).' },
      label: { type: 'string', description: 'A word or two: Translation, Unfinished, Anthology, Continuation, Companion, Duplicate, Wrong number, Other series, Wrong book, Other language, Abridged, Box set, Sample, Best, Wrong field…' },
      note: { type: 'string', description: 'One or two plain sentences: what is wrong and how you know, and how sure you are.' },
      suggested: { type: 'string', description: 'Record: the corrected value for the field. Follow, with action renumber: the right number (empty for none).' },
      action: { type: 'string', enum: ['restore', 'set_aside', 'renumber'], description: 'Follow only, when a change to the list would fix it: restore (a book wrongly set aside as an extra goes back on the list), set_aside (a book that is not part of the series goes to the extras; label says why), renumber (its number is wrong; suggested has the right one).' } } } } } } };

const GUIDE = {
  follow: 'Review the book list of a followed series or author against what you know (search the web when unsure). Flag books that are translations or other-language editions; unfinished, abandoned or unpublished works; anthologies, collections, box sets or omnibuses; continuations by another writer; companions, guides, short stories or novellas outside the main sequence; duplicates of another listed book; wrong numbers or order; books that belong to another series; and main books missing from the list. target = the book\'s id (for a book missing from the list, target "other"). Books marked extra are already set aside: flag one only when it is wrongly set aside (action restore). When a change to the list fixes a flag, give its action: restore, set_aside (with label as the reason) or renumber (suggested = the right number, empty for none). Keep only one record of each book on the list: for duplicates, restore or keep the plain English record and set the others aside.',
  release: 'Review the releases offered for the wanted book. Flag a release that is the wrong book or edition, in another language, abridged or an audiobook, a box set or collection posing as one book, a sample, by the wrong author, or an odd size or format for an ebook. target = the release id. When one release is clearly the right one, add a flag with label "Best" for it. Only what the titles, sizes and formats support.',
  record: 'Review the book\'s record against its own first pages (FROM THE FILE) and what you know: title, subtitle, authors, series and number, first published year, language, fiction or non-fiction. Flag only what looks wrong. For a fixable field give target = the field (one of title, subtitle, authors, series, seriesIndex, firstPublished, language, kind) and suggested = the corrected value: authors as "Name; Name", series as the series name (empty to remove it), seriesIndex as a number, firstPublished as a year, language as a two-letter code, kind as fiction or nonfiction. Anything else: target "other", no suggested. Be judicious with subtitles: many records carry junk ones. A subtitle that is in another language, repeats the series or its number, is a bare number, is a review, blurb or tagline, or only says "A Novel" is wrong: flag it with suggested empty (remove it). Suggest a subtitle only when the book\'s own title page prints it.',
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
      // Every book on the list first, then the extras; other-language titles and editions (often hundreds) only counted
      // beyond the first 40, so the list itself is never cut short (2026-12-05: Wheel of Time stopped at #8).
      const all = monitor.membersOf(f.id);
      if (!all.length) return { error: 'This follow has no books listed yet. Check it first.' };
      const view = m => ({ id: String(m.id ?? m.work), title: clean(m.title, 160), authors: (m.authors || []).map(a => clean(typeof a === 'string' ? a : a?.name, 60)).filter(Boolean),
        number: m.position ?? undefined, released: m.released || undefined, extra: m.extra || undefined, owned: m.owned ? true : undefined });
      const listed = all.filter(m => !m.extra).slice(0, 200).map(view);
      const foreign = /language|translation|edition/i;
      const extras = [...all.filter(m => m.extra && !foreign.test(m.extra)), ...all.filter(m => m.extra && foreign.test(m.extra))].slice(0, 80).map(view);
      const rest = all.filter(m => m.extra).length - extras.length;
      const members = [...listed, ...extras];
      return { members: new Map(all.map(m => [String(m.id ?? m.work), m])), followId: f.id, ids: new Set([...members.map(m => m.id), 'other']),
        text: `FOLLOWED ${f.kind.toUpperCase()}: "${f.name}"${f.language ? ` (language wanted: ${f.language})` : ''}\nON THE LIST (${listed.length}):\n${JSON.stringify(listed)}\nSET ASIDE AS EXTRAS (${extras.length}${rest > 0 ? `, and ${rest} more other-language titles and editions not shown` : ''}):\n${JSON.stringify(extras)}` };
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
    // Subtitles (2026-12-06, user: be judicious): a suggested subtitle that is junk is not offered; a junk subtitle on the
    // record is flagged for removal even when the model let it pass.
    const junkOf = v => (m.record ? STD.junkSubtitle(v, { title: m.record.title, series: m.record.series, line: m.record.line, language: m.record.language || 'en' }) : null);
    const raw = (Array.isArray(out.flags) ? out.flags : []).filter(f => !(subject === 'record' && f?.target === 'subtitle' && clean(f.suggested, 300) && junkOf(f.suggested)));
    if (subject === 'record' && m.record.subtitle && !(m.record.locked || []).includes('subtitle') && !raw.some(f => f?.target === 'subtitle')) {
      const junk = junkOf(m.record.subtitle);
      if (junk) raw.push({ target: 'subtitle', label: 'Junk subtitle', note: `"${clean(m.record.subtitle, 120)}" is ${junk}.`, suggested: '' });
    }
    const flags = raw.filter(f => m.ids.has(String(f?.target))).slice(0, 40).map(f => {
      const flag = { target: String(f.target), label: clean(f.label, 40), note: clean(f.note, 600) };
      if (subject === 'record' && f.suggested != null && FIXABLE.includes(flag.target)) {
        flag.suggested = clean(f.suggested, 300);
        const fields = fixFor(m.record, { ...flag, suggested: f.suggested });
        if (fields) flag.fix = { method: 'PUT', url: `/api/admin/bookshelf/books/${encodeURIComponent(String(id))}`, body: { fields } };
      }
      // A follow's list, changed by hand (downloadMonitoring.js, members/:work): only what the book's state allows.
      if (subject === 'follow' && f.action && m.members.has(flag.target)) {
        const member = m.members.get(flag.target), url = `/api/book-downloads/monitor/${encodeURIComponent(m.followId)}/members/${encodeURIComponent(flag.target)}`;
        if (f.action === 'restore' && member.extra) flag.fix = { method: 'POST', url, body: { extra: null }, label: 'Put back on the list' };
        else if (f.action === 'set_aside' && !member.extra) flag.fix = { method: 'POST', url, body: { extra: `${flag.label} (by hand)`.slice(0, 80) }, label: 'Set aside' };
        else if (f.action === 'renumber') {
          const n = String(f.suggested ?? '').trim();
          if (n === '' || /^\d+(\.\d+)?$/.test(n)) { flag.suggested = n || '(none)'; flag.fix = { method: 'POST', url, body: { position: n === '' ? null : Number(n) }, label: n === '' ? 'Remove the number' : `Number it #${n}` }; }
        }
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
