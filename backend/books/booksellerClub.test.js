'use strict';
// Mortimer's discussion questions for the book club (booksellerClub.js, 2026-12-05; claude/BOOKS_CLUB_PLAN.md stage 2).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createClubQuestions } = require('./booksellerClub');

function setup({ story, answer }) {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, description, first_published) VALUES ('d', 'Dune', 'dune', '<p>Desert planet.</p>', '1965');
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert'); INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d', 'fh', 'author', 0);`);
  const calls = [];
  const Q = createClubQuestions({ db, story, cfg: () => ({ name: 'Mortimer Vellum', longModel: 'long-model' }),
    callModel: async (body, meta) => { calls.push({ body, meta }); return { content: [{ type: 'tool_use', id: 'q', name: 'questions', input: answer }], usage: { input_tokens: 5, output_tokens: 5 } }; } });
  return { Q, calls };
}

test('from the whole book\'s notes: questions kept, blanks dropped; Long Answers, no web search', async () => {
  const story = { storySoFar: async (id, o) => { assert.equal(o.whole, true); return { parts: [{ part: 'Book One', notes: 'Paul arrives on Arrakis.' }, { part: 'Book Two', notes: 'The desert.' }] }; } };
  const { Q, calls } = setup({ story, answer: { intro: 'Sigh… very well.', questions: [{ question: 'Was Paul a hero?', about: 'Characters' }, { question: '' }, { question: 'What does the spice stand for?' }, { question: 'Why does Jessica disobey?' }] } });
  const out = await Q.write({ bookId: 'd', userId: 'root' });
  assert.equal(out.status, 200);
  assert.equal(out.body.from, 'text');
  assert.equal(out.body.questions.length, 3);
  assert.equal(calls[0].meta.task, 'long_answer');
  assert.ok(!calls[0].body.tools.some(t => t.type === 'web_search_20250305'));
  assert.match(calls[0].body.messages[0].content, /NOTES ON EACH PART[\s\S]*Book One: Paul arrives on Arrakis/);
  assert.match(calls[0].body.messages[0].content, /DESCRIPTION: Desert planet\./);
});

test('when the text cannot be read: from the description, and said so; too few questions is an error', async () => {
  const story = { storySoFar: async () => ({ error: 'This book has no ebook file Omnibus can read.' }) };
  let { Q, calls } = setup({ story, answer: { intro: 'Hm.', questions: [{ question: 'A?' }, { question: 'B?' }, { question: 'C?' }] } });
  let out = await Q.write({ bookId: 'd' });
  assert.equal(out.body.from, 'description');
  assert.match(calls[0].body.messages[0].content, /could not be read/);
  ({ Q } = setup({ story: null, answer: { intro: 'Hm.', questions: [{ question: 'Only one?' }] } }));
  out = await Q.write({ bookId: 'd' });
  assert.equal(out.status, 502);
});
