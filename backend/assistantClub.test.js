'use strict';
// Comic Book Guy's discussion questions for the book club (assistantClub.js, 2026-12-05).
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { createCbgClubQuestions } = require('./assistantClub');

function setup(reply) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE scanned_series (id TEXT PRIMARY KEY, name TEXT, year INTEGER);
    CREATE TABLE scanned_books (id TEXT PRIMARY KEY, series_id TEXT, issue_number TEXT, title TEXT, comicinfo TEXT);
    CREATE TABLE ai_usage (id INTEGER PRIMARY KEY, user_id TEXT, day TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, model_calls INTEGER, kind TEXT, ok INTEGER);`);
  db.prepare('INSERT INTO scanned_series VALUES (?,?,?)').run('s1', 'Watchmen', 1986);
  db.prepare('INSERT INTO scanned_books VALUES (?,?,?,?,?)').run('b1', 's1', '1', null, '<ComicInfo><Title>At Midnight, All the Agents</Title><Writer>Alan Moore</Writer><Summary>Rorschach investigates.</Summary></ComicInfo>');
  db.prepare('INSERT INTO scanned_books VALUES (?,?,?,?,?)').run('b2', 's1', '2', 'Absent Friends', '');
  const calls = [];
  const recaps = { synopses: { stored: id => (id === 'b2' ? { status: 'ok', notes: JSON.stringify([{ what: 'The Comedian is buried.' }]) } : null) } };
  const callModel = async (body, meta) => { calls.push({ body, meta }); return reply; };
  const cfg = () => ({ name: 'Comic Book Guy', longModel: 'test-long' });
  return { db, calls, q: createCbgClubQuestions({ db, callModel, cfg, recaps, today: () => '2026-12-05' }) };
}
const good = { usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'tool_use', id: 't1', name: 'questions', input: {
  intro: 'Best. Maxi-series. Ever.', questions: [1, 2, 3, 4, 5].map(i => ({ question: `Question ${i}?`, about: 'Themes' })) } }] };

test('a comic read: grounded in its issues, notes where kept; signed by him; spending, not a question', async () => {
  const { db, calls, q } = setup(good);
  const out = await q.write({ title: 'Watchmen', comic: { kind: 'series', id: 's1', title: 'Watchmen', label: 'Series', sub: 'DC', issues: ['b1', 'b2'] }, userId: 'u1' });
  assert.equal(out.status, 200);
  assert.equal(out.body.by, 'cbg'); assert.equal(out.body.byName, 'Comic Book Guy'); assert.equal(out.body.from, 'text');
  assert.equal(out.body.questions.length, 5);
  const text = calls[0].body.messages[0].content;
  assert.match(text, /Watchmen \(1986\) #1 "At Midnight, All the Agents"; written by Alan Moore/);
  assert.match(text, /Summary: Rorschach investigates\./);
  assert.match(text, /What happens: The Comedian is buried\./);
  assert.match(calls[0].body.system[0].text, /in your voice/);
  assert.equal(calls[0].meta.source, 'cbg-club');
  assert.equal(db.prepare("SELECT kind FROM ai_usage").get().kind, 'cbg-club');
});

test('no usable questions: an error, nothing kept', async () => {
  const { q } = setup({ content: [{ type: 'text', text: 'Hmm.' }] });
  const out = await q.write({ title: 'Watchmen', comic: { kind: 'series', id: 's1', title: 'Watchmen', issues: ['b1'] } });
  assert.equal(out.status, 502);
});
