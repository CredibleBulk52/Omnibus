'use strict';
// ─── Books: recent New York Times number-one books, for Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// NYT no longer issues API keys (user, 2026-12-03), so the source is Wikipedia's yearly "List of The New York Times
// number-one books of <year>" (combined print & e-book fiction and nonfiction; one row a week). This year's and last
// year's lists are read once a month; a book's weeks at number one are counted. A starter copy ships in
// data/book_bestsellers.json; the latest pull is kept in <data>/book-bestsellers.json. A failed pull keeps the last.
const fs = require('fs');
const path = require('path');

const MONTH = 30 * 86400000;
const AGENT = 'Omnibus/1.0 (self-hosted personal library app)';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const clean = s => String(s || '')
  .replace(/<ref[^>]*\/>/g, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '')
  .replace(/\{\{\s*(?:sort|sortname)\s*\|[^|{}]*\|([^{}]*)\}\}/gi, '$1').replace(/\{\{[^{}]*\}\}/g, '')
  .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const cell = line => clean(line.replace(/^\|\s*(?:[a-z]+\s*=\s*"?[^|"]*"?\s*)*\|/i, '').replace(/^\|/, ''));
const splitAuthors = a => a.replace(/\s+with\s+.*$/i, '').split(/\s*(?:,\s*and\s+|\s+and\s+|,\s+|\s*&\s*)\s*/).map(x => x.trim()).filter(Boolean);

// One year's page → [{ kind, title, authors, publisher, firstWeek, weeks, year }].
function parseYear(text, year) {
  const out = [];
  let kind = null, row = null, cur = null, expect = null;
  const close = () => { if (row && !row.titled && cur) cur.weeks++; row = null; };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const h = /^==\s*([^=]+?)\s*==\s*$/.exec(line);
    if (h) { close(); kind = /^non-?fiction/i.test(h[1]) ? 'nonfiction' : /^fiction/i.test(h[1]) ? 'fiction' : null; cur = null; continue; }
    if (!kind) continue;
    if (line.startsWith('|}')) { close(); cur = null; continue; }
    const d = /\{\{\s*dts\s*\|\s*([A-Za-z]+)\s+(\d{1,2})/.exec(line);
    if (line.startsWith('!') && d) {
      close();
      const m = MONTHS.indexOf(d[1].toLowerCase());
      row = { date: m >= 0 ? `${year}-${String(m + 1).padStart(2, '0')}-${String(Number(d[2])).padStart(2, '0')}` : null, titled: false };
      expect = 'title';
      continue;
    }
    if (!row || !line.startsWith('|') || line.startsWith('|-')) continue;
    if (/<ref|align\s*=\s*"?center/i.test(line) && !/''/.test(line)) continue;   // the reference cell
    if (expect === 'title' && /''/.test(line)) {
      const title = cell(line);
      if (!title) continue;
      cur = out.find(b => b.kind === kind && b.title.toLowerCase() === title.toLowerCase()) || null;
      if (!cur) { cur = { kind, title, authors: [], publisher: null, firstWeek: row.date, weeks: 0, year }; out.push(cur); }
      cur.weeks++; row.titled = true; expect = 'author';
    } else if (expect === 'author') { const a = cell(line); if (cur && a && !cur.authors.length) cur.authors = splitAuthors(a); expect = 'publisher'; }
    else if (expect === 'publisher') { const p = cell(line); if (cur && p && !cur.publisher) cur.publisher = p; expect = null; }
  }
  close();
  return out.filter(b => b.title && b.authors.length);
}

function createBestsellers({ dataDir, logger = null, getSetting = () => null, fetchImpl = (...a) => fetch(...a), now = () => new Date(), starterFile = path.join(__dirname, '..', 'data', 'book_bestsellers.json') }) {
  const saved = dataDir ? path.join(dataDir, 'book-bestsellers.json') : null;
  let list = null, status = { fetchedAt: null, count: 0, lastError: null, running: false };
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  function current() {
    if (list) return list;
    const a = saved && read(saved), b = read(starterFile);
    const pick = a && (!b || (a.fetchedAt || '') >= (b.fetchedAt || '')) ? a : b;
    list = pick?.rows || [];
    status = { ...status, fetchedAt: pick?.fetchedAt || null, count: list.length };
    return list;
  }
  async function page(year) {
    const url = `https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(`List of The New York Times number-one books of ${year}`)}&action=raw`;
    const r = await fetchImpl(url, { headers: { 'User-Agent': AGENT } });
    if (r.status === 404) return '';
    if (!r.ok) throw new Error(`Wikipedia answered ${r.status} for ${year}`);
    return r.text();
  }
  async function refresh() {
    if (status.running) return status;
    current();
    status = { ...status, running: true };
    try {
      const y = now().getUTCFullYear();
      const rows = [...parseYear(await page(y), y), ...parseYear(await page(y - 1), y - 1)];
      if (rows.length < 10) throw new Error(`Only ${rows.length} number-one books came back; the last list is kept`);
      const doc = { about: 'New York Times number-one books (fiction and nonfiction), from Wikipedia\'s yearly lists.', fetchedAt: now().toISOString(), rows };
      if (saved) { const tmp = `${saved}.tmp`; fs.writeFileSync(tmp, JSON.stringify(doc)); fs.renameSync(tmp, saved); }
      list = rows;
      status = { fetchedAt: doc.fetchedAt, count: rows.length, lastError: null, running: false };
      logger?.info?.('books-bestsellers', `Best sellers refreshed: ${rows.length}`, {});
    } catch (e) {
      status = { ...status, lastError: e.message, running: false };
      logger?.warn?.('books-bestsellers', 'Best sellers refresh failed', { error: e.message });
    }
    return status;
  }
  const due = () => getSetting('books_bestsellers_refresh') !== '0' && (current(), !status.fetchedAt || now() - new Date(status.fetchedAt) >= MONTH);
  function startTimer() {
    const check = () => { if (due()) refresh(); };
    const first = setTimeout(check, 7 * 60 * 1000); first.unref?.();
    const t = setInterval(check, 6 * 3600 * 1000); t.unref?.();
  }
  return { current, refresh, status: () => (current(), status), startTimer, due };
}

module.exports = { createBestsellers, parseYear };
