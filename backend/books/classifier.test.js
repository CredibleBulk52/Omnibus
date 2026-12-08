'use strict';
// The classifier (classifier.js, versions 3–4, 2026-12-01: the revised scheme in scheme.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const G = require('./genres');
const C = require('./classifier');
const S = require('./scheme');

test('fiction: one genre and an earned second; science fiction and fantasy never pair; strict tags; a period only for a real past', () => {
  G.setTaxonomy(null);
  // Outlander: Historical Fiction and Romance (the user's example of an earned second genre).
  // (Version 7, 2026-12-07: the any-genre tags of an earlier reply are additional tags.)
  let a = C.cleanAnswer({ kind: 'fiction', genre: 'Historical Fiction', secondGenre: 'Romance', tags: ['Time Travel', 'Love Story', 'War', 'Adventure'], period: 'Early modern', confidence: 'likely' });
  assert.deepEqual([a.genre, a.second, a.tags, a.extra.map(t => t.term)], ['Historical Fiction', 'Romance', [], ['Time Travel', 'Love Story', 'War', 'Adventure']]);
  let p = C.proposalOf(a, { description: 'x'.repeat(100), firstYear: 1991 });
  assert.deepEqual([p.home, p.second, p.tags, p.extra.map(t => t.term), p.period], [{ genre: 'Historical Fiction' }, { genre: 'Romance' }, [], ['Time Travel', 'War', 'Adventure'], 'Early modern'], 'Love Story is redundant with Romance');
  assert.deepEqual(p.shelves, [{ subject: 'Historical Fiction', shelf: null }, { subject: 'Romance', shelf: null }]);
  // Version 7's own shape: sub-genres (at most 3) and weighted additional tags, without the scheme's names.
  a = C.cleanAnswer({ kind: 'fiction', genre: 'Science Fiction', subgenres: ['Space Opera', 'Military SF', 'Hard SF', 'First Contact', 'Grimdark'], confidence: 'sure',
    extraTags: [{ term: 'Generation Ship', weight: 3 }, { term: 'generation ship', weight: 1 }, { term: 'Uplift', weight: 7 }, 'Spiders', { term: 'Space Opera', weight: 2 }, { term: 'Europe', weight: 1 }] });
  assert.deepEqual(a.tags, ['Space Opera', 'Military SF', 'Hard SF']);
  assert.deepEqual(a.extra, [{ term: 'Generation Ship', weight: 3 }, { term: 'Uplift', weight: 2 }, { term: 'Spiders', weight: 2 }], 'once each, a weight of 1 to 3, no scheme names');
  assert.ok(a.dropped.includes('Grimdark'), 'a sub-genre of another genre is left out');
  // Elder Race: Fantasy with a Science Fiction second is not allowed.
  a = C.cleanAnswer({ kind: 'fiction', genre: 'Fantasy', secondGenre: 'Science Fiction', tags: ['Epic Fantasy', 'Space Opera'], confidence: 'likely' });
  assert.deepEqual(a.tags, ['Epic Fantasy', 'Space Opera'], 'tags of either genre may be named…');
  p = C.proposalOf(a, { description: 'x'.repeat(100) });
  assert.equal(p.second, null, '…but science fiction and fantasy never pair (user)');
  assert.ok(p.tags.includes('Science Fantasy'));
  // Masters of Rome: Classics on books from 1990 comes off; the period stays (historical fiction).
  p = C.proposalOf(C.cleanAnswer({ kind: 'fiction', genre: 'Historical Fiction', tags: ['Classics', 'War'], period: 'Ancient', confidence: 'sure' }), { description: 'x'.repeat(100), firstYear: 1990 });
  assert.deepEqual([p.extra.map(t => t.term), p.period], [['War'], 'Ancient']);
  assert.ok(p.flags.includes('Classics left off: first published 1990'));
  // The Sparrow: science fiction set in the future takes no period.
  p = C.proposalOf(C.cleanAnswer({ kind: 'fiction', genre: 'Science Fiction', tags: ['First Contact'], period: 'Contemporary', confidence: 'sure' }), { description: 'x'.repeat(100) });
  assert.equal(p.period, null);
  // Poetry and Drama are genres; a young-adult book gets a second copy in the Young Adult view.
  a = C.cleanAnswer({ kind: 'fiction', genre: 'Drama', audience: 'young adult', confidence: 'sure' });
  assert.deepEqual(C.proposalOf(a, { description: 'x'.repeat(100) }).copies, [{ view: 'Young Adult' }]);
  assert.equal(C.cleanAnswer({ kind: 'fiction', genre: 'History' }).genre, null, 'a non-fiction subject is no fiction genre');
  // Science Fantasy only on science fiction or fantasy (Outlander, second v3 trial).
  p = C.proposalOf(C.cleanAnswer({ kind: 'fiction', genre: 'Historical Fiction', secondGenre: 'Romance', tags: ['Science Fantasy', 'Time Travel'], confidence: 'sure' }), { description: 'x'.repeat(100) });
  assert.deepEqual([p.tags, p.extra.map(t => t.term)], [[], ['Time Travel']]);
  assert.ok(p.flags.includes('Science Fantasy left off: neither Science Fiction nor Fantasy'));
});

test('replies are read forgivingly: stray quotation marks, line breaks in strings, trailing commas', () => {
  const r = C.firstJson('Here you are:\n{"kind": "nonfiction", "reason": "On "non-pious" Muslims in\nIraqi Kurdistan, "between" faiths.", "propose": [],}');
  assert.equal(r.kind, 'nonfiction');
  assert.equal(r.reason, 'On "non-pious" Muslims in Iraqi Kurdistan, "between" faiths.');
  assert.equal(C.firstJson('no json here'), null);
});

test('non-fiction: a subject and one of its shelves, an earned second subject, Regional Studies from the main place (and a second place), the call number as a check', () => {
  G.setTaxonomy(null);
  // Impossible Exodus: Politics and Social Sciences › Society, mainly about Israel; Regional Studies › Middle East & North Africa.
  let a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelf: 'Society', topics: ['Migration & Diaspora', 'Race & Ethnicity', 'Human Rights'],
    second: { subject: 'History', shelf: '20th century' }, mainPlace: 'Israel & Palestine', secondPlace: null, confidence: 'sure' });
  // (Version 7: an earlier reply's topics are additional tags.)
  assert.deepEqual([a.topics, a.extra.map(t => t.term)], [[], ['Migration & Diaspora', 'Race & Ethnicity', 'Human Rights']]);
  let p = C.proposalOf(a, { description: 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.' });
  assert.deepEqual([p.home, p.second], [{ subject: 'Politics and Social Sciences', shelf: 'Society' }, { subject: 'History', shelf: '20th century' }]);
  assert.deepEqual(p.shelves, [{ subject: 'Politics and Social Sciences', shelf: 'Society' }, { subject: 'History', shelf: '20th century' }]);
  assert.deepEqual(p.regions, ['Middle East & North Africa']);
  assert.deepEqual(p.copies, [{ view: 'Regional Studies', shelf: 'Middle East & North Africa' }]);
  // The Israel Lobby: about two places; both regions. LC files US foreign relations under US history (E183.8): no flag.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelf: 'International Relations', mainPlace: 'United States', secondPlace: 'Israel & Palestine', confidence: 'likely' });
  p = C.proposalOf(a, { callNumbers: ['E183.8.I7 M428 2007'], description: 'x'.repeat(100) });
  assert.deepEqual(p.regions, ['North America', 'Middle East & North Africa']);
  assert.ok(!p.flags.some(f => /Call number/.test(f)));
  // A real disagreement is flagged: a history call number on a philosophy answer.
  p = C.proposalOf(C.cleanAnswer({ kind: 'nonfiction', subject: 'Philosophy and Religion', shelf: 'Ethics', confidence: 'sure' }), { callNumbers: ['DS63.18 .I57 2009'], description: 'x'.repeat(100) });
  assert.ok(p.flags.includes('Call number DS63.18 .I57 2009 says History'));
  // Topics of the second subject count (Impossible Exodus as History, with Society second); History › Surveys spans periods.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelf: '20th century', topics: ['Migration & Diaspora'], second: { subject: 'Politics and Social Sciences', shelf: 'Society' } });
  assert.deepEqual(a.extra.map(t => t.term), ['Migration & Diaspora']);
  assert.equal(C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelf: 'Surveys' }).shelf, 'Surveys');
  // A call number that agrees with the second subject is no conflict.
  p = C.proposalOf(C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelf: 'International Relations', second: { subject: 'History', shelf: 'Contemporary' }, confidence: 'sure' }),
    { callNumbers: ['DS63.18 .I57 2009'], description: 'x'.repeat(100) });
  assert.ok(!p.flags.some(f => /Call number/.test(f)));
  // Names off the lists, a shelf of another subject, and a second subject equal to the home are left out.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelf: 'International Relations', topics: ['Cold War', 'Islam'], second: { subject: 'History' }, mainPlace: 'Atlantis' });
  assert.deepEqual([a.shelf, a.extra.map(t => t.term), a.second, a.mainPlace], [null, ['Cold War'], null, null], 'a scheme name (Islam) is no additional tag');
  assert.deepEqual(a.dropped, ['International Relations', 'Atlantis']);
  assert.ok(C.proposalOf(a, { description: '' }).flags.includes('No shelf in History'));
  // Version 7's own shape: up to three shelves, no home among them; a shelf of another subject brings it as the second.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Philosophy and Religion', confidence: 'sure',
    shelves: [{ subject: 'Philosophy and Religion', shelf: 'Ethics' }, { subject: 'Philosophy and Religion', shelf: 'Christianity' }, 'Ethics'], extraTags: [{ term: 'Moral Theology', weight: 3 }] });
  assert.deepEqual([a.shelves, a.shelf, a.second], [[{ subject: 'Philosophy and Religion', shelf: 'Ethics' }, { subject: 'Philosophy and Religion', shelf: 'Christianity' }], 'Ethics', { subject: 'Philosophy and Religion', shelf: 'Christianity' }]);
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Philosophy and Religion', shelves: [{ subject: 'Philosophy and Religion', shelf: 'Comparative Religion' }, { subject: 'Philosophy and Religion', shelf: 'Islam' },
    { subject: 'Philosophy and Religion', shelf: 'Christianity' }, { subject: 'Philosophy and Religion', shelf: 'Judaism' }] });
  assert.equal(a.shelves.length, 3, 'at most three');
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Memoir', shelves: [{ subject: 'Politics and Social Sciences', shelf: 'International Relations' }] });
  assert.deepEqual(a.shelves, [{ subject: 'Memoir', shelf: null }, { subject: 'Politics and Social Sciences', shelf: 'International Relations' }], 'a subject without shelves is one; the home subject first');
  assert.deepEqual(a.second, { subject: 'Politics and Social Sciences', shelf: 'International Relations' });
  assert.equal(S.lccSubject({ cls: 'TX', num: 715 }), 'Food and Drink');
  assert.ok(C.vocabulary().includes('Politics and Social Sciences') && C.vocabulary().includes('bred dragons'), 'the scheme and its notes go to the classifier');
});

test('asking: a series is one item, each book\'s form by rule; answers kept and reused while nothing changed; one retry; suggested terms counted', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages) VALUES
      ('e1', 'Leviathan Wakes', 'leviathan wakes', 'fiction', '["Science Fiction"]', '[]', 'A detective and a captain uncover a conspiracy in the solar system.', '2011', 592),
      ('e2', 'The Churn', 'churn', 'fiction', '["Science Fiction"]', '[]', 'A novella of Baltimore.', '2014', 80),
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '["History","Society & Culture"]', '["Judaism"]', 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.', '2017', 320);
    INSERT INTO book_series (id, name) VALUES ('exp', 'The Expanse');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('e1', 'exp', '1', 1, 1), ('e2', 'exp', '3.5', 3.5, 1);`);
  const calls = [];
  let bad = 0;
  const ai = { complete: async ({ prompt }) => {
    calls.push(prompt);
    if (bad > 0) { bad--; return { text: '{"kind": ', model: 'stub-model' }; }
    const text = /series to classify/.test(prompt)
      ? '{"kind":"fiction","audience":"adult","genre":"Science Fiction","secondGenre":null,"tags":["Space Opera"],"form":"Novella","confidence":"sure","reason":"Space opera.","propose":[{"term":"Solar System Noir","why":"Detectives in space"}]}'
      : '{"kind":"nonfiction","subject":"Politics and Social Sciences","shelf":"Society","topics":["Migration & Diaspora"],"mainPlace":"Israel & Palestine","confidence":"sure","reason":"Iraqi Jews in Israel.","propose":[{"term":"Solar system noir","why":"x"},{"term":"Space Opera","why":"already a tag"}]}';
    return { text, model: 'stub-model' };
  } };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0.001 });
  const items = K.itemsFor(['ie', 'e1', 'e2']);
  assert.deepEqual(items.map(i => [i.item, i.bookIds]), [['ie', ['ie']], ['series:exp', ['e1', 'e2']]]);
  const ask = async () => { const out = {}; for (const it of items) out[it.item] = await K.classify(it, { runId: 'r' }); return out; };
  let r = await ask();
  assert.equal(calls.length, 2);
  assert.equal(r['series:exp'].proposal.form, null, 'a series answer never decides a form');
  assert.deepEqual(r['series:exp'].proposal.forms, [{ id: 'e2', title: 'The Churn', form: 'Novella' }], 'each book\'s form by rule: The Churn is 80 pages');
  assert.deepEqual(r.ie.proposal.regions, ['Middle East & North Africa']);
  assert.deepEqual(JSON.parse(db.prepare("SELECT genres FROM books WHERE id = 'ie'").get().genres), ['History', 'Society & Culture'], 'asking applies nothing');
  r = await ask();
  assert.equal(calls.length, 2, 'the same facts: the stored answers are used again');
  assert.ok(r.ie.reused);
  db.prepare("UPDATE books SET description = 'A new description of the exodus.' WHERE id = 'ie'").run();
  bad = 1;   // and its first reply is unreadable: asked once more in the same run
  r = await ask();
  assert.equal(calls.length, 4);
  assert.equal(r.ie.error, null);
  // Suggested terms: one per item (the latest answer), names already on the lists left out.
  assert.deepEqual(K.suggestedTerms().map(t => [t.term, t.count, t.books.map(b => b.title)]), [['Solar system noir', 2, ['Impossible Exodus', 'The Expanse (series, 2 books)']]]);
  assert.deepEqual(require('./callNumbers').parseLcc('DS63.18 .I57 2009'), { text: 'DS63.18 .I57 2009', cls: 'DS', num: 63.18 });
  assert.equal(require('./callNumbers').parseLcc('MLCS 2009/1234'), null);
});

test('the backlog: sure and likely answers applied per book with Undo; unsure and conflicts to review; hand-changed books skipped', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages, locked) VALUES
      ('p1', 'Dragonflight', 'dragonflight', 'fiction', '["Fantasy"]', '[]', 'Lessa of Pern impresses a queen dragon on a world threatened by Thread from the Red Star.', '1968', 300, NULL),
      ('p2', 'The Chronicles of Pern: First Fall', 'chronicles of pern', 'fiction', '["Fantasy"]', '[]', 'Short stories of the first colonists of Pern.', '1993', 100, NULL),
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '["History"]', '[]', 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.', '2017', 320, NULL),
      ('in', 'Innovation', 'innovation', 'nonfiction', '["Economics & Business"]', '[]', 'What innovation is, how it is managed, and why so many attempts fail, over the last 150 years.', '2008', 150, NULL),
      ('hl', 'Hand Labelled', 'hand labelled', 'nonfiction', '["History"]', '[]', 'A book whose genres the admin set by hand, so it is never classified again by the AI.', '2000', 200, '["genres"]');
    INSERT INTO book_series (id, name) VALUES ('pern', 'Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('p1', 'pern', '1', 1, 1), ('p2', 'pern', '2', 2, 1);`);
  const answers = {
    pern: '{"kind":"fiction","audience":"adult","genre":"Science Fiction","tags":["Planetary Romance"],"confidence":"likely","reason":"Bred dragons on a colony world.","propose":[]}',
    ie: '{"kind":"nonfiction","subject":"History","shelf":"20th century","topics":["Migration & Diaspora"],"mainPlace":"Israel & Palestine","confidence":"sure","reason":"Iraqi Jews in Israel.","propose":[]}',
    in: '{"kind":"nonfiction","subject":"Business and Economics","shelf":"Business & Marketing","confidence":"unsure","reason":"Innovation management.","propose":[]}',
  };
  const ai = { complete: async ({ prompt }) => { const head = prompt.slice(0, 200); return { text: /Pern/.test(head) ? answers.pern : /Impossible Exodus/.test(head) ? answers.ie : answers.in, model: 'stub-model' }; } };
  const K = C.createClassifier({ db, ai, aiReady: task => task === 'book_classifier', callCost: () => 0.01 });
  assert.deepEqual(K.backlogItems().map(i => i.item).sort(), ['ie', 'in', 'series:pern'], 'the hand-labelled book is not in the backlog');
  K.runBacklog(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual([K.job().applied, K.job().review, K.job().failed], [3, 1, 0]);
  assert.equal(K.classOf('p1').home, 'Science Fiction');
  assert.deepEqual([K.classOf('p1').form, K.classOf('p2').form], [null, 'Novella'], 'each book of a series keeps its own form (100 pages)');
  const ie = K.classOf('ie');
  // (Version 7: the social topic is an additional tag.)
  assert.deepEqual([ie.home, ie.shelf, JSON.parse(ie.tags), JSON.parse(ie.extra).map(t => t.term), JSON.parse(ie.regions)], ['History', '20th century', [], ['Migration & Diaspora'], ['Middle East & North Africa']]);
  assert.equal(K.classOf('in'), null, 'unsure: waits for review');
  assert.equal(K.classOf('hl'), null);
  const s = K.summary();
  assert.deepEqual([s.total, s.classified, s.locked, s.views.regional], [5, 3, 1, 1]);
  // Where the books stand (2026-12-08): by code from their labels, every genre and subject of the scheme with its shelves.
  const on = (list, name) => list.find(x => x.name === name);
  assert.equal(on(s.standing.fiction, 'Science Fiction').books, 2);
  // The book labelled by hand counts too (History, no shelf named: General).
  assert.deepEqual([on(s.standing.subjects, 'History').books, on(on(s.standing.subjects, 'History').parts, '20th century').books, on(on(s.standing.subjects, 'History').parts, 'General').books], [2, 1, 1]);
  assert.equal(on(s.standing.fiction, 'Fantasy').books, 0, 'an empty genre is listed too');
  assert.deepEqual(on(s.standing.regions, 'Middle East & North Africa').books, 1);
  assert.deepEqual(K.booksOn('History').map(b => [b.title, b.shelves.map(x => x.shelf), b.source]), [['Hand Labelled', [null], 'hand'], ['Impossible Exodus', ['20th century'], 'classifier']]);
  assert.deepEqual(K.booksOn('History', 'Surveys'), []);
  // Review: apply, and that one-book run has its own Undo.
  const [rv] = K.reviewList();
  assert.equal(rv.title, 'Innovation');
  assert.equal(K.backlogItems().length, 0, 'a book waiting for review is not asked again');
  K.applyReview(rv.id);
  assert.equal(K.classOf('in').home, 'Business and Economics');
  assert.deepEqual(K.reviewList(), []);
  // Undo the backlog run: its books go back to unclassified; the review run's book stays.
  const backlog = K.runs().find(r => r.kind === 'backlog');
  assert.deepEqual([backlog.applied, backlog.review], [3, 1]);
  assert.deepEqual(K.undoRun(backlog.id), { restored: 3, kept: 0 });
  assert.equal(K.classOf('p1'), null);
  assert.equal(K.classOf('in').home, 'Business and Economics');
  assert.throws(() => K.undoRun(backlog.id), /already undone/);
  // After the undo the books are backlog again; their answers are reused, not asked again.
  assert.deepEqual(K.backlogItems().map(i => i.item).sort(), ['ie', 'series:pern']);
});

test('the cutover (step 2): a row becomes the book\'s genres, tags and audience; Undo puts them back; an admin\'s choice and back to the classifier; kind disagreements wait', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, audience, description, first_published, pages, field_sources) VALUES
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '["History","Society & Culture"]', '["Judaism"]', 'adult', 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.', '2017', 320, '{"genres":"openlibrary"}'),
      ('ou', 'Outlander', 'outlander', 'nonfiction', '["Romance"]', '[]', 'adult', 'A nurse from 1945 walks through standing stones into 1743 Scotland and falls in love with Jamie Fraser.', '1991', 850, '{}');`);
  const answers = {
    ie: '{"kind":"nonfiction","subject":"History","shelf":"20th century","topics":["Migration & Diaspora"],"second":{"subject":"Politics and Social Sciences","shelf":"Society"},"mainPlace":"Israel & Palestine","confidence":"sure","reason":"x","propose":[]}',
    ou: '{"kind":"fiction","genre":"Historical Fiction","secondGenre":"Romance","tags":["Time Travel"],"period":"Early modern","confidence":"sure","reason":"x","propose":[]}',
  };
  const ai = { complete: async ({ prompt }) => ({ text: /Impossible Exodus/.test(prompt.slice(0, 200)) ? answers.ie : answers.ou, model: 'stub-model' }) };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0.01 });
  K.runBacklog(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  const labels = id => { const b = db.prepare('SELECT genres, tags, audience, kind, field_sources FROM books WHERE id = ?').get(id); return { genres: JSON.parse(b.genres), tags: JSON.parse(b.tags), audience: b.audience, kind: b.kind, src: JSON.parse(b.field_sources) }; };
  let ie = labels('ie');
  // The labels hold only the scheme's names (version 7); the topic is an additional tag.
  assert.deepEqual([ie.genres, ie.tags, ie.src.genres], [['History', 'Politics and Social Sciences'], ['20th century', 'Society', 'Israel & Palestine', 'Middle East & North Africa'], 'classifier']);
  // Outlander is filed as non-fiction here: the classifier's "fiction" waits for an admin, and Apply settles it.
  const [rv] = K.reviewList();
  assert.ok(rv.proposal.flags.includes('The classifier says fiction; the book is filed as non-fiction'));
  K.applyReview(rv.id);
  const ou = labels('ou');
  assert.deepEqual([ou.kind, ou.genres, ou.tags], ['fiction', ['Historical Fiction', 'Romance'], ['Early modern']]);
  // An admin's choice on the book page, then back to the classifier.
  assert.throws(() => K.setByAdmin('ou', { home: 'Science Fiction', second: 'Fantasy' }), /never paired/);
  assert.throws(() => K.setByAdmin('ie', { home: 'History', shelf: 'Society' }), /Choose a shelf in History/);
  let v = K.setByAdmin('ie', { home: 'Politics and Social Sciences', shelf: 'Society', second: 'History', secondShelf: '20th century' });
  assert.deepEqual([v.home, v.shelf, v.second, v.secondShelf, v.source, v.regions], ['Politics and Social Sciences', 'Society', 'History', '20th century', 'admin', ['Middle East & North Africa']]);
  assert.deepEqual(labels('ie').genres, ['Politics and Social Sciences', 'History']);
  v = K.clearAdmin('ie');
  assert.deepEqual([v.home, v.source], ['History', 'classifier']);
  // Undo the backlog run: the book's own labels come back as they were.
  const run = K.runs().find(r => r.kind === 'backlog');
  K.undoRun(run.id);
  ie = labels('ie');
  assert.deepEqual([ie.genres, ie.tags, ie.src.genres], [['History', 'Society & Culture'], ['Judaism'], 'openlibrary']);
  // Not classified, but its labels name a subject of the scheme: shelved by them (tagging v2 step 2).
  assert.deepEqual([K.viewOf('ie').source, K.viewOf('ie').shelves], ['tags', [{ subject: 'History', shelf: null }]]);
  // The cutover writes every row's labels once.
  db.prepare("UPDATE books SET genres = '[]' WHERE id = 'ou'").run();
  assert.equal(K.cutoverOnce(), null, 'done when the classifier started');
  db.prepare("DELETE FROM settings WHERE key = 'books_class_cutover'").run();
  assert.equal(K.cutoverOnce(), 1);
  assert.deepEqual(labels('ou').genres, ['Historical Fiction', 'Romance']);
  assert.equal(K.cutoverOnce(), null, 'once');
  // A row step 1 applied against the book's kind waits for review at the cutover instead.
  db.prepare("UPDATE books SET kind = 'nonfiction' WHERE id = 'ou'").run();
  db.prepare("DELETE FROM settings WHERE key = 'books_class_cutover'").run();
  K.cutoverOnce();
  assert.equal(K.viewOf('ou'), null);
  assert.ok(K.reviewList().some(r => r.bookId === 'ou' && r.proposal.flags.includes('The classifier says fiction; the book is filed as non-fiction')));
});

test('rule shelves at the cutover: old genre and tag names become the scheme\'s, once', () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const { initShelvesSchema, renameRulesOnce } = require('./shelfRoutes');
  initShelvesSchema(db);
  const rules = { op: 'and', rules: [{ field: 'genre', operator: 'is', value: 'Politics & Government' }, { op: 'or', rules: [{ field: 'tag', operator: 'is', value: 'Conflict & Peace' }, { field: 'tag', operator: 'is', value: 'Iraq' }] }] };
  db.prepare("INSERT INTO book_shelves (id, owner_id, name, visibility, rules) VALUES ('s1', 'u', 'Middle East politics', 'library', ?)").run(JSON.stringify(rules));
  assert.equal(renameRulesOnce(db), null, 'already done when the shelves were set up');
  db.prepare("DELETE FROM settings").run();
  assert.equal(renameRulesOnce(db), 1);
  const now = JSON.parse(db.prepare("SELECT rules FROM book_shelves WHERE id = 's1'").get().rules);
  assert.deepEqual([now.rules[0].value, now.rules[1].rules[0].value, now.rules[1].rules[1].value], ['Politics and Social Sciences', 'Security & Conflict', 'Iraq']);
});

test('new imports (step 3): once each after the mark; a new book in a classified series takes its answer with no AI call; Undo covers it', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages, created_at) VALUES
      ('p1', 'Dragonflight', 'dragonflight', 'fiction', '[]', '[]', 'Lessa of Pern impresses a queen dragon on a world threatened by Thread.', '1968', 300, '2026-01-01 00:00:00'),
      ('old', 'An Old Book', 'old book', 'nonfiction', '[]', '[]', 'A book already in the library before the mark, for the backlog only.', '2000', 200, '2026-01-01 00:00:00');
    INSERT INTO book_series (id, name) VALUES ('pern', 'Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('p1', 'pern', '1', 1, 1);`);
  const calls = [];
  const ai = { complete: async ({ prompt }) => { calls.push(prompt.slice(0, 120)); return { text: '{"kind":"nonfiction","subject":"History","shelf":"20th century","mainPlace":"Iraq","confidence":"sure","reason":"x","propose":[]}', model: 'stub-model' }; } };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0.01 });
  db.exec(`INSERT INTO book_class (book_id, kind, home, tags, regions, audience, source, confidence) VALUES ('p1', 'fiction', 'Science Fiction', '["Planetary Romance"]', '[]', 'adult', 'classifier', 'likely')`);
  assert.deepEqual(K.importIds(), [], 'the first call only marks where new books start');
  assert.equal(await K.runImports(), null);
  db.prepare("UPDATE settings SET value = '2026-06-01 00:00:00' WHERE key = 'books_classify_since'").run();
  db.exec(`INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages, created_at) VALUES
      ('p2', 'The Chronicles of Pern: First Fall', 'chronicles', NULL, '["Fantasy"]', '[]', 'Short stories of the first colonists of Pern.', '1993', 100, '2026-07-01 00:00:00'),
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '["History"]', '[]', 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.', '2017', 320, '2026-07-01 00:00:00');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('p2', 'pern', '2', 2, 1);`);
  assert.deepEqual(K.importIds().sort(), ['ie', 'p2']);
  const out = await K.runImports();
  assert.deepEqual([out.books, out.fromSeries, out.asked, out.applied], [2, 1, 1, 2]);
  assert.equal(calls.length, 1, 'only the book outside a classified series is asked');
  const p2 = K.viewOf('p2');
  assert.deepEqual([p2.home, p2.form], ['Science Fiction', 'Novella'], 'the series\' answer, its own form');
  assert.equal(db.prepare("SELECT kind FROM books WHERE id = 'p2'").get().kind, 'fiction', 'a book with no kind takes its series\'');
  assert.deepEqual(JSON.parse(db.prepare("SELECT genres FROM books WHERE id = 'p2'").get().genres), ['Science Fiction']);
  assert.equal(K.viewOf('ie').home, 'History');
  assert.deepEqual(K.importIds(), [], 'once each');
  assert.equal(K.viewOf('old'), null, 'the library before the mark is the backlog\'s');
  const run = K.runs().find(r => r.kind === 'import');
  assert.deepEqual([run.applied, run.items], [2, 2]);
  K.undoRun(run.id);
  assert.equal(K.viewOf('p2'), null);
  assert.deepEqual(JSON.parse(db.prepare("SELECT genres FROM books WHERE id = 'p2'").get().genres), ['Fantasy'], 'Undo puts the book\'s own labels back');
});

test('a second shelf of the same subject (Islam, also Christianity); Comparative Religion; classify again from the book page, over an admin\'s choice for that book only', async () => {
  G.setTaxonomy(null);
  let a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Philosophy and Religion', shelf: 'Islam', second: { subject: 'Philosophy and Religion', shelf: 'Christianity' }, confidence: 'sure' });
  assert.deepEqual(a.second, { subject: 'Philosophy and Religion', shelf: 'Christianity' });
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Philosophy and Religion', shelf: 'Islam', second: { subject: 'Philosophy and Religion', shelf: 'Islam' } });
  assert.equal(a.second, null, 'the same shelf is no second');
  assert.ok(S.subject('Philosophy and Religion')[2].includes('Comparative Religion'));
  assert.equal(G.taxonomy().tagOf.get('comparative religion')?.genre, 'Philosophy and Religion');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages) VALUES
      ('aj', 'Between Allah & Jesus', 'between allah', 'nonfiction', '[]', '[]', 'What it means for Muslims and Christians to meet: Jesus in the Qur''an and the Gospels.', '2010', 200),
      ('p1', 'Dragonflight', 'dragonflight', 'fiction', '[]', '[]', 'Lessa of Pern impresses a queen dragon on a colony world threatened by Thread from the Red Star.', '1968', 300),
      ('p2', 'Dragonquest', 'dragonquest', 'fiction', '[]', '[]', 'Thread falls again on Pern, out of time, and the dragonriders must find a way to stop it for good.', '1971', 300);
    INSERT INTO book_series (id, name) VALUES ('pern', 'Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('p1', 'pern', '1', 1, 1), ('p2', 'pern', '2', 2, 1);`);
  let answer = '{"kind":"nonfiction","subject":"Philosophy and Religion","shelf":"Christianity","confidence":"sure","reason":"x","propose":[{"term":"Interfaith Relations","why":"y"}]}';
  const ai = { complete: async ({ prompt }) => ({ text: /Pern/.test(prompt.slice(0, 300)) ? '{"kind":"fiction","genre":"Science Fiction","confidence":"sure","reason":"x","propose":[]}' : answer, model: 'stub-model' }) };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0.01 });
  K.runBacklog(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(K.viewOf('aj').shelf, 'Christianity');
  assert.deepEqual(K.suggestedTerms()[0].items, ['aj']);
  // The admin sets Islam, also on Christianity: one genre, both shelves as tags.
  assert.throws(() => K.setByAdmin('aj', { home: 'Philosophy and Religion', shelf: 'Islam', second: 'Philosophy and Religion', secondShelf: 'Islam' }), /another shelf/);
  let v = K.setByAdmin('aj', { home: 'Philosophy and Religion', shelf: 'Islam', second: 'Philosophy and Religion', secondShelf: 'Christianity' });
  assert.deepEqual([v.shelf, v.second, v.secondShelf, v.source], ['Islam', 'Philosophy and Religion', 'Christianity', 'admin']);
  const labels = JSON.parse(db.prepare("SELECT genres, tags FROM books WHERE id = 'aj'").get().genres);
  assert.deepEqual(labels, ['Philosophy and Religion']);
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'aj'").get().tags), ['Islam', 'Christianity']);
  const pr_ = K.summary().standing.subjects.find(x => x.name === 'Philosophy and Religion');
  assert.deepEqual([pr_.books, pr_.parts.filter(x => x.books).map(x => x.name)], [1, ['Islam', 'Christianity']], 'two shelves of one subject: the book counted once in the subject');
  // Classify again from the book page: the new answer replaces the admin's choice for this book.
  answer = '{"kind":"nonfiction","subject":"Philosophy and Religion","shelf":"Islam","second":{"subject":"Philosophy and Religion","shelf":"Christianity"},"confidence":"likely","reason":"x","propose":[]}';
  const r = await K.classifyBookAgain('aj');
  assert.deepEqual([r.applied, r.review, r.shelving.source, r.shelving.secondShelf], [1, 0, 'classifier', 'Christianity']);
  // A series book: asked with its series; another book's admin choice stays.
  K.setByAdmin('p2', { home: 'Fantasy' });
  const s = await K.classifyBookAgain('p1');
  assert.deepEqual([s.books, K.viewOf('p1').home, K.viewOf('p2').home], [2, 'Science Fiction', 'Fantasy']);
  assert.ok(K.runs().some(x => x.kind === 'again'));
  // The books that suggested a term, again (in the background); an older answer waiting for review gives way.
  answer = '{"kind":"nonfiction","subject":"Philosophy and Religion","shelf":"Comparative Religion","confidence":"unsure","reason":"x","propose":[]}';
  await K.classifyBookAgain('aj');
  assert.equal(K.reviewList().length, 1);
  K.classifyItemsAgain(['aj']); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r2 => setTimeout(r2, 10));
  assert.equal(K.reviewList().length, 1, 'the newer answer replaces the older in the review list');
  assert.throws(() => K.classifyItemsAgain([]), /No books/);
});

test('cleanup (2026-12-02): the retired shelving table goes, its call numbers stay; the trial answers and their marker go', () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec("INSERT INTO books (id, title, sort_title, kind) VALUES ('n1', 'Impossible Exodus', 'impossible exodus', 'nonfiction'), ('n2', 'Other', 'other', 'nonfiction'), ('n3', 'Blank', 'blank', 'nonfiction')");
  // As left by the retired shelving and by the classifier before the cleanup.
  db.exec(`CREATE TABLE book_placement (book_id TEXT PRIMARY KEY, section TEXT, shelf TEXT, source TEXT, reason TEXT, call_number TEXT, locked INTEGER DEFAULT 0, updated_at TEXT);
    INSERT INTO book_placement (book_id, section, shelf, call_number) VALUES ('n1', 'History', 'Middle East', ' DS135.I7 B37 2017 '), ('n2', 'History', 'World', NULL), ('n3', 'History', 'World', '  ');
    CREATE TABLE book_classify_answers (id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, book_ids TEXT NOT NULL, run_id TEXT, trial INTEGER NOT NULL DEFAULT 0,
      input_hash TEXT, model TEXT, answer TEXT, proposal TEXT, confidence TEXT, cost REAL, error TEXT, status TEXT NOT NULL DEFAULT 'proposed', created_at TEXT DEFAULT (datetime('now')));
    INSERT INTO book_classify_answers (item, book_ids, trial, answer) VALUES ('n1', '["n1"]', 1, '{}'), ('n1', '["n1"]', 0, '{}'), ('n2', '["n2"]', 1, '{}');`);
  const logged = [];
  const make = () => C.createClassifier({ db, logger: { info: (area, msg, extra) => logged.push([msg, extra]) } });
  make();
  const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name);
  assert.ok(!tables().includes('book_placement'));
  assert.deepEqual(db.prepare('SELECT * FROM book_call_numbers').all(), [{ book_id: 'n1', call_number: 'DS135.I7 B37 2017' }]);
  assert.deepEqual(require('./callNumbers').createCallNumbers(db).callNumbersOf({ id: 'n1' }), ['DS135.I7 B37 2017']);
  assert.ok(!db.prepare('PRAGMA table_info(book_classify_answers)').all().some(c => c.name === 'trial'));
  assert.deepEqual(db.prepare('SELECT item FROM book_classify_answers').all(), [{ item: 'n1' }], 'only the answer from a real run is left');
  assert.deepEqual(logged, [['Trial answers removed', { answers: 2 }], ['Retired shelving table removed; its call numbers kept', { callNumbers: 1 }]]);
  // A second start changes nothing; a new install (neither old table) starts clean.
  make();
  assert.equal(logged.length, 2); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_call_numbers').get().n, 1);
  const fresh = new Database(':memory:'); initBooksSchema(fresh);
  C.createClassifier({ db: fresh });
  assert.deepEqual(require('./callNumbers').createCallNumbers(fresh).callNumbersOf({ id: 'x' }), []);
});

test('suggested terms (2026-12-05): an admin adds one to the scheme (a subject, a shelf, a tag) or dismisses it; kept across restarts; no relabel', () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags) VALUES ('p1', 'The Dog Who Knew', 'dog who knew', 'nonfiction', '[]', '[]'), ('p2', 'Cat Sense', 'cat sense', 'nonfiction', '[]', '[]');`);
  let K = C.createClassifier({ db });
  const prop = (item, terms) => db.prepare("INSERT INTO book_classify_answers (item, book_ids, answer) VALUES (?, ?, ?)").run(item, JSON.stringify([item]), JSON.stringify({ propose: terms.map(term => ({ term, why: 'no fit' })) }));
  prop('p1', ['Pets & Animals', 'Dog training']); prop('p2', ['Pets & Animals', 'Feline lore']);
  const version = G.genreVersion();
  try {
    assert.deepEqual(K.suggestedTerms().map(t => [t.term, t.count]), [['Pets & Animals', 2], ['Dog training', 1], ['Feline lore', 1]]);
    assert.throws(() => K.addTerm({ term: 'Dog training', as: 'shelf' }), /Which subject/);
    assert.throws(() => K.addTerm({ term: 'Dog Shows', as: 'topic', parent: 'History' }), /a subject, a shelf in a subject, or a sub-genre/, 'topics are additional tags now');
    assert.throws(() => K.addTerm({ term: 'History', as: 'subject' }), /already on the lists/);
    const out = K.addTerm({ term: 'Pets & Animals', as: 'subject', note: 'Living with and caring for animals' });
    assert.deepEqual(out.terms.map(t => t.term), ['Dog training', 'Feline lore'], 'an added term leaves the suggestions');
    assert.ok(S.subject('Pets & Animals') && G.taxonomy().genreOf.get('pets & animals').kind === 'nonfiction');
    assert.match(C.vocabulary(), /Pets & Animals — Living with and caring for animals/);
    K.addTerm({ term: 'Dog training', as: 'shelf', parent: 'Pets & Animals', note: 'Training and behaviour' });
    assert.deepEqual(S.subject('Pets & Animals')[2], ['Dog training']);
    assert.equal(G.taxonomy().tagOf.get('dog training').group, 'Shelf');
    assert.deepEqual(K.dismissTerm('Feline lore').terms, []);
    assert.equal(G.genreVersion(), version, 'adding terms relabels nothing');
    // A restart: the lists come back from the setting.
    S.setAdded([]);
    assert.equal(S.subject('Pets & Animals'), null);
    K = C.createClassifier({ db });
    assert.deepEqual(S.subject('Pets & Animals')[2], ['Dog training']);
    assert.deepEqual(K.added().map(a => [a.term, a.as, a.parent || null, a.items]), [['Pets & Animals', 'subject', null, ['p1', 'p2']], ['Dog training', 'shelf', 'Pets & Animals', ['p1']]]);
    assert.deepEqual(K.suggestedTerms(), [], 'the dismissed term stays dismissed');
  } finally { S.setAdded([]); }
});

test('an admin moves a book between fiction and non-fiction (Three Utopias to Philosophy); classifying again names the terms added for it', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, field_sources) VALUES ('tu', 'Three Utopias', 'three utopias', 'fiction', '["Literary Fiction"]', '[]', '{"kind":"file"}'),
      ('dog', 'The New Complete Dog Book', 'new complete dog book', 'nonfiction', '["Reference"]', '[]', '{}');`);
  const prompts = [];
  const ai = { complete: async ({ prompt }) => { prompts.push(prompt); return { model: 'stub', text: '{"kind":"nonfiction","subject":"Pets & Animals","confidence":"sure","reason":"Dogs."}' }; } };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0 });
  try {
    const v = K.setByAdmin('tu', { kind: 'nonfiction', home: 'Philosophy and Religion', shelf: 'Movements & Ideas' });
    assert.deepEqual([v.kind, v.home, v.shelf, v.source], ['nonfiction', 'Philosophy and Religion', 'Movements & Ideas', 'admin']);
    const b = db.prepare("SELECT kind, field_sources, genres FROM books WHERE id = 'tu'").get();
    assert.equal(b.kind, 'nonfiction');
    assert.equal(JSON.parse(b.field_sources).kind, 'edit', 'kept as an edit');
    assert.deepEqual(JSON.parse(b.genres), ['Philosophy and Religion']);
    // Its fiction or non-fiction is the librarian's now: classifying again says so.
    db.prepare("INSERT INTO book_classify_answers (item, book_ids, answer) VALUES ('tu', '[\"tu\"]', '{}')").run();
    await K.classifyBookAgain('tu');
    assert.match(prompts.at(-1), /fiction or non-fiction: non-fiction \(decided by the librarian: keep it/);
    // Placing a book in its own kind settles it too.
    K.setByAdmin('dog', { home: 'Reference' });
    assert.equal(JSON.parse(db.prepare("SELECT field_sources FROM books WHERE id = 'dog'").get().field_sources).kind, 'edit');
    K.clearAdmin('dog');
    // The dog book suggested Pets & Animals; the admin added it; classifying again tells the AI.
    db.prepare("INSERT INTO book_classify_answers (item, book_ids, answer) VALUES ('dog', '[\"dog\"]', ?)").run(JSON.stringify({ propose: [{ term: 'Pets & Animals', why: 'a dog encyclopedia' }] }));
    K.addTerm({ term: 'Pets & Animals', as: 'subject', note: 'Living with, caring for and training pets' });
    const out = await K.classifyBookAgain('dog');
    assert.match(prompts.at(-1), /NOTE FROM THE LIBRARIAN: "Pets & Animals" \(a non-fiction subject: Living with, caring for and training pets\) was added/);
    assert.equal(out.applied + out.review, 1, 'answered (applied, or waiting for review)');
  } finally { S.setAdded([]); }
});

test('tagging v2 step 1 (2026-12-07): every row lists all its shelves with no home; topics and any-genre tags become additional tags; an older library is filled in once', async () => {
  G.setTaxonomy(null);
  const ET = require('./extraTags');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages) VALUES
      ('ce', 'Christian Ethics', 'christian ethics', 'nonfiction', '[]', '[]', 'An introduction to Christian moral thought, from the Gospels to modern debates.', '2010', 150),
      ('ol', 'Outlander', 'outlander', 'fiction', '[]', '[]', 'A nurse from 1945 falls through time to eighteenth-century Scotland.', '1991', 600),
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '[]', '[]', 'Between 1949 and 1951, 123,000 Iraqi Jews left their country for the newly established Israeli state.', '2017', 320);
    -- A library classified before step 1: rows with home and second only.
    CREATE TABLE book_class (book_id TEXT PRIMARY KEY, kind TEXT NOT NULL, home TEXT NOT NULL, shelf TEXT, second TEXT, second_shelf TEXT, tags TEXT NOT NULL DEFAULT '[]',
      period TEXT, form TEXT, audience TEXT, main_place TEXT, second_place TEXT, regions TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL, answer_id INTEGER, run_id TEXT, confidence TEXT, updated_at TEXT);
    INSERT INTO book_class (book_id, kind, home, shelf, second, second_shelf, tags, period, source) VALUES
      ('ce', 'nonfiction', 'Philosophy and Religion', 'Ethics', 'Philosophy and Religion', 'Christianity', '[]', NULL, 'classifier'),
      ('ol', 'fiction', 'Historical Fiction', NULL, 'Romance', NULL, '["Love Story","Science Fantasy","Time Travel"]', 'Early modern', 'classifier'),
      ('ie', 'nonfiction', 'History', '20th century', NULL, NULL, '["Migration & Diaspora"]', NULL, 'classifier');`);
  const answer = '{"kind":"nonfiction","subject":"History","shelf":"20th century","topics":["Migration & Diaspora"],"second":{"subject":"Politics and Social Sciences","shelf":"Society"},"confidence":"sure","reason":"x","propose":[]}';
  const K = C.createClassifier({ db, ai: { complete: async () => ({ text: answer, model: 'stub-model' }) }, aiReady: () => true, callCost: () => 0.01 });
  const row = id => db.prepare('SELECT subjects, shelves, periods FROM book_class WHERE book_id = ?').get(id);
  const lists = id => { const r = row(id); return { subjects: JSON.parse(r.subjects), shelves: JSON.parse(r.shelves), periods: JSON.parse(r.periods) }; };
  const terms = id => ET.termsOf(db, id).map(t => `${t.term}:${t.source}`);
  // Filled in once: Christian Ethics stands on Ethics and Christianity alike.
  assert.deepEqual(lists('ce'), { subjects: ['Philosophy and Religion'], shelves: [{ subject: 'Philosophy and Religion', shelf: 'Ethics' }, { subject: 'Philosophy and Religion', shelf: 'Christianity' }], periods: [] });
  assert.deepEqual(lists('ol'), { subjects: ['Historical Fiction', 'Romance'], shelves: [{ subject: 'Historical Fiction', shelf: null }, { subject: 'Romance', shelf: null }], periods: ['Early modern'] });
  assert.deepEqual(lists('ie').periods, ['20th century'], 'a History period shelf is a period');
  // Fiction's any-genre tags and non-fiction's topics are additional tags; Science Fantasy stays in the scheme.
  assert.deepEqual(terms('ol'), ['Love Story:scheme', 'Time Travel:scheme']);
  assert.deepEqual(terms('ie'), ['Migration & Diaspora:scheme']);
  assert.deepEqual(K.viewOf('ce').shelves.map(s => s.shelf), ['Ethics', 'Christianity']);
  // A term from another source is left alone when the row changes.
  db.prepare("INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES ('ie', 'Iraqi Jews', 3, 'edit')").run();
  // A new answer keeps the lists in step (applied by the backlog, with its second subject).
  db.prepare("DELETE FROM book_class WHERE book_id = 'ie'").run();
  K.runBacklog(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(lists('ie').shelves, [{ subject: 'History', shelf: '20th century' }, { subject: 'Politics and Social Sciences', shelf: 'Society' }]);
  assert.deepEqual(lists('ie').subjects, ['History', 'Politics and Social Sciences']);
  assert.deepEqual(terms('ie'), ['Iraqi Jews:edit', 'Migration & Diaspora:classifier'], 'the classifier\'s own terms (version 7)');
  // An admin's choice, and Undo, keep them in step too.
  K.setByAdmin('ce', { home: 'Philosophy and Religion', shelf: 'Christianity' });
  assert.deepEqual(lists('ce').shelves, [{ subject: 'Philosophy and Religion', shelf: 'Christianity' }]);
  const run = K.runs().find(r => r.applied > 0);
  K.undoRun(run.id);
  assert.equal(row('ie'), undefined);
  assert.deepEqual(terms('ie'), ['Iraqi Jews:edit'], 'carried-over and classifier terms go with the row');
  // Starting again fills in nothing twice.
  C.createClassifier({ db, ai: null });
  assert.deepEqual(terms('ol'), ['Love Story:scheme', 'Time Travel:scheme']);
});

test('tagging v2 step 2 (2026-12-07): an admin places a book on up to three shelves; the labels carry them and code shelves by the labels; the check lists books whose labels differ', () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, locked, description, first_published, pages) VALUES
      ('aj', 'Between Allah & Jesus', 'between allah', 'nonfiction', '[]', '[]', '[]', 'Jesus in the Qur''an and the Gospels.', '2010', 200),
      ('ct', 'Children of Time', 'children of time', 'fiction', '["Science Fiction"]', '[]', '[]', 'Spiders.', '2015', 600);`);
  const K = C.createClassifier({ db, ai: null });
  const pr = shelf => ({ subject: 'Philosophy and Religion', shelf });
  assert.throws(() => K.setByAdmin('aj', { kind: 'nonfiction', shelves: [pr('Islam'), pr('Christianity'), pr('Judaism'), pr('Ethics')] }), /At most 3/);
  assert.throws(() => K.setByAdmin('aj', { kind: 'nonfiction', shelves: [pr('Islam'), pr('Islam')] }), /another shelf/);
  let v = K.setByAdmin('aj', { kind: 'nonfiction', shelves: [pr('Comparative Religion'), pr('Islam'), pr('Christianity')] });
  assert.deepEqual(v.shelves, [pr('Comparative Religion'), pr('Islam'), pr('Christianity')]);
  assert.deepEqual([v.home, v.shelf, v.secondShelf, v.source], ['Philosophy and Religion', 'Comparative Religion', 'Islam', 'admin']);
  const b = db.prepare("SELECT genres, tags FROM books WHERE id = 'aj'").get();
  assert.deepEqual([JSON.parse(b.genres), JSON.parse(b.tags)], [['Philosophy and Religion'], ['Comparative Religion', 'Islam', 'Christianity']], 'all three shelves are labels');
  assert.deepEqual(JSON.parse(K.classOf('aj').shelves).length, 3);
  // A book never classified, labelled with a genre of the scheme, is shelved by its labels.
  assert.deepEqual([K.viewOf('ct').source, K.viewOf('ct').shelves], ['tags', [{ subject: 'Science Fiction', shelf: null }]]);
  // The check: the same for aj; ct is labelled but not classified; a label changed by hand differs.
  let check = K.shelvingCheck();
  assert.deepEqual([check.same, check.differ.map(d => [d.id, d.classifier])], [1, [['ct', null]]]);
  db.prepare(`UPDATE books SET tags = '["Islam"]', locked = '["tags"]' WHERE id = 'aj'`).run();
  check = K.shelvingCheck();
  assert.deepEqual(check.differ.find(d => d.id === 'aj'), { id: 'aj', title: 'Between Allah & Jesus', kind: 'nonfiction', classifier: [pr('Comparative Religion'), pr('Islam'), pr('Christianity')], labels: [pr('Islam')], edited: true });
  assert.deepEqual(K.viewOf('aj').shelves, [pr('Islam')], 'the book page follows the labels');
  // The old form (home and second) still works; labels locked by hand take the admin's shelves and keep the rest.
  db.prepare(`UPDATE books SET tags = '["Islam","Interfaith"]' WHERE id = 'aj'`).run();
  v = K.setByAdmin('aj', { home: 'Philosophy and Religion', shelf: 'Ethics', second: 'Philosophy and Religion', secondShelf: 'Christianity' });
  assert.deepEqual(JSON.parse(K.classOf('aj').shelves), [pr('Ethics'), pr('Christianity')]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'aj'").get().tags), ['Ethics', 'Christianity', 'Interfaith']);
  assert.deepEqual(v.shelves, [pr('Ethics'), pr('Christianity')]);
});

test('version 7 (2026-12-07, tagging v2 step 3): up to three shelves and weighted additional tags from one answer; the terms in use go with the question; aliases merge spellings', async () => {
  G.setTaxonomy(null);
  const ET = require('./extraTags');
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages) VALUES
      ('ce', 'Christian Ethics', 'christian ethics', 'nonfiction', '[]', '[]', 'An introduction to Christian moral thought, from the Gospels and the Church Fathers to modern debates on war and life.', '2010', 150),
      ('old', 'An Older Book', 'older book', 'nonfiction', '[]', '[]', 'x', '2000', 100);`);
  const asked = [];
  const reply = '{"kind":"nonfiction","subject":"Philosophy and Religion","shelves":[{"subject":"Philosophy and Religion","shelf":"Ethics"},{"subject":"Philosophy and Religion","shelf":"Christianity"}],' +
    '"extraTags":[{"term":"Moral Theology","weight":3},{"term":"Just War","weight":2},{"term":"Bioethics","weight":1},{"term":"Ethics","weight":3}],"confidence":"sure","reason":"x","propose":[]}';
  const systems = [];
  const K = C.createClassifier({ db, ai: { complete: async ({ prompt, system }) => { asked.push(prompt); systems.push(system); return { text: reply, model: 'stub-model' }; } }, aiReady: () => true, callCost: () => 0.01 });
  db.exec(`INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES ('old', 'Just War Theory', 2, 'edit');
    INSERT INTO book_extra_tag_aliases (alias, term) VALUES ('Just War', 'Just War Theory');`);
  K.runBacklog(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.match(asked[0], /Additional tags in use \(reuse one whenever it fits\): Just War Theory/);
  // The instructions are the system prompt, cached in a run of several (2026-12-08); the book and the terms in use follow.
  const instr = systems[0][1];
  assert.match(instr.text, /sub-genres: Space Opera/, 'the vocabulary names sub-genres');
  assert.doesNotMatch(instr.text, /topics:/, 'topics are additional tags now');
  assert.deepEqual(instr.cache_control, { type: 'ephemeral' });
  assert.doesNotMatch(asked[0], /The vocabulary:/);
  assert.deepEqual(JSON.parse(K.classOf('ce').shelves), [{ subject: 'Philosophy and Religion', shelf: 'Ethics' }, { subject: 'Philosophy and Religion', shelf: 'Christianity' }]);
  assert.deepEqual(ET.termsOf(db, 'ce').map(t => [t.term, t.weight, t.source]), [['Moral Theology', 3, 'classifier'], ['Just War Theory', 2, 'classifier'], ['Bioethics', 1, 'classifier']],
    'the alias gives the term in use; a scheme name (Ethics) is no additional tag');
  const b = db.prepare("SELECT genres, tags FROM books WHERE id = 'ce'").get();
  assert.deepEqual([JSON.parse(b.genres), JSON.parse(b.tags)], [['Philosophy and Religion'], ['Ethics', 'Christianity']], 'the labels hold only the scheme\'s names');
  assert.deepEqual(K.viewOf('ce').shelves.map(s => s.shelf), ['Ethics', 'Christianity'], 'and shelve the book on both');
});

test('the trial (2026-12-07, tagging v2 step 4): books asked afresh over an admin\'s choice; a run\'s answers beside the labels before it', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, locked, description, first_published, pages) VALUES
      ('ce', 'Christian Ethics', 'christian ethics', 'nonfiction', '["Philosophy and Religion"]', '["Ethics","Cold War"]', '[]', 'An introduction to Christian moral thought, from the Gospels and the Church Fathers to modern debates on war and life.', '2010', 150),
      ('lk', 'Locked Book', 'locked book', 'nonfiction', '["Philosophy and Religion"]', '["Islam"]', '["tags"]', 'A book whose tags an admin chose by hand, about Islam and Christianity side by side in history.', '2010', 150);`);
  const reply = '{"kind":"nonfiction","subject":"Philosophy and Religion","shelves":[{"subject":"Philosophy and Religion","shelf":"Ethics"},{"subject":"Philosophy and Religion","shelf":"Christianity"}],"extraTags":[{"term":"Moral Theology","weight":3}],"confidence":"sure","reason":"x","propose":[]}';
  const systems = [];
  const K = C.createClassifier({ db, ai: { complete: async ({ system }) => { systems.push(system); return { text: reply, model: 'stub-model' }; } }, aiReady: () => true, callCost: () => 0.02 });
  K.setByAdmin('ce', { kind: 'nonfiction', shelves: [{ subject: 'Philosophy and Religion', shelf: 'Ethics' }] });
  K.classifyItemsAgain(['ce', 'lk', 'ce'], { override: new Set(['ce', 'lk']) }); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual([K.job().total, K.job().applied, K.job().skipped], [2, 1, 1]);
  assert.equal(K.classOf('ce').source, 'classifier', 'the admin\'s choice gives way for a chosen book');
  const run = K.runs()[0];
  assert.match(run.kind, /again/);
  const [ce, lk] = K.runAnswers(run.id);
  assert.deepEqual([ce.status, ce.now.shelves.map(x => x.shelf), ce.proposal.shelves.map(x => x.shelf), ce.proposal.extra.map(t => t.term)], ['applied', ['Ethics'], ['Ethics', 'Christianity'], ['Moral Theology']]);
  assert.deepEqual(ce.now.tags, ['Ethics'], 'the labels as they were before the run');
  assert.deepEqual([lk.status, lk.now.tags], ['kept', ['Islam']], 'labels changed by hand: the answer is shown but not written');
  assert.ok(systems.every(x => x[1].cache_control), 'a run of several caches the instructions');
  await K.classifyBookAgain('ce');
  assert.equal(systems.at(-1)[1].cache_control, undefined, 'a single book does not (a cache write costs more)');
});

test('after the trial (2026-12-07): Surveys or periods, never both; tags without the author, the title, awards and formats; short words small; at most 12', () => {
  G.setTaxonomy(null);
  let a = C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelves: [{ subject: 'History', shelf: '19th century' }, { subject: 'History', shelf: '20th century' }, { subject: 'History', shelf: 'Surveys' }], confidence: 'sure' });
  assert.deepEqual(a.shelves, [{ subject: 'History', shelf: 'Surveys' }]);
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelves: [{ subject: 'Politics and Social Sciences', shelf: 'International Relations' }], confidence: 'sure',
    extraTags: ['Henry Kissinger', 'Crisis', 'Foreign Policy', 'clash Of Cultures', 'Opening To China', 'Pulitzer Prize Winner', 'Hugo Nominee', 'Bestseller', 'Movie Adaptations', 'Short Introduction', 'Textbook', 'AI Governance', 'Terms Of Art', ...Array.from({ length: 12 }, (_, i) => `Term ${i}`)] });
  assert.deepEqual(a.extra.slice(0, 6).map(t => t.term), ['Henry Kissinger', 'Crisis', 'Foreign Policy', 'Clash of Cultures', 'Opening to China', 'AI Governance']);
  assert.equal(a.extra.length, 12, 'at most 12');
  const p = C.proposalOf(a, { description: 'x'.repeat(100), names: ['Crisis: The Anatomy of Two Major Foreign Policy Crises', 'Henry Kissinger'] });
  assert.deepEqual(p.extra.slice(0, 4).map(t => t.term), ['Foreign Policy', 'Clash of Cultures', 'Opening to China', 'AI Governance'], 'the author and the title are no additional tags');
});

test('the shelves now go with the question, to be kept unless wrong (2026-12-08); a book not shelved yet has none', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description) VALUES
      ('hc', 'Hamas Contained', 'hamas contained', 'nonfiction', '["Politics and Social Sciences","History"]', '["Security & Conflict","20th century","Israel & Palestine"]', 'x'),
      ('rd', 'The Road', 'road', 'fiction', '["Science Fiction"]', '["Post-Apocalyptic"]', 'x'),
      ('nw', 'A New Book', 'new book', NULL, '[]', '[]', 'x');`);
  const asked = [], systems = [];
  const K = C.createClassifier({ db, ai: { complete: async ({ prompt, system }) => { asked.push(prompt); systems.push(system); return { text: '{"kind":"nonfiction","subject":"History","confidence":"sure","reason":"x"}', model: 'stub' }; } },
    aiReady: () => true, callCost: () => 0 });
  for (const id of ['hc', 'rd', 'nw']) await K.askItem({ item: id, bookIds: [id], name: id });
  assert.match(asked[0], /Shelved now \(non-fiction\): Politics and Social Sciences › Security & Conflict; History › 20th century; places Israel & Palestine\./);
  assert.match(asked[1], /Shelved now \(fiction\): Science Fiction; sub-genres Post-Apocalyptic\./);
  assert.doesNotMatch(asked[2], /Shelved now/);
  assert.match(systems[0][1].text, /When the book's shelves now are given, keep them/);
});

test('the retag (2026-12-08, tagging v2 step 5): every book asked again with its shelves now; shelf changes applied with Undo; a stopped retag continues', async () => {
  G.setTaxonomy(null);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, locked, description) VALUES
      ('ge', 'Genesis', 'genesis', 'nonfiction', '["Science, Technology and Nature","Philosophy and Religion"]', '["Technology & Computing","Ethics"]', NULL, 'A statesman and two technologists on how artificial intelligence will change knowledge, power, war and what it means to be human.'),
      ('ak', 'America''s Kingdom', 'americas kingdom', 'nonfiction', '["History"]', '["20th century"]', NULL, 'The story of the American oil company Aramco in Saudi Arabia, its camps, its myths and its place in American foreign policy.'),
      ('hl', 'Hand Locked', 'hand locked', 'nonfiction', '["History"]', '["Surveys"]', '["tags"]', 'x');`);
  const asked = [];
  const reply = '{"kind":"nonfiction","subject":"Science, Technology and Nature","shelves":[{"subject":"Science, Technology and Nature","shelf":"Technology & Computing"},{"subject":"Politics and Social Sciences","shelf":"International Relations"}],' +
    '"extraTags":[{"term":"Artificial Intelligence","weight":3}],"confidence":"likely","reason":"x","propose":[]}';
  const K = C.createClassifier({ db, ai: { complete: async ({ prompt }) => { asked.push(prompt); return { text: reply, model: 'stub' }; } }, aiReady: () => true, callCost: () => 0.008 });
  // Already classified books are asked too; a book changed by hand is not.
  assert.deepEqual(K.retagItems().left.map(it => it.item), ['ak', 'ge']);
  assert.deepEqual([K.retagStatus().items, K.retagStatus().left, K.retagStatus().since], [2, 2, null]);
  K.runRetag(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(K.job().kind, 'retag');
  assert.equal(asked.length, 2);
  assert.match(asked[1], /Shelved now \(non-fiction\): Science, Technology and Nature › Technology & Computing; Philosophy and Religion › Ethics\./);
  assert.deepEqual(K.viewOf('ge').shelves.map(x => x.shelf), ['Technology & Computing', 'International Relations'], 'the shelf change is applied');
  assert.deepEqual(require('./extraTags').termsOf(db, 'ge').map(t => t.term), ['Artificial Intelligence']);
  const ans = K.runAnswers(K.job().runId);
  assert.deepEqual(ans.map(a => [a.bookId, a.shelvesChanged]), [['ak', true], ['ge', true]]);
  assert.deepEqual(ans[1].now.shelves.map(x => x.shelf), ['Technology & Computing', 'Ethics'], 'the shelves before the run');
  // Finished: nothing left; the next click begins again.
  assert.equal(K.retagStatus().left, 0);
  // Undo puts the shelves back.
  const runId = K.job().runId;
  K.undoRun(runId);
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'ge'").get().tags), ['Technology & Computing', 'Ethics']);
  // A stopped retag continues with the items not answered since it began.
  db.prepare("UPDATE settings SET value = datetime('now', '-1 hour') WHERE key = 'books_retag_since'").run();
  db.prepare("UPDATE book_classify_answers SET created_at = datetime('now', '-2 hours') WHERE item = 'ge'").run();
  assert.deepEqual(K.retagItems().left.map(it => it.item), ['ge']);
});
