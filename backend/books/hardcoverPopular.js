'use strict';
// ─── Books: Hardcover's most read books, for Discover's "Hardcover Most Read" (2026-12-04; claude/BOOKS_DISCOVER.md) ───
// User: Hardcover's reader counts are a solid way to find widely read books. Once a month the 500 books the most
// Hardcover readers have marked read are pulled (5 requests through the lookup lane, with the admin's token) and kept
// in <data>/book-hardcover-most-read.json with what a card needs: cover, description, genres and moods. Box sets and
// omnibuses, other-language records and books with no author are left out. No token, or Hardcover refusing: the last
// list is kept (none ships with Omnibus: Hardcover is asked from the server).
const fs = require('fs');
const path = require('path');
const { looksForeign } = require('./language');

const MONTH = 30 * 86400000;
const PAGES = 5, PAGE = 100;

function createHardcoverPopular({ dataDir, hardcover, logger = null, getSetting = () => null, now = () => new Date() }) {
  const saved = dataDir ? path.join(dataDir, 'book-hardcover-most-read.json') : null;
  let list = null, status = { fetchedAt: null, count: 0, lastError: null, running: false };
  function current() {
    if (list) return list;
    let doc = null;
    try { doc = saved ? JSON.parse(fs.readFileSync(saved, 'utf8')) : null; } catch { doc = null; }
    list = doc?.rows || [];
    status = { ...status, fetchedAt: doc?.fetchedAt || null, count: list.length };
    return list;
  }
  async function refresh() {
    if (status.running || !hardcover?.mostRead) return status;
    current();
    status = { ...status, running: true };
    try {
      const rows = [], seen = new Set();
      for (let p = 0; p < PAGES; p++) {
        const page = await hardcover.mostRead({ limit: PAGE, offset: p * PAGE });
        for (const b of page) {
          const authors = (b.authors || []).filter(a => a.role === 'author' || !a.role).map(a => a.name).filter(Boolean);
          if (!b.title || !authors.length || b.compilation || looksForeign(b.title) || seen.has(b.sourceId)) continue;
          seen.add(b.sourceId);
          rows.push({ id: b.sourceId, title: b.title, authors, year: Number(b.firstPublished) || null, readers: b.readers, cover: /^https:\/\//.test(b.coverUrl || '') ? b.coverUrl : null,
            description: b.description || null, url: b.url || null, genres: (b.subjects || []).slice(0, 12), moods: b.moods || [],
            series: b.series?.[0] ? { name: b.series[0].name, position: b.series[0].position } : null });
        }
        if (page.length < PAGE) break;
      }
      if (rows.length < 50) throw new Error(`Only ${rows.length} books came back; the last list is kept`);
      const doc = { about: "Hardcover's most read books (users_read_count), pulled by Omnibus for Discover.", fetchedAt: now().toISOString(), rows };
      if (saved) { const tmp = `${saved}.tmp`; fs.writeFileSync(tmp, JSON.stringify(doc)); fs.renameSync(tmp, saved); }
      list = rows;
      status = { fetchedAt: doc.fetchedAt, count: rows.length, lastError: null, running: false };
      logger?.info?.('books-most-read', `Hardcover most read refreshed: ${rows.length}`, {});
    } catch (e) {
      status = { ...status, lastError: e.message, running: false };
      logger?.warn?.('books-most-read', 'Hardcover most read refresh failed', { error: e.message });
    }
    return status;
  }
  const due = () => getSetting('books_most_read_refresh') !== '0' && (current(), !status.fetchedAt || now() - new Date(status.fetchedAt) >= MONTH);
  function startTimer() {
    // Background work (lane.js, 2026-12-05): behind the reader's own lookups.
    const check = () => { if (due()) require('./sources/lane').background(() => refresh()); };
    const first = setTimeout(check, 4 * 60 * 1000); first.unref?.();
    const t = setInterval(check, 6 * 3600 * 1000); t.unref?.();
  }
  return { current, refresh, status: () => (current(), status), startTimer, due };
}

module.exports = { createHardcoverPopular };
