'use strict';
// ─── The club's history from before the club page (user, 2026-12-05) ───
// Reads the club met about before Omnibus had a club page, added once on start (no form, the user's choice). Each is
// applied only when its book and the named accounts exist, then marked done in settings so it never runs twice. A
// book already on the nomination shelf becomes the read; the raters become members (joined before the read).
// Ratings: stars in halves, or null for "did not read".
const PAST = [
  { key: 'book_club_seed_antimemetics', title: 'There Is No Antimemetics Division', metAt: '2026-11-23T00:00:00.000Z',   // Nov 22, 7 pm Eastern
    nominatedBy: 'jastewart35@gmail.com', seconds: ['danielgowron'],
    ratings: [['akadmin', 2], ['tagov', 4], ['landixe', null], ['jastewart35@gmail.com', 3.5], ['paddy', 3.5], ['mags', 1], ['danielgowron', 3.5], ['fartface', 2]] },
];

function seedClubHistory({ db, getSetting, setSetting, logger = null, past = PAST }) {
  const id = p => `${p}_${require('crypto').randomBytes(6).toString('hex')}`;
  for (const h of past) {
    if (getSetting(h.key)) continue;
    try {
      const book = db.prepare('SELECT id FROM books WHERE lower(title) = lower(?)').get(h.title);
      const userOf = name => db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(name)?.id || null;
      const by = userOf(h.nominatedBy);
      if (!book || !by) { logger?.info?.('books-club', 'A past read waits for its book or account', { title: h.title, book: !!book, by: !!by }); continue; }
      const joined = new Date(Date.parse(h.metAt) - 30 * 86400000).toISOString().replace('T', ' ').slice(0, 19);
      const chosenAt = new Date(Date.parse(h.metAt) - 21 * 86400000).toISOString();
      db.transaction(() => {
        const people = [...new Set([h.nominatedBy, ...h.seconds, ...h.ratings.map(r => r[0])])].map(userOf).filter(Boolean);
        for (const u of people) {
          db.prepare('INSERT OR IGNORE INTO book_club_members (user_id, added_at) VALUES (?, ?)').run(u, joined);
          db.prepare('UPDATE book_club_members SET added_at = ? WHERE user_id = ? AND added_at > ?').run(joined, u, joined);
        }
        // The book on the shelf, if it is there; else a nomination of its own.
        let pid = db.prepare("SELECT id FROM book_club_pool WHERE book_id = ? AND status = 'pool'").get(book.id)?.id;
        if (pid) db.prepare("UPDATE book_club_pool SET status = 'chosen', nominated_by = ? WHERE id = ?").run(by, pid);
        else { pid = id('cp'); db.prepare("INSERT INTO book_club_pool (id, book_id, nominated_by, added_at, status) VALUES (?, ?, ?, ?, 'chosen')").run(pid, book.id, by, joined); }
        for (const s of h.seconds.map(userOf).filter(u => u && u !== by)) db.prepare('INSERT OR IGNORE INTO book_club_seconds (pool_id, user_id) VALUES (?, ?)').run(pid, s);
        const rid = id('cr');
        db.prepare("INSERT INTO book_club_reads (id, pool_id, status, chosen_at, started_at, finished_at) VALUES (?, ?, 'done', ?, ?, ?)").run(rid, pid, chosenAt, chosenAt, h.metAt);
        const place = getSetting('book_club_place') || null;
        db.prepare('INSERT INTO book_club_meetings (id, read_id, starts_at, place, created_by) VALUES (?, ?, ?, ?, ?)').run(id('cm'), rid, h.metAt, place, by);
        for (const [name, stars] of h.ratings) {
          const u = userOf(name);
          if (!u) continue;
          db.prepare("INSERT OR REPLACE INTO book_club_ratings (read_id, user_id, stars, line, at, dnr) VALUES (?, ?, ?, NULL, ?, ?)").run(rid, u, stars == null ? 0 : stars, h.metAt.replace('T', ' ').slice(0, 19), stars == null ? 1 : 0);
        }
        // The club is at least as old as this read.
        const founded = getSetting('book_club_founded');
        if (!founded || Date.parse(founded) > Date.parse(joined.replace(' ', 'T') + 'Z')) setSetting('book_club_founded', new Date(joined.replace(' ', 'T') + 'Z').toISOString());
        setSetting(h.key, new Date().toISOString());
      })();
      logger?.info?.('books-club', 'A past read was added to the club history', { title: h.title });
    } catch (e) { logger?.warn?.('books-club', `A past read could not be added: ${e.message}`); }
  }
}

module.exports = { seedClubHistory, PAST };
