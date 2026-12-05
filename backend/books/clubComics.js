'use strict';
// ─── Comics in the club's pool (2026-12-05; claude/CLUB_ACROSS_SIDES.md) ───
// User: one club across both sides; a series, a Timeline event, a Top Shelf run, a reading list or an Essential can be
// nominated beside the books. Each kind is read live from the Comics tables: its title, a cover, a link to its page, and
// the issues the library has (scanned_books ids, in reading order), which give progress (read_progress) and access
// (the issues' libraries). Every table is optional here (the Books tests have none).
const KINDS = ['series', 'event', 'run', 'list'];
const LABEL = { series: 'Series', event: 'Timeline event', run: 'Great run', list: 'Reading list', essential: 'Essential' };

function createClubComics(db) {
  const tables = new Map();
  const has = t => {
    if (!tables.has(t)) { try { tables.set(t, !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)); } catch { tables.set(t, false); } }
    return tables.get(t);
  };
  const owned = ids => {
    const out = [], seen = new Set();
    if (!has('scanned_books')) return out;
    const one = db.prepare('SELECT 1 FROM scanned_books WHERE id = ?');
    for (const raw of ids) { const id = raw == null ? '' : String(raw); if (id && !seen.has(id) && one.get(id)) { seen.add(id); out.push(id); } }
    return out;
  };

  // The issues of an item that the library has, in order. → [scanned_books id]
  function issues(kind, id) {
    try {
      if (kind === 'series' && has('scanned_books')) return db.prepare('SELECT id FROM scanned_books WHERE series_id = ? ORDER BY sort_order, filename').all(String(id)).map(r => String(r.id));
      if (kind === 'event' && has('event_issues')) return owned(db.prepare('SELECT scanned_book_id AS b FROM event_issues WHERE event_id = ? ORDER BY sort_order').all(String(id)).map(r => r.b));
      if (kind === 'run' && has('canon_run_issues')) return owned(db.prepare('SELECT scanned_book_id AS b FROM canon_run_issues WHERE run_id = ? ORDER BY sort_order').all(Number(id)).map(r => r.b));
      if (kind === 'list' && has('reading_list_entries')) {
        const ids = [];
        for (const e of db.prepare('SELECT * FROM reading_list_entries WHERE list_id = ? ORDER BY sort_order, id').all(Number(id))) {
          if (e.entry_type === 'section') continue;
          if (e.entry_type === 'event' && !e.unpacked) ids.push(...issues('event', e.ref_id));
          else if (e.entry_type === 'canon_run' && !e.unpacked) ids.push(...issues('run', e.ref_id));
          else if (has('list_issues')) ids.push(...db.prepare("SELECT scanned_book_id AS b FROM list_issues WHERE owner_kind = 'reading_list_entry' AND owner_id = ? ORDER BY sort_order, id").all(e.id).map(r => r.b));
        }
        return owned(ids);
      }
    } catch { /* an older database */ }
    return [];
  }

  // An item's card: { kind, id, label, title, sub, cover, link, count } or null when it is gone (or a private list).
  function info(kind, id) {
    if (!KINDS.includes(kind) || id == null || id === '') return null;
    try {
      const list = issues(kind, id), first = list[0] || null, thumb = first ? `/api/books/${encodeURIComponent(first)}/thumbnail` : null;
      const n = list.length, count = `${n} issue${n === 1 ? '' : 's'}`;
      if (kind === 'series' && has('scanned_series')) {
        const s = db.prepare('SELECT id, name, year, book_count FROM scanned_series WHERE id = ?').get(String(id));
        if (!s) return null;
        return { kind, id: String(s.id), label: LABEL.series, title: s.name || 'A series', sub: [s.year, count].filter(Boolean).join(' · '), cover: `/api/series/${encodeURIComponent(s.id)}/thumbnail`, link: `/series/${encodeURIComponent(s.id)}`, count: n };
      }
      if (kind === 'event' && has('events')) {
        const e = db.prepare('SELECT id, name, publisher, year, cover_image FROM events WHERE id = ?').get(String(id));
        if (!e) return null;
        const cover = /^(https:\/\/|\/api\/)/.test(String(e.cover_image || '')) ? e.cover_image : thumb;
        return { kind, id: String(e.id), label: LABEL.event, title: e.name, sub: [e.publisher, e.year, count].filter(Boolean).join(' · '), cover, link: `/events/${encodeURIComponent(e.id)}`, count: n };
      }
      if (kind === 'run' && has('canon_runs')) {
        const r = db.prepare('SELECT id, title, parent_series FROM canon_runs WHERE id = ?').get(Number(id));
        if (!r) return null;
        return { kind, id: String(r.id), label: LABEL.run, title: r.title, sub: [r.parent_series, count].filter(Boolean).join(' · '), cover: thumb, link: `/canon/run/${r.id}`, count: n };
      }
      if (kind === 'list' && has('reading_lists')) {
        const l = db.prepare('SELECT id, name, visibility FROM reading_lists WHERE id = ?').get(Number(id));
        if (!l || l.visibility === 'private') return null;
        const essential = l.visibility === 'essential';
        return { kind, id: String(l.id), label: essential ? LABEL.essential : LABEL.list, title: l.name, sub: count, cover: thumb || `/api/reading-lists/${l.id}/cover`,   // the first issue's cover (user, 2026-12-05)
          link: essential ? `/essentials/${l.id}` : `/reading-lists/${l.id}`, count: n };
      }
    } catch { /* an older database */ }
    return null;
  }

  // The Comics libraries an item's issues live in. → Set of library ids
  function librariesOf(ids) {
    const out = new Set();
    if (!ids.length || !has('scanned_series')) return out;
    const q = db.prepare('SELECT s.library_id FROM scanned_books b JOIN scanned_series s ON s.id = b.series_id WHERE b.id = ?');
    for (const id of ids) { const r = q.get(id); if (r?.library_id != null) out.add(String(r.library_id)); }
    return out;
  }

  // A reader's progress through an item's issues (their own row wins over an old shared one). → { read, total, fraction, finished }
  function progress(userId, ids) {
    const total = ids.length;
    if (!total || !has('read_progress')) return { read: 0, total, fraction: 0, finished: false };
    const q = db.prepare('SELECT completed, user_id FROM read_progress WHERE book_id = ? AND (user_id = ? OR user_id IS NULL)');
    let read = 0;
    for (const id of ids) {
      const rows = q.all(id, String(userId));
      const row = rows.find(r => r.user_id) || rows[0];
      if (row?.completed) read++;
    }
    return { read, total, fraction: Math.round((read / total) * 100) / 100, finished: read === total };
  }

  return { issues, info, librariesOf, progress, KINDS, LABEL };
}

module.exports = { createClubComics, KINDS };
