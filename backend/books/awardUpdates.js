'use strict';
// ─── Books: new award winners and shortlists between app updates (2026-12-04; claude/BOOKS_TOP_SHELF.md) ───
// The bundled table (data/book_awards.json) comes from each award's Wikipedia list, checked by hand. Awards are given
// every year, so once a month Omnibus asks Wikidata (CC0) for each award's winners and nominees in years AFTER the
// table's last year for that award, and adds them (source: the Wikidata item). Rows the table already has are never
// changed. Tried 2026-12-04 as if the table ended two years earlier: Wikidata had 19 of the table's 58 winners of
// those years — the SF & fantasy prizes, Booker, International Booker, Pulitzer Fiction, Women's Prize — and little
// for crime, NBCC and the non-fiction prizes. The next app update brings the checked lists. No AI.
//
// One small query per award (statements only, about a second each), then one query for the titles and authors of
// the new works. A failed query keeps the last good list. Saved in <data>/book-award-updates.json.
// Setting books_award_updates (on unless '0'). Every 30 days; checked 10 minutes after start, then every 6 hours.
const fs = require('fs');
const path = require('path');
const { askWikidata, qid, isQid } = require('./wikidata');

// Award key (as in book_awards.json) → Wikidata item.
const AWARD_ITEMS = {
  hugo_novel: 'Q255032', hugo_series: 'Q29479284', nebula_novel: 'Q266012', locus_sf: 'Q2576795', locus_fantasy: 'Q607354',
  clarke: 'Q708830', world_fantasy: 'Q898527', stoker_novel: 'Q221178', edgar_novel: 'Q113436830', edgar_first: 'Q29318141',
  gold_dagger: 'Q1157223', booker: 'Q160082', intl_booker: 'Q2052291', pulitzer_fiction: 'Q833633', nba_fiction: 'Q3873144',
  nba_nonfiction: 'Q3873147', womens: 'Q18884', nbcc_fiction: 'Q109554372', nbcc_nonfiction: 'Q109554373', nbcc_biography: 'Q109554374',
  pulitzer_history: 'Q599254', pulitzer_biography: 'Q285117', pulitzer_nonfiction: 'Q784589', baillie_gifford: 'Q898439',
  gelber: 'Q3700272', arthur_ross: 'Q3700333', wolfson: 'Q4020686', cundill: 'Q5194220',
};
// Locus lists winners only (its nominees are a readers' poll's top places).
const WINNERS_ONLY = new Set(['locus_sf', 'locus_fantasy']);
const MONTH = 30 * 86400000;

// Winners (P166) and nominees (P1411) of one award, with the year (point in time, else the ceremony's date). A person
// who received it names the work with "for work" (P1686).
const statements = item => `SELECT ?rel ?s ?human ?work ?d ?ed WHERE {
  { ?s p:P166 ?st . ?st ps:P166 wd:${item} . BIND("won" AS ?rel) } UNION { ?s p:P1411 ?st . ?st ps:P1411 wd:${item} . BIND("shortlisted" AS ?rel) }
  OPTIONAL { ?st pq:P585 ?d } OPTIONAL { ?st pq:P805 ?ev . ?ev wdt:P585 ?ed } OPTIONAL { ?st pq:P1686 ?work }
  BIND(EXISTS { ?s wdt:P31 wd:Q5 } AS ?human) }`;
const details = ids => `SELECT ?w ?wLabel ?aLabel WHERE { VALUES ?w { ${ids.map(i => `wd:${i}`).join(' ')} }
  OPTIONAL { ?w wdt:P50 ?a } SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". } }`;

const yearOf = v => { const m = /^(\d{4})/.exec(String(v || '')); return m ? Number(m[1]) : null; };

// One award's statements → [{ result, year, work }] for years after `after`.
function newStatements(bindings, after) {
  const out = new Map();
  for (const b of bindings) {
    const year = yearOf(b.d?.value) || yearOf(b.ed?.value);
    if (!year || year <= after) continue;
    const human = b.human?.value === 'true';
    const work = qid(human ? b.work?.value : b.s?.value);
    if (!work) continue;
    const key = `${work}|${year}`;
    const result = b.rel.value;
    if (!out.has(key) || result === 'won') out.set(key, { result, year, work });   // won outranks a nomination
  }
  return [...out.values()];
}

function createAwardUpdates({ dataDir, latest, getSetting = () => null, logger = null, fetchImpl = (...a) => fetch(...a), now = () => new Date() }) {
  const saved = dataDir ? path.join(dataDir, 'book-award-updates.json') : null;
  let doc = null, status = { fetchedAt: null, count: 0, lastError: null, running: false };
  const ask = (sparql, what) => askWikidata(fetchImpl, sparql, what);
  function current() {
    if (!doc) {
      try { doc = saved && fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, 'utf8')) : { fetchedAt: null, rows: [] }; } catch { doc = { fetchedAt: null, rows: [] }; }
      status = { ...status, fetchedAt: doc.fetchedAt, count: doc.rows.length };
    }
    return doc.rows;
  }
  async function pull() {
    const last = latest();
    const found = [];
    for (const [award, item] of Object.entries(AWARD_ITEMS)) {
      const after = last.get(award) || 0;
      for (const s of newStatements(await ask(statements(item), award), after)) if (s.result === 'won' || !WINNERS_ONLY.has(award)) found.push({ award, ...s });
    }
    const ids = [...new Set(found.map(f => f.work))];
    const info = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      for (const b of await ask(details(ids.slice(i, i + 100)), 'titles')) {
        const id = qid(b.w.value), t = b.wLabel?.value, a = b.aLabel?.value;
        const e = info.get(id) || info.set(id, { title: t, authors: [] }).get(id);
        if (a && !isQid(a) && !e.authors.includes(a)) e.authors.push(a);
      }
    }
    return found.map(f => ({ ...f, ...info.get(f.work) }))
      .filter(r => r.title && !isQid(r.title) && r.authors?.length)
      .map(r => ({ award: r.award, year: r.year, result: r.result, title: r.title, authors: r.authors, wikidata: r.work,
        source: `https://www.wikidata.org/wiki/${r.work}`, added: 'wikidata' }));
  }
  async function refresh() {
    if (status.running) return status;
    current();
    status = { ...status, running: true };
    try {
      const rows = await pull();
      doc = { about: 'Award winners and nominees newer than the bundled table, from Wikidata (CC0), pulled by Omnibus.', fetchedAt: now().toISOString(), rows };
      if (saved) { const tmp = `${saved}.tmp`; fs.writeFileSync(tmp, JSON.stringify(doc)); fs.renameSync(tmp, saved); }
      status = { fetchedAt: doc.fetchedAt, count: rows.length, lastError: null, running: false };
      logger?.info?.('books-awards', `Award updates: ${rows.length} newer than the bundled table`, {});
    } catch (e) {
      status = { ...status, lastError: e.message, running: false };
      logger?.warn?.('books-awards', 'Award updates failed', { error: e.message });
    }
    return status;
  }
  const due = () => getSetting('books_award_updates') !== '0' && (current(), !status.fetchedAt || now() - new Date(status.fetchedAt) >= MONTH);
  function startTimer() {
    const check = () => { if (due()) refresh(); };
    const first = setTimeout(check, 10 * 60 * 1000); first.unref?.();
    const t = setInterval(check, 6 * 3600 * 1000); t.unref?.();
  }
  return { current, refresh, status: () => (current(), status), startTimer, due };
}

module.exports = { createAwardUpdates, newStatements, AWARD_ITEMS };
