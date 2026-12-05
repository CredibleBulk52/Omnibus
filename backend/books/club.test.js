'use strict';
// The book club (club.js, 2026-12-05; claude/BOOKS_CLUB_PLAN.md stage 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerClub, icsOf } = require('./club');

function setup(t, { draws = [] } = {}) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT, side TEXT NOT NULL DEFAULT 'both', limit_books INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE user_libraries (user_id TEXT, side TEXT, library_id TEXT);
    INSERT INTO users (id, username, role) VALUES ('ann', 'ann', 'user'), ('bob', 'bob', 'user'), ('cy', 'cy', 'user'), ('root', 'root', 'admin');
    UPDATE users SET side = 'comics' WHERE id = 'cy';
    INSERT INTO books (id, title, sort_title, library_id) VALUES ('d', 'Dune', 'dune', 'fic'), ('h', 'Hyperion', 'hyperion', 'fic'), ('k', 'Kant', 'kant', 'non'), ('m', 'Middlemarch', 'middlemarch', 'fic');
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert'), ('rg', 'Robert Graves');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d', 'fh', 'author', 0);`);
  const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  const app = express(); app.use(express.json());
  const roles = { ann: 'user', bob: 'user', cy: 'user', root: 'admin' };
  let clock = Date.parse('2026-12-05T12:00:00Z');
  const queue = [...draws];
  registerClub({ app, db, getSetting, setSetting, cardsFor: ids => ids.map(id => ({ id, title: db.prepare('SELECT title FROM books WHERE id = ?').get(id)?.title, authors: [] })).filter(c => c.title),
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

test('members: every Books user unless they leave; the pool: a pitch, one each, a limit, no twice; a book the library lacks arrives', async t => {
  const { db, call } = setup(t);
  let r = await call('ann', '');
  assert.deepEqual(r.body.members.map(m => m.name), ['ann', 'bob', 'root'], 'cy is Comics only');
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
  // Put a pick back (no meeting yet).
  await call('ann', `/reads/${r.body.current.id}/undo`, 'POST');
  r = await call('ann', '');
  assert.equal(r.body.current, null); assert.ok(r.body.pool.some(e => e.title === 'Dune'));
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
