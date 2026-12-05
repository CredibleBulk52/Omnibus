'use strict';
// The bookseller (bookseller.js, 2026-12-05): his prompt, tools, routing, links and cards, limits and tours.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { initShelvesSchema } = require('./shelfRoutes');
const { createBookseller } = require('./bookseller');
const { systemPrompt } = require('./booksellerPersona');

function setup({ settings = {}, story = undefined } = {}) {
  const db = new Database(':memory:'); initBooksSchema(db); initShelvesSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, fraction REAL, finished INTEGER, updated_at TEXT, finished_at TEXT, PRIMARY KEY (user_id, book_id));
    INSERT INTO books (id, title, sort_title, first_published, description) VALUES ('d1', 'Dune', 'dune', 1965, '<p>Arrakis.</p>'), ('d2', 'Dune Messiah', 'dune messiah', 1969, NULL);
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d1', 'fh', 'author', 0), ('d2', 'fh', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('sd', 'Dune');
    INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('d1', 'sd', '1', 1), ('d2', 'sd', '2', 2);
    INSERT INTO book_reading VALUES ('ann', 'd1', 1, 1, '2026-12-01', '2026-12-01');`);
  const logs = [];
  const B = createBookseller({ db, getSetting: k => settings[k] ?? null, logger: { info: (...a) => logs.push(a), warn: () => {}, error: () => {} }, ai: {},
    modelFor: t => (t === 'quick_answer' ? 'quick-model' : 'long-model'), dataDir: os.tmpdir(),
    webLookup: { lookup: async q => ({ notes: `notes for ${q}`, sources: [{ url: 'https://example.org/a', title: 'A' }] }) },
    hardcover: { search: async ({ title }) => (title === 'The Name of the Wind' ? [{ title: 'The Name of the Wind', authors: [{ name: 'Patrick Rothfuss' }], popularity: 9000, coverUrl: 'https://img/notw.jpg',
      description: '<p>Kvothe tells his story.</p>', url: 'https://hardcover.app/books/notw', series: [{ name: 'The Kingkiller Chronicle', position: '1' }], subjects: ['Fantasy'], raw: { search: { moods: ['adventurous'] } } }] : []) },
    discover: { search: (lib, user, q) => ({ total: 1, items: q === 'cozy' ? [{ key: 'tmc|osman', title: 'The Thursday Murder Club', authors: ['Richard Osman'], cover: 'https://img/tmc.jpg', weeks: 3, moods: ['cozy', 'funny'] }] : [] }) },
    story,
    callModel: async (body, meta) => { calls.push({ body, meta }); const r = script.shift(); return typeof r === 'function' ? r(body) : r; } });
  return { db, B, logs };
}
let calls = [], script = [];
const toolUse = (name, input, id = `t${Math.random()}`) => ({ content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 100, output_tokens: 20 } });

test('his character: the name, react-first, catchphrases, the reader\'s page, and the tools for each route', () => {
  const quick = systemPrompt({ name: 'Mortimer Vellum', role: 'quick' });
  assert.match(quick, /You are Mortimer Vellum/);
  assert.match(quick, /React before you answer/);
  assert.match(quick, /"Sigh… very well\."/);
  assert.match(quick, /"Well, actually…"/);
  assert.match(quick, /hand_off/);
  assert.match(quick, /web_lookup/);
  const long = systemPrompt({ name: 'Mortimer Vellum', role: 'long' });
  assert.match(long, /up to about 600 words/);
  assert.match(long, /web_search/);
  assert.doesNotMatch(long, /- hand_off/);
});

test('a question: tools run against the library, links only to real ids, cards only for keys a tool returned', async () => {
  const { B } = setup();
  calls = []; script = [
    toolUse('library_search', { query: 'dune' }),
    toolUse('find_book', { title: 'The Name of the Wind', author: 'Patrick Rothfuss' }),
    { content: [{ type: 'tool_use', id: 'r', name: 'respond', input: { answer: '## Hm.\nYou finished Dune. Read Dune Messiah next, or Rothfuss.',
      refs: [{ type: 'book', id: 'd2' }, { type: 'book', id: 'nope' }, { type: 'series', id: 'sd' }], picks: ['name of the wind|rothfuss', 'made-up|key'] } }], usage: { input_tokens: 50, output_tokens: 80 } },
  ];
  const out = await B.converse({ messages: [{ role: 'user', content: 'What should I read next?' }], context: { page: 'book', bookId: 'd1' }, userId: 'ann' });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.model, 'quick-model');
  assert.equal(calls[0].meta.task, 'quick_answer');
  const q = calls[0].body.messages.at(-1).content;
  assert.match(q, /PAGE: the reader has a book's page open: "Dune" by Frank Herbert \(1965\) \[book_id d1\]; they have finished it/);
  assert.match(q, /your first sentence is your reaction/);
  assert.ok(calls[0].body.tools.some(t => t.name === 'web_lookup') && calls[0].body.tools.some(t => t.name === 'hand_off'));
  assert.ok(!calls[0].body.tools.some(t => t.type === 'web_search_20250305'), 'Quick Answers has a lookup, not web search');
  const searched = JSON.parse(calls[1].body.messages.at(-1).content[0].content);
  assert.deepEqual(searched.find(h => h.id === 'd1'), { type: 'book', id: 'd1', label: 'Dune', about: 'Frank Herbert · Dune #1 · 1965', reader: 'finished' });
  assert.deepEqual(out.reply.refs.map(r => [r.type, r.id, r.url]), [['book', 'd2', '/books/book/d2'], ['series', 'sd', '/books/series/sd']]);
  assert.deepEqual(out.reply.picks.map(p => [p.title, p.cover, p.link]), [['The Name of the Wind', 'https://img/notw.jpg', 'https://hardcover.app/books/notw']]);
  assert.equal(out.reply.answer.startsWith('Hm.'), true, 'no markdown headings');
  assert.equal(out.kind, 'books-quick');
});

test('a big question is handed to Long Answers, who may search the web; Quick\'s lookup is used once', async () => {
  const { B } = setup();
  calls = []; script = [
    toolUse('web_lookup', { question: 'Is the third Kingkiller book out?' }),
    toolUse('hand_off', { reason: 'a whole series explained' }),
    body => ({ content: [{ type: 'tool_use', id: 'r', name: 'respond', input: { answer: 'Well, actually… a long answer.' } }],
      usage: { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: 2 } } }),
  ];
  const out = await B.converse({ messages: [{ role: 'user', content: 'Explain the whole Cosmere and how to read it.' }], context: { page: 'home' }, userId: 'ann' });
  assert.ok(!calls[1].body.tools.some(t => t.name === 'web_lookup'), 'one lookup per question');
  assert.equal(calls[2].body.model, 'long-model');
  assert.equal(calls[2].meta.task, 'long_answer');
  assert.ok(calls[2].body.tools.some(t => t.type === 'web_search_20250305' && t.max_uses === 3));
  assert.ok(!calls[2].body.tools.some(t => t.name === 'hand_off'));
  assert.equal(calls[2].body.messages.length, 1, 'Long Answers starts from the question');
  assert.match(calls[2].body.system[0].text, /up to about 600 words/);
  assert.deepEqual([out.reply.route, out.kind, out.escalated, out.usage.web_searches], ['long', 'books-long', 1, 2]);
  assert.deepEqual(out.reply.sources, [{ url: 'https://example.org/a', title: 'A' }]);
});

test('Discover\'s books come back as cards; picks named earlier stay usable', async () => {
  const { B } = setup();
  calls = []; script = [toolUse('discover_search', { query: 'cozy' }), toolUse('respond', { answer: 'Sigh… very well. The Thursday Murder Club.', picks: ['tmc|osman'] })];
  const out = await B.converse({ messages: [{ role: 'user', content: 'Something cozy?' }], context: { page: 'discover' }, userId: 'ann' });
  const found = JSON.parse(calls[1].body.messages.at(-1).content[0].content);
  assert.deepEqual(found.books[0], { key: 'tmc|osman', title: 'The Thursday Murder Club', authors: 'Richard Osman', why: 'NYT #1 for 3 weeks', moods: ['cozy', 'funny'] });
  assert.deepEqual(out.reply.picks.map(p => p.key), ['tmc|osman']);
  calls = []; script = [toolUse('respond', { answer: 'That one again.', picks: ['tmc|osman'] })];
  const again = await B.converse({ messages: [{ role: 'user', content: 'Something cozy?' }, { role: 'assistant', content: 'The Thursday Murder Club.', picks: out.reply.picks },
    { role: 'user', content: 'Tell me more about it' }], context: {}, userId: 'ann' });
  assert.deepEqual(again.reply.picks.map(p => p.title), ['The Thursday Murder Club']);
  assert.match(calls[0].body.messages[1].content, /Earlier answer linked: The Thursday Murder Club \(not in the library\)/);
});

test('catchphrases are paced: due after two answers without one, resting after one', async () => {
  const { B } = setup();
  const say = async answer => { calls = []; script = [toolUse('respond', { answer })]; await B.converse({ messages: [{ role: 'user', content: 'Hello there, books?' }], userId: 'bo' }); };
  await say('Regrettably, a perfectly ordinary answer about a perfectly ordinary novel.');
  await say('Another plain answer, delivered without any flourish whatsoever, as required.');
  assert.match(B.recentNote('bo'), /Catchphrase: due/);
  await say('Sigh… very well. Here is the beach read you did not deserve, delivered anyway.');
  assert.match(B.recentNote('bo'), /leave both out of this one/);
});

test('the chat: a page tour is cached for everyone on that kind of page; the day\'s limit; switched off', async () => {
  const { B, db } = setup({ settings: { assistant_daily_limit: '2' } });
  calls = []; script = [toolUse('respond', { answer: 'Discover. The books you lack, arranged so that even you can find them.' })];
  const tour = { messages: [{ role: 'user', content: 'How do I use this page?' }], context: { page: 'discover' }, userId: 'ann', isAdminUser: false };
  const a = await B.chat(tour);
  assert.equal(a.status, 200);
  assert.match(calls[0].body.messages[0].content, /PAGE GUIDE \(accurate description of Omnibus/);
  assert.match(calls[0].body.messages[0].content, /Mood and Genre menus/);
  assert.ok(!calls[0].body.tools.some(t => t.name === 'hand_off'));
  const b = await B.chat({ ...tour, userId: 'bo' });
  assert.deepEqual([b.status, b.body.cached, calls.length], [200, true, 1]);
  script = [toolUse('respond', { answer: 'One.' }), toolUse('respond', { answer: 'Two.' })];
  await B.chat({ messages: [{ role: 'user', content: 'q1' }], context: {}, userId: 'cy' });
  await B.chat({ messages: [{ role: 'user', content: 'q2' }], context: {}, userId: 'cy' });
  const c = await B.chat({ messages: [{ role: 'user', content: 'q3' }], context: {}, userId: 'cy' });
  assert.equal(c.status, 429);
  script.push(toolUse('respond', { answer: 'Admins ask freely.' }));
  assert.equal((await B.chat({ messages: [{ role: 'user', content: 'q3' }], context: {}, userId: 'cy', isAdminUser: true })).status, 200, 'admins are not limited');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE kind = 'books-quick'").get().n, 3);
  const off = setup({ settings: { books_assistant_enabled: 'false' } });
  assert.equal((await off.B.chat({ messages: [{ role: 'user', content: 'hi' }], context: {}, userId: 'ann' })).status, 403);
});

test('his tools: book details with reading time and progress, the series in order, the reader\'s history', () => {
  const { B, db } = setup();
  db.prepare("UPDATE books SET word_count = 188000 WHERE id = 'd1'").run();
  const st = { userId: 'ann', picks: new Map() };
  const d = B.runTool('book_details', { book_id: 'd1' }, st);
  assert.deepEqual([d.title, d.series.number, d.length, d.reader, d.description], ['Dune', '1', '188,000 words, about 12.5 hours to read', 'finished', 'Arrakis.']);
  assert.deepEqual(B.runTool('series_books', { series_id: 'sd' }, st).books.map(b => [b.number, b.title, b.reader || null]), [['1', 'Dune', 'finished'], ['2', 'Dune Messiah', null]]);
  const h = B.runTool('reading_history', {}, st);
  assert.deepEqual(h.finished.map(b => b.title), ['Dune']);
  assert.equal(B.runTool('book_details', { book_id: 'zzz' }, st).error, 'No such book in the library.');
});

test('in the reader: the page line with the place and a selected passage; the story tools stop at the place; Full recap goes to Long Answers', async () => {
  const asked = [];
  const story = {
    storySoFar: async (id, o) => { asked.push(['story', id, o]); return { through: '40% of the text', parts: [{ part: 'Chapter One', notes: 'Paul arrives on Arrakis.' }], latest_pages: 'The sand moved.', written_now: 2 }; },
    passages: async (id, query, o) => { asked.push(['passages', id, query, o]); return { query, mentions_so_far: 3, passages: [] }; },
    progressOf: () => null,
  };
  const { B } = setup({ story });
  const ctx = { page: 'reader', bookId: 'd1', fraction: '0.4', chapter: 'Book One', format: 'epub', pageText: 'The sand moved beneath', quote: 'the Kwisatz Haderach' };
  assert.equal(B.pageLine(ctx, 'ann'), 'PAGE: the reader is reading "Dune" by Frank Herbert (1965) [book_id d1] in the reader, 40% through, in "Book One". Nothing past their place. story_so_far and passages default to this book and stop at their place.'
    + '\nSELECTED PASSAGE (the reader selected this text and asks about it): "the Kwisatz Haderach"');
  calls = []; script = [toolUse('passages', { query: 'Kwisatz Haderach' }), toolUse('story_so_far', {}), toolUse('respond', { answer: 'Hm. A prophecy, as far as you have read.' })];
  await B.converse({ messages: [{ role: 'user', content: 'Who is this?' }], context: ctx, userId: 'ann' });
  assert.ok(calls[0].body.tools.some(t => t.name === 'story_so_far') && calls[0].body.tools.some(t => t.name === 'passages'));
  assert.deepEqual(asked[0], ['passages', 'd1', 'Kwisatz Haderach', { format: 'epub', pageText: 'The sand moved beneath', fraction: 0.4 }]);
  assert.deepEqual(asked[1][2], { format: 'epub', pageText: 'The sand moved beneath', fraction: 0.4, userId: 'ann', title: 'Dune' });
  assert.match(calls[2].body.messages.at(-1).content[0].content, /Paul arrives on Arrakis/);
  // Another book: the whole of it when finished; a book not started needs whole: true.
  const st = { userId: 'ann', picks: new Map(), context: ctx };
  await B.storyTool('story_so_far', { book_id: 'd1' }, { ...st, context: {} });
  assert.deepEqual(asked.at(-1)[2], { whole: true, userId: 'ann', title: 'Dune' }, 'Dune is finished');
  assert.match((await B.storyTool('story_so_far', { book_id: 'd2' }, { ...st, context: {} })).note, /has not started "Dune Messiah"/);
  // Full recap: Long Answers from the start.
  calls = []; script = [toolUse('respond', { answer: 'Sigh… very well. The whole of it, then.' })];
  const out = await B.converse({ messages: [{ role: 'user', content: 'Full recap' }], context: ctx, userId: 'ann' });
  assert.deepEqual([calls[0].body.model, calls[0].meta.task, out.kind], ['long-model', 'long_answer', 'books-long']);
  assert.match(calls[0].body.system[0].text, /a full recap of the story so far may run to about 900/);
  assert.match(calls[0].body.system[0].text, /IN THE READER/);
});
