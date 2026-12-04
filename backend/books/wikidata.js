'use strict';
// ─── Books: asking Wikidata (2026-12-04) — for Adapted to screen (adaptations.js) and award updates (awardUpdates.js) ───
// Wikidata's query service stops a query at 60 s and can then send a cut-off answer with no error, so answers are
// asked as JSON and must parse in full. Wikidata asks callers to name themselves in the User-Agent.
const ENDPOINT = 'https://query.wikidata.org/sparql';
const AGENT = 'Omnibus/1.0 (self-hosted personal library app)';

const qid = uri => String(uri || '').replace(/^.*\/entity\//, '');
const isQid = s => /^Q\d+$/.test(String(s || ''));

async function askWikidata(fetchImpl, sparql, what, { timeout = 120000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetchImpl(`${ENDPOINT}?query=${encodeURIComponent(sparql)}`, { headers: { Accept: 'application/sparql-results+json', 'User-Agent': AGENT }, signal: ctl.signal });
    if (!r.ok) throw new Error(`Wikidata answered ${r.status} for ${what}`);
    const text = await r.text();
    try { return JSON.parse(text)?.results?.bindings || []; } catch { throw new Error(`Wikidata's answer for ${what} was cut short`); }
  } finally { clearTimeout(timer); }
}

module.exports = { askWikidata, qid, isQid, ENDPOINT, AGENT };
