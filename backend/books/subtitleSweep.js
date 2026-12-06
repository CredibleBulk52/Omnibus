'use strict';
// ─── Books: junk subtitles swept once (2026-12-06) ───
// User: "a lot, but not all, non fiction books seem to have junk subtitles like foreign languages, restating the series
// …, one had just the number 5, another had the start of a book review"; fiction too, more rarely. New records are
// judged as they come in (standard.js junkSubtitle: normalizeTitle, the lookups' merge, the enricher, the second
// opinion). The books already in the library are judged once, here: a junk subtitle that was not typed by hand is
// removed, and kept in book_subtitles_removed (with the reason) so one can be put back.
const STD = require('./standard');
const MARKER = 'books_subtitle_sweep_2026_12';

function sweepSubtitles(db, { getSetting, setSetting, logger = null, force = false } = {}) {
  if (!force && getSetting?.(MARKER)) return { skipped: true };
  db.exec(`CREATE TABLE IF NOT EXISTS book_subtitles_removed (book_id TEXT NOT NULL, subtitle TEXT NOT NULL, reason TEXT,
    removed_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (book_id, subtitle))`);
  const rows = db.prepare(`SELECT b.id, b.title, b.subtitle, b.line, b.language, b.locked,
      (SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = b.id ORDER BY e.main DESC LIMIT 1) AS series
    FROM books b WHERE b.subtitle IS NOT NULL AND trim(b.subtitle) != ''`).all();
  const keep = db.prepare('INSERT OR IGNORE INTO book_subtitles_removed (book_id, subtitle, reason) VALUES (?, ?, ?)');
  const clear = db.prepare("UPDATE books SET subtitle = NULL, updated_at = datetime('now') WHERE id = ?");
  const removed = [];
  db.transaction(() => {
    for (const r of rows) {
      let locked = []; try { locked = JSON.parse(r.locked || '[]'); } catch { /* none */ }
      if (locked.includes('subtitle')) continue;
      const why = STD.junkSubtitle(r.subtitle, { title: r.title, series: r.series, line: r.line, language: r.language || 'en' });
      if (!why) continue;
      keep.run(r.id, r.subtitle, why); clear.run(r.id);
      removed.push({ id: r.id, title: r.title, subtitle: r.subtitle, why });
    }
  })();
  setSetting?.(MARKER, new Date().toISOString());
  if (removed.length) logger?.info?.('books-metadata', 'Junk subtitles removed', { count: removed.length, examples: removed.slice(0, 12).map(x => `${x.title}: "${x.subtitle}" (${x.why})`) });
  return { checked: rows.length, removed };
}

module.exports = { sweepSubtitles, MARKER };
