'use strict';
// ─── Books: classifier dry runs (2026-12-08; claude/BOOKS_TAGGING_V2.md) ───
// User: "since we're changing how the classifier works and testing and retesting a lot … a dry run with a report we can
// both see". The classifier is asked about a set of books and nothing is written onto them: no labels, no shelves, no
// answers in the review list. The report puts each answer beside the books' labels now and beside the same set's last
// dry run, with the cost and the tokens. Sets: saved test sets (by name), or a random draw. Each report is kept here
// and written to the logs folder (logs/classifier, beside the daily logs) as Markdown and JSON, so it can be read
// without the app. One dry run at a time, and not while the classifier itself is running.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ET = require('./extraTags');
const SH = require('./shelving');

const parse = (v, d) => { try { const x = v ? JSON.parse(v) : d; return x ?? d; } catch { return d; } };
const MAX_BOOKS = 60, KEEP_FILES = 40;
const fail = (m, status = 400) => Object.assign(new Error(m), { status });
const spot = s => `${s.subject}${s.shelf ? ` › ${s.shelf}` : ''}`;
const minus = (a, b) => a.filter(x => !b.includes(x));

function createDryRuns({ db, classifier: K, logDir = null, logger = null, version = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_classify_sets (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, book_ids TEXT NOT NULL DEFAULT '[]', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT);
    CREATE TABLE IF NOT EXISTS book_classify_dry_runs (
      id TEXT PRIMARY KEY, set_id TEXT, name TEXT NOT NULL, book_ids TEXT NOT NULL, model TEXT, version INTEGER,
      started_at TEXT, finished_at TEXT, items INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
      report TEXT, file TEXT, stopped INTEGER NOT NULL DEFAULT 0);`);
  const bookRow = id => db.prepare('SELECT id, title, kind, genres, tags, locked FROM books WHERE id = ?').get(id);
  const known = ids => [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(id => bookRow(id));
  let job = null;

  // ── Test sets ──
  const setOf = id => db.prepare('SELECT * FROM book_classify_sets WHERE id = ?').get(id);
  const setView = s => s && { id: s.id, name: s.name, bookIds: parse(s.book_ids, []), books: parse(s.book_ids, []).map(bookRow).filter(Boolean).map(b => ({ id: b.id, title: b.title, kind: b.kind })) };
  function sets() { return db.prepare('SELECT * FROM book_classify_sets ORDER BY name COLLATE NOCASE').all().map(s => ({ id: s.id, name: s.name, books: parse(s.book_ids, []).length })); }
  function saveSet({ id = null, name, ids }) {
    const n = String(name || '').trim().slice(0, 80), list = known(ids);
    if (!n) throw fail('Name the test set');
    if (!list.length) throw fail('A test set needs at least one book');
    if (list.length > MAX_BOOKS) throw fail(`At most ${MAX_BOOKS} books in a test set`);
    if (id) {
      if (!setOf(id)) throw fail('No such test set', 404);
      db.prepare("UPDATE book_classify_sets SET name = ?, book_ids = ?, updated_at = datetime('now') WHERE id = ?").run(n, JSON.stringify(list), id);
    } else {
      id = crypto.randomUUID();
      db.prepare('INSERT INTO book_classify_sets (id, name, book_ids) VALUES (?, ?, ?)').run(id, n, JSON.stringify(list));
    }
    return setView(setOf(id));
  }
  const deleteSet = id => { db.prepare('DELETE FROM book_classify_sets WHERE id = ?').run(id); return { ok: true }; };

  // ── A random draw: n books of either kind, or of one ──
  function draw({ n = 20, kind = 'any' } = {}) {
    const count = Math.max(1, Math.min(MAX_BOOKS, Math.round(Number(n) || 20)));
    const kinds = kind === 'fiction' || kind === 'nonfiction' ? [kind] : ['fiction', 'nonfiction'];
    return db.prepare(`SELECT id, title, kind FROM books WHERE kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY random() LIMIT ?`).all(...kinds, count);
  }

  // ── The report ──
  // A book's labels now: its kind, genres and tags, the shelves they give, its places and additional tags.
  function now(id) {
    const b = bookRow(id), c = K.classOf(id);
    const placed = SH.shelve({ kind: b.kind, genres: b.genres, tags: b.tags, locked: b.locked });
    return { kind: b.kind, genres: parse(b.genres, []), tags: parse(b.tags, []), shelves: placed.shelves, regions: placed.regions,
      places: c ? [c.main_place, c.second_place].filter(Boolean) : [], extra: ET.termsOf(db, id).map(t => t.term) };
  }
  function itemReport(it, asked, before) {
    const p = K.proposalFor(it, asked.answer), a = asked.answer || {};
    const cur = now(it.bookIds[0]);
    const dry = p ? { kind: p.kind, shelves: p.shelves || [], subgenres: p.kind === 'fiction' ? p.tags || [] : [], period: p.period || null,
      places: [p.mainPlace, p.secondPlace].filter(Boolean), extra: p.extra || [], confidence: a.confidence || null, reason: a.reason || '', flags: p.flags || [],
      dropped: a.dropped || [], propose: (a.propose || []).map(x => x.term) } : null;
    const shelvesNow = cur.shelves.map(spot), shelvesDry = (dry?.shelves || []).map(spot);
    const extraNow = cur.extra.map(t => t.toLowerCase()), extraDry = (dry?.extra || []).map(t => t.term);
    const vsNow = dry && { kind: dry.kind !== cur.kind && ['fiction', 'nonfiction'].includes(cur.kind) ? `${cur.kind} → ${dry.kind}` : null,
      shelvesAdded: minus(shelvesDry, shelvesNow), shelvesRemoved: minus(shelvesNow, shelvesDry),
      extraAdded: extraDry.filter(t => !extraNow.includes(t.toLowerCase())), extraRemoved: cur.extra.filter(t => !extraDry.some(x => x.toLowerCase() === t.toLowerCase())),
      placesAdded: minus(dry.places, cur.places), placesRemoved: minus(cur.places, dry.places) };
    const prev = before?.get(it.item)?.dry;
    const vsPrev = dry && prev ? (() => {
      const ps = prev.shelves.map(spot), pe = prev.extra.map(t => t.term.toLowerCase());
      return { shelvesAdded: minus(shelvesDry, ps), shelvesRemoved: minus(ps, shelvesDry), extraAdded: extraDry.filter(t => !pe.includes(t.toLowerCase())),
        extraRemoved: prev.extra.map(t => t.term).filter(t => !extraDry.some(x => x.toLowerCase() === t.toLowerCase())),
        placesAdded: minus(dry.places, prev.places), placesRemoved: minus(prev.places, dry.places) };
    })() : null;
    return { item: it.item, name: it.name, books: it.bookIds.map(id => ({ id, title: bookRow(id)?.title || id })), now: cur, dry, vsNow, vsPrev,
      cost: asked.cost, usage: asked.usage, calls: asked.calls, model: asked.model, error: asked.error };
  }
  function summaryOf(items, prevRun) {
    const ok = items.filter(x => x.dry), total = { input_tokens: 0, output_tokens: 0, cache_read: 0, cache_write: 0 };
    let calls = 0, cost = 0;
    for (const x of items) { cost += x.cost || 0; calls += x.calls || 0; for (const k of Object.keys(total)) total[k] += x.usage?.[k] || 0; }
    const same = d => !d.shelvesAdded.length && !d.shelvesRemoved.length;
    const withPrev = ok.filter(x => x.vsPrev);
    return {
      items: items.length, books: items.reduce((n, x) => n + x.books.length, 0), failed: items.filter(x => x.error).length,
      cost, calls, perCall: calls ? cost / calls : 0, tokens: total,
      shelvesSameAsNow: ok.filter(x => same(x.vsNow)).length, shelvesChangedFromNow: ok.filter(x => !same(x.vsNow)).length,
      kindChanged: ok.filter(x => x.vsNow.kind).length, extraPerItem: ok.length ? ok.reduce((n, x) => n + x.dry.extra.length, 0) / ok.length : 0,
      previous: prevRun ? { id: prevRun.id, at: prevRun.started_at, compared: withPrev.length, shelvesChanged: withPrev.filter(x => !same(x.vsPrev)).length,
        extraKept: withPrev.length ? withPrev.reduce((n, x) => { const all = x.dry.extra.length; return n + (all ? (all - x.vsPrev.extraAdded.length) / all : 1); }, 0) / withPrev.length : null } : null,
    };
  }

  // ── The files (logs/classifier): Markdown to read, JSON for the whole report ──
  function markdown(run, rep) {
    const s = rep.summary, L = [], money = c => `${(c * 100).toFixed(1)}¢`, list = a => (a && a.length ? a.join(', ') : '—');
    L.push(`# Classifier dry run: ${run.name}`, '', `${run.started_at} UTC · ${s.items} items (${s.books} books) · model ${run.model || '—'} · classifier version ${run.version ?? '—'}${run.stopped ? ' · stopped early' : ''}`, '');
    L.push('## Summary', '', `- Cost: ${money(s.cost)} for ${s.calls} calls (${money(s.perCall)} a call); tokens: ${s.tokens.input_tokens} input, ${s.tokens.cache_read} cached read, ${s.tokens.cache_write} cache written, ${s.tokens.output_tokens} output.`,
      `- Shelves the same as the labels now: ${s.shelvesSameAsNow} of ${s.items - s.failed}; changed: ${s.shelvesChangedFromNow}${s.kindChanged ? `; fiction or non-fiction changed: ${s.kindChanged}` : ''}.`,
      `- Additional tags: ${s.extraPerItem.toFixed(1)} an item.`);
    if (s.previous) L.push(`- Against the last dry run of this set (${s.previous.at} UTC): shelves changed for ${s.previous.shelvesChanged} of ${s.previous.compared}; additional tags kept ${Math.round((s.previous.extraKept || 0) * 100)}%.`);
    if (s.failed) L.push(`- Failed: ${s.failed}.`);
    L.push('');
    for (const x of rep.items) {
      L.push(`## ${x.name}${x.books.length > 1 ? ` (${x.books.length} books)` : ''}`, '');
      if (x.error) { L.push(`Failed: ${x.error}`, ''); continue; }
      const d = x.dry, n = x.now;
      L.push(`- Now: ${n.kind || '—'} · ${list(n.shelves.map(spot))}${n.places.length ? ` · places ${n.places.join(', ')}` : ''}`, `  - labels: ${list(n.genres)} | ${list(n.tags)}`, `  - additional: ${list(n.extra)}`);
      L.push(`- Dry run (${d.confidence || '—'}): ${d.kind} · ${list(d.shelves.map(spot))}${d.subgenres.length ? ` · sub-genres ${d.subgenres.join(', ')}` : ''}${d.period ? ` · period ${d.period}` : ''}${d.places.length ? ` · places ${d.places.join(', ')}` : ''}`,
        `  - additional: ${list(d.extra.map(t => `${t.term} (${t.weight})`))}`, `  - reason: ${d.reason || '—'}`);
      const ch = (label, c) => { if (!c) return; const parts = [c.kind && `kind ${c.kind}`, c.shelvesAdded.length && `+ ${c.shelvesAdded.join(', ')}`, c.shelvesRemoved.length && `− ${c.shelvesRemoved.join(', ')}`,
        c.placesAdded.length && `+ place ${c.placesAdded.join(', ')}`, c.placesRemoved.length && `− place ${c.placesRemoved.join(', ')}`,
        c.extraAdded.length && `+ tags ${c.extraAdded.join(', ')}`, c.extraRemoved.length && `− tags ${c.extraRemoved.join(', ')}`].filter(Boolean);
        L.push(`- ${label}: ${parts.length ? parts.join('; ') : 'no change'}`); };
      ch('Against now', x.vsNow); ch('Against the last dry run', x.vsPrev);
      if (d.flags.length) L.push(`- Flags: ${d.flags.join(' · ')}`);
      if (d.dropped.length) L.push(`- Left out: ${d.dropped.join(', ')}`);
      if (d.propose.length) L.push(`- Suggests: ${d.propose.join(', ')}`);
      L.push(`- ${money(x.cost || 0)} · ${x.usage.input_tokens} in, ${x.usage.cache_read} cached, ${x.usage.output_tokens} out`, '');
    }
    return L.join('\n');
  }
  function writeFiles(run, rep) {
    if (!logDir) return null;
    try {
      const dir = path.join(logDir, 'classifier');
      fs.mkdirSync(dir, { recursive: true });
      const slug = String(run.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'run';
      const base = `dry-${String(run.started_at).replace(/[: ]/g, '-').slice(0, 19)}-${slug}`;
      fs.writeFileSync(path.join(dir, `${base}.md`), markdown(run, rep));
      fs.writeFileSync(path.join(dir, `${base}.json`), JSON.stringify({ run: { ...run, report: undefined }, ...rep }, null, 1));
      for (const ext of ['.md', '.json']) {
        const old = fs.readdirSync(dir).filter(f => f.startsWith('dry-') && f.endsWith(ext)).sort().slice(0, -KEEP_FILES);
        for (const f of old) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* gone */ } }
      }
      return `classifier/${base}.md`;
    } catch (e) { logger?.warn?.('books-classifier', 'Dry run report not written to the logs folder', { error: e.message }); return null; }
  }

  // ── Running one ──
  function start({ setId = null, ids = null, name = null } = {}) {
    if (job?.running) throw fail('A dry run is already going', 409);
    if (K.busy()) throw fail('Wait for the classifier to finish', 409);
    if (!K.ready()) throw fail('No AI key for the Book Classifier\'s model (Settings › AI)');
    const set = setId ? setOf(setId) : null;
    if (setId && !set) throw fail('No such test set', 404);
    const list = known(set ? parse(set.book_ids, []) : ids);
    if (!list.length) throw fail('No books to ask about');
    if (list.length > MAX_BOOKS) throw fail(`At most ${MAX_BOOKS} books in a dry run`);
    const items = K.itemsFor(list);
    const label = set ? set.name : String(name || '').trim().slice(0, 80) || `Random ${list.length}`;
    const id = crypto.randomUUID(), started = db.prepare("SELECT datetime('now') AS t").get().t;
    // The last finished dry run of the same set (or of exactly these books), to compare with.
    const key = JSON.stringify([...list].sort());
    const prevRun = db.prepare('SELECT * FROM book_classify_dry_runs WHERE finished_at IS NOT NULL AND report IS NOT NULL ORDER BY started_at DESC').all()
      .find(r => (set ? r.set_id === set.id : !r.set_id && JSON.stringify(parse(r.book_ids, []).sort()) === key)) || null;
    const before = prevRun ? new Map(parse(prevRun.report, {}).items?.map(x => [x.item, x]) || []) : null;
    db.prepare('INSERT INTO book_classify_dry_runs (id, set_id, name, book_ids, model, version, started_at, items) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, set?.id || null, label, JSON.stringify(list), K.model(), version, started, items.length);
    job = { id, name: label, running: true, total: items.length, done: 0, failed: 0, cost: 0, current: null, stop: false };
    const j = job;
    (async () => {
      const out = [];
      for (const it of items) {
        if (j.stop) break;
        j.current = it.name;
        const asked = await K.askItem(it, { cache: items.length > 1 });
        const x = itemReport(it, asked, before);
        out.push(x);
        j.done++; j.cost += asked.cost || 0; if (asked.error) j.failed++;
      }
      const rep = { summary: summaryOf(out, prevRun), items: out };
      const model = K.model() || out.find(x => x.model)?.model || null;
      const run = { id, name: label, set_id: set?.id || null, model, version, started_at: started, stopped: j.stop ? 1 : 0 };
      const file = writeFiles(run, rep);
      db.prepare("UPDATE book_classify_dry_runs SET finished_at = datetime('now'), model = ?, failed = ?, cost = ?, report = ?, file = ?, stopped = ? WHERE id = ?")
        .run(model, j.failed, j.cost, JSON.stringify(rep), file, j.stop ? 1 : 0, id);
      logger?.info?.('books-classifier', `Dry run "${label}" finished`, { items: out.length, failed: j.failed, cost: `${(j.cost * 100).toFixed(2)}¢`, file });
    })().catch(e => { logger?.warn?.('books-classifier', 'Dry run failed', { error: e.message }); db.prepare("UPDATE book_classify_dry_runs SET finished_at = datetime('now') WHERE id = ?").run(id); })
      .finally(() => { j.running = false; j.current = null; });
    return job;
  }
  const stop = () => { if (job?.running) job.stop = true; return job; };
  const runs = () => db.prepare('SELECT id, set_id, name, model, version, started_at, finished_at, items, failed, cost, file, stopped, report FROM book_classify_dry_runs ORDER BY started_at DESC LIMIT 20').all()
    .map(r => ({ ...r, report: undefined, summary: parse(r.report, {}).summary || null }));
  const runOf = id => { const r = db.prepare('SELECT * FROM book_classify_dry_runs WHERE id = ?').get(id); if (!r) throw fail('No such dry run', 404); return { ...r, report: parse(r.report, null) }; };
  return { sets, setOf: id => setView(setOf(id)), saveSet, deleteSet, draw, start, stop, runs, runOf, job: () => job, busy: () => !!job?.running };
}

function registerDryRunRoutes({ app, db, requireAdmin, classifier, logDir, logger, version }) {
  const D = createDryRuns({ db, classifier, logDir, logger, version });
  const send = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The dry run failed. Please try again.' }); if (!e.status) logger?.warn?.('books-classifier', e.message); }
  };
  const base = '/api/admin/bookshelf/classify/dry';
  app.get(base, requireAdmin, send(() => ({ job: D.job(), sets: D.sets(), runs: D.runs(), folder: logDir ? 'logs/classifier' : null })));
  app.get(`${base}/sets/:id`, requireAdmin, send(req => { const s = D.setOf(String(req.params.id)); if (!s) throw Object.assign(new Error('No such test set'), { status: 404 }); return s; }));
  app.post(`${base}/sets`, requireAdmin, send(req => D.saveSet({ name: req.body?.name, ids: req.body?.ids })));
  app.put(`${base}/sets/:id`, requireAdmin, send(req => D.saveSet({ id: String(req.params.id), name: req.body?.name, ids: req.body?.ids })));
  app.delete(`${base}/sets/:id`, requireAdmin, send(req => D.deleteSet(String(req.params.id))));
  app.post(`${base}/draw`, requireAdmin, send(req => ({ books: D.draw({ n: req.body?.n, kind: req.body?.kind }) })));
  app.post(`${base}/run`, requireAdmin, send(req => ({ job: D.start({ setId: req.body?.setId || null, ids: req.body?.ids || null, name: req.body?.name || null }) })));
  app.post(`${base}/stop`, requireAdmin, send(() => ({ job: D.stop() })));
  app.get(`${base}/runs/:id`, requireAdmin, send(req => D.runOf(String(req.params.id))));
  return D;
}

module.exports = { createDryRuns, registerDryRunRoutes };
