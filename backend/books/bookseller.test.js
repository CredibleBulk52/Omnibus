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

// A message's text (the end of the conversation is sent as blocks, cache-marked, 2026-12-06).
const txt = c => (typeof c === 'string' ? c : c.map(b => b.text ?? b.content ?? '').join(''));
function setup({ settings = {}, story = undefined } = {}) {
  const db = new Database(':memory:'); initBooksSchema(db); initShelvesSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, fraction REAL, finished INTEGER, updated_at TEXT, finished_at TEXT, PRIMARY KEY (user_id, book_id));
    INSERT INTO books (id, title, sort_title, first_published, description) VALUES ('d1', 'Dune', 'dune', 1965, '<p>Arrakis.</p>'), ('d2', 'Dune Messiah', 'dune messiah', 1969, NULL);
    INSERT INTO book_people (id, name) VALUES ('fh', 'Frank Herbert');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('d1', 'fh', 'author', 0), ('d2', 'fh', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('sd', 'Dune');
    INSERT INTO book_series_entries (book_id, series_id, position, sort) VALUES ('d1', 'sd', '1', 1), ('d2', 'sd', '2', 2);
    INSERT INTO book_reading (user_id, book_id, fraction, finished, updated_at, finished_at) VALUES ('ann', 'd1', 1, 1, '2026-12-01', '2026-12-01');`);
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
  const q = txt(calls[0].body.messages.at(-1).content);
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
  assert.match(txt(calls[0].body.messages[1].content), /Earlier answer linked: The Thursday Murder Club \(not in the library\)/);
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
  assert.match(txt(calls[0].body.messages[0].content), /PAGE GUIDE \(accurate description of Omnibus/);
  assert.match(txt(calls[0].body.messages[0].content), /Mood and Genre menus/);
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
  const { B, db } = setup({ story });
  db.prepare("INSERT INTO book_copies (id, book_id, format, path) VALUES ('e-d1', 'd1', 'epub', '/books/dune.epub'), ('e-d2', 'd2', 'epub', '/books/messiah.epub')").run();
  const ctx = { page: 'reader', bookId: 'd1', fraction: '0.4', chapter: 'Book One', format: 'epub', pageText: 'The sand moved beneath', quote: 'the Kwisatz Haderach' };
  assert.equal(B.pageLine(ctx, 'ann'), 'PAGE: the reader is reading "Dune" by Frank Herbert (1965) [book_id d1] in the reader, 40% through, in "Book One". Nothing past their place. story_so_far, story_detail and passages default to this book and stop at their place.'
    + '\nON THE PAGE NOW (the text on the reader\'s screen): "The sand moved beneath"'
    + '\nSELECTED PASSAGE (the reader selected this text and asks about it): "the Kwisatz Haderach"');
  calls = []; script = [toolUse('passages', { query: 'Kwisatz Haderach' }), toolUse('story_so_far', {}), toolUse('respond', { answer: 'Hm. A prophecy, as far as you have read.' })];
  await B.converse({ messages: [{ role: 'user', content: 'Who is this?' }], context: ctx, userId: 'ann' });
  assert.ok(calls[0].body.tools.some(t => t.name === 'story_so_far') && calls[0].body.tools.some(t => t.name === 'passages'));
  assert.deepEqual(asked[0], ['passages', 'd1', 'Kwisatz Haderach', { format: 'epub', pageText: 'The sand moved beneath', fraction: 0.4, chapter: { label: 'Book One' } }]);
  assert.deepEqual(asked[1][2], { format: 'epub', pageText: 'The sand moved beneath', fraction: 0.4, chapter: { label: 'Book One' }, userId: 'ann', title: 'Dune' });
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

test('the library by kind: genre, period, place and words; books like a library book; first answers get a catchphrase', () => {
  const { B, db } = setup();
  db.exec(`CREATE TABLE IF NOT EXISTS book_class (book_id TEXT PRIMARY KEY, kind TEXT, home TEXT, shelf TEXT, second TEXT, second_shelf TEXT, tags TEXT DEFAULT '[]', period TEXT, form TEXT, audience TEXT,
      main_place TEXT, second_place TEXT, regions TEXT DEFAULT '[]', source TEXT, answer_id INTEGER, run_id TEXT, confidence TEXT, updated_at TEXT, shelves TEXT DEFAULT '[]');
    INSERT INTO books (id, title, sort_title, first_published, description, genres) VALUES ('ic', 'I, Claudius', 'i claudius', 1934, 'Claudius survives the intrigues of Augustus and Tiberius in imperial Rome.', '["Historical Fiction"]'),
      ('fm', 'The First Man in Rome', 'first man in rome', 1990, 'Marius and Sulla in Republican Rome.', '["Historical Fiction"]'), ('wh', 'Wolf Hall', 'wolf hall', 2009, 'Thomas Cromwell.', '["Historical Fiction"]');
    INSERT INTO book_class (book_id, kind, home, tags, period, source) VALUES ('ic', 'fiction', 'Historical Fiction', '["Classics"]', 'Ancient', 'classifier'), ('fm', 'fiction', 'Historical Fiction', '["War"]', 'Ancient', 'classifier'),
      ('wh', 'fiction', 'Historical Fiction', '[]', 'Early modern', 'classifier'), ('d1', 'fiction', 'Science Fiction', '[]', NULL, 'classifier');
    UPDATE book_class SET shelves = json_array(json_object('subject', home, 'shelf', NULL));`);
  const { createBookseller } = require('./bookseller');
  const B2 = createBookseller({ db, getSetting: () => null, logger: null, ai: {}, modelFor: () => 'm', dataDir: os.tmpdir() });
  const st = { userId: 'ann', picks: new Map() };
  assert.deepEqual(B2.runTool('library_browse', { genre: 'historical fiction', period: 'ancient' }, st).books.map(b => b.title).sort(), ['I, Claudius', 'The First Man in Rome']);
  assert.deepEqual(B2.runTool('library_browse', { words: 'Rome' }, st).books.map(b => b.title).sort(), ['I, Claudius', 'The First Man in Rome']);
  assert.deepEqual(B2.runTool('library_browse', { place: 'Rome', genre: 'Historical' }, st).books.map(b => b.book_id).sort(), ['fm', 'ic']);
  const none = B2.runTool('library_browse', { genre: 'Westerns' }, st);
  assert.equal(none.total, 0);
  assert.ok(none.genres.includes('Historical Fiction (3)'));
  const l = B2.runTool('library_like', { book_id: 'fm' }, st);
  assert.deepEqual(l.books.map(b => [b.title, b.shared]), [['I, Claudius', 'Historical Fiction, Ancient'], ['Wolf Hall', 'Historical Fiction']]);
  assert.match(B.recentNote('a-new-reader'), /Catchphrase: due\. This is your first answer to this reader.*must include one/s);
});

test('a proposed shelf: library books that exist and books it lacks by tool keys only; earlier shelves go back with the history', async () => {
  const { B } = setup();
  calls = []; script = [
    toolUse('find_book', { title: 'The Name of the Wind', author: 'Patrick Rothfuss' }),
    toolUse('respond', { answer: 'Sigh… very well. A shelf.', shelf: { name: 'Desert and Song', description: 'Sand, then music.', books: [{ book_id: 'd1' }, { book_id: 'zzz' }, { key: 'name of the wind|rothfuss' }, { key: 'made|up' }, { book_id: 'd1' }] } }),
  ];
  const out = await B.converse({ messages: [{ role: 'user', content: 'Make me a shelf' }], context: {}, userId: 'ann' });
  const sh = out.reply.proposed_shelf;
  assert.equal(sh.name, 'Desert and Song');
  assert.deepEqual(sh.entries.map(e => [e.type, e.id || e.key, e.title]), [['book', 'd1', 'Dune'], ['wanted', 'name of the wind|rothfuss', 'The Name of the Wind']]);
  assert.deepEqual(sh.entries[0].authors, ['Frank Herbert']);
  calls = []; script = [toolUse('respond', { answer: 'Hm.' })];
  await B.converse({ messages: [{ role: 'user', content: 'Make me a shelf' }, { role: 'assistant', content: 'A shelf.', shelf: ['Dune [book_id d1]', 'The Name of the Wind (not in the library) [key name of the wind|rothfuss]'] },
    { role: 'user', content: 'Add one more' }], context: {}, userId: 'ann' });
  assert.match(txt(calls[0].body.messages[1].content), /\[Earlier answer proposed a shelf: Dune \[book_id d1\]; The Name of the Wind \(not in the library\)/);
  // One book is not a shelf.
  calls = []; script = [toolUse('respond', { answer: 'Hm.', shelf: { name: 'Lonely', books: [{ book_id: 'd1' }] } })];
  assert.equal((await B.converse({ messages: [{ role: 'user', content: 'A shelf' }], context: {}, userId: 'ann' })).reply.proposed_shelf, null);
});

test('a followed card on Downloads: the page line names it and followed_books reads its list', () => {
  const { db } = setup();
  db.exec(`CREATE TABLE book_download_follows (id TEXT PRIMARY KEY, kind TEXT, external TEXT, name TEXT, future INTEGER, since TEXT, checked INTEGER, due INTEGER, error TEXT, language TEXT);
    INSERT INTO book_download_follows VALUES ('f1', 'series', 'x', 'The Wheel of Time', 1, '', 1, 0, NULL, NULL);`);
  const monitor = { membersOf: () => [
    { title: 'The Eye of the World', position: 1, authors: ['Robert Jordan'], owned: 'b1' },
    { title: 'The Shadow Rising', position: 4, authors: ['Robert Jordan'], owned: null },
    { title: 'Snow', position: null, authors: ['Robert Jordan'], owned: null, status: 'wanted' },
    { title: 'The Wheel of Time Companion', position: null, owned: null, extra: 'Companion book' }] };
  const B2 = createBookseller({ db, getSetting: () => null, logger: null, ai: {}, modelFor: () => 'm', dataDir: os.tmpdir(), monitor });
  assert.equal(B2.pageLine({ page: 'downloads', followId: 'f1' }, 'ann'), 'PAGE: the reader is on Downloads with the card of the followed series "The Wheel of Time" open [follow_id f1]: 4 books listed (1 in the library, 1 on Wanted, 0 upcoming, 1 missing, 1 set aside as extras). "This" and "these" mean that list: followed_books gives it.');
  const st = { userId: 'ann', canDownload: true, picks: new Map() };
  const v = B2.runTool('followed_books', { name: 'wheel of time' }, st);
  assert.deepEqual(v.books.map(b => [b.number ?? null, b.title, b.state]), [[1, 'The Eye of the World', 'in the library'], [4, 'The Shadow Rising', 'missing'], [null, 'Snow', 'on Wanted (wanted)'],
    [null, 'The Wheel of Time Companion', 'set aside as an extra: Companion book']]);
  assert.equal(v.books[0].book_id, 'b1');
  assert.match(B2.runTool('followed_books', { follow_id: 'f1' }, { ...st, canDownload: false }).note, /not available/);
});

test('recap notes and second opinions count in the month\'s budget, not as questions', () => {
  const { B, db } = setup();
  const day = new Date().toISOString().slice(0, 10);
  db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, kind, ok) VALUES ('ann', ?, 'm', 5000, 300, 'books-notes', 1), ('ann', ?, 'm', 10, 10, 'books-quick', 1), ('ann', ?, 'm', 10, 10, 'books-review', 1)`).run(day, day, day);
  assert.equal(B.usedToday('ann'), 1);
});

test('listening, the page, notes, fewer tools in a book, the conversation cached, a full recap kept (2026-12-06)', async () => {
  const asked = [];
  const story = {
    storySoFar: async (id, o) => { asked.push(['story', id, o]); return { through: '20%', parts: [] }; },
    storyDetail: async (id, ch, o) => { asked.push(['detail', id, ch, o]); return { chapters: ch, parts: [{ part: 'Chapter 4', notes: 'The trial.' }] }; },
    passages: async () => ({ mentions_so_far: 0, passages: [] }),
    placeOf: async (id, o) => ({ key: 'c:1:toc', part: Math.floor((o.fraction || 0) * 10) }),
    progressOf: () => null,
  };
  const { B, db } = setup({ story });
  db.prepare("INSERT INTO book_copies (id, book_id, format, path, kind) VALUES ('e-d2', 'd2', 'epub', '/b/m.epub', 'ebook'), ('a-d2', 'd2', 'm4b', '/a/m.m4b', 'audio')").run();
  // The player page and the mini player.
  const listen = { page: 'listen', bookId: 'd2', listenBookId: 'd2', listenChapter: 'Chapter 12', listenChapterIndex: '11', listenChapterCount: '40', listenPosition: '3600', listenDuration: '18000', listenWithin: '0.5' };
  assert.equal(B.pageLine(listen, 'ann'), 'PAGE: the reader is listening to "Dune Messiah" by Frank Herbert (1969) [book_id d2] in the audiobook player, chapter "Chapter 12" (12 of 40), 1:00:00 of 5:00:00 (20%). Nothing past their place. story_so_far, story_detail and passages default to this book and stop at their place (found in the ebook\'s text by the chapter).');
  const st = { userId: 'ann', picks: new Map(), context: listen };
  await B.storyTool('story_so_far', {}, st);
  assert.deepEqual(asked.at(-1)[2], { fraction: 0.2, chapter: { label: 'Chapter 12', within: 0.5 }, userId: 'ann', title: 'Dune Messiah' }, 'the live place, by chapter');
  // Not playing now: the saved listening place, found by its chapter.
  db.exec(`INSERT INTO book_audio (copy_id, parts, duration, chapters) VALUES ('a-d2', '[]', 1000, '[{"title":"Chapter 1","start":0,"end":400},{"title":"Chapter 2","start":400,"end":1000}]');
    INSERT INTO book_listening (user_id, book_id, copy_id, position, duration, fraction) VALUES ('ann', 'd2', 'a-d2', 700, 1000, 0.7);`);
  await B.storyTool('story_detail', { chapter: '1', book_id: 'd2' }, { ...st, context: { page: 'home' } });
  assert.deepEqual(asked.at(-1).slice(0, 3), ['detail', 'd2', '1']);
  assert.deepEqual(asked.at(-1)[3].chapter, { label: 'Chapter 2', within: 0.5 });
  // A book with no ebook: no text.
  db.prepare("INSERT INTO books (id, title, sort_title) VALUES ('au', 'Heard Only', 'heard only')").run();
  db.prepare("INSERT INTO book_listening (user_id, book_id, copy_id, position, duration, fraction) VALUES ('ann', 'au', 'x', 5, 10, 0.5)").run();
  assert.match((await B.storyTool('story_so_far', { book_id: 'au' }, st)).note, /no ebook/);
  // Now playing, on another page.
  assert.match(B.pageLine({ page: 'home' }), /^PAGE: the reader is on the Books home/);
  calls = []; script = [toolUse('respond', { answer: 'Hm.' })];
  await B.converse({ messages: [{ role: 'user', content: 'What am I listening to?' }], context: { page: 'home', listenBookId: 'd2', listenChapter: 'Chapter 12', listenPosition: '60', listenDuration: '18000' }, userId: 'ann' });
  assert.match(txt(calls[0].body.messages[0].content), /NOW PLAYING \(the audiobook in the mini player\): "Dune Messiah"/);
  assert.ok(calls[0].body.tools.some(t => t.name === 'downloads_status'));
  // My notes: the notepad and the highlights.
  db.exec(`CREATE TABLE IF NOT EXISTS book_listen_notes (user_id TEXT, book_id TEXT, text TEXT, updated_at TEXT, PRIMARY KEY (user_id, book_id));
    INSERT INTO book_listen_notes (user_id, book_id, text) VALUES ('ann', 'd2', 'Who is Bijaz?');
    CREATE TABLE IF NOT EXISTS book_annotations (id TEXT PRIMARY KEY, user_id TEXT, book_id TEXT, format TEXT, kind TEXT, cfi TEXT, text TEXT, note TEXT, color TEXT, chapter TEXT, fraction REAL, created_at TEXT, updated_at TEXT);
    INSERT INTO book_annotations (id, user_id, book_id, kind, cfi, text, note, chapter, fraction) VALUES ('h1', 'ann', 'd2', 'highlight', 'x', 'the Tleilaxu', 'look up', 'Chapter 3', 0.1);`);
  const n = B.myNotes({}, st);
  assert.equal(n.notepad, 'Who is Bijaz?');
  assert.deepEqual(n.marks, [{ kind: 'highlight', chapter: 'Chapter 3', at: '10%', text: 'the Tleilaxu', note: 'look up' }]);
  // In a book: no downloads tools; story_detail and my_notes offered; every step's conversation end is cache-marked.
  calls = []; script = [toolUse('story_detail', { chapter: '4' }), toolUse('respond', { answer: 'The trial, then.' })];
  await B.converse({ messages: [{ role: 'user', content: 'What happened at the trial?' }], context: listen, userId: 'ann' });
  const names = calls[0].body.tools.map(t => t.name);
  assert.ok(!names.includes('downloads_status') && names.includes('story_detail') && names.includes('my_notes'));
  assert.equal(calls[1].body.messages.at(-1).content.at(-1).cache_control.type, 'ephemeral');
  assert.equal(calls[1].body.messages[0].content.at(-1).cache_control.type, 'ephemeral', 'the previous step\'s end stays marked');
  // Full recap: kept for the same place in the same book (any reader).
  db.exec("CREATE TABLE IF NOT EXISTS ai_answer_cache (key TEXT PRIMARY KEY, reply TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')))");
  calls = []; script = [toolUse('respond', { answer: 'Sigh… very well. Everything so far.' })];
  const first = await B.chat({ messages: [{ role: 'user', content: 'Full recap' }], context: listen, userId: 'ann' });
  assert.equal(first.status, 200); assert.equal(calls.length, 1);
  const again = await B.chat({ messages: [{ role: 'user', content: 'Full recap' }], context: listen, userId: 'bo' });
  assert.equal(again.body.cached, true); assert.equal(again.body.answer, 'Sigh… very well. Everything so far.'); assert.equal(calls.length, 1, 'no model call');
});

test('follow-up questions, and the real world behind a book, spoiler light (2026-12-06)', async () => {
  const { B } = setup();
  calls = []; script = [toolUse('respond', { answer: 'Jugurtha, King of Numidia. Hm.', follow_ups: ['The Jugurthine War and Marius', 'Numidia in North Africa', ''] })];
  const out = await B.converse({ messages: [{ role: 'user', content: 'Who is this?' }], context: { page: 'reader', bookId: 'd1', pageText: 'So Jugurtha, King of Numidia' }, userId: 'ann' });
  assert.deepEqual(out.reply.follow_ups, ['The Jugurthine War and Marius', 'Numidia in North Africa']);
  const sys = calls[0].body.system[0].text;
  assert.match(sys, /The real world behind the book is yours to explain/);
  assert.match(sys, /real history the novel has not reached yet is a spoiler too/);
  assert.match(sys, /goes in follow_ups/);
});

test('who is this: no link to the book being read; follow-ups are always asked for (2026-12-06)', async () => {
  const { B } = setup();
  calls = []; script = [toolUse('respond', { answer: 'Hm.', follow_ups: ['More'], refs: [{ type: 'book', id: 'd1' }, { type: 'book', id: 'd2' }] })];
  const out = await B.converse({ messages: [{ role: 'user', content: 'Who is this?' }], context: { page: 'reader', bookId: 'd1' }, userId: 'ann' });
  assert.deepEqual(out.reply.refs.map(r => r.id), ['d2']);
  assert.deepEqual(calls[0].body.tools.find(t => t.name === 'respond').input_schema.required, ['answer', 'follow_ups']);
  assert.match(calls[0].body.system[0].text, /never retell the page the reader has just read/);
});
