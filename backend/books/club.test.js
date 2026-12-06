'use strict';
// The book club (club.js, 2026-12-05; claude/BOOKS_CLUB_PLAN.md stage 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerClub, icsOf } = require('./club');

function setup(t, opts = {}) {
  const { draws = [], members = ['ann', 'bob'] } = opts;
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT, side TEXT NOT NULL DEFAULT 'both', limit_books INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE user_libraries (user_id TEXT, side TEXT, library_id TEXT);
    INSERT INTO users (id, username, role) VALUES ('ann', 'ann', 'user'), ('bob', 'bob', 'user'), ('cy', 'cy', 'user'), ('root', 'root', 'admin');
    UPDATE users SET side = 'comics' WHERE id = 'cy';
    INSERT INTO books (id, title, sort_title, library_id) VALUES ('d', 'Dune', 'dune', 'fic'), ('h', 'Hyperion', 'hyperion', 'fic'), ('k', 'Kant', 'kant', 'non'), ('m', 'Middlemarch', 'middlemarch', 'fic');
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert'), ('rg', 'Robert Graves');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d', 'fh', 'author', 0);
    INSERT INTO users (id, username, role) VALUES ('dee', 'dee', 'user');
    CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, fraction REAL, finished INTEGER, PRIMARY KEY (user_id, book_id));`);
  db.exec(`CREATE TABLE IF NOT EXISTS book_club_members (user_id TEXT PRIMARY KEY, added_by TEXT, added_at TEXT DEFAULT (datetime('now')))`);
  for (const m of members) db.prepare('INSERT INTO book_club_members (user_id) VALUES (?)').run(m);
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  const app = express(); app.use(express.json());
  const roles = { ann: 'user', bob: 'user', cy: 'user', root: 'admin' };
  let clock = Date.parse('2026-12-05T12:00:00Z');
  const queue = [...draws];
  registerClub({ app, db, getSetting, setSetting, seedPast: opts.seedPast ?? false, cardsFor: ids => ids.map(id => ({ id, title: db.prepare('SELECT title FROM books WHERE id = ?').get(id)?.title, authors: [] })).filter(c => c.title),
    now: () => clock, random: n => (queue.length ? queue.shift() : 0) % n,
    requireAuth: (req, res, next) => { const u = req.headers['x-user']; if (!u) return res.status(401).end(); req.user = { sub: u, role: roles[u] }; next(); } });
  const server = app.listen(0); t.after(() => server.close());
  const call = async (user, url, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/bookshelf/club${url}`, { method, headers: { 'x-user': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text, type: r.headers.get('content-type') };
  };
  return { db, call, tick: ms => { clock += ms; }, hostMark: id => db.prepare('UPDATE users SET club_host = 1 WHERE id = ?').run(id) };
}

test('members: the hosts and those added; the pool: a pitch, one each, a limit, no twice; a book the library lacks arrives', async t => {
  const { db, call } = setup(t);
  let r = await call('ann', '');
  assert.deepEqual(r.body.members.map(m => m.name), ['ann', 'bob', 'root'], 'dee and cy were not added');
  assert.equal(r.body.club.name, 'Book Club'); assert.equal(r.body.club.method, 'wheel'); assert.equal(r.body.club.poolLimit, 3);
  r = await call('ann', '/pool', 'POST', { bookId: 'd', pitch: 'Spice!' });
  assert.equal(r.status, 200); assert.equal(r.body.entry.pitch, 'Spice!'); assert.equal(r.body.entry.nominatedBy.name, 'ann');
  assert.equal((await call('bob', '/pool', 'POST', { bookId: 'd' })).body.error, 'ann nominated that book already.');
  await call('ann', '/pool', 'POST', { bookId: 'h' });
  await call('ann', '/pool', 'POST', { title: 'I, Claudius', authors: ['Robert Graves'], book: { cover: 'https://x/c.jpg', blurb: 'Rome.', link: 'javascript:alert(1)' } });
  r = await call('ann', '/pool', 'POST', { bookId: 'm' });
  assert.equal(r.status, 409); assert.match(r.body.error, /limit is 3/);
  r = await call('ann', '');
  const claudius = r.body.pool.find(e => e.type === 'wanted');
  assert.equal(claudius.wanted.cover, 'https://x/c.jpg'); assert.equal(claudius.wanted.link, undefined, 'only web links kept');
  // It arrives in the library: the nomination becomes the book.
  db.exec(`INSERT INTO books (id, title, sort_title) VALUES ('ic', 'I, Claudius', 'i claudius'); INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('ic', 'rg', 'author', 0);`);
  r = await call('bob', '');
  assert.equal(r.body.pool.find(e => e.id === claudius.id).type, 'book');
  // Withdraw your own; others cannot; leaving the club stops nominating.
  assert.equal((await call('bob', `/pool/${claudius.id}`, 'DELETE')).status, 403);
  assert.equal((await call('ann', `/pool/${claudius.id}`, 'DELETE')).status, 200);
  await call('bob', '/membership', 'POST', { member: false });
  assert.equal((await call('bob', '/pool', 'POST', { bookId: 'm' })).status, 403);
  assert.deepEqual((await call('ann', '')).body.members.map(m => m.name), ['ann', 'root']);
});

test('the wheel: the host spins, the server draws, the book becomes the current read; the next pick waits; finishing moves it up', async t => {
  const { call, hostMark } = setup(t, { draws: [1, 0] });
  await call('ann', '/pool', 'POST', { bookId: 'd' }); await call('bob', '/pool', 'POST', { bookId: 'h' }); await call('bob', '/pool', 'POST', { bookId: 'm' });
  assert.equal((await call('ann', '/rounds', 'POST', { method: 'wheel' })).status, 403, 'not a host');
  hostMark('ann');
  const pool = (await call('ann', '')).body.pool;
  let r = await call('ann', '/rounds', 'POST', { method: 'wheel', exclude: [pool[2].id] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.round.entries.map(e => e.title), ['Dune', 'Hyperion']);
  assert.equal(r.body.round.seed, 1); assert.equal(r.body.round.chosen, pool[1].id);
  r = await call('bob', '');
  assert.equal(r.body.current.entry.title, 'Hyperion'); assert.equal(r.body.current.chosenBy, 'wheel');
  assert.deepEqual(r.body.pool.map(e => e.title), ['Dune', 'Middlemarch']);
  r = await call('root', '/rounds', 'POST', { method: 'host', poolId: pool[0].id });
  r = await call('ann', '');
  assert.equal(r.body.next.entry.title, 'Dune');
  assert.equal((await call('ann', '/rounds', 'POST', { method: 'wheel' })).status, 409, 'current and next are both chosen');
  await call('ann', `/reads/${r.body.current.id}/finish`, 'POST');
  r = await call('ann', '');
  assert.equal(r.body.current.entry.title, 'Dune'); assert.equal(r.body.next, null);
  assert.deepEqual(r.body.past.map(p => p.entry.title), ['Hyperion']);
  assert.equal(r.body.round.chosen, pool[0].id, 'the host’s pick is shown while Dune is the read');
  // Put a pick back (no meeting yet): its round is no longer shown, so the wheel is ready to spin again.
  await call('ann', `/reads/${r.body.current.id}/undo`, 'POST');
  r = await call('ann', '');
  assert.equal(r.body.current, null); assert.ok(r.body.pool.some(e => e.title === 'Dune'));
  assert.equal(r.body.round, null, 'no stale spin after the pick is put back');
});

test('a vote: approval ballots until the closing time; counts shown after; a tie goes to the wheel among the tied', async t => {
  const { call, tick, hostMark } = setup(t, { draws: [1] });
  hostMark('ann');
  await call('ann', '/pool', 'POST', { bookId: 'd' }); await call('bob', '/pool', 'POST', { bookId: 'h' }); await call('bob', '/pool', 'POST', { bookId: 'm' });
  const [d, h, m] = (await call('ann', '')).body.pool.map(e => e.id);
  assert.equal((await call('ann', '/rounds', 'POST', { method: 'vote', closesAt: '2026-12-01T00:00:00Z' })).status, 400, 'closing in the past');
  let r = await call('ann', '/rounds', 'POST', { method: 'vote', closesAt: '2026-12-06T12:00:00Z' });
  const rid = r.body.round.id;
  await call('ann', `/rounds/${rid}/votes`, 'PUT', { poolIds: [d, h] });
  await call('bob', `/rounds/${rid}/votes`, 'PUT', { poolIds: [h, d, 'nope'] });
  await call('root', `/rounds/${rid}/votes`, 'PUT', { poolIds: [m] });
  r = await call('bob', '');
  assert.equal(r.body.round.status, 'open'); assert.equal(r.body.round.voters, 3); assert.deepEqual(r.body.round.myVotes.sort(), [d, h].sort());
  assert.equal(r.body.round.counts, undefined, 'no counts while open');
  tick(86400000);
  r = await call('bob', '');
  assert.equal(r.body.round.status, 'done'); assert.deepEqual(r.body.round.tied, [d, h]); assert.equal(r.body.round.chosen, h);
  assert.deepEqual(r.body.round.counts, { [d]: 2, [h]: 2, [m]: 1 });
  assert.equal(r.body.current.entry.title, 'Hyperion'); assert.equal(r.body.current.chosenBy, 'vote, tie settled by the wheel');
  assert.equal((await call('ann', `/rounds/${rid}/votes`, 'PUT', { poolIds: [m] })).status, 409);
});

test('meetings: the host sets one (the Discord link by default); RSVP; Books Home summary; an .ics file', async t => {
  const { call, hostMark } = setup(t);
  hostMark('ann');
  await call('ann', '/settings', 'PUT', { name: 'The Readers', place: 'https://discord.gg/abc' });
  assert.equal((await call('ann', '/settings', 'PUT', { place: 'javascript:alert(1)' })).status, 400);
  await call('ann', '/pool', 'POST', { bookId: 'd' });
  await call('ann', '/rounds', 'POST', { method: 'host', poolId: (await call('ann', '')).body.pool[0].id });
  assert.equal((await call('bob', '/meetings', 'POST', { startsAt: '2026-12-12T01:00:00Z' })).status, 403);
  let r = await call('ann', '/meetings', 'POST', { startsAt: '2026-12-12T01:00:00Z', notes: 'Bring snacks; chapter 1–10, then the rest.' });
  const mid = r.body.meeting.id;
  assert.equal(r.body.meeting.place, 'https://discord.gg/abc'); assert.equal(r.body.meeting.title, 'Dune');
  await call('bob', `/meetings/${mid}/rsvp`, 'PUT', { answer: 'going' });
  r = await call('bob', '/summary');
  assert.equal(r.body.name, 'The Readers'); assert.equal(r.body.current.title, 'Dune'); assert.equal(r.body.meeting.mine, 'going');
  assert.deepEqual(r.body.meeting.rsvp.going.map(x => x.name), ['bob']);
  r = await call('bob', `/meetings/${mid}/ics`);
  assert.match(r.type, /text\/calendar/);
  r.text = r.text.replace(/\r\n /g, '');   // unfold
  assert.match(r.text, /DTSTART:20261212T010000Z\r\nDTEND:20261212T030000Z/);
  assert.match(r.text, /SUMMARY:The Readers: Dune/); assert.match(r.text, /DESCRIPTION:Bring snacks\\; chapter 1–10\\, then the rest\.\\nJoin: https:\/\/discord\.gg\/abc/);
  // A meeting blocks putting the pick back.
  const cur = (await call('ann', '')).body.current;
  assert.equal((await call('ann', `/reads/${cur.id}/undo`, 'POST')).status, 409);
});

test('a host sees how many members cannot open a nominated book; a member outside its library sees it unavailable', async t => {
  const { db, call } = setup(t);
  db.exec("UPDATE users SET limit_books = 1 WHERE id = 'bob'; INSERT INTO user_libraries VALUES ('bob', 'books', 'fic');");
  await call('ann', '/pool', 'POST', { bookId: 'k' });
  const r = await call('root', '');
  assert.equal(r.body.pool[0].blocked, 1);
  assert.equal((await call('ann', '')).body.pool[0].blocked, undefined, 'only the host is told');
});

test('ics: long lines are folded and text is escaped', () => {
  const out = icsOf({ id: 'x', startsAt: '2026-01-01T20:00:00Z', title: 'A very long title, with commas; and semicolons that goes on and on and on past the limit', clubName: 'Club' });
  for (const line of out.split('\r\n')) assert.ok(line.length <= 75, line);
  assert.match(out, /SUMMARY:Club: A very long title\\, with commas\\; and semicolons/);
});

test('membership (stage 2): nobody until a host adds them; a host stays; removing withdraws nominations and coming RSVPs', async t => {
  const { call, hostMark } = setup(t, { members: [] });
  let r = await call('ann', '');
  assert.equal(r.body.me.member, false); assert.deepEqual(r.body.members.map(m => m.name), ['root'], 'admins are hosts, and hosts are members');
  assert.equal((await call('ann', '/pool', 'POST', { bookId: 'd' })).status, 403);
  assert.equal((await call('ann', '/membership', 'POST', { member: true })).status, 403, 'joining is a host\'s choice');
  assert.equal((await call('ann', '/members', 'POST', { userId: 'bob' })).status, 403, 'not a host');
  r = await call('root', '');
  assert.deepEqual(r.body.others.map(m => m.name), ['ann', 'bob', 'cy', 'dee'], 'one club across both sides: Comics-only cy can join too');
  assert.equal((await call('root', '/members', 'POST', { userId: 'nobody' })).status, 404);
  await call('root', '/members', 'POST', { userId: 'ann' }); await call('root', '/members', 'POST', { userId: 'bob' });
  assert.equal((await call('ann', '/pool', 'POST', { bookId: 'd' })).status, 200);
  await call('root', '/pool', 'POST', { bookId: 'h' });
  await call('root', '/rounds', 'POST', { method: 'host', poolId: (await call('root', '')).body.pool.find(e => e.title === 'Hyperion').id });
  const mid = (await call('root', '/meetings', 'POST', { startsAt: '2026-12-20T20:00:00Z' })).body.meeting.id;
  await call('ann', `/meetings/${mid}/rsvp`, 'PUT', { answer: 'going' });
  // A member is removed: nominations withdrawn, RSVP dropped.
  r = await call('root', '/members/ann', 'DELETE');
  assert.deepEqual(r.body.members.map(m => m.name), ['bob', 'root']);
  r = await call('root', '');
  assert.deepEqual(r.body.pool.map(e => e.title), []); assert.deepEqual(r.body.meeting.rsvp.going, []);
  assert.equal((await call('root', '/members/root', 'DELETE')).status, 409, 'a host stays');
  hostMark('bob');
  assert.equal((await call('bob', '/membership', 'POST', { member: false })).status, 409, 'a host cannot leave');
  await call('bob', '/members', 'POST', { userId: 'dee' });
  assert.equal((await call('dee', '/membership', 'POST', { member: false })).body.member, false, 'a member can leave');
});

test('progress (stage 2): shared by choice; on track or behind against the meeting; the reading plan; ratings', async t => {
  const { db, call, tick } = setup(t);
  db.exec("ALTER TABLE books ADD COLUMN word_count INTEGER; UPDATE books SET word_count = 90000 WHERE id = 'd';");
  await call('ann', '/pool', 'POST', { bookId: 'd' });
  await call('root', '/rounds', 'POST', { method: 'host', poolId: (await call('root', '')).body.pool[0].id });
  await call('root', '/meetings', 'POST', { startsAt: '2026-12-15T12:00:00Z' });   // ten days after the pick
  await call('root', '/settings', 'PUT', { plan: true });
  db.exec("INSERT INTO book_reading (user_id, book_id, fraction, finished) VALUES ('ann', 'd', 0.6, 0), ('bob', 'd', 0.1, 0), ('root', 'd', 1, 1)");
  tick(5 * 86400000);   // halfway to the meeting
  let r = await call('ann', '');
  assert.deepEqual(r.body.progress.people.map(p => [p.name, p.state, p.fraction]), [['You', 'on track', 0.6]], 'nobody else shares yet');
  assert.ok(r.body.progress.plan.minutesPerDay > 0); assert.equal(r.body.progress.plan.daysLeft, 5);
  await call('bob', '/sharing', 'PUT', { mode: 'status' }); await call('root', '/sharing', 'PUT', { mode: 'full' });
  r = await call('ann', '');
  assert.deepEqual(r.body.progress.people.map(p => [p.name, p.state, p.fraction]), [['You', 'on track', 0.6], ['bob', 'behind', undefined], ['root', 'finished', 1]]);
  assert.equal((await call('dee', '/sharing', 'PUT', { mode: 'full' })).status, 403, 'members only');
  // Ratings.
  const cur = r.body.current.id;
  await call('ann', `/reads/${cur}/rating`, 'PUT', { stars: 4, line: 'Spice and sand.' });
  await call('bob', `/reads/${cur}/rating`, 'PUT', { stars: 5 });
  assert.equal((await call('bob', `/reads/${cur}/rating`, 'PUT', { stars: 9 })).status, 400);
  r = await call('ann', '');
  assert.equal(r.body.current.rating.average, 4.5); assert.equal(r.body.current.rating.count, 2);
  assert.deepEqual(r.body.current.rating.mine, { stars: 4, line: 'Spice and sand.' });
  assert.deepEqual(r.body.current.rating.lines, [{ name: 'you', stars: 4, line: 'Spice and sand.' }]);
  await call('root', `/reads/${cur}/finish`, 'POST');
  r = await call('bob', '');
  assert.equal(r.body.past[0].rating.average, 4.5); assert.equal(r.body.past[0].metAt, '2026-12-15T12:00:00.000Z');
});

test('weighting (optional; equal by default): a fair share per member, seconds, and a vote that ends on a wheel sized by its votes', async t => {
  // Tickets are 2520 a whole slice. Fair share [½, ½, 1] → [1260, 1260, 2520]: 2600 lands in the third.
  // Seconds [2, 1] → [5040, 2520]: 6000 lands in the second.
  const { call, tick } = setup(t, { draws: [2600, 6000] });
  let r = await call('root', '');
  assert.equal(r.body.club.weighting, 'equal'); assert.equal(r.body.club.voteSettle, 'top');
  assert.equal((await call('root', '/settings', 'PUT', { weighting: 'loudest' })).status, 400);
  await call('ann', '/pool', 'POST', { bookId: 'd' }); await call('ann', '/pool', 'POST', { bookId: 'h' }); await call('bob', '/pool', 'POST', { bookId: 'm' });
  const [d, h, m] = (await call('ann', '')).body.pool.map(e => e.id);
  // Seconds: a member, not the nominator; a second press takes it back.
  assert.equal((await call('ann', `/pool/${d}/second`, 'POST')).status, 409);
  assert.equal((await call('dee', `/pool/${d}/second`, 'POST')).status, 403, 'not in the club');
  r = await call('bob', `/pool/${d}/second`, 'POST');
  assert.deepEqual([r.body.entry.seconds.count, r.body.entry.seconds.mine], [1, true]);
  await call('root', `/pool/${d}/second`, 'POST'); await call('root', `/pool/${d}/second`, 'POST');
  r = await call('ann', '');
  assert.deepEqual(r.body.pool.find(e => e.id === d).seconds, { count: 1, mine: false, names: ['bob'] });
  // Fair share for this spin only: ann's two books share one member's worth.
  r = await call('root', '/rounds', 'POST', { method: 'wheel', weighting: 'fair' });
  assert.equal(r.body.round.weighting, 'fair'); assert.deepEqual(r.body.round.weights, [0.5, 0.5, 1]); assert.equal(r.body.round.chosen, m); assert.equal(r.body.round.seed, 2);
  // Seconds as the club's default: Dune (seconded once) has twice Hyperion's slice.
  await call('root', '/settings', 'PUT', { weighting: 'seconds' });
  r = await call('root', '/rounds', 'POST', { method: 'wheel' });
  assert.equal(r.body.round.weighting, 'seconds'); assert.deepEqual(r.body.round.weights, [2, 1]); assert.equal(r.body.round.chosen, h);

  // A vote that ends on the wheel: Dune 2 votes, Middlemarch 1, Kant none (left off). [5040, 2520]: 5100 → Middlemarch.
  const v = setup(t, { draws: [5100] });
  await v.call('ann', '/pool', 'POST', { bookId: 'd' }); await v.call('bob', '/pool', 'POST', { bookId: 'k' }); await v.call('bob', '/pool', 'POST', { bookId: 'm' });
  const [vd, vk, vm] = (await v.call('ann', '')).body.pool.map(e => e.id);
  r = await v.call('root', '/rounds', 'POST', { method: 'vote', settle: 'wheel', closesAt: '2026-12-06T12:00:00Z' });
  const rid = r.body.round.id;
  assert.equal(r.body.round.weighting, 'votes');
  await v.call('ann', `/rounds/${rid}/votes`, 'PUT', { poolIds: [vd, vm] });
  await v.call('bob', `/rounds/${rid}/votes`, 'PUT', { poolIds: [vd] });
  r = await v.call('root', `/rounds/${rid}/close`, 'POST');
  r = await v.call('ann', '');
  assert.deepEqual(r.body.round.entries.map(e => e.id), [vd, vm], 'a book with no votes is left off');
  assert.deepEqual(r.body.round.weights, [2, 1]); assert.equal(r.body.round.chosen, vm); assert.equal(r.body.round.seed, 1);
  assert.deepEqual(r.body.round.counts, { [vd]: 2, [vm]: 1 });
  assert.equal(r.body.current.entry.title, 'Middlemarch');
  void vk; void tick;
});

test('pool limit: no limit when the host says so', async t => {
  const { call } = setup(t);
  assert.equal((await call('root', '/settings', 'PUT', { poolLimit: 1 })).body.club.poolLimit, 1);
  await call('ann', '/pool', 'POST', { bookId: 'd' });
  assert.equal((await call('ann', '/pool', 'POST', { bookId: 'h' })).status, 409);
  assert.equal((await call('root', '/settings', 'PUT', { poolLimit: null })).body.club.poolLimit, null);
  assert.equal((await call('ann', '/pool', 'POST', { bookId: 'h' })).status, 200);
  assert.equal((await call('ann', '/pool', 'POST', { bookId: 'm' })).status, 200);
  assert.equal((await call('root', '/settings', 'PUT', { poolLimit: 21 })).status, 400);
});

test('comics in the pool (2026-12-05): a series, an event, a run and a public list; progress by issues; a private list refused; no twice', async t => {
  const { db, call, tick } = setup(t, { draws: [0] });
  db.exec(`CREATE TABLE scanned_series (id TEXT PRIMARY KEY, library_id TEXT, path TEXT, name TEXT, year INTEGER, book_count INTEGER);
    CREATE TABLE scanned_books (id TEXT PRIMARY KEY, series_id TEXT, path TEXT, filename TEXT, issue_number TEXT, sort_order REAL);
    CREATE TABLE read_progress (id INTEGER PRIMARY KEY, book_id TEXT, user_id TEXT, page INTEGER, completed INTEGER);
    CREATE TABLE events (id TEXT PRIMARY KEY, name TEXT, publisher TEXT, year INTEGER, cover_image TEXT);
    CREATE TABLE event_issues (id INTEGER PRIMARY KEY, event_id TEXT, scanned_book_id TEXT, sort_order INTEGER);
    CREATE TABLE canon_runs (id INTEGER PRIMARY KEY, title TEXT, parent_series TEXT);
    CREATE TABLE canon_run_issues (id INTEGER PRIMARY KEY, run_id INTEGER, scanned_book_id INTEGER, sort_order INTEGER);
    CREATE TABLE reading_lists (id INTEGER PRIMARY KEY, name TEXT, visibility TEXT);
    CREATE TABLE reading_list_entries (id INTEGER PRIMARY KEY, list_id INTEGER, sort_order REAL, entry_type TEXT, ref_id TEXT, unpacked INTEGER DEFAULT 0);
    CREATE TABLE list_issues (id INTEGER PRIMARY KEY, owner_kind TEXT, owner_id INTEGER, sort_order REAL, scanned_book_id TEXT);
    INSERT INTO scanned_series VALUES ('saga', 'image', '/c/saga', 'Saga', 2012, 3);
    INSERT INTO scanned_books VALUES ('s1', 'saga', '/c/saga/1', '1.cbz', '1', 1), ('s2', 'saga', '/c/saga/2', '2.cbz', '2', 2), ('s3', 'saga', '/c/saga/3', '3.cbz', '3', 3);
    INSERT INTO events VALUES ('ev', 'Crisis', 'DC', 1985, NULL); INSERT INTO event_issues (event_id, scanned_book_id, sort_order) VALUES ('ev', 's2', 1), ('ev', 'missing', 2);
    INSERT INTO canon_runs VALUES (7, 'The Saga run', 'Saga'); INSERT INTO canon_run_issues (run_id, scanned_book_id, sort_order) VALUES (7, 1, 1);
    INSERT INTO reading_lists VALUES (1, 'Best of Saga', 'public'), (2, 'Mine', 'private'), (3, 'Space operas', 'essential');
    INSERT INTO reading_list_entries (id, list_id, sort_order, entry_type, ref_id) VALUES (10, 1, 1, 'issue', NULL), (11, 1, 2, 'event', 'ev'), (12, 3, 1, 'section', NULL);
    INSERT INTO list_issues (owner_kind, owner_id, sort_order, scanned_book_id) VALUES ('reading_list_entry', 10, 1, 's3');
    INSERT INTO read_progress (book_id, user_id, completed) VALUES ('s1', 'ann', 1), ('s2', 'ann', 1), ('s1', 'bob', 1);`);
  let r = await call('bob', '/pool', 'POST', { comic: { kind: 'series', id: 'saga' }, pitch: 'Space opera with heart.' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.entry.type, r.body.entry.comic.label, r.body.entry.comic.sub, r.body.entry.comic.link, r.body.entry.comic.cover], ['comic', 'Series', '2012 · 3 issues', '/series/saga', '/api/series/saga/thumbnail']);
  assert.equal((await call('ann', '/pool', 'POST', { comic: { kind: 'series', id: 'saga' } })).body.error, 'bob nominated that already.');
  assert.equal((await call('ann', '/pool', 'POST', { comic: { kind: 'list', id: 2 } })).status, 404, 'a private list');
  r = await call('ann', '/pool', 'POST', { comic: { kind: 'list', id: 1 } });
  assert.deepEqual([r.body.entry.comic.label, r.body.entry.comic.count, r.body.entry.comic.link, r.body.entry.comic.cover], ['Reading list', 2, '/reading-lists/1', '/api/books/s3/thumbnail'], 'its own issue and the linked event’s owned one; the first issue’s cover');
  r = await call('ann', '/pool', 'POST', { comic: { kind: 'event', id: 'ev' } });
  assert.deepEqual([r.body.entry.comic.label, r.body.entry.comic.count, r.body.entry.comic.cover], ['Timeline event', 1, '/api/books/s2/thumbnail']);
  assert.equal((await call('root', '/pool', 'POST', { comic: { kind: 'run', id: 7 } })).body.entry.comic.title, 'The Saga run');
  assert.equal((await call('root', '/pool', 'POST', { comic: { kind: 'list', id: 3 } })).body.entry.comic.link, '/essentials/3');
  r = await call('ann', '/summary');
  assert.deepEqual(Object.keys(r.body.comics).sort(), ['event:ev', 'list:1', 'list:3', 'run:7', 'series:saga']);
  // Chosen by the host: progress counts issues.
  const saga = (await call('ann', '')).body.pool.find(e => e.comic?.kind === 'series').id;
  await call('root', '/rounds', 'POST', { method: 'host', poolId: saga });
  await call('ann', '/sharing', 'PUT', { mode: 'full' });
  await call('root', '/settings', 'PUT', { plan: true });
  await call('root', '/meetings', 'POST', { startsAt: '2026-12-10T12:00:00Z' });
  r = await call('bob', '');
  assert.equal(r.body.current.entry.title, 'Saga');
  const ann = r.body.progress.people.find(p => p.name === 'ann'), me = r.body.progress.people.find(p => p.mine);
  assert.deepEqual([ann.fraction, ann.issues, me.issues], [0.67, '2 of 3', '1 of 3']);
  assert.deepEqual([r.body.progress.plan.issuesPerDay, r.body.progress.plan.issuesLeft], [1, 2]);
  // Save offline (2026-12-06): the issues the library has, in order.
  r = await call('bob', `/pool/${saga}/issues`);
  assert.deepEqual(r.body.map(i => [i.id, i.title, i.issueNumber]), [['s1', 'Saga #1', '1'], ['s2', 'Saga #2', '2'], ['s3', 'Saga #3', '3']]);
  assert.equal((await call('bob', '/pool/nope/issues')).status, 404);
  void tick;
});

test('the Club Room: founding charter, volume and meeting number, ledger stamps, milestones, bookplates, a year ago', async t => {
  const { db, call, tick } = setup(t, { draws: [0, 0] });
  db.exec("UPDATE book_club_members SET added_at = '2026-12-01 10:00:00'");   // the test's clock is 2026-12-05 12:00
  let r = await call('ann', '');
  assert.deepEqual(r.body.room.charter.map(s => s.done), [true, false, false, false], 'ann, bob and root are members');
  await call('ann', '/pool', 'POST', { bookId: 'd' }); await call('bob', '/pool', 'POST', { bookId: 'h' }); await call('bob', '/pool', 'POST', { bookId: 'm' });
  await call('root', '/rounds', 'POST', { method: 'wheel' });
  const dune = (await call('ann', '')).body.current.id;
  const mid = (await call('root', '/meetings', 'POST', { startsAt: '2026-12-06T19:00:00Z' })).body.meeting.id;
  for (const u of ['ann', 'bob', 'root']) await call(u, `/meetings/${mid}/rsvp`, 'PUT', { answer: 'going' });
  r = await call('ann', '');
  assert.deepEqual(r.body.room.charter.map(s => s.done), [true, true, true, true]);
  assert.equal(r.body.room.meetingNumber, 1);
  for (const u of ['ann', 'bob', 'root']) db.prepare('INSERT INTO book_reading (user_id, book_id, fraction, finished) VALUES (?, ?, 1, 1)').run(u, 'd');
  await call('ann', `/reads/${dune}/rating`, 'PUT', { stars: 5, line: 'Spice!' });
  await call('bob', `/reads/${dune}/rating`, 'PUT', { stars: 4 });
  await call('root', `/reads/${dune}/rating`, 'PUT', { stars: 5 });
  tick(2 * 86400000);
  await call('root', `/reads/${dune}/finish`, 'POST');
  r = await call('ann', '');
  const room = r.body.room;
  assert.equal(room.charter, null, 'gone after the first meeting');
  assert.deepEqual([room.meetingNumber, room.held, room.reads, room.volume], [2, 1, 1, 1]);
  assert.deepEqual(room.stamps[dune].stamps, ['First read', 'Everyone finished']);
  const earned = room.milestones.filter(m => m.earned).map(m => m.key);
  assert.deepEqual(earned, ['first', 'everyone', 'house', 'stars']);
  assert.deepEqual(room.milestones.find(m => m.key === 'ten').have, 1);
  const ann = room.plates.find(p => p.id === 'ann');
  assert.deepEqual([ann.name, ann.reads, ann.finished, ann.chosen, ann.ratings], ['ann (you)', 1, 1, 1, 1]);
  assert.equal(ann.badge, 'Picks the winners');
  assert.equal(room.memory, null);
  // A year later, the same week: the memory card.
  tick(363 * 86400000);
  r = await call('ann', '');
  assert.equal(r.body.room.volume, 2);
  assert.deepEqual([r.body.room.memory.years, r.body.room.memory.title, r.body.room.memory.line.line], [1, 'Dune', 'Spice!']);
  assert.equal(r.body.room.milestones.find(m => m.key === 'year').earned, true);
});

test('half stars and did not read; finishing counts a rating; hosts nominate for a member and re-credit; history cleared or one read removed', async t => {
  const { db, call, tick, hostMark } = setup(t, { draws: [0, 0] });
  hostMark('ann');
  db.exec("UPDATE book_club_members SET added_at = '2026-12-01 10:00:00'");
  // A host nominates for bob (bob's own limit), then credits another to bob.
  assert.equal((await call('bob', '/pool', 'POST', { bookId: 'h', nominatedBy: 'ann' })).status, 403, 'only a host');
  let r = await call('ann', '/pool', 'POST', { bookId: 'd', nominatedBy: 'bob' });
  assert.equal(r.body.entry.nominatedBy.name, 'bob');
  const d = r.body.entry.id;
  r = await call('ann', '/pool', 'POST', { bookId: 'm' });
  const m = r.body.entry.id;
  await call('bob', `/pool/${m}/second`, 'POST');
  r = await call('ann', `/pool/${m}`, 'PUT', { nominatedBy: 'bob' });
  assert.deepEqual([r.body.entry.nominatedBy.name, r.body.entry.seconds.count], ['bob', 0], 'a second by the new nominator goes');
  assert.equal((await call('ann', `/pool/${m}`, 'PUT', { nominatedBy: 'dee' })).status, 400, 'not a member');
  assert.equal((await call('bob', `/pool/${m}`, 'PUT', { nominatedBy: 'ann' })).status, 403);
  // Read Dune: half stars, a "did not read".
  await call('ann', '/rounds', 'POST', { method: 'host', poolId: d });
  const dune = (await call('ann', '')).body.current.id;
  assert.equal((await call('ann', `/reads/${dune}/rating`, 'PUT', { stars: 3.25 })).status, 400);
  await call('ann', `/reads/${dune}/rating`, 'PUT', { stars: 3.5, line: 'Good.' });
  r = await call('bob', `/reads/${dune}/rating`, 'PUT', { dnr: true });
  assert.deepEqual([r.body.rating.average, r.body.rating.count, r.body.rating.dnr, r.body.rating.mine.dnr], [3.5, 1, ['you'], true]);
  await call('root', `/reads/${dune}/rating`, 'PUT', { stars: 4 });
  tick(86400000); await call('ann', `/reads/${dune}/finish`, 'POST');
  r = await call('ann', '');
  assert.deepEqual([r.body.room.stamps[dune].finished, r.body.room.stamps[dune].eligible], [2, 3], 'two rated it; bob did not read it');
  assert.deepEqual(r.body.past[0].rating.marks.map(x => [x.name, x.stars, x.dnr]), [['you', 3.5, false], ['bob', null, true], ['root', 4, false]]);
  // History: bob cannot; one read removed; then clear.
  assert.equal((await call('bob', '/history/clear', 'POST')).status, 403);
  assert.equal((await call('ann', `/reads/${dune}`, 'DELETE')).status, 200);
  r = await call('ann', '');
  assert.deepEqual([r.body.past.length, r.body.room.reads], [0, 0]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_club_ratings').get().n, 0);
  assert.equal((await call('ann', '/history/clear', 'POST')).body.cleared, 0);
});

test('history from before the page: added once when its book and accounts exist; the shelf copy becomes the read', async t => {
  const { db, call } = setup(t);
  const past = [{ key: 'seed_test', title: 'hyperion', metAt: '2026-11-23T00:00:00.000Z', nominatedBy: 'Cy', seconds: ['bob'],
    ratings: [['ann', 2], ['bob', 4], ['cy', 3.5], ['nobody', 5], ['dee', null]] }];
  await call('cy', '');   // nothing yet
  db.prepare("UPDATE users SET side = 'both' WHERE id = 'cy'").run();
  await call('ann', '/pool', 'POST', { bookId: 'h', pitch: 'Pilgrims.' });
  const { registerClub } = require('./club');
  const express = require('express');
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  for (let i = 0; i < 2; i++) registerClub({ app: express(), db, getSetting, setSetting, seedPast: past, cardsFor: () => [], requireAuth: (q, s, n) => n() });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_club_reads WHERE status = 'done'").get().n, 1, 'once');
  const r = await call('ann', '');
  assert.equal(r.body.pool.length, 0, 'the shelf copy became the read');
  const read = r.body.past[0];
  assert.deepEqual([read.entry.nominatedBy.name, read.entry.seconds.names, read.metAt], ['cy', ['bob'], '2026-11-23T00:00:00.000Z']);
  assert.deepEqual([read.rating.average, read.rating.count, read.rating.dnr], [3.2, 3, ['dee']]);
  assert.ok(r.body.members.some(m => m.name === 'dee') && r.body.members.some(m => m.name === 'cy'), 'the raters are members');
  assert.equal(r.body.room.founded, '2026-10-24T00:00:00.000Z');
});
