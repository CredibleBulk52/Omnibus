'use strict';
// ─── Books: the book club (2026-12-05; claude/BOOKS_CLUB_PLAN.md, stages 1 and 2) ───
// One club per server. A host (an admin, or a user with the Club host mark in Settings › People: users.club_host) runs
// it. Members (stage 2, user: "default is not in the book club until added", reversing stage 1's everyone-in): the
// hosts, and the Books users a host added (book_club_members). A member can leave; a host can remove a member (their
// nominations are withdrawn, their RSVPs to coming meetings and their ballots in an open vote dropped). Others see the
// club page read-only.
//
//   The pool     members nominate books, with a short pitch, up to a limit each (setting). A book the library lacks
//                can be nominated too (kept by title and author, with its Discover card); when it arrives it becomes
//                that book.
//   Choosing     a round: the wheel (the default; the server draws, so it is fair, and keeps the draw so everyone can
//                replay the spin), a vote (approval: tick every book you would be happy with, until a closing time;
//                a tie is settled by the wheel among the tied), or the host's own pick. The chosen book leaves the pool.
//   Reads        the current book, and the next one (chosen while the current one is still being read). Finishing the
//                current book moves the next one up. A pick can be put back in the pool until a meeting is set.
//   Meetings     a date and time, a place (the club's Discord link by default), notes; RSVP; an .ics file to add it to
//                a calendar. Books Home shows the next one.
//   Stage 2      progress on the club's book, shared by each member's choice (full, on track / behind, or not at
//                all; off by default); an optional reading plan (minutes a day to finish by the meeting); ratings (1–5
//                and a line) and Past reads with the average; Mortimer's discussion questions (bookseller.js).
// User (2026-12-05): the group reads the whole book before meeting, so the plan is optional; no discussion comments.
// User decisions (2026-12-05): wheel by default with a vote as the alternative; meetings live on Discord; no comments,
// no notifications, one club.
const crypto = require('crypto');
const N = require('./names');
const L = require('./libScope');
const { minutesFor } = require('./wordCount');
const { createClubComics } = require('./clubComics');
const { seedClubHistory } = require('./clubSeed');
const UA = require('../userAccess');

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const mainTitle = t => String(t || '').split(/\s*[:(]\s*/)[0];
const METHODS = ['wheel', 'vote', 'host'];
// How the wheel's slices are sized (2026-12-05, user: optional; equal by default): equal; a fair share per member (each
// member's books share one member's worth of the wheel); seconds (1 + the members who seconded it). A vote can also end
// on a wheel sized by its votes instead of going to the most votes.
const WEIGHTINGS = ['equal', 'fair', 'seconds'];
const SETTLES = ['top', 'wheel'];
const RSVP = ['going', 'maybe', 'no'];
const MEETING_GRACE_MS = 3 * 3600000;   // a meeting stays "next" for three hours after it starts
// What a nominated book the library lacks keeps of its Discover card, small.
const PICK = ['cover', 'blurb', 'link', 'linkSource', 'year', 'kind', 'genres', 'moods', 'awards', 'adaptations', 'free', 'series', 'readers', 'weeks'];
function pickOf(p) {
  const out = {};
  for (const k of PICK) if (p?.[k] != null && p[k] !== '') out[k] = p[k];
  if (out.cover && !/^https:\/\//.test(String(out.cover))) delete out.cover;
  if (out.link && !/^https?:\/\//.test(String(out.link))) delete out.link;
  if (out.blurb) out.blurb = String(out.blurb).slice(0, 1200);
  return JSON.stringify(out).length > 6000 ? { cover: out.cover, link: out.link, linkSource: out.linkSource, blurb: out.blurb?.slice(0, 600) } : out;
}

function initClubSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_club_optout (user_id TEXT PRIMARY KEY, at TEXT DEFAULT (datetime('now')));   -- stage 1, no longer read
    CREATE TABLE IF NOT EXISTS book_club_members (user_id TEXT PRIMARY KEY, added_by TEXT, added_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS book_club_sharing (user_id TEXT PRIMARY KEY, mode TEXT NOT NULL);   -- full | status | off
    CREATE TABLE IF NOT EXISTS book_club_ratings (read_id TEXT NOT NULL, user_id TEXT NOT NULL, stars INTEGER NOT NULL, line TEXT, at TEXT DEFAULT (datetime('now')), PRIMARY KEY (read_id, user_id));
    CREATE TABLE IF NOT EXISTS book_club_questions (read_id TEXT PRIMARY KEY, result TEXT NOT NULL, created_by TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS book_club_pool (
      id TEXT PRIMARY KEY,
      book_id TEXT,                     -- a library book, or NULL for a book the library lacks (wanted)
      wanted TEXT,                      -- JSON { t, a, title, author, pick } for a book the library lacks
      nominated_by TEXT NOT NULL,
      pitch TEXT,
      added_at TEXT DEFAULT (datetime('now')),
      status TEXT NOT NULL DEFAULT 'pool'   -- pool | chosen | withdrawn | removed
    );
    CREATE TABLE IF NOT EXISTS book_club_rounds (
      id TEXT PRIMARY KEY,
      method TEXT NOT NULL,             -- wheel | vote | host
      opened_by TEXT,
      opened_at TEXT DEFAULT (datetime('now')),
      closes_at TEXT,                   -- a vote's closing time (ISO)
      entries TEXT NOT NULL,            -- JSON [pool id] on the wheel or the ballot, in order
      tied TEXT,                        -- JSON [pool id]: a tied vote settled by the wheel
      chosen_pool_id TEXT,
      seed INTEGER,                     -- the draw, for the spin everyone replays
      status TEXT NOT NULL DEFAULT 'open',  -- open | done | cancelled
      closed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS book_club_votes (round_id TEXT NOT NULL, pool_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (round_id, pool_id, user_id));
    CREATE TABLE IF NOT EXISTS book_club_reads (
      id TEXT PRIMARY KEY,
      pool_id TEXT NOT NULL,
      round_id TEXT,
      status TEXT NOT NULL,             -- current | next | done
      chosen_at TEXT DEFAULT (datetime('now')),
      started_at TEXT,
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS book_club_meetings (
      id TEXT PRIMARY KEY,
      read_id TEXT,
      starts_at TEXT NOT NULL,          -- ISO, UTC
      place TEXT,
      notes TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS book_club_rsvp (meeting_id TEXT NOT NULL, user_id TEXT NOT NULL, answer TEXT NOT NULL, at TEXT DEFAULT (datetime('now')), PRIMARY KEY (meeting_id, user_id));
    CREATE TABLE IF NOT EXISTS book_club_seconds (pool_id TEXT NOT NULL, user_id TEXT NOT NULL, at TEXT DEFAULT (datetime('now')), PRIMARY KEY (pool_id, user_id));
  `);
  // The wheel's weighting (2026-12-05): how the round's slices were sized, and the sizes, in the order of its entries.
  const rc = new Set(db.prepare('PRAGMA table_info(book_club_rounds)').all().map(c => c.name));
  if (!rc.has('weighting')) db.exec('ALTER TABLE book_club_rounds ADD COLUMN weighting TEXT');
  if (!rc.has('weights')) db.exec('ALTER TABLE book_club_rounds ADD COLUMN weights TEXT');
  // Comics in the pool (2026-12-05): kind series | event | run | list and its id (NULL kind: a book).
  const pc = new Set(db.prepare('PRAGMA table_info(book_club_pool)').all().map(c => c.name));
  if (!pc.has('kind')) db.exec('ALTER TABLE book_club_pool ADD COLUMN kind TEXT');
  if (!pc.has('ref_id')) db.exec('ALTER TABLE book_club_pool ADD COLUMN ref_id TEXT');
  // Did not read (2026-12-05): a member's mark on a read instead of stars (stars 0, left out of the average).
  const rtc = new Set(db.prepare('PRAGMA table_info(book_club_ratings)').all().map(c => c.name));
  if (!rtc.has('dnr')) db.exec('ALTER TABLE book_club_ratings ADD COLUMN dnr INTEGER NOT NULL DEFAULT 0');
  try {
    const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
    if (cols.size && !cols.has('club_host')) db.exec('ALTER TABLE users ADD COLUMN club_host INTEGER NOT NULL DEFAULT 0');
  } catch { /* no users table (tests) */ }
}

// An .ics file for one meeting (RFC 5545; one VEVENT, two hours long by default).
function icsOf({ id, startsAt, title, place, notes, clubName, host = 'omnibus' }) {
  const stamp = d => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const fold = line => { const out = []; let s = line; while (s.length > 74) { out.push(s.slice(0, 74)); s = ` ${s.slice(74)}`; } out.push(s); return out.join('\r\n'); };
  const start = new Date(startsAt), end = new Date(start.getTime() + 2 * 3600000);
  const url = /^https?:\/\//.test(String(place || '')) ? String(place) : null;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Omnibus//Book Club//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${id}@${host}`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
    `SUMMARY:${esc(`${clubName}: ${title}`)}`, ...(place ? [`LOCATION:${esc(place)}`] : []), ...(url ? [`URL:${url}`] : []),
    ...(notes || url ? [`DESCRIPTION:${esc([notes, url && `Join: ${url}`].filter(Boolean).join('\n'))}`] : []),
    'END:VEVENT', 'END:VCALENDAR'];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

function registerClub({ app, db, requireAuth, cardsFor, getSetting, setSetting, canDownload = () => false, logger = null, now = () => Date.now(), random = n => crypto.randomInt(n), seedPast = true }) {
  initClubSchema(db);
  const userOf = req => { const u = String(req.user?.sub || req.user?.id || ''); if (!u) throw fail('Sign in again.', 401); return u; };
  const cols = () => { try { return new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name)); } catch { return new Set(); } };
  const hostOf = id => { try { const u = db.prepare(`SELECT role${cols().has('club_host') ? ', club_host' : ''} FROM users WHERE id = ?`).get(id); return u?.role === 'admin' || !!u?.club_host; } catch { return false; } };
  const isHost = req => req.user?.role === 'admin' || hostOf(userOf(req));
  const send = fn => async (req, res) => {
    try { const out = await fn(req, res); if (out !== undefined) res.set('Cache-Control', 'no-store').json(out); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The book club could not be updated. Please try again.' }); if (!e.status) logger?.warn?.('books-club', e.message); }
  };
  const id = p => `${p}_${crypto.randomBytes(6).toString('hex')}`;
  const C = createClubComics(db);
  // The club's history from before the page (clubSeed.js): once, when its book and accounts exist.
  if (seedPast !== false) seedClubHistory({ db, getSetting, setSetting, logger, ...(Array.isArray(seedPast) ? { past: seedPast } : {}) });

  // ── Settings ──
  const settings = () => ({
    name: getSetting('book_club_name') || 'Book Club',
    place: getSetting('book_club_place') || '',
    // Books each member may have in the pool; '0' stored = no limit (null), 2026-12-05.
    poolLimit: getSetting('book_club_pool_limit') === '0' ? null : Math.max(1, Math.min(20, Number(getSetting('book_club_pool_limit')) || 3)),
    method: METHODS.includes(getSetting('book_club_method')) && getSetting('book_club_method') !== 'host' ? getSetting('book_club_method') : 'wheel',
    plan: getSetting('book_club_plan') === '1',   // the reading plan (stage 2): off by default
    weighting: WEIGHTINGS.includes(getSetting('book_club_weighting')) ? getSetting('book_club_weighting') : 'equal',
    voteSettle: SETTLES.includes(getSetting('book_club_vote_settle')) ? getSetting('book_club_vote_settle') : 'top',
  });

  // ── Members: the hosts and the users a host added (2026-12-05: one club across both sides, Comics-only users too) ──
  function members() {
    const c = cols();
    const rows = db.prepare(`SELECT id, username, role${c.has('club_host') ? ', club_host' : ''}${c.has('side') ? ', side' : ''} FROM users ORDER BY username COLLATE NOCASE`).all();
    const added = new Set(db.prepare('SELECT user_id FROM book_club_members').all().map(r => r.user_id));
    return rows.map(u => {
      const host = u.role === 'admin' || !!u.club_host;
      return { id: u.id, name: u.username, host, member: host || added.has(u.id) };
    });
  }
  const isMember = user => hostOf(user) || !!db.prepare('SELECT 1 FROM book_club_members WHERE user_id = ?').get(user);
  const mustBeMember = user => { if (!isMember(user)) throw fail('Only members can do that. Ask a host to add you.', 403); };
  // Taking someone out of the club: their nominations withdrawn, RSVPs to coming meetings and ballots in an open vote dropped.
  function removeMember(uid) {
    db.transaction(() => {
      db.prepare('DELETE FROM book_club_members WHERE user_id = ?').run(uid);
      db.prepare("UPDATE book_club_pool SET status = 'withdrawn' WHERE status = 'pool' AND nominated_by = ?").run(uid);
      db.prepare('DELETE FROM book_club_rsvp WHERE user_id = ? AND meeting_id IN (SELECT id FROM book_club_meetings WHERE starts_at >= ?)').run(uid, new Date(now()).toISOString());
      db.prepare("DELETE FROM book_club_votes WHERE user_id = ? AND round_id IN (SELECT id FROM book_club_rounds WHERE status = 'open')").run(uid);
    })();
  }
  const nameOf = uid => { try { return db.prepare('SELECT username FROM users WHERE id = ?').get(uid)?.username || 'Someone'; } catch { return 'Someone'; } };

  // Members who cannot open a book (limited to other Books libraries, Settings › People).
  function blockedFor(bookId) {
    const c = cols();
    if (!c.has('limit_books')) return 0;
    const b = db.prepare('SELECT library_id FROM books WHERE id = ?').get(bookId);
    if (!b) return 0;
    try {
      // Comics-only accounts cannot open any book; limited Books readers only their libraries.
      return db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE u.role <> 'admin' AND u.id IN (SELECT user_id FROM book_club_members)
        AND (${c.has('side') ? "u.side = 'comics' OR " : ''}(u.limit_books = 1
        AND NOT EXISTS (SELECT 1 FROM user_libraries l WHERE l.user_id = u.id AND l.side = 'books' AND l.library_id = ?)))`).get(String(b.library_id ?? '')).n;
    } catch { return 0; }
  }

  // Members who cannot open a comic: Books-only accounts, or limited to Comics libraries without any of its issues.
  function comicBlocked(libs) {
    const c = cols();
    if (!c.has('side')) return 0;
    try {
      const rows = db.prepare(`SELECT u.id, u.side${c.has('limit_comics') ? ', u.limit_comics' : ''} FROM users u WHERE u.role <> 'admin' AND u.id IN (SELECT user_id FROM book_club_members)`).all();
      const has = db.prepare("SELECT 1 FROM user_libraries WHERE user_id = ? AND side = 'comics' AND library_id = ?");
      return rows.filter(u => u.side === 'books' || (u.limit_comics && ![...libs].some(l => has.get(u.id, l)))).length;
    } catch { return 0; }
  }
  // Can this request open a comic whose issues are in these libraries.
  function comicOpens(libs) {
    if (UA.current()?.side === 'books') return false;
    const open = UA.allowed('comics');
    return !open || !libs.size || [...libs].some(l => open.has(l));
  }

  // ── Pool entries ──
  const bookKeys = bid => {
    const b = db.prepare('SELECT title FROM books WHERE id = ?').get(bid);
    if (!b) return null;
    const a = db.prepare("SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position LIMIT 1").get(bid);
    return { t: N.titleKey(mainTitle(b.title)), a: a ? N.personKey(a.name) : '' };
  };
  // A nominated book the library lacked that has arrived becomes that book.
  function arrive(row) {
    if (row.book_id || !row.wanted) return row;
    const w = parse(row.wanted, {});
    if (!w.t) return row;
    const found = db.prepare('SELECT id, title FROM books').all().filter(b => [N.titleKey(b.title), N.titleKey(mainTitle(b.title))].includes(w.t))
      .map(b => b.id).find(bid => !w.a || bookKeys(bid)?.a === w.a);
    if (!found) return row;
    db.prepare('UPDATE book_club_pool SET book_id = ? WHERE id = ?').run(found, row.id);
    logger?.info?.('books-club', 'A nominated book has arrived', { pool: row.id, book: found });
    return { ...row, book_id: found };
  }
  function entryOf(row, user, host) {
    row = arrive(row);
    const sec = db.prepare('SELECT user_id FROM book_club_seconds WHERE pool_id = ?').all(row.id).map(r => r.user_id);
    const base = { id: row.id, pitch: row.pitch || null, addedAt: row.added_at, status: row.status, nominatedBy: { id: row.nominated_by, name: nameOf(row.nominated_by) }, mine: row.nominated_by === user,
      seconds: { count: sec.length, mine: sec.includes(user), names: sec.map(nameOf) } };
    if (row.kind) {
      const comic = C.info(row.kind, row.ref_id);
      if (!comic) return { ...base, type: 'gone', title: 'A comic no longer in the library' };
      const out = { ...base, type: 'comic', title: comic.title, comic };
      const libs = C.librariesOf(C.issues(row.kind, row.ref_id));
      if (!comicOpens(libs)) out.unavailable = true;
      if (host) { const n = comicBlocked(libs); if (n) out.blocked = n; }
      return out;
    }
    if (row.book_id) {
      const card = cardsFor([row.book_id])[0];
      if (!card) { const w = parse(row.wanted, null); return w ? { ...base, type: 'wanted', title: w.title, wanted: { key: row.id, title: w.title, authors: w.author ? [w.author] : [], ...(w.pick || {}) } } : { ...base, type: 'gone', title: 'A book no longer in the library' }; }
      const out = { ...base, type: 'book', title: card.title, book: card };
      if (UA.current()?.side === 'comics' || !L.sees(db, row.book_id)) out.unavailable = true;
      if (host) { const n = blockedFor(row.book_id); if (n) out.blocked = n; }
      return out;
    }
    const w = parse(row.wanted, {});
    return { ...base, type: 'wanted', title: w.title, wanted: { key: row.id, title: w.title, authors: w.author ? [w.author] : [], ...(w.pick || {}) } };
  }
  const poolRow = pid => db.prepare('SELECT * FROM book_club_pool WHERE id = ?').get(pid);
  const inPool = () => db.prepare("SELECT * FROM book_club_pool WHERE status = 'pool' ORDER BY added_at, rowid").all();

  // ── Reads ──
  const readRow = status => db.prepare('SELECT * FROM book_club_reads WHERE status = ? ORDER BY chosen_at LIMIT 1').get(status);
  function readOf(r, user, host) {
    if (!r) return null;
    const round = r.round_id ? db.prepare('SELECT method, tied FROM book_club_rounds WHERE id = ?').get(r.round_id) : null;
    const meetings = db.prepare('SELECT COUNT(*) AS n FROM book_club_meetings WHERE read_id = ?').get(r.id).n;
    const last = db.prepare('SELECT starts_at FROM book_club_meetings WHERE read_id = ? ORDER BY starts_at DESC LIMIT 1').get(r.id);
    return { id: r.id, status: r.status, chosenAt: r.chosen_at, startedAt: r.started_at || null, finishedAt: r.finished_at || null, entry: entryOf(poolRow(r.pool_id), user, host),
      chosenBy: round ? (round.method === 'vote' && round.tied ? 'vote, tie settled by the wheel' : round.method) : 'host', meetings,
      metAt: last?.starts_at || null, rating: ratingOf(r.id, user), questions: questionsOf(r.id) };
  }
  // Ratings (stage 2): the average, how many, the reader's own, and the lines members left.
  function ratingOf(readId, user) {
    const all = db.prepare('SELECT user_id, stars, line, dnr FROM book_club_ratings WHERE read_id = ? ORDER BY at').all(readId);
    const rows = all.filter(x => !x.dnr), dnr = all.filter(x => x.dnr).map(x => (x.user_id === user ? 'you' : nameOf(x.user_id)));
    const mineRow = all.find(x => x.user_id === user);
    const mine = mineRow ? (mineRow.dnr ? { dnr: true, stars: null, line: mineRow.line || '' } : { stars: mineRow.stars, line: mineRow.line || '' }) : null;
    // Each member's mark (ratings are shared with the club): stars, or did not read.
    const marks = all.map(x => ({ name: x.user_id === user ? 'you' : nameOf(x.user_id), stars: x.dnr ? null : x.stars, dnr: !!x.dnr }));
    if (!rows.length) return { average: null, count: 0, mine, lines: [], dnr, marks };
    return { average: Math.round(rows.reduce((n, x) => n + x.stars, 0) / rows.length * 10) / 10, count: rows.length, mine, dnr, marks,
      lines: rows.filter(x => x.line).map(x => ({ name: x.user_id === user ? 'you' : nameOf(x.user_id), stars: x.stars, line: x.line })) };
  }
  // Mortimer's discussion questions (bookseller.js writes them on a host's click).
  const questionsOf = readId => { const q = db.prepare('SELECT result, created_at FROM book_club_questions WHERE read_id = ?').get(readId); return q ? { ...parse(q.result, {}), at: q.created_at } : null; };

  // ── Progress on the club's book (stage 2): each member's own choice; off by default ──
  const sharingOf = uid => db.prepare('SELECT mode FROM book_club_sharing WHERE user_id = ?').get(uid)?.mode || 'off';
  const readingOf = (uid, bookId) => { try { return db.prepare('SELECT fraction, finished FROM book_progress WHERE user_id = ? AND book_id = ?').get(uid, bookId) || null; } catch { return null; } };
  // Where a member "should" be by now: from the day the book was chosen to its meeting.
  function expected(read, meeting) {
    if (!read?.started_at || !meeting) return null;
    const a = Date.parse(read.started_at), b = Date.parse(meeting.starts_at);
    if (!(b > a)) return null;
    return Math.max(0, Math.min(1, (now() - a) / (b - a)));
  }
  function progressFor(read, user) {
    const row = read ? poolRow(read.pool_id) : null;
    if (row?.kind) return comicProgressFor(read, row, user);
    const bookId = row?.book_id || null;
    if (!bookId) return null;
    const meeting = db.prepare('SELECT * FROM book_club_meetings WHERE read_id = ? AND starts_at >= ? ORDER BY starts_at LIMIT 1').get(read.id, new Date(now() - MEETING_GRACE_MS).toISOString());
    const exp = expected(read, meeting);
    const state = r => {
      if (r?.finished) return 'finished';
      const f = Number(r?.fraction) || 0;
      if (!f) return 'not started';
      if (exp == null) return 'reading';
      return f >= exp - 0.1 ? 'on track' : 'behind';
    };
    const people = members().filter(m => m.member).map(m => {
      const mode = sharingOf(m.id), mine = m.id === user;
      if (mode === 'off' && !mine) return null;
      const r = readingOf(m.id, bookId);
      return { id: m.id, name: mine ? 'You' : m.name, mode, mine, state: state(r), ...(mode === 'full' || mine ? { fraction: r?.finished ? 1 : Math.round((Number(r?.fraction) || 0) * 100) / 100 } : {}) };
    }).filter(Boolean);
    // The reading plan (optional): minutes a day to finish by the meeting, for the reader.
    let plan = null;
    if (settings().plan && meeting) {
      const r = readingOf(user, bookId), b = (() => { try { return db.prepare('SELECT pages, word_count FROM books WHERE id = ?').get(bookId); } catch { try { return db.prepare('SELECT pages FROM books WHERE id = ?').get(bookId); } catch { return null; } } })();
      const total = b?.word_count > 0 ? minutesFor(b.word_count) : b?.pages > 0 ? minutesFor(b.pages * 275) : null;
      const days = Math.max(0, Math.ceil((Date.parse(meeting.starts_at) - now()) / 86400000));
      if (r?.finished) plan = { finished: true };
      else if (total && days > 0) { const left = total * (1 - (Number(r?.fraction) || 0)); plan = { minutesPerDay: Math.max(1, Math.ceil(left / days)), daysLeft: days, minutesLeft: Math.round(left), by: meeting.starts_at }; }
    }
    return { expected: exp, meetingAt: meeting?.starts_at || null, people, plan };
  }
  // The same for a comic: issues read out of the issues the library has; the plan is issues a day.
  function comicProgressFor(read, row, user) {
    const ids = C.issues(row.kind, row.ref_id);
    if (!ids.length) return null;
    const meeting = db.prepare('SELECT * FROM book_club_meetings WHERE read_id = ? AND starts_at >= ? ORDER BY starts_at LIMIT 1').get(read.id, new Date(now() - MEETING_GRACE_MS).toISOString());
    const exp = expected(read, meeting);
    const people = members().filter(m => m.member).map(m => {
      const mode = sharingOf(m.id), mine = m.id === user;
      if (mode === 'off' && !mine) return null;
      const p = C.progress(m.id, ids);
      const state = p.finished ? 'finished' : !p.read ? 'not started' : exp == null ? 'reading' : p.fraction >= exp - 0.1 ? 'on track' : 'behind';
      return { id: m.id, name: mine ? 'You' : m.name, mode, mine, state, ...(mode === 'full' || mine ? { fraction: p.fraction, issues: `${p.read} of ${p.total}` } : {}) };
    }).filter(Boolean);
    let plan = null;
    if (settings().plan && meeting) {
      const p = C.progress(user, ids), days = Math.max(0, Math.ceil((Date.parse(meeting.starts_at) - now()) / 86400000));
      if (p.finished) plan = { finished: true };
      else if (days > 0) plan = { issuesPerDay: Math.max(1, Math.ceil((p.total - p.read) / days)), daysLeft: days, issuesLeft: p.total - p.read, by: meeting.starts_at };
    }
    return { expected: exp, meetingAt: meeting?.starts_at || null, people, plan };
  }
  // A chosen book: the current read when there is none, else the next one.
  function choose(poolId, roundId) {
    const status = readRow('current') ? 'next' : 'current';
    if (status === 'next' && readRow('next')) throw fail('The next book is already chosen. Finish the current book first.', 409);
    const rid = id('cr');
    db.prepare("INSERT INTO book_club_reads (id, pool_id, round_id, status, chosen_at, started_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(rid, poolId, roundId || null, status, new Date(now()).toISOString(), status === 'current' ? new Date(now()).toISOString() : null);
    db.prepare("UPDATE book_club_pool SET status = 'chosen' WHERE id = ?").run(poolId);
    return rid;
  }

  // ── Rounds ──
  const openRound = () => db.prepare("SELECT * FROM book_club_rounds WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1").get();
  // The last spin or vote is shown only while its pick is still the current or next read (user 2026-12-05: a pick put
  // back on the shelf left its old spin on the wheel). Finished, put back or cleared: the wheel is ready again.
  const lastRound = () => db.prepare(`SELECT * FROM book_club_rounds o WHERE status = 'done'
    AND EXISTS (SELECT 1 FROM book_club_reads r WHERE r.round_id = o.id AND r.status IN ('current', 'next')) ORDER BY closed_at DESC LIMIT 1`).get();
  // A vote whose time is up is settled when anyone looks.
  // The slices' sizes for a round's entries (pool ids), in order. → [number]
  function weightsFor(entries, how, roundId = null) {
    if (how === 'fair') {
      const by = entries.map(pid => poolRow(pid)?.nominated_by || ''), n = new Map();
      for (const u of by) n.set(u, (n.get(u) || 0) + 1);
      return by.map(u => 1 / n.get(u));
    }
    if (how === 'seconds') return entries.map(pid => 1 + db.prepare('SELECT COUNT(*) AS n FROM book_club_seconds WHERE pool_id = ?').get(pid).n);
    if (how === 'votes') {
      const c = new Map(entries.map(pid => [pid, 0]));
      for (const v of db.prepare('SELECT pool_id FROM book_club_votes WHERE round_id = ?').all(roundId)) if (c.has(v.pool_id)) c.set(v.pool_id, c.get(v.pool_id) + 1);
      const w = entries.map(pid => c.get(pid));
      return w.some(Boolean) ? w : entries.map(() => 1);   // nobody voted: equal slices
    }
    return entries.map(() => 1);
  }
  // A weighted draw (a whole-number ticket in the total, so the injected random stays an integer draw). → index
  function draw(weights) {
    const tickets = weights.map(w => Math.round(w * 2520));   // 2520: divisible by 1..10, so fair shares stay exact
    const total = tickets.reduce((a, b) => a + b, 0);
    let t = random(total);
    for (let i = 0; i < tickets.length; i++) { if (t < tickets[i]) return i; t -= tickets[i]; }
    return tickets.length - 1;
  }
  const evenly = w => w.every(x => x === w[0]);

  function settle(r, by = null) {
    const entries = parse(r.entries, []).filter(pid => poolRow(pid)?.status === 'pool');
    if (!entries.length) { db.prepare("UPDATE book_club_rounds SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date(now()).toISOString(), r.id); return null; }
    // A vote that ends on a wheel sized by its votes (a book nobody ticked is left off).
    if (r.weighting === 'votes') {
      const all = weightsFor(entries, 'votes', r.id), on = entries.filter((_, i) => all[i] > 0), w = all.filter(x => x > 0);
      const k = draw(w), chosen = on[k];
      db.transaction(() => {
        db.prepare("UPDATE book_club_rounds SET status = 'done', closed_at = ?, chosen_pool_id = ?, entries = ?, weights = ?, seed = ? WHERE id = ?")
          .run(new Date(now()).toISOString(), chosen, JSON.stringify(on), JSON.stringify(w), k, r.id);
        choose(chosen, r.id);
      })();
      logger?.info?.('books-club', 'A vote is settled on the wheel', { round: r.id, chosen, on: on.length, by });
      return chosen;
    }
    const counts = new Map(entries.map(pid => [pid, 0]));
    for (const v of db.prepare('SELECT pool_id FROM book_club_votes WHERE round_id = ?').all(r.id)) if (counts.has(v.pool_id)) counts.set(v.pool_id, counts.get(v.pool_id) + 1);
    const top = Math.max(...counts.values());
    const tied = entries.filter(pid => counts.get(pid) === top);
    const k = random(tied.length), chosen = tied[k];
    db.transaction(() => {
      db.prepare("UPDATE book_club_rounds SET status = 'done', closed_at = ?, chosen_pool_id = ?, tied = ?, seed = ? WHERE id = ?")
        .run(new Date(now()).toISOString(), chosen, tied.length > 1 ? JSON.stringify(tied) : null, k, r.id);
      choose(chosen, r.id);
    })();
    logger?.info?.('books-club', 'A vote is settled', { round: r.id, chosen, tied: tied.length, by });
    return chosen;
  }
  function due() {
    const r = openRound();
    if (r && r.method === 'vote' && r.closes_at && Date.parse(r.closes_at) <= now()) { try { settle(r, 'time'); } catch (e) { logger?.warn?.('books-club', `A vote could not be settled: ${e.message}`); } }
  }
  function roundOf(r, user) {
    if (!r) return null;
    const entries = parse(r.entries, []);
    const titles = entries.map(pid => { const p = poolRow(pid); if (!p) return { id: pid, title: '?' }; const e = entryOf(p, user, false); return { id: pid, title: e.title, author: e.book?.authors?.[0]?.name || e.wanted?.authors?.[0] || null }; });
    const out = { id: r.id, method: r.method, status: r.status, openedAt: r.opened_at, closesAt: r.closes_at || null, closedAt: r.closed_at || null, entries: titles,
      chosen: r.chosen_pool_id || null, tied: parse(r.tied, null), seed: r.seed ?? null, weighting: r.weighting || 'equal', weights: parse(r.weights, null) };
    if (r.method === 'vote') {
      const votes = db.prepare('SELECT pool_id, user_id FROM book_club_votes WHERE round_id = ?').all(r.id);
      out.voters = new Set(votes.map(v => v.user_id)).size;
      out.myVotes = votes.filter(v => v.user_id === user).map(v => v.pool_id);
      // Counts are shown once the vote is over.
      if (r.status !== 'open') { const c = {}; for (const v of votes) c[v.pool_id] = (c[v.pool_id] || 0) + 1; out.counts = c; }
    }
    return out;
  }

  // ── Meetings ──
  function meetingOf(m, user) {
    if (!m) return null;
    const rsvp = db.prepare('SELECT user_id, answer FROM book_club_rsvp WHERE meeting_id = ?').all(m.id);
    const read = m.read_id ? db.prepare('SELECT pool_id FROM book_club_reads WHERE id = ?').get(m.read_id) : null;
    const book = read ? entryOf(poolRow(read.pool_id), user, false) : null;
    return { id: m.id, readId: m.read_id, startsAt: m.starts_at, place: m.place || null, notes: m.notes || null, title: book?.title || null,
      rsvp: Object.fromEntries(RSVP.map(a => [a, rsvp.filter(x => x.answer === a).map(x => ({ id: x.user_id, name: nameOf(x.user_id) }))])),
      mine: rsvp.find(x => x.user_id === user)?.answer || null };
  }
  const nextMeeting = () => db.prepare('SELECT * FROM book_club_meetings WHERE starts_at >= ? ORDER BY starts_at LIMIT 1').get(new Date(now() - MEETING_GRACE_MS).toISOString());

  // ── The Club Room (2026-12-05; claude/CLUB_ACROSS_SIDES.md): what surfaces as the club matures ──
  const ts = t => (t ? Date.parse(String(t).includes('T') ? t : `${String(t).replace(' ', 'T')}Z`) : NaN);
  // The club's founding: the first member added, nomination, round or meeting; kept once known.
  function foundedAt() {
    const kept = getSetting('book_club_founded');
    if (kept) return kept;
    const t = ['SELECT MIN(added_at) AS t FROM book_club_members', 'SELECT MIN(added_at) AS t FROM book_club_pool', 'SELECT MIN(created_at) AS t FROM book_club_meetings', 'SELECT MIN(opened_at) AS t FROM book_club_rounds']
      .map(q => ts(db.prepare(q).get()?.t)).filter(Number.isFinite);
    if (!t.length) return null;
    const f = new Date(Math.min(...t)).toISOString();
    setSetting('book_club_founded', f);
    return f;
  }
  const heldMeetings = () => db.prepare('SELECT * FROM book_club_meetings WHERE starts_at < ? ORDER BY starts_at').all(new Date(now() - MEETING_GRACE_MS).toISOString());
  // Who finished a read: the members who were in the club when it was chosen (hosts always).
  function finishersOf(read, everyone) {
    const row = poolRow(read.pool_id), chosen = ts(read.chosen_at);
    const joined = new Map(db.prepare('SELECT user_id, added_at FROM book_club_members').all().map(r => [r.user_id, ts(r.added_at)]));
    const eligible = everyone.filter(m => m.member && (m.host || !(joined.get(m.id) > chosen)));
    const ids = row?.kind ? C.issues(row.kind, row.ref_id) : null;
    // Finished: a rating says so (stars, not "did not read"), or the reader's own progress.
    const marks = new Map(db.prepare('SELECT user_id, dnr FROM book_club_ratings WHERE read_id = ?').all(read.id).map(r => [r.user_id, r.dnr]));
    const done = eligible.filter(m => (marks.has(m.id) ? !marks.get(m.id)
      : row?.kind ? ids.length && C.progress(m.id, ids).finished : !!(row?.book_id && readingOf(m.id, row.book_id)?.finished)));
    return { eligible: eligible.length, finished: done.map(m => m.id) };
  }
  // Pages read together: a book's pages, or 24 an issue for a comic.
  function pagesOf(read) {
    const row = poolRow(read.pool_id);
    if (row?.kind) return C.issues(row.kind, row.ref_id).length * 24;
    try { return Number(db.prepare('SELECT pages FROM books WHERE id = ?').get(row?.book_id)?.pages) || 0; } catch { return 0; }
  }
  function roomOf(user, everyone, pool) {
    const founded = foundedAt(), age = founded ? now() - Date.parse(founded) : 0;
    const held = heldMeetings(), done = db.prepare("SELECT * FROM book_club_reads WHERE status = 'done' ORDER BY finished_at, chosen_at").all();
    const memberList = everyone.filter(m => m.member);
    const per = new Map(done.map(r => [r.id, { ...finishersOf(r, everyone), rating: ratingOf(r.id, user), meetings: db.prepare('SELECT COUNT(*) AS n FROM book_club_meetings WHERE read_id = ?').get(r.id).n, comic: !!poolRow(r.pool_id)?.kind }]));
    // The ledger's stamps.
    const rated = done.filter(r => per.get(r.id).rating.count >= 2), top = rated.length ? Math.max(...rated.map(r => per.get(r.id).rating.average)) : null;
    const stamps = {};
    done.forEach((r, i) => {
      const x = per.get(r.id), out = [];
      if (i === 0) out.push('First read');
      if (x.eligible >= 2 && x.finished.length === x.eligible) out.push('Everyone finished');
      if (x.meetings > 1) out.push(`${x.meetings} meetings`);
      if (top != null && rated.length >= 3 && x.rating.count >= 2 && x.rating.average === top) out.push('Club favourite');
      stamps[r.id] = { stamps: out, finished: x.finished.length, eligible: x.eligible };
    });
    // Milestones: earned, or how far along.
    const pages = done.reduce((n, r) => n + pagesOf(r), 0), going = m => db.prepare("SELECT COUNT(*) AS n FROM book_club_rsvp WHERE meeting_id = ? AND answer = 'going'").get(m.id).n;
    const mile = (key, name, how, have, need) => ({ key, name, how, have: Math.min(have, need), need, earned: have >= need });
    const milestones = [
      mile('first', 'First chapter', 'The club’s first meeting', held.length, 1),
      mile('ten', 'A shelf of ten', `${done.length} of 10 reads finished together`, done.length, 10),
      mile('everyone', 'Every last page', 'Every member finished the same read', done.some(r => stamps[r.id].stamps.includes('Everyone finished')) ? 1 : 0, 1),
      mile('aisle', 'Across the aisle', 'The club read a comic', done.some(r => per.get(r.id).comic) ? 1 : 0, 1),
      mile('house', 'Full house', 'Every member said Going to a meeting', memberList.length >= 2 && held.some(m => going(m) >= memberList.length) ? 1 : 0, 1),
      mile('pages', 'Ten thousand pages', `${pages.toLocaleString('en-US')} of 10,000 pages read together (an issue counts as 24)`, pages, 10000),
      mile('stars', 'Five-star night', 'A read rated 4.5 or more by three members or more', done.some(r => per.get(r.id).rating.count >= 3 && per.get(r.id).rating.average >= 4.5) ? 1 : 0, 1),
      mile('year', 'A year together', age >= 365 * 86400000 ? 'A year since the club was founded' : founded ? `${Math.floor(age / 86400000)} of 365 days` : 'From the club’s founding', Math.floor(age / 86400000), 365)];
    // Bookplates: each member's reads since joining.
    const joined = new Map(db.prepare('SELECT user_id, added_at FROM book_club_members').all().map(r => [r.user_id, r.added_at]));
    const chosen = new Map(db.prepare("SELECT p.nominated_by AS u, COUNT(*) AS n FROM book_club_reads r JOIN book_club_pool p ON p.id = r.pool_id GROUP BY p.nominated_by").all().map(r => [r.u, r.n]));
    const seconds = new Map(db.prepare('SELECT user_id AS u, COUNT(*) AS n FROM book_club_seconds GROUP BY user_id').all().map(r => [r.u, r.n]));
    const plates = memberList.map(m => {
      const since = m.host && !joined.has(m.id) ? founded : (ts(joined.get(m.id)) ? new Date(ts(joined.get(m.id))).toISOString() : founded);
      const mine = done.filter(r => m.host || !(ts(r.chosen_at) < Date.parse(since || 0)));
      const fin = mine.filter(r => per.get(r.id).finished.includes(m.id)).length;
      const given = db.prepare('SELECT COUNT(*) AS n, AVG(stars) AS a FROM book_club_ratings WHERE user_id = ? AND dnr = 0').get(m.id);
      return { id: m.id, name: m.id === user ? `${m.name} (you)` : m.name, host: m.host, since, reads: mine.length, finished: fin, chosen: chosen.get(m.id) || 0,
        seconds: seconds.get(m.id) || 0, ratings: given.n, avgGiven: given.n ? Math.round(given.a * 10) / 10 : null };
    });
    const most = k => Math.max(0, ...plates.map(p => p[k]));
    for (const p of plates) {
      p.badge = p.chosen && p.chosen === most('chosen') ? 'Picks the winners' : p.reads >= 3 && p.finished === p.reads ? 'Never misses a page'
        : p.seconds && p.seconds === most('seconds') ? 'Generous with seconds' : p.host ? 'Keeps the club running'
          : p.since ? `Member since ${new Date(p.since).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}` : 'Member';
    }
    // A year ago (or more) this week: a meeting within three days of today's date.
    const today = new Date(now()), md = d => Date.UTC(2000, d.getUTCMonth(), d.getUTCDate());
    const memory = held.slice().reverse().map(m => ({ m, d: new Date(m.starts_at) })).find(({ d }) => today.getUTCFullYear() - d.getUTCFullYear() >= 1
      && Math.abs(md(today) - md(d)) <= 3 * 86400000);
    let memoryOut = null;
    if (memory) {
      const r = memory.m.read_id ? db.prepare('SELECT * FROM book_club_reads WHERE id = ?').get(memory.m.read_id) : null;
      const lines = r ? ratingOf(r.id, '').lines.sort((a, b) => b.stars - a.stars) : [];
      memoryOut = { years: today.getUTCFullYear() - memory.d.getUTCFullYear(), startsAt: memory.m.starts_at, title: r ? entryOf(poolRow(r.pool_id), user, false).title : meetingOf(memory.m, user).title, line: lines[0] || null };
    }
    const anyRead = !!db.prepare('SELECT 1 FROM book_club_reads LIMIT 1').get();
    const charter = held.length ? null : [
      { key: 'members', label: 'Add the members', done: memberList.length >= 2 },
      { key: 'pool', label: 'Nominate three books or comics', done: pool.length + done.length + (anyRead ? 1 : 0) >= 3 },
      { key: 'chosen', label: 'Spin the wheel for the first book', done: anyRead },
      { key: 'meeting', label: 'Set the first meeting', done: !!db.prepare('SELECT 1 FROM book_club_meetings LIMIT 1').get() }];
    return { founded, volume: founded ? Math.floor(age / (365 * 86400000)) + 1 : 1, meetingNumber: held.length + 1, held: held.length, reads: done.length, pages,
      charter, stamps, milestones, plates, memory: memoryOut };
  }

  // ── The club page ──
  app.get('/api/bookshelf/club', requireAuth, send(req => {
    const user = userOf(req), host = isHost(req);
    due();
    const s = settings();
    const pool = inPool().map(r => entryOf(r, user, host));
    const open = openRound();
    const past = db.prepare("SELECT * FROM book_club_reads WHERE status = 'done' ORDER BY finished_at DESC LIMIT 100").all().map(r => readOf(r, user, false));
    const meeting = nextMeeting();
    const later = db.prepare('SELECT * FROM book_club_meetings WHERE starts_at >= ? ORDER BY starts_at LIMIT 6').all(new Date(now() - MEETING_GRACE_MS).toISOString());
    const everyone = members(), cur = readRow('current');
    return {
      club: s,
      me: { id: user, member: isMember(user), host, nominations: pool.filter(e => e.mine).length, sharing: sharingOf(user) },
      members: everyone.filter(m => m.member),
      // Hosts: the Books users not in the club yet, to add.
      ...(host ? { others: everyone.filter(m => !m.member).map(m => ({ id: m.id, name: m.name })) } : {}),
      current: readOf(cur, user, host), next: readOf(readRow('next'), user, host),
      progress: isMember(user) ? progressFor(cur, user) : null,
      meeting: meetingOf(meeting, user), meetings: later.map(m => meetingOf(m, user)),
      round: roundOf(open || lastRound(), user),
      pool, past,
      room: roomOf(user, everyone, pool),
      canDownload: !!canDownload(req),
    };
  }));
  // Books Home's card: the current book and the next meeting.
  app.get('/api/bookshelf/club/summary', requireAuth, send(req => {
    const user = userOf(req);
    due();
    const cur = readRow('current'), open = openRound();
    // Members only (a reader not in the club gets no Home card).
    // books: the library books already the club's, for the Nominate buttons: pool | reading (current or next) | read (past).
    const books = {};
    for (const r of db.prepare("SELECT book_id FROM book_club_pool WHERE status = 'pool' AND book_id IS NOT NULL").all()) books[r.book_id] = 'pool';
    for (const r of db.prepare("SELECT p.book_id, r.status FROM book_club_reads r JOIN book_club_pool p ON p.id = r.pool_id WHERE p.book_id IS NOT NULL").all()) books[r.book_id] = r.status === 'done' ? (books[r.book_id] || 'read') : 'reading';
    // comics: the same for Comics items, keyed "<kind>:<id>".
    const comics = {};
    for (const r of db.prepare("SELECT kind, ref_id FROM book_club_pool WHERE status = 'pool' AND kind IS NOT NULL").all()) comics[`${r.kind}:${r.ref_id}`] = 'pool';
    for (const r of db.prepare("SELECT p.kind, p.ref_id, r.status FROM book_club_reads r JOIN book_club_pool p ON p.id = r.pool_id WHERE p.kind IS NOT NULL").all()) { const k = `${r.kind}:${r.ref_id}`; comics[k] = r.status === 'done' ? (comics[k] || 'read') : 'reading'; }
    const host = isHost(req);
    return { comics, host, ...(host ? { members: members().filter(m => m.member).map(m => ({ id: m.id, name: m.name })) } : {}), name: settings().name, member: isMember(user), current: cur ? entryOf(poolRow(cur.pool_id), user, false) : null, meeting: meetingOf(nextMeeting(), user),
      round: open ? { method: open.method, closesAt: open.closes_at || null } : null, books };
  }));

  // Leave (a member). Joining is a host's choice (stage 2).
  app.post('/api/bookshelf/club/membership', requireAuth, send(req => {
    const user = userOf(req);
    if (req.body?.member !== false) { if (isMember(user)) return { member: true }; throw fail('Ask a host to add you to the club.', 403); }
    if (hostOf(user)) throw fail('A host stays in the club they run. An admin can take away the Club host mark in Settings › People.', 409);
    removeMember(user);
    return { member: false };
  }));
  // Add or remove a member (hosts).
  app.post('/api/bookshelf/club/members', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can add members.', 403);
    const uid = String(req.body?.userId || '');
    const m = members().find(x => x.id === uid);
    if (!m) throw fail('No such user.', 404);
    if (!m.member) db.prepare('INSERT OR IGNORE INTO book_club_members (user_id, added_by) VALUES (?, ?)').run(uid, userOf(req));
    return { members: members().filter(x => x.member) };
  }));
  app.delete('/api/bookshelf/club/members/:id', requireAuth, send(req => {
    const uid = String(req.params.id), self = uid === userOf(req);
    if (!self && !isHost(req)) throw fail('Only the club\'s host can remove members.', 403);
    if (hostOf(uid)) throw fail('A host stays in the club they run. An admin can take away the Club host mark in Settings › People.', 409);
    removeMember(uid);
    return { members: members().filter(x => x.member) };
  }));
  // Sharing one's progress on the club's book: full, status (on track / behind) or off.
  app.put('/api/bookshelf/club/sharing', requireAuth, send(req => {
    const user = userOf(req), mode = req.body?.mode;
    mustBeMember(user);
    if (!['full', 'status', 'off'].includes(mode)) throw fail('Full, on track or behind, or off.');
    db.prepare('INSERT OR REPLACE INTO book_club_sharing (user_id, mode) VALUES (?, ?)').run(user, mode);
    return { sharing: mode };
  }));
  // Rate the current or a past book (members): 1–5 and an optional line; { stars: null } takes it back.
  app.put('/api/bookshelf/club/reads/:id/rating', requireAuth, send(req => {
    const user = userOf(req);
    mustBeMember(user);
    const r = db.prepare('SELECT * FROM book_club_reads WHERE id = ?').get(req.params.id);
    if (!r || r.status === 'next') throw fail('Rate the current book or a past one.', 404);
    if (req.body?.stars === null) { db.prepare('DELETE FROM book_club_ratings WHERE read_id = ? AND user_id = ?').run(r.id, user); return { rating: ratingOf(r.id, user) }; }
    const line = String(req.body?.line || '').trim().slice(0, 300) || null;
    if (req.body?.dnr === true) {
      db.prepare("INSERT OR REPLACE INTO book_club_ratings (read_id, user_id, stars, line, at, dnr) VALUES (?, ?, 0, ?, datetime('now'), 1)").run(r.id, user, line);
      return { rating: ratingOf(r.id, user) };
    }
    // Half stars (2026-12-05): one to five in steps of a half.
    const stars = Number(req.body?.stars);
    if (!Number.isFinite(stars) || stars < 1 || stars > 5 || Math.round(stars * 2) !== stars * 2) throw fail('One to five stars, in halves.');
    db.prepare("INSERT OR REPLACE INTO book_club_ratings (read_id, user_id, stars, line, at, dnr) VALUES (?, ?, ?, ?, datetime('now'), 0)").run(r.id, user, stars, line);
    return { rating: ratingOf(r.id, user) };
  }));

  // The club's history (hosts, 2026-12-05): remove one past read, or clear every past read. A past read goes with its
  // ratings, questions, meetings and their RSVPs; its nomination goes too. Members, the shelf, and the current and next
  // read stay; milestones and bookplates count again from what is left.
  function forgetRead(rid) {
    const r = db.prepare("SELECT * FROM book_club_reads WHERE id = ? AND status = 'done'").get(rid);
    if (!r) return false;
    for (const t of ['book_club_ratings', 'book_club_questions']) db.prepare(`DELETE FROM ${t} WHERE read_id = ?`).run(rid);
    db.prepare('DELETE FROM book_club_rsvp WHERE meeting_id IN (SELECT id FROM book_club_meetings WHERE read_id = ?)').run(rid);
    db.prepare('DELETE FROM book_club_meetings WHERE read_id = ?').run(rid);
    db.prepare('DELETE FROM book_club_reads WHERE id = ?').run(rid);
    db.prepare('DELETE FROM book_club_seconds WHERE pool_id = ?').run(r.pool_id);
    db.prepare("DELETE FROM book_club_pool WHERE id = ? AND status = 'chosen'").run(r.pool_id);
    return true;
  }
  app.delete('/api/bookshelf/club/reads/:id', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can change its history.', 403);
    if (!db.transaction(() => forgetRead(String(req.params.id)))()) throw fail('Only a past read can be removed.', 404);
    logger?.info?.('books-club', 'A past read was removed', { read: req.params.id, by: userOf(req) });
    return { ok: true };
  }));
  app.post('/api/bookshelf/club/history/clear', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can clear its history.', 403);
    const ids = db.prepare("SELECT id FROM book_club_reads WHERE status = 'done'").all().map(r => r.id);
    db.transaction(() => { for (const rid of ids) forgetRead(rid); })();
    logger?.info?.('books-club', 'The club history was cleared', { reads: ids.length, by: userOf(req) });
    return { cleared: ids.length };
  }));

  // Settings (host).
  app.put('/api/bookshelf/club/settings', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can change its settings.', 403);
    const b = req.body || {};
    if (b.name !== undefined) setSetting('book_club_name', String(b.name || '').trim().slice(0, 80) || 'Book Club');
    if (b.place !== undefined) { const p = String(b.place || '').trim().slice(0, 500); if (p && /^[a-z]+:/i.test(p) && !/^https?:\/\//i.test(p)) throw fail('A place, or a link starting with https://'); setSetting('book_club_place', p); }
    if (b.poolLimit !== undefined) { const n = b.poolLimit === null ? 0 : Number(b.poolLimit); if (!Number.isInteger(n) || n < 0 || n > 20) throw fail('Between 1 and 20 books each, or no limit.'); setSetting('book_club_pool_limit', String(n)); }
    if (b.method !== undefined) { if (!['wheel', 'vote'].includes(b.method)) throw fail('The wheel or a vote.'); setSetting('book_club_method', b.method); }
    if (b.plan !== undefined) setSetting('book_club_plan', b.plan ? '1' : '0');
    if (b.weighting !== undefined) { if (!WEIGHTINGS.includes(b.weighting)) throw fail('Equal slices, a fair share per member, or seconds.'); setSetting('book_club_weighting', b.weighting); }
    if (b.voteSettle !== undefined) { if (!SETTLES.includes(b.voteSettle)) throw fail('The most votes, or a wheel sized by the votes.'); setSetting('book_club_vote_settle', b.voteSettle); }
    return { club: settings() };
  }));

  // Nominate a library book ({ bookId }) or one the library lacks ({ title, authors, book: Discover card }).
  app.post('/api/bookshelf/club/pool', requireAuth, send(req => {
    const me = userOf(req), b = req.body || {};
    mustBeMember(me);
    // A host can nominate on another member's behalf ({ nominatedBy }); the limit is then that member's.
    let user = me;
    if (b.nominatedBy && String(b.nominatedBy) !== me) {
      if (!isHost(req)) throw fail('Only a host can nominate for another member.', 403);
      if (!isMember(String(b.nominatedBy))) throw fail('Nominate for a member of the club.');
      user = String(b.nominatedBy);
    }
    const mine = db.prepare("SELECT COUNT(*) AS n FROM book_club_pool WHERE status = 'pool' AND nominated_by = ?").get(user).n;
    const limit = settings().poolLimit;
    if (limit != null && mine >= limit && !isHost(req)) throw fail(`You have ${mine} book${mine === 1 ? '' : 's'} in the pool already (the limit is ${limit}). Withdraw one to nominate another.`, 409);
    const pitch = String(b.pitch || '').trim().slice(0, 400) || null;
    let bookId = null, wanted = null, key;
    // A comic: { comic: { kind, id } } (a series, a Timeline event, a Top Shelf run, a reading list or an Essential).
    if (b.comic) {
      const kind = String(b.comic.kind || ''), ref = String(b.comic.id ?? '');
      const comic = C.info(kind, ref);
      if (!comic) throw fail(kind === 'list' ? 'That list is private or gone. Make it public to nominate it.' : 'That comic is not in the library.', 404);
      const dupe = db.prepare("SELECT * FROM book_club_pool WHERE kind = ? AND ref_id = ? AND status IN ('pool', 'chosen')").all(kind, comic.id);
      for (const r of dupe) {
        if (r.status === 'chosen' && db.prepare("SELECT 1 FROM book_club_reads WHERE pool_id = ? AND status <> 'done'").get(r.id)) throw fail('That is the club\'s current or next read already.', 409);
        if (r.status === 'pool') throw fail(`${nameOf(r.nominated_by)} nominated that already.`, 409);
      }
      const pid = id('cp');
      db.prepare('INSERT INTO book_club_pool (id, book_id, wanted, nominated_by, pitch, kind, ref_id) VALUES (?, NULL, NULL, ?, ?, ?, ?)').run(pid, user, pitch, kind, comic.id);
      return { entry: entryOf(poolRow(pid), me, isHost(req)) };
    }
    if (b.bookId) {
      const k = bookKeys(String(b.bookId));
      if (!k) throw fail('Book not found', 404);
      bookId = String(b.bookId); key = k;
    } else {
      const title = String(b.title || '').trim().slice(0, 300), author = String((Array.isArray(b.authors) ? b.authors[0] : b.author) || '').trim().slice(0, 200);
      if (!title) throw fail('Which book?');
      key = { t: N.titleKey(mainTitle(title)), a: author ? N.personKey(author) : '' };
      wanted = JSON.stringify({ ...key, title, author: author || null, pick: pickOf(b.book || b) });
    }
    // Already in the pool (or the current or next read): say so rather than add it twice.
    for (const r of db.prepare("SELECT * FROM book_club_pool WHERE status IN ('pool', 'chosen') AND kind IS NULL").all()) {
      const k = r.book_id ? bookKeys(r.book_id) : parse(r.wanted, {});
      const same = bookId && r.book_id ? r.book_id === bookId : k && k.t === key.t && (!k.a || !key.a || k.a === key.a);
      if (!same) continue;
      if (r.status === 'chosen' && db.prepare("SELECT 1 FROM book_club_reads WHERE pool_id = ? AND status <> 'done'").get(r.id)) throw fail('That book is the club\'s current or next read already.', 409);
      if (r.status === 'pool') throw fail(`${nameOf(r.nominated_by)} nominated that book already.`, 409);
    }
    const pid = id('cp');
    db.prepare('INSERT INTO book_club_pool (id, book_id, wanted, nominated_by, pitch) VALUES (?, ?, ?, ?, ?)').run(pid, bookId, wanted, user, pitch);
    return { entry: entryOf(poolRow(pid), me, isHost(req)) };
  }));
  // Change one's pitch; withdraw (the nominator) or remove (the host).
  app.put('/api/bookshelf/club/pool/:id', requireAuth, send(req => {
    const user = userOf(req), r = poolRow(req.params.id);
    if (!r || r.status !== 'pool') throw fail('Not in the pool', 404);
    if (r.nominated_by !== user && !isHost(req)) throw fail('Only the member who nominated it can change the pitch.', 403);
    if (req.body?.pitch !== undefined) db.prepare('UPDATE book_club_pool SET pitch = ? WHERE id = ?').run(String(req.body.pitch || '').trim().slice(0, 400) || null, r.id);
    // A host can credit a nomination to the member who suggested it (2026-12-05: a pool that predates the page).
    if (req.body?.nominatedBy !== undefined) {
      if (!isHost(req)) throw fail('Only a host can change who nominated it.', 403);
      const to = String(req.body.nominatedBy || '');
      if (!isMember(to)) throw fail('Credit it to a member of the club.');
      db.prepare('UPDATE book_club_pool SET nominated_by = ? WHERE id = ?').run(to, r.id);
      db.prepare('DELETE FROM book_club_seconds WHERE pool_id = ? AND user_id = ?').run(r.id, to);
    }
    return { entry: entryOf(poolRow(r.id), user, isHost(req)) };
  }));
  app.delete('/api/bookshelf/club/pool/:id', requireAuth, send(req => {
    const user = userOf(req), r = poolRow(req.params.id);
    if (!r || r.status !== 'pool') throw fail('Not in the pool', 404);
    const own = r.nominated_by === user;
    if (!own && !isHost(req)) throw fail('Only the member who nominated it, or the host, can take it out.', 403);
    db.prepare('UPDATE book_club_pool SET status = ? WHERE id = ?').run(own ? 'withdrawn' : 'removed', r.id);
    return { ok: true };
  }));
  // Second a nomination, or take a second back ({ on }); a member, not the one who nominated it. Seconds size the wheel
  // only when the host weights it by seconds.
  app.post('/api/bookshelf/club/pool/:id/second', requireAuth, send(req => {
    const user = userOf(req), r = poolRow(req.params.id);
    mustBeMember(user);
    if (!r || r.status !== 'pool') throw fail('Not in the pool', 404);
    if (r.nominated_by === user) throw fail('You nominated it, so it has your vote already.', 409);
    const on = req.body?.on !== undefined ? !!req.body.on : !db.prepare('SELECT 1 FROM book_club_seconds WHERE pool_id = ? AND user_id = ?').get(r.id, user);
    if (on) db.prepare('INSERT OR IGNORE INTO book_club_seconds (pool_id, user_id) VALUES (?, ?)').run(r.id, user);
    else db.prepare('DELETE FROM book_club_seconds WHERE pool_id = ? AND user_id = ?').run(r.id, user);
    return { entry: entryOf(poolRow(r.id), user, isHost(req)) };
  }));

  // A comic entry's issues the library has, in reading order (2026-12-06, Save offline on the club page): for any reader
  // who can open it. → [{ id, title, seriesTitle, issueNumber }]
  app.get('/api/bookshelf/club/pool/:id/issues', requireAuth, send(req => {
    const user = userOf(req), r = poolRow(req.params.id);
    if (!r?.kind) throw fail('Not a comic in the club', 404);
    if (entryOf(r, user, false).unavailable) throw fail('Not in your libraries', 403);
    let one = null;
    try { one = db.prepare('SELECT b.*, s.name AS series FROM scanned_books b LEFT JOIN scanned_series s ON s.id = b.series_id WHERE b.id = ?'); } catch { /* no comics tables */ }
    return C.issues(r.kind, r.ref_id).map(id => {
      const b = one?.get(id) || {};
      return { id, title: b.title || (b.series ? `${b.series} #${b.issue_number ?? ''}`.trim() : `#${b.issue_number ?? ''}`), seriesTitle: b.series || '', issueNumber: b.issue_number ?? null };
    });
  }));

  // Start a round (host): { method: wheel | vote | host, exclude: [pool id], closesAt (vote), poolId (host's pick) }.
  // The wheel is drawn at once. → the round (with the draw)
  app.post('/api/bookshelf/club/rounds', requireAuth, send(req => {
    const user = userOf(req), b = req.body || {};
    if (!isHost(req)) throw fail('Only the club\'s host can choose the next book.', 403);
    due();
    if (openRound()) throw fail('A vote is already open. Close it or cancel it first.', 409);
    if (readRow('current') && readRow('next')) throw fail('The next book is already chosen. Finish the current book first.', 409);
    const method = METHODS.includes(b.method) ? b.method : settings().method;
    const exclude = new Set(Array.isArray(b.exclude) ? b.exclude.map(String) : []);
    const entries = inPool().map(r => r.id).filter(pid => !exclude.has(pid));
    const rid = id('rd');
    if (method === 'host') {
      const pid = String(b.poolId || '');
      if (poolRow(pid)?.status !== 'pool') throw fail('Pick a book from the pool.');
      db.transaction(() => {
        db.prepare("INSERT INTO book_club_rounds (id, method, opened_by, entries, chosen_pool_id, status, closed_at) VALUES (?, 'host', ?, ?, ?, 'done', ?)").run(rid, user, JSON.stringify([pid]), pid, new Date(now()).toISOString());
        choose(pid, rid);
      })();
    } else if (method === 'wheel') {
      if (entries.length < 2) throw fail('The wheel needs at least two books in the pool.');
      const how = WEIGHTINGS.includes(b.weighting) ? b.weighting : settings().weighting;
      const w = weightsFor(entries, how), k = evenly(w) ? random(entries.length) : draw(w);
      db.transaction(() => {
        db.prepare("INSERT INTO book_club_rounds (id, method, opened_by, entries, chosen_pool_id, seed, status, closed_at, weighting, weights) VALUES (?, 'wheel', ?, ?, ?, ?, 'done', ?, ?, ?)")
          .run(rid, user, JSON.stringify(entries), entries[k], k, new Date(now()).toISOString(), how, evenly(w) ? null : JSON.stringify(w));
        choose(entries[k], rid);
      })();
    } else {
      if (entries.length < 2) throw fail('A vote needs at least two books in the pool.');
      const closes = Date.parse(b.closesAt || '');
      if (!Number.isFinite(closes) || closes <= now()) throw fail('When should the vote close?');
      if (closes - now() > 60 * 86400000) throw fail('A vote can stay open for 60 days at most.');
      const ends = SETTLES.includes(b.settle) ? b.settle : settings().voteSettle;
      db.prepare("INSERT INTO book_club_rounds (id, method, opened_by, entries, closes_at, weighting) VALUES (?, 'vote', ?, ?, ?, ?)").run(rid, user, JSON.stringify(entries), new Date(closes).toISOString(), ends === 'wheel' ? 'votes' : null);
    }
    logger?.info?.('books-club', 'A round is started', { round: rid, method, entries: entries.length });
    return { round: roundOf(db.prepare('SELECT * FROM book_club_rounds WHERE id = ?').get(rid), user) };
  }));
  // A member's ballot: every book they would be happy with.
  app.put('/api/bookshelf/club/rounds/:id/votes', requireAuth, send(req => {
    const user = userOf(req);
    mustBeMember(user);
    due();
    const r = db.prepare('SELECT * FROM book_club_rounds WHERE id = ?').get(req.params.id);
    if (!r || r.method !== 'vote' || r.status !== 'open') throw fail('This vote is closed.', 409);
    const entries = new Set(parse(r.entries, []));
    const picks = [...new Set((Array.isArray(req.body?.poolIds) ? req.body.poolIds : []).map(String))].filter(p => entries.has(p));
    db.transaction(() => {
      db.prepare('DELETE FROM book_club_votes WHERE round_id = ? AND user_id = ?').run(r.id, user);
      for (const p of picks) db.prepare('INSERT INTO book_club_votes (round_id, pool_id, user_id) VALUES (?, ?, ?)').run(r.id, p, user);
    })();
    return { round: roundOf(r, user) };
  }));
  // Close a vote now, or cancel it (host).
  app.post('/api/bookshelf/club/rounds/:id/close', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can close the vote.', 403);
    const r = db.prepare('SELECT * FROM book_club_rounds WHERE id = ?').get(req.params.id);
    if (!r || r.status !== 'open') throw fail('This vote is closed.', 409);
    if (req.body?.cancel) { db.prepare("UPDATE book_club_rounds SET status = 'cancelled', closed_at = ? WHERE id = ?").run(new Date(now()).toISOString(), r.id); return { cancelled: true }; }
    settle(r, userOf(req));
    return { round: roundOf(db.prepare('SELECT * FROM book_club_rounds WHERE id = ?').get(r.id), userOf(req)) };
  }));

  // Reads (host): finish the current book (the next one moves up), or put a pick back in the pool (no meeting set).
  app.post('/api/bookshelf/club/reads/:id/finish', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can do that.', 403);
    const r = db.prepare('SELECT * FROM book_club_reads WHERE id = ?').get(req.params.id);
    if (!r || r.status !== 'current') throw fail('Not the current book', 404);
    db.transaction(() => {
      db.prepare("UPDATE book_club_reads SET status = 'done', finished_at = ? WHERE id = ?").run(new Date(now()).toISOString(), r.id);
      const nx = readRow('next');
      if (nx) db.prepare("UPDATE book_club_reads SET status = 'current', started_at = ? WHERE id = ?").run(new Date(now()).toISOString(), nx.id);
    })();
    return { ok: true };
  }));
  app.post('/api/bookshelf/club/reads/:id/undo', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can do that.', 403);
    const r = db.prepare('SELECT * FROM book_club_reads WHERE id = ?').get(req.params.id);
    if (!r || r.status === 'done') throw fail('Not a current or next book', 404);
    if (db.prepare('SELECT 1 FROM book_club_meetings WHERE read_id = ?').get(r.id)) throw fail('A meeting is set for this book. Remove the meeting first.', 409);
    db.transaction(() => {
      db.prepare('DELETE FROM book_club_reads WHERE id = ?').run(r.id);
      db.prepare("UPDATE book_club_pool SET status = 'pool' WHERE id = ?").run(r.pool_id);
      if (r.status === 'current') { const nx = readRow('next'); if (nx) db.prepare("UPDATE book_club_reads SET status = 'current', started_at = ? WHERE id = ?").run(new Date(now()).toISOString(), nx.id); }
    })();
    return { ok: true };
  }));

  // Meetings (host): { startsAt (ISO), place, notes, readId (default: the current book) }.
  function meetingBody(b, prev = {}) {
    const starts = Date.parse(b.startsAt ?? prev.starts_at ?? '');
    if (!Number.isFinite(starts)) throw fail('When is the meeting?');
    const place = String(b.place ?? prev.place ?? settings().place ?? '').trim().slice(0, 500) || null;
    if (place && /^[a-z]+:/i.test(place) && !/^https?:\/\//i.test(place)) throw fail('A place, or a link starting with https://');
    let readId = b.readId !== undefined ? b.readId : prev.read_id;
    if (readId === undefined) readId = readRow('current')?.id || readRow('next')?.id || null;
    if (readId && !db.prepare('SELECT 1 FROM book_club_reads WHERE id = ?').get(readId)) throw fail('Which book is the meeting about?');
    return { starts_at: new Date(starts).toISOString(), place, notes: String(b.notes ?? prev.notes ?? '').trim().slice(0, 2000) || null, read_id: readId || null };
  }
  app.post('/api/bookshelf/club/meetings', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can set a meeting.', 403);
    const m = meetingBody(req.body || {}), mid = id('cm');
    db.prepare('INSERT INTO book_club_meetings (id, read_id, starts_at, place, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(mid, m.read_id, m.starts_at, m.place, m.notes, userOf(req));
    return { meeting: meetingOf(db.prepare('SELECT * FROM book_club_meetings WHERE id = ?').get(mid), userOf(req)) };
  }));
  app.put('/api/bookshelf/club/meetings/:id', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can change a meeting.', 403);
    const prev = db.prepare('SELECT * FROM book_club_meetings WHERE id = ?').get(req.params.id);
    if (!prev) throw fail('Meeting not found', 404);
    const m = meetingBody(req.body || {}, prev);
    db.prepare('UPDATE book_club_meetings SET read_id = ?, starts_at = ?, place = ?, notes = ? WHERE id = ?').run(m.read_id, m.starts_at, m.place, m.notes, prev.id);
    return { meeting: meetingOf(db.prepare('SELECT * FROM book_club_meetings WHERE id = ?').get(prev.id), userOf(req)) };
  }));
  app.delete('/api/bookshelf/club/meetings/:id', requireAuth, send(req => {
    if (!isHost(req)) throw fail('Only the club\'s host can remove a meeting.', 403);
    db.transaction(() => { db.prepare('DELETE FROM book_club_rsvp WHERE meeting_id = ?').run(req.params.id); db.prepare('DELETE FROM book_club_meetings WHERE id = ?').run(req.params.id); })();
    return { ok: true };
  }));
  app.put('/api/bookshelf/club/meetings/:id/rsvp', requireAuth, send(req => {
    const user = userOf(req);
    mustBeMember(user);
    const m = db.prepare('SELECT * FROM book_club_meetings WHERE id = ?').get(req.params.id);
    if (!m) throw fail('Meeting not found', 404);
    const answer = req.body?.answer;
    if (answer === null) db.prepare('DELETE FROM book_club_rsvp WHERE meeting_id = ? AND user_id = ?').run(m.id, user);
    else if (!RSVP.includes(answer)) throw fail('Going, maybe or can\'t.');
    else db.prepare('INSERT OR REPLACE INTO book_club_rsvp (meeting_id, user_id, answer, at) VALUES (?, ?, ?, datetime(\'now\'))').run(m.id, user, answer);
    return { meeting: meetingOf(m, user) };
  }));
  // Add to calendar: an .ics file.
  app.get('/api/bookshelf/club/meetings/:id/ics', requireAuth, (req, res) => {
    const m = db.prepare('SELECT * FROM book_club_meetings WHERE id = ?').get(req.params.id);
    if (!m) return res.status(404).json({ error: 'Meeting not found' });
    const view = meetingOf(m, userOf(req));
    const body = icsOf({ id: m.id, startsAt: m.starts_at, title: view.title || 'Meeting', place: m.place, notes: m.notes, clubName: settings().name, host: String(req.hostname || 'omnibus').replace(/[^a-z0-9.-]/gi, '') || 'omnibus' });
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="book-club-meeting.ics"', 'Cache-Control': 'no-store' }).send(body);
  });

  // For Mortimer (bookseller.js) and Comic Book Guy (assistant.js): is this user a host, a member; the club's current
  // book and next meeting; who's where in it (each member's own sharing choice, as on the page).
  const brief = user => {
    if (!isMember(user)) return null;
    const cur = readRow('current'), nx = readRow('next'), m = nextMeeting();
    const e = r => (r ? entryOf(poolRow(r.pool_id), user, false) : null);
    let progress = null;
    try { progress = cur ? (progressFor(cur, user)?.people || []).map(p => ({ name: p.name, state: p.state, pct: p.fraction != null ? Math.round(p.fraction * 100) : null, issues: p.issues || null })) : null; } catch { progress = null; }
    return { name: settings().name, current: e(cur), next: e(nx), meeting: m ? { startsAt: m.starts_at, title: meetingOf(m, user).title } : null, progress,
      pool: inPool().map(r => entryOf(r, user, false)).map(x => ({ title: x.title, by: x.book ? (x.book.authors || []).map(a => a.name || a).join(', ') : x.comic ? `comics, ${x.comic.label.toLowerCase()}` : (x.wanted?.authors || []).join(', '), book_id: x.book?.id })) };
  };
  // The read for discussion questions; a comic carries its kind, id and owned issues (for Comic Book Guy, 2026-12-05).
  const readForQuestions = readId => {
    const r = db.prepare('SELECT * FROM book_club_reads WHERE id = ?').get(String(readId)); if (!r) return null;
    const row = poolRow(r.pool_id), e = entryOf(row, '', false);
    let issues = [];
    if (row?.kind) { try { issues = C.issues(row.kind, row.ref_id); } catch { issues = []; } }
    return { read: r, bookId: row?.book_id || null, title: e.comic ? `${e.title} (comics: ${e.comic.label.toLowerCase()}, ${e.comic.sub})` : e.title,
      comic: row?.kind ? { kind: row.kind, id: row.ref_id, title: e.title, label: e.comic?.label || row.kind, sub: e.comic?.sub || '', issues } : null };
  };
  const saveQuestions = (readId, result, by) => db.prepare("INSERT OR REPLACE INTO book_club_questions (read_id, result, created_by, created_at) VALUES (?, ?, ?, datetime('now'))").run(String(readId), JSON.stringify(result), by || null);
  return { settings, members, isHost: hostOf, isMember, brief, readForQuestions, saveQuestions, questionsOf };
}

module.exports = { registerClub, initClubSchema, icsOf };
