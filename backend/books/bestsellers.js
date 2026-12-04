'use strict';
// ─── Books: New York Times number-one books, for Discover (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// NYT no longer issues API keys (user, 2026-12-03), so the source is Wikipedia's yearly "List of The New York Times
// number-one books of <year>" (one row a week; fiction and nonfiction; the combined print & e-book lists where a year
// has them). Years from 1950 (user, 2026-12-04: "as far back as is reasonable": earlier number ones are mostly out of
// print, with no ebook to find) are kept; a book's weeks at number one are counted. This year's and last year's pages
// are read again once a month; older years never change and are read once (a starter copy of every year ships in
// data/book_bestsellers.json; the latest is kept in <data>/book-bestsellers.json). A failed pull keeps the last.
const fs = require('fs');
const path = require('path');

const MONTH = 30 * 86400000;
const FIRST_YEAR = 1950;
const AGENT = 'Omnibus/1.0 (self-hosted personal library app)';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const clean = s => String(s || '')
  .replace(/<ref[^>]*\/>/g, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, '')
  .replace(/\{\{\s*(?:sort|sortname)\s*\|[^|{}]*\|([^{}]*)\}\}/gi, '$1').replace(/\{\{[^{}]*\}\}/g, '')
  .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const splitAuthors = a => a.replace(/\s+with\s+.*$/i, '').split(/\s*(?:,\s*and\s+|\s+and\s+|,\s+|\s*&\s*)\s*/).map(x => x.trim()).filter(Boolean);

// A cell's text without its attributes ("rowspan=3|''Title''", 'style="…" | text'): the part after the first "|"
// that is outside [[links]] and {{templates}}.
function cellText(raw) {
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const two = raw.slice(i, i + 2);
    if (two === '[[' || two === '{{') { depth++; i++; continue; }
    if (two === ']]' || two === '}}') { depth = Math.max(0, depth - 1); i++; continue; }
    if (raw[i] === '|' && depth === 0) return /^\s*[a-z-]+\s*=/i.test(raw.slice(0, i)) ? raw.slice(i + 1) : raw;
  }
  return raw;
}
// A row's cells: lines starting "|" or "!", each split at "||" / "!!" (outside links and templates).
function rowCells(lines) {
  const out = [];
  for (const line of lines) {
    const body = line.replace(/^(?:\|\||!!|\||!)/, '');   // "||''Title''": the row's first cell is on the line before
    let depth = 0, start = 0;
    for (let i = 0; i < body.length; i++) {
      const two = body.slice(i, i + 2);
      if (two === '[[' || two === '{{') { depth++; i++; continue; }
      if (two === ']]' || two === '}}') { depth = Math.max(0, depth - 1); i++; continue; }
      if ((two === '||' || two === '!!') && depth === 0) { out.push(body.slice(start, i)); start = i + 2; i++; }
    }
    out.push(body.slice(start));
  }
  return out.map(c => c.trim()).filter(c => c !== '');
}
// "{{dts|January 5}}", "{{dts|2020|January|5}}", "January 5" → 'YYYY-MM-DD'.
function dateOf(raw, year) {
  const t = String(raw).replace(/<ref[\s\S]*$/i, '');
  const m = /\{\{\s*dts\s*\|\s*(?:\d{4}\s*\|\s*)?([A-Za-z]+)\s*[| ]\s*(\d{1,2})/i.exec(t) || /^\s*(?:'''?)?([A-Za-z]+)\.?\s+(\d{1,2})\b/.exec(clean(cellText(t)));
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return month >= 0 ? `${year}-${String(month + 1).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}` : null;
}

// One year's page → [{ kind, title, authors, publisher, firstWeek, weeks, year }]. Two layouts (checked 2026-12-04,
// 1945–2026): one cell a line with "{{dts|…}}" row headers (2019 on), and "| January 6 || rowspan=22|''Title'' ||
// rowspan=22|Author" (to 2018). Either way a row with a date and no title is another week of the book before. Pages
// for 2011–2016 carry two lists per kind (hardcover and combined print and e-book): the combined one is taken.
function parseYear(text, year) {
  const lists = [];   // { kind, combined, rows }
  let kind = null, list = null, cur = null, rowLines = null, inTable = false;
  const flush = () => {
    if (!rowLines || !list) { rowLines = null; return; }
    const cells = rowCells(rowLines);
    rowLines = null;
    const di = cells.findIndex(c => dateOf(c, year));
    if (di < 0) return;
    const date = dateOf(cells[di], year);
    const rest = cells.slice(di + 1).map(c => cellText(c)).filter(c => !/^\s*<ref/i.test(c) && clean(c));
    const ti = rest.findIndex(c => /''/.test(c));
    if (ti < 0) { if (cur) cur.weeks++; return; }
    const title = clean(rest[ti]);
    if (!title) return;
    cur = list.rows.find(b => b.title.toLowerCase() === title.toLowerCase()) || null;
    if (!cur) {
      cur = { kind, title, authors: splitAuthors(clean(rest[ti + 1] || '')), publisher: clean(rest[ti + 2] || '') || null, firstWeek: date, weeks: 0, year };
      list.rows.push(cur);
    } else if (!cur.authors.length) {
      // A page where the first weeks left out the author (2025's Onyx Storm): from a later row of the same book.
      cur.authors = splitAuthors(clean(rest[ti + 1] || ''));
      cur.publisher ||= clean(rest[ti + 2] || '') || null;
    }
    cur.weeks++;
  };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const h = /^(={2,3})\s*([^=]+?)\s*\1\s*$/.exec(line);
    if (h) {
      flush(); inTable = false; cur = null;
      const name = h[2];
      if (h[1] === '==') kind = /^non-?fiction/i.test(name) ? 'nonfiction' : /^fiction/i.test(name) ? 'fiction' : null;
      list = kind ? { kind, combined: /combined|e-book/i.test(name), rows: [] } : null;
      if (list) lists.push(list);
      continue;
    }
    if (!kind || !list) continue;
    if (line.startsWith('{|')) { inTable = true; continue; }
    if (!inTable) continue;
    if (line.startsWith('|}')) { flush(); inTable = false; cur = null; continue; }
    if (line.startsWith('|-')) { flush(); rowLines = []; continue; }
    if (line.startsWith('|+')) continue;
    if (line.startsWith('|') || line.startsWith('!')) { (rowLines ||= []).push(line); continue; }
    if (rowLines?.length) rowLines[rowLines.length - 1] += ` ${line}`;   // a cell carried on to the next line
  }
  flush();
  const out = [];
  for (const k of ['fiction', 'nonfiction']) {
    const mine = lists.filter(l => l.kind === k && l.rows.length);
    const pick = mine.find(l => l.combined) || mine[0];
    if (pick) out.push(...pick.rows);
  }
  return out.filter(b => b.title && b.authors.length);
}

function createBestsellers({ dataDir, logger = null, getSetting = () => null, fetchImpl = (...a) => fetch(...a), now = () => new Date(), sleep = ms => new Promise(r => setTimeout(r, ms)), starterFile = path.join(__dirname, '..', 'data', 'book_bestsellers.json') }) {
  const saved = dataDir ? path.join(dataDir, 'book-bestsellers.json') : null;
  let list = null, years = null, status = { fetchedAt: null, count: 0, lastError: null, running: false };
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  function current() {
    if (list) return list;
    const a = saved && read(saved), b = read(starterFile);
    const pick = a && (!b || (a.fetchedAt || '') >= (b.fetchedAt || '')) ? a : b;
    list = pick?.rows || [];
    years = Array.isArray(pick?.years) ? new Set(pick.years) : null;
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
  // years: the years already read (a year with no rows is still read); missing past years are read one at a time.
  async function refresh() {
    if (status.running) return status;
    current();
    status = { ...status, running: true };
    try {
      const y = now().getUTCFullYear();
      const had = years || new Set(list.map(r => r.year));
      const fresh = [];
      for (const year of [y, y - 1]) fresh.push(...parseYear(await page(year), year));
      if (fresh.length < 10) throw new Error(`Only ${fresh.length} number-one books came back for ${y - 1}–${y}; the last list is kept`);
      const read = new Set([y, y - 1]);
      for (let year = y - 2; year >= FIRST_YEAR; year--) {
        if (had.has(year)) continue;
        try { fresh.push(...parseYear(await page(year), year)); read.add(year); } catch (e) { logger?.warn?.('books-bestsellers', `Best sellers of ${year} could not be read`, { error: e.message }); }
        await sleep(1500);
      }
      const rows = [...list.filter(r => !read.has(r.year) && r.year >= FIRST_YEAR), ...fresh].sort((a, b) => b.year - a.year || String(a.firstWeek).localeCompare(String(b.firstWeek)));
      years = new Set([...had, ...read].filter(v => v >= FIRST_YEAR));
      const doc = { about: 'New York Times number-one books (fiction and nonfiction), from Wikipedia\'s yearly lists.', fetchedAt: now().toISOString(), years: [...years].sort(), rows };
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

module.exports = { createBestsellers, parseYear, FIRST_YEAR };
