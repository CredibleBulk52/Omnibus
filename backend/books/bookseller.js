'use strict';
// ─── Books: the bookseller, Mortimer Vellum (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md) ───
// The Books side's assistant, built the way Comic Book Guy is (backend/assistant.js): the reader's question goes to
// the model with his character (booksellerPersona.js), a PAGE line for what the reader has open, and a few lookup
// tools that run against the Books database. He ends by calling `respond` with { answer, refs, picks }.
//   refs   library books, series and authors: kept only when the id exists, shown as links.
//   picks  books the library does not have, kept only when their key came back from discover_search or find_book in
//          this question; shown as cards with Want it / Follow the series / Request it (Discover's actions).
// Routing as on comics: Quick Answers (Settings › AI Models, quick_answer) is the first stop and may hand_off to Long
// Answers (long_answer); Quick has one web_lookup, Long up to 3 web searches. Round 1 (user): persona, page tours,
// what to read next, series and author guidance, questions about a book.
//
// Routes:
//   GET  /api/books-assistant/status   enabled, name, avatar, today's usage
//   POST /api/books-assistant/chat     { messages: [{ role, content, refs?, picks? }], context: { page, bookId, seriesId, authorId, shelfId, … } }
//   GET  /api/books-assistant/avatar   public image (the user's own art; none → the app draws a monogram)
//   POST /api/books-assistant/avatar   admin; raw image body       DELETE: back to the monogram
//   PUT  /api/books-assistant/settings admin; { enabled, name }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEFAULT_NAME, systemPrompt, PAGE_GUIDES, APP_GUIDE, TOUR_Q, HELP_INTENT } = require('./booksellerPersona');
const { suggestBooks } = require('./bookSearch');
const { createBookCards, synopsisOf } = require('./bookCards');
const { createBookStory } = require('./bookStory');
const { titleKey, surname, mainPart } = require('./topShelf');
const L = require('./libScope');   // the Books libraries a request may see (2026-12-05)
const { shelve } = require('./shelving');

const MAX_TURNS = 6, HISTORY_TURNS = 12, HISTORY_CHARS = 5000;
const MAX_TOKENS = 2000, MAX_TOKENS_LONG = 4000, CALL_TIMEOUT_MS = 180000;
const TOUR_TTL_DAYS = 7;
const PHRASES_SHOWN = 8, PHRASES_KEPT = 40;
const FULL_RECAP = /^\s*full recap\b/i;
const STORY_BUDGET = 40000;   // characters of part notes one story_so_far result may carry
const CATCHPHRASE = /\bsigh[.…\s]+very well\b|\bwell,?\s+actually\b/i;
const STOCK_PHRASES = ['A defensible choice', 'Regrettably', 'One assumes', 'If you insist', 'Hm.', 'Sigh', 'annoyingly defensible', 'I dislike agreeing', 'Verdict', 'I concede'];
const strip = t => String(t || '')
  .replace(/cite(?:[^]*)+/g, '').replace(/[-]/g, '')
  .replace(/<\/?(antml:)?cite[^>]*>/gi, '').replace(/\bcite(?:turn\d+(?:search|news|view|fetch)\d+)+/g, '').replace(/^#{1,6}\s+/gm, '').replace(/[ \t]{2,}/g, ' ').trim();
const clean = (v, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function createBookseller(deps) {
  const { db, getSetting, setSetting = null, logger, ai, modelFor, dataDir } = deps;
  const webLookup = deps.webLookup || null;            // { lookup(question, opts) } (the shared Web Search task)
  const hardcover = deps.hardcover || null;            // find_book
  const discover = deps.discover || null;              // discover_search, cards for books not in the library
  const topShelf = deps.topShelf || null;
  const monitor = deps.monitor || null;                // downloads_status (read only)
  // story_so_far and passages (round 2): the book's own text, up to the reader's place (bookStory.js).
  const story = deps.story || (deps.getRoot && ai ? createBookStory({ db, getRoot: deps.getRoot, ai, modelFor, logger }) : null);
  // Chapter summaries as a PDF (2026-12-09; chapterSummaries.js): from the same notes; the book's page and his tool.
  const summaries = deps.summaries !== undefined ? deps.summaries
    : story && ai ? require('./chapterSummaries').createChapterSummaries({ db, story, ai, modelFor, logger, coverDir: deps.coverDir || null }) : null;
  const callModel = deps.callModel || ((body, meta) => ai.request(body, { timeout: CALL_TIMEOUT_MS, task: meta.task, source: meta.source || 'live', jobId: meta.jobId }));
  const run = deps.aiRun || ((o, fn) => fn());
  const estimateCost = deps.estimateCost || (() => 0);
  const cards = createBookCards({ db, topShelf });
  const AVATAR_FILE = path.join(dataDir || '.', 'books-assistant-avatar.png');

  db.exec(`CREATE TABLE IF NOT EXISTS ai_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, day TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')),
      model TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, cache_read INTEGER DEFAULT 0, cache_write INTEGER DEFAULT 0,
      model_calls INTEGER DEFAULT 0, tool_calls INTEGER DEFAULT 0, escalated INTEGER DEFAULT 0, ok INTEGER DEFAULT 1, error TEXT);
    CREATE TABLE IF NOT EXISTS ai_answer_cache (key TEXT PRIMARY KEY, reply TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS ai_feedback (usage_id INTEGER PRIMARY KEY, user_id TEXT, rating INTEGER NOT NULL, question TEXT, answer TEXT, page TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS book_assistant_phrases (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, opening TEXT, ending TEXT, stock TEXT,
      catchphrase INTEGER, created_at TEXT DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS book_assistant_phrases_user ON book_assistant_phrases(user_id, id);`);
  for (const [col, type] of [['web_searches', 'INTEGER DEFAULT 0'], ['kind', 'TEXT']]) { try { db.exec(`ALTER TABLE ai_usage ADD COLUMN ${col} ${type}`); } catch { /* there */ } }

  // Settings: his own name and switch; the day's limit, the month's cap and web search are shared with Comic Book Guy
  // (one AI allowance per reader).
  const cfg = () => ({
    enabled: (getSetting('books_assistant_enabled') ?? 'true') !== 'false',
    name: clean(getSetting('books_assistant_name'), 60) || DEFAULT_NAME,
    dailyLimit: Math.max(0, parseInt(getSetting('assistant_daily_limit') ?? '20', 10) || 0),
    monthlyCap: Math.max(0, parseFloat(getSetting('assistant_monthly_cap') ?? '0') || 0),
    webSearch: (getSetting('assistant_web_search') ?? 'true') !== 'false',
    quickModel: modelFor('quick_answer'),
    longModel: modelFor('long_answer'),
  });
  const today = () => new Date().toISOString().slice(0, 10);
  // Questions asked today (recap notes and second opinions are spending, not questions: counted in the month's budget only).
  const usedToday = userId => db.prepare(`SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND day = ? AND ok = 1 AND COALESCE(model, '') != 'cache'
    AND COALESCE(kind, '') NOT IN ('books-notes', 'books-review', 'books-club', 'books-summaries', 'cbg-club')`).get(userId, today()).n;
  const monthCost = () => db.prepare('SELECT model, input_tokens, output_tokens, web_searches FROM ai_usage WHERE day >= ?').all(`${today().slice(0, 7)}-01`)
    .reduce((t, r) => t + (estimateCost(r.model, { input_tokens: r.input_tokens || 0, output_tokens: r.output_tokens || 0 }) || 0) + (r.web_searches || 0) * 0.01, 0);

  // ── The library, for the tools and the PAGE line ──
  const q = {
    book: db.prepare('SELECT id, title, subtitle, year, first_published, kind FROM books WHERE id = ?'),
    authors: db.prepare(`SELECT p.id, p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`),
    series: db.prepare('SELECT id, name FROM book_series WHERE id = ?'),
    seriesBooks: db.prepare(`SELECT b.id, b.title, b.first_published, b.year, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ?
      ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`),
    person: db.prepare('SELECT id, name FROM book_people WHERE id = ?'),
    personBooks: db.prepare(`SELECT b.id, b.title, b.first_published, b.year FROM book_credits c JOIN books b ON b.id = c.book_id WHERE c.person_id = ? AND c.role IN ('author', 'editor')
      ORDER BY COALESCE(b.first_published, b.year), b.sort_title`),
    shelf: db.prepare('SELECT id, name, kind, owner_id, visibility FROM book_shelves WHERE id = ?'),
  };
  const reading = (() => { try { return db.prepare('SELECT book_id, fraction, finished, updated_at, finished_at FROM book_progress WHERE user_id = ? AND book_id = ?'); } catch { return null; } })();
  const byLine = id => q.authors.all(id).map(a => a.name).join(', ');
  const year = b => Number(b.first_published || b.year) || null;
  const bookLine = b => `"${b.title}"${byLine(b.id) ? ` by ${byLine(b.id)}` : ''}${year(b) ? ` (${year(b)})` : ''} [book_id ${b.id}]`;
  const stateOf = (userId, id) => {
    const r = reading && userId ? reading.get(String(userId), id) : null;
    return !r ? null : r.finished ? 'finished' : r.fraction > 0 ? `${Math.round(r.fraction * 100)}% read` : null;
  };

  // The reader's book club (club.js, 2026-12-05): its book and next meeting; on the club page, the pool too.
  function clubLine(userId, onPage) {
    try {
      const c = deps.club?.brief(String(userId || ''));
      if (!c) return '';
      const book = e => (e ? `"${e.title}"${e.book?.id ? ` [book_id ${e.book.id}]` : ' (not in the library yet)'}` : null);
      const parts = [c.current ? `reading ${book(c.current)}` : 'no book chosen yet', c.next ? `next up ${book(c.next)}` : null,
        c.meeting ? `next meeting ${new Date(c.meeting.startsAt).toUTCString()}` : 'no meeting set'].filter(Boolean);
      return (
        `\nCLUB: the reader is in the book club "${clean(c.name, 80)}": ${parts.join('; ')}.` +
        (onPage && c.pool.length
          ? ` In the pool (nominated, not yet chosen): ${c.pool
              .slice(0, 30)
              .map(p => `"${p.title}"${p.by ? ` by ${p.by}` : ''}${p.book_id ? ` [book_id ${p.book_id}]` : ''}`)
              .join('; ')}.`
          : '')
      );
    } catch (e) { logger?.warn?.('books-assistant', 'Club line failed', { error: e.message }); return ''; }
  }
  function pageLine(ctx = {}, userId) {
    const page = String(ctx.page || '');
    try {
      if (page === 'book' && ctx.bookId) {
        const b = q.book.get(String(ctx.bookId));
        if (b) { const s = stateOf(userId, b.id); return `PAGE: the reader has a book's page open: ${bookLine(b)}${s ? `; they have ${s === 'finished' ? 'finished it' : `read ${s.replace(' read', '')} of it`}` : '; not started'}. book_details gives the rest.`; }
      }
      if (page === 'series' && ctx.seriesId) {
        const s = q.series.get(String(ctx.seriesId));
        if (s) {
          const list = q.seriesBooks.all(s.id);
          const done = list.filter(b => stateOf(userId, b.id) === 'finished').length;
          return `PAGE: the reader has a series page open: "${s.name}" [series_id ${s.id}], ${list.length} book${list.length === 1 ? '' : 's'} in the library${done ? `, ${done} finished by the reader` : ''}: ${list
            .slice(0, 25)
            .map(b => `${b.position ? `#${b.position} ` : ''}"${b.title}" [book_id ${b.id}]`)
            .join('; ')}.`;
        }
      }
      if (page === 'author' && ctx.authorId) {
        const p = q.person.get(String(ctx.authorId));
        if (p) {
          const list = q.personBooks.all(p.id);
          return `PAGE: the reader has an author page open: ${p.name} [author_id ${p.id}], ${list.length} book${list.length === 1 ? '' : 's'} in the library: ${list
            .slice(0, 25)
            .map(b => `"${b.title}" [book_id ${b.id}]`)
            .join('; ')}.`;
        }
      }
      if (page === 'shelf' && ctx.shelfId) {
        const s = q.shelf.get(String(ctx.shelfId));
        if (s && (s.owner_id === String(userId) || s.visibility !== 'private')) return `PAGE: the reader has a shelf open: "${s.name}"${s.kind === 'nightstand' ? ' (their Nightstand)' : ''}.`;
      }
      if (page === 'downloads' && ctx.followId && monitor?.membersOf) {
        const f = followRow(ctx.followId);
        if (f) {
          const v = followedView(f);
          if (v.summary) return `PAGE: the reader is on Downloads with the card of the followed ${f.kind} "${f.name}" open [follow_id ${f.id}]: ${v.listed} books listed (${v.summary.in_library} in the library, ${v.summary.on_wanted} on Wanted, ${v.summary.upcoming} upcoming, ${v.summary.missing} missing, ${v.summary.extras} set aside as extras). "This" and "these" mean that list: followed_books gives it.`;
        }
      }
      if (page === 'discover_shelf') return `PAGE: a Discover shelf in full (books the library does not have): ${clean(ctx.label || ctx.shelf, 80)}.`;
      if (page === 'reader' && ctx.bookId) {
        const b = q.book.get(String(ctx.bookId));
        if (b) {
          // 2026-12-06: the chapter as "N of M" from the book's contents, and the page itself (user: "can he read current
          // displayed page like comic book guy?").
          const f = Number(ctx.fraction), n = Number(ctx.chapterIndex), m = Number(ctx.chapterCount);
          const ofM = Number.isInteger(n) && m > 0 ? ` (chapter ${n + 1} of ${m} in the contents)` : '';
          const where = [Number.isFinite(f) && f > 0 ? `${Math.round(f * 100)}% through` : null, ctx.chapter ? `in "${clean(ctx.chapter, 80)}"${ofM}` : null].filter(Boolean).join(', ');
          const quote = clean(ctx.quote, 1500), onPage = clean(ctx.pageText, 4000);
          return `PAGE: the reader is reading ${bookLine(b)} in the reader${where ? `, ${where}` : ''}. Nothing past their place. story_so_far, story_detail and passages default to this book and stop at their place.`
            + (onPage ? `\nON THE PAGE NOW (the text on the reader's screen): "${onPage}"` : '')
            + (quote ? `\nSELECTED PASSAGE (the reader selected this text and asks about it): "${quote}"` : '');
        }
      }
      if (page === 'listen' && ctx.bookId) {
        const b = q.book.get(String(ctx.bookId));
        if (b) return `PAGE: the reader is listening to ${bookLine(b)} in the audiobook player, ${listenWhere(ctx)}. Nothing past their place. story_so_far, story_detail and passages default to this book and stop at their place (found in the ebook's text by the chapter).${hasText(b.id) ? '' : ' This book has no ebook in the library, so its text cannot be read.'}`;
      }
    } catch (e) { logger?.warn?.('books-assistant', 'Page line failed', { error: e.message }); }
    const names = { home: 'the Books home', fiction: 'the Fiction Library', nonfiction: 'the Non-fiction Library', library: 'the whole library list', top_shelf: 'the Top Shelf',
      discover: 'Discover (books the library does not have)', shelves: 'My Shelves', offline: 'On this device', downloads: 'Downloads', search: 'search results', genre: 'a genre page', tag: 'a tag page',
      admin: 'Manage library', settings: 'Books settings', club: 'the Book Club page' };
    return `PAGE: the reader is on ${names[page] || 'a Books page'}.${ctx.q ? ` They searched for "${clean(ctx.q, 80)}".` : ''}`;
  }
  // Where a listener is: "chapter "Chapter 12" (12 of 40), 3:02:11 of 14:20:05 (21%)" (the player's context, 2026-12-06).
  const hms = s => {
    s = Math.max(0, Math.floor(Number(s) || 0));
    const h = Math.floor(s / 3600),
      m = Math.floor((s % 3600) / 60);
    return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
  };
  function listenWhere(ctx) {
    const n = Number(ctx.listenChapterIndex ?? ctx.chapterIndex), m = Number(ctx.listenChapterCount ?? ctx.chapterCount), pos = Number(ctx.listenPosition), len = Number(ctx.listenDuration);
    const title = clean(ctx.listenChapter ?? ctx.chapter, 80);
    return [title ? `chapter "${title}"${Number.isInteger(n) && m > 0 ? ` (${n + 1} of ${m})` : ''}` : null,
      len > 0 ? `${hms(pos)} of ${hms(len)} (${Math.round((pos / len) * 100)}%)` : null].filter(Boolean).join(', ') || 'place unknown';
  }
  const hasText = id => { try { return !!db.prepare("SELECT 1 FROM book_copies WHERE book_id = ? AND lower(format) IN ('epub','azw3','mobi','azw','pdf') LIMIT 1").get(String(id)); } catch { return false; } };
  // The audiobook playing in the mini player, on any other page (2026-12-06).
  function nowPlayingLine(ctx = {}) {
    if (!ctx.listenBookId || (ctx.page === 'listen' && ctx.bookId === ctx.listenBookId)) return '';
    const b = q.book.get(String(ctx.listenBookId));
    return b ? `\nNOW PLAYING (the audiobook in the mini player): ${bookLine(b)}, ${listenWhere(ctx)}.` : '';
  }
  const guideFor = (ctx, admin) => {
    const g = PAGE_GUIDES[String(ctx?.page || '')] || '';
    const keep = String(g).split('\n').filter(l => admin || !l.startsWith('[admin]')).map(l => l.replace(/^\[admin\]\s*/, '')).join(' ');
    return `PAGE GUIDE (accurate description of Omnibus; explain from this, never invent buttons): ${keep} ${APP_GUIDE.replace('{NAME}', cfg().name)}`;
  };

  // ── Tools ──
  const TOOL_DEFS = [
    {
      name: 'library_search',
      description: 'Find books, series and authors in the library by title, name or words ("dune herbert", "mistborn").',
      input_schema: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string' } } },
    },
    {
      name: 'library_browse',
      description:
        'The library\'s own books by kind: genre or subject ("Historical Fiction", "Mystery", "History"), period ("Ancient", "Medieval", "19th century"), place ("Rome", "Japan"), tag ("Classics", "War", "cozy") and/or words in the title or description ("Rome emperor"). Every field optional; give what the question names. Unread books first. With no match, lists the genres and periods the library has. Use it for every "something like…", genre, period, place or subject question.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          genre: { type: 'string' },
          period: { type: 'string' },
          place: { type: 'string' },
          tag: { type: 'string' },
          words: { type: 'string' },
          unread_only: { type: 'boolean' },
        },
      },
    },
    {
      name: 'library_like',
      description:
        'Books in the library most like one library book: the same genre, period, place and tags, and the same author. For "something like <a book the library has>".',
      input_schema: { type: 'object', additionalProperties: false, required: ['book_id'], properties: { book_id: { type: 'string' } } },
    },
    {
      name: 'book_details',
      description:
        "One library book: series and number, length and reading time, awards, adaptations, description (no spoilers in it beyond the blurb) and the reader's progress.",
      input_schema: { type: 'object', additionalProperties: false, required: ['book_id'], properties: { book_id: { type: 'string' } } },
    },
    {
      name: 'series_books',
      description: 'A library series in order: every book the library has, its number and year, and what the reader has read.',
      input_schema: { type: 'object', additionalProperties: false, required: ['series_id'], properties: { series_id: { type: 'string' } } },
    },
    {
      name: 'reading_history',
      description:
        "The reader's reading: in progress, recently finished (with authors and genres), and their Nightstand. Only for questions about the reader.",
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      name: 'top_shelf',
      description: "The library's own award winners and books adapted to screen (books the reader has, or the household has).",
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      name: 'discover_search',
      description:
        'Books the library does NOT have that Omnibus knows: prize winners, books on screen, New York Times number ones since 1950, Hardcover\'s most read, free classics. Search by title, author, mood or genre ("cozy", "space opera"); "mood:dark" or "genre:horror" for that field only. Returns keys for picks.',
      input_schema: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string' } } },
    },
    {
      name: 'find_book',
      description:
        'One book by title and author, wherever it is: in the library (a book_id for refs) or not (a key for picks, with a cover and blurb when found). Use it for a book you want to recommend that the library may not have.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: { title: { type: 'string' }, author: { type: 'string' } },
      },
    },
    {
      name: 'downloads_status',
      description:
        "Read only: the series and authors the library's downloader follows (with their follow_id), and the books it has on Wanted. You never start a download; the reader does, from a pick's card.",
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      name: 'followed_books',
      description:
        'Read only: the book list of one followed series or author, as its card on the Downloads page shows it: every book listed (number, title, release date) and its state (in the library, on Wanted, upcoming, missing, or set aside as an extra with the reason). By follow_id, or by name.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        properties: { follow_id: { type: 'string' }, name: { type: 'string' } },
      },
    },
  ];
  const STORY_TOOLS = [
    {
      name: 'story_so_far',
      description:
        "The story so far of a library book, from the book's own text: notes on each part the reader has passed and the last pages before their place. In the reader it defaults to the open book and stops at the reader's place; for another book (an earlier one in a series) it stops at the reader's saved place, or covers the whole book when they finished it. The first time for a book it is slow (notes are written once).",
      input_schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          book_id: { type: 'string' },
          whole: {
            type: 'boolean',
            description: 'The whole book: only when the reader asked for all of a book they have not finished in Omnibus.',
          },
        },
      },
    },
    {
      name: 'passages',
      description:
        'Where a name or a phrase appears in the part of a book the reader has read: how often, and the first and latest mentions with the text around them. In the reader it defaults to the open book.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: { query: { type: 'string', description: 'A name ("Mrs Danvers") or a few exact words.' }, book_id: { type: 'string' } },
      },
    },
    {
      name: 'story_detail',
      description:
        'One earlier chapter of a book in detail (story_so_far gives far stretches only as summaries): the notes on that chapter, up to the reader\'s place. By its number or name as the contents give it ("4", "Prologue"), or a span ("3-5"). In the reader or player it defaults to the open book.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['chapter'],
        properties: { chapter: { type: 'string' }, book_id: { type: 'string' } },
      },
    },
    {
      name: 'my_notes',
      description:
        "The reader's own notes on a book: the audiobook player's notepad, and their ebook highlights, notes and bookmarks (with chapter and place). Only when the reader asks about their notes, highlights or bookmarks.",
      input_schema: { type: 'object', additionalProperties: false, properties: { book_id: { type: 'string' } } },
    },
  ];
  const SUMMARY_TOOL = {
    name: 'chapter_summaries',
    description:
      "A downloadable PDF of short summaries of every chapter of a library book (the whole book, endings included), with a paragraph on the book. Without write: whether they exist (the download button then shows under your answer). write: true only when the reader asked for summaries to be made: they are written from the book's own text, which takes a minute or a few for a long book. In the reader or player it defaults to the open book. Never retell the summaries in your answer.",
    input_schema: { type: 'object', additionalProperties: false, properties: { book_id: { type: 'string' }, write: { type: 'boolean' } } },
  };
  const WEB_LOOKUP = { name: 'web_lookup', description: 'Ask the web ONE plain, self-contained question (name the book, author or series) and get short notes. At most once per question, only when the library, the tools and your memory cannot answer.',
    input_schema: { type: 'object', additionalProperties: false, required: ['question'], properties: { question: { type: 'string' } } } };
  const HAND_OFF = { name: 'hand_off', description: 'Pass the question to Long Answers: a whole author or series explained, a detailed comparison, a reading path across many books.',
    input_schema: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string' } } } };
  const RESPOND = {
    name: 'respond',
    description: 'Your final answer to the reader. Always end with this.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['answer', 'follow_ups'],
      properties: {
        answer: { type: 'string', description: 'The answer, in character, as plain prose (no ids, keys, links or headings).' },
        follow_ups: {
          type: 'array',
          maxItems: 3,
          items: { type: 'string' },
          description:
            "Two or three short follow-up questions the reader might tap next, in the reader's words (under 10 words each), specific to what you just said: deeper on the person, the history, the story behind it, related stories. Shown as buttons under your answer. Never a spoiler in them. Empty after a how-to tour, a list you built, or when nothing natural follows.",
        },
        refs: {
          type: 'array',
          maxItems: 12,
          description: 'Library items named in the answer, from the tools or the PAGE line.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'id'],
            properties: { type: { type: 'string', enum: ['book', 'series', 'author'] }, id: { type: 'string' } },
          },
        },
        picks: {
          type: 'array',
          maxItems: 6,
          description:
            'Keys of books the library does not have that you recommend (from discover_search or find_book), in the order you mention them.',
          items: { type: 'string' },
        },
        shelf: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'books'],
          description:
            'Only when the reader asks for a shelf (or a list of books to keep): the shelf you propose. The app shows it with a Save button.',
          properties: {
            name: { type: 'string' },
            description: { type: 'string' },
            books: {
              type: 'array',
              maxItems: 40,
              description:
                'In shelf order: a library book as {"book_id"}, a book the library lacks as {"key"} (a key from discover_search or find_book).',
              items: { type: 'object', additionalProperties: false, properties: { book_id: { type: 'string' }, key: { type: 'string' } } },
            },
          },
        },
      },
    },
  };

  // ── The library by kind (2026-12-05, user: "Roman historical fiction" missed I, Claudius, which the library has) ──
  // The classifier's genre, period, place and tags (book_class), the books' own genres and tags, and their descriptions.
  const hasClass = (() => { try { db.prepare('SELECT 1 FROM book_class LIMIT 1').get(); return true; } catch { return false; } })();
  // A user limited to some Books libraries (2026-12-05; libScope.js): his tools see only theirs.
  const kindRows = () => { const w = L.where(L.scoped(null), 'b.library_id', ' WHERE '); return db.prepare(`SELECT b.id, b.title, b.subtitle, b.genres, b.tags, b.locked, b.description, b.first_published, b.year, b.kind${hasClass
    ? ', k.tags AS ktags, k.period, k.main_place, k.second_place, k.regions FROM books b LEFT JOIN book_class k ON k.book_id = b.id' : ' FROM books b'}${w.sql}`).all(...w.args); };
  const arr = v => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };
  const low = v => String(v || '').toLowerCase();
  // Every shelf the book stands on, by code from its labels (2026-12-07, tagging v2; shelving.js).
  const shelvesOf = r => shelve({ kind: r.kind, genres: r.genres, tags: r.tags, locked: r.locked }).shelves.flatMap(s => [s.subject, s.shelf]).filter(Boolean);
  const kindOf = r => ({ genres: [...new Set([...shelvesOf(r), ...arr(r.genres)].filter(Boolean))], period: r.period || null,
    places: [...new Set([r.main_place, r.second_place, ...arr(r.regions)].filter(Boolean))], tags: [...new Set([...arr(r.ktags), ...arr(r.tags)])] });
  const shown = (r, st, extra = {}) => { const k = kindOf(r); return { book_id: r.id, title: r.title, authors: byLine(r.id) || undefined, year: year(r) || undefined,
    genre: k.genres.slice(0, 2).join(', ') || undefined, period: k.period || undefined, place: k.places[0] || undefined, reader: stateOf(st.userId, r.id) || 'unread', ...extra }; };
  const unreadFirst = st => (a, b) => (stateOf(st.userId, a.id) === 'finished') - (stateOf(st.userId, b.id) === 'finished');
  function browse(input, st) {
    const has = (list, v) => list.some(x => low(x).includes(low(v)) || low(v).includes(low(x)) && x.length > 3);
    const words = low(input.words).split(/[^\p{L}\p{N}']+/u).filter(w => w.length >= 3);
    const rows = kindRows().filter(r => {
      const k = kindOf(r), text = low(`${r.title} ${r.subtitle || ''} ${String(r.description || '').replace(/<[^>]+>/g, ' ')}`);
      if (input.genre && !has(k.genres, input.genre)) return false;
      if (input.period && !low(k.period).includes(low(input.period))) return false;
      if (input.place && !has(k.places, input.place) && !text.includes(low(input.place))) return false;
      if (input.tag && !has(k.tags, input.tag)) return false;
      if (words.length && !words.every(w => text.includes(w))) return false;
      if (input.unread_only && stateOf(st.userId, r.id) === 'finished') return false;
      return true;
    }).sort(unreadFirst(st));
    if (!rows.length) {
      const all = kindRows(),
        count = f => {
          const m = new Map();
          for (const r of all) for (const v of f(kindOf(r))) if (v) m.set(v, (m.get(v) || 0) + 1);
          return [...m]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 30)
            .map(([v, n]) => `${v} (${n})`);
        };
      return {
        total: 0,
        note: 'No library book matches all of that. Try fewer fields, or the genres and periods the library uses:',
        genres: count(k => k.genres.slice(0, 1)),
        periods: count(k => [k.period]),
      };
    }
    return { total: rows.length, books: rows.slice(0, 20).map(r => shown(r, st)), note: rows.length > 20 ? 'The first 20 (unread first). Narrow it with more fields.' : undefined };
  }
  function like(input, st) {
    const all = kindRows(), base = all.find(r => r.id === String(input.book_id));
    if (!base) return { error: 'No such book in the library.' };
    const b = kindOf(base), authors = new Set(q.authors.all(base.id).map(a => a.id));
    const scored = all.filter(r => r.id !== base.id).map(r => {
      const k = kindOf(r), why = [];
      let score = 0;
      const g = k.genres.filter(x => b.genres.includes(x)); if (g.length) { score += 3; why.push(g[0]); }
      if (b.period && k.period === b.period) { score += 3; why.push(b.period); }
      const p = k.places.filter(x => b.places.includes(x)); if (p.length) { score += 2; why.push(p[0]); }
      const t = k.tags.filter(x => b.tags.includes(x)); score += Math.min(3, t.length); why.push(...t.slice(0, 2));
      if (q.authors.all(r.id).some(a => authors.has(a.id))) { score += 1; why.push('same author'); }
      return { r, score, why };
    }).filter(x => x.score >= 3).sort((x, y) => y.score - x.score || unreadFirst(st)(x.r, y.r)).slice(0, 12);
    return {
      like: shown(base, st),
      books: scored.map(x => shown(x.r, st, { shared: x.why.join(', ') })),
      note: scored.length ? undefined : 'Nothing in the library shares its genre and period; try library_browse with other words.',
    };
  }

  function runTool(name, input, st) {
    const userId = st.userId;
    if (name === 'library_browse') return browse(input, st);
    if (name === 'library_like') return like(input, st);
    if (name === 'library_search') {
      const hits = suggestBooks(db, clean(input.query, 120), { limit: 12, library: L.scoped(null) });
      return hits.length ? hits.map(h => ({ type: h.type, id: h.id, label: h.label, about: h.sub || undefined, reader: h.type === 'book' ? stateOf(userId, h.id) || undefined : undefined }))
        : { note: 'Nothing in the library matches. Try another spelling, the author, or the series name.' };
    }
    if (name === 'book_details') {
      const c = L.sees(db, input.book_id) ? cards.card(String(input.book_id), userId) : null;
      if (!c) return { error: 'No such book in the library.' };
      const b = q.book.get(c.id);
      return {
        book_id: c.id,
        title: c.title,
        authors: c.authors,
        year: year(b),
        kind: b?.kind || undefined,
        series: c.series ? { series_id: c.series.id, name: c.series.name, number: c.series.position } : null,
        length: c.minutes
          ? `${c.words ? `${c.words.toLocaleString()} words, ` : c.pages ? `${c.pages} pages, ` : ''}about ${Math.round((c.minutes / 60) * 10) / 10} hours to read${c.estimate === 'pages' ? ' (estimated from pages)' : ''}`
          : null,
        description: synopsisOf(c.synopsis, 1500),
        awards: c.awards.list.map(a => `${a.name}, ${a.year}${a.result === 'won' ? '' : ` (${a.result})`}`),
        awards_total: c.awards.total,
        adaptations: c.adaptations.list.map(a => `${a.kind === 'tv' ? 'TV series' : 'Film'}: ${a.title}${a.year ? ` (${a.year})` : ''}`),
        reader: c.progress
          ? c.progress.finished
            ? 'finished'
            : `${Math.round(c.progress.fraction * 100)}% read${c.progress.minutesLeft ? `, about ${Math.round(c.progress.minutesLeft / 6) / 10} hours left` : ''}`
          : 'not started',
      };
    }
    if (name === 'series_books') {
      const s = q.series.get(String(input.series_id));
      if (!s) return { error: 'No such series in the library.' };
      return {
        series_id: s.id,
        name: s.name,
        books: q.seriesBooks
          .all(s.id)
          .filter(b => L.sees(db, b.id))
          .map(b => ({
            book_id: b.id,
            number: b.position || undefined,
            title: b.title,
            year: year(b) || undefined,
            reader: stateOf(userId, b.id) || undefined,
          })),
        note: 'Only the books the library has; numbers may skip where it lacks one.',
      };
    }
    if (name === 'reading_history') {
      if (!reading) return { note: 'No reading recorded.' };
      const rows = db.prepare('SELECT book_id, fraction, finished, updated_at, finished_at FROM book_progress WHERE user_id = ? ORDER BY COALESCE(finished_at, updated_at) DESC LIMIT 60').all(String(userId || ''));
      const view = r => {
        const b = q.book.get(r.book_id);
        if (!b) return null;
        let genres = [];
        try {
          genres = JSON.parse(db.prepare('SELECT genres FROM books WHERE id = ?').get(b.id)?.genres || '[]').slice(0, 4);
        } catch {
          /* none */
        }
        return { book_id: b.id, title: b.title, authors: byLine(b.id) || undefined, genres: genres.length ? genres : undefined };
      };
      const nightstand = (() => { try {
        const s = db.prepare("SELECT id FROM book_shelves WHERE owner_id = ? AND kind = 'nightstand'").get(String(userId || ''));
        return s
          ? db
              .prepare(
                "SELECT item_type, item_id, label FROM book_shelf_items WHERE shelf_id = ? AND item_type IN ('book', 'series') ORDER BY position, added_at LIMIT 20"
              )
              .all(s.id)
              .map(i =>
                i.item_type === 'book'
                  ? { book_id: i.item_id, title: q.book.get(i.item_id)?.title || i.label }
                  : { series_id: i.item_id, series: q.series.get(i.item_id)?.name || i.label }
              )
          : [];
      } catch { return []; } })();
      return { reading: rows.filter(r => !r.finished && r.fraction > 0).slice(0, 8).map(r => ({ ...view(r), progress: `${Math.round(r.fraction * 100)}%` })).filter(x => x.book_id),
        finished: rows.filter(r => r.finished).slice(0, 30).map(view).filter(Boolean), nightstand,
        note: rows.length ? undefined : 'The reader has not read anything in Omnibus yet.' };
    }
    if (name === 'top_shelf') {
      if (!topShelf) return { note: 'The Top Shelf is not available.' };
      const p = topShelf.page(L.scoped(null), userId);
      const entry = e =>
        e.type === 'book'
          ? {
              book_id: e.book.id,
              title: e.title,
              author: e.author?.name,
              awards: e.awards.slice(0, 3).map(a => `${a.short} ${a.year}${a.result === 'won' ? '' : ' (shortlist)'}`),
              reader: e.book.finished ? 'finished' : undefined,
            }
          : {
              series_id: e.series.id,
              series: e.title,
              author: e.author?.name,
              awards: e.awards.slice(0, 3).map(a => `${a.short} ${a.year}`),
            };
      return {
        groups: p.groups.map(g => ({ group: g.label, books: g.entries.slice(0, 12).map(entry) })),
        on_screen: (p.adapted?.entries || [])
          .slice(0, 15)
          .map(e => ({
            ...entry(e),
            screen: e.adaptation ? `${e.adaptation.kind === 'tv' ? 'TV' : 'Film'} ${e.adaptation.year || ''}`.trim() : undefined,
          })),
      };
    }
    if (name === 'discover_search') {
      if (!discover) return { note: 'Discover is not available.' };
      const r = discover.search(L.scoped(null), userId, clean(input.query, 120), { limit: 10 });
      if (!r.items.length) return { note: 'Nothing Discover knows matches. Moods and genres fill in as Discover looks books up; try a plainer word, or find_book for a particular book.' };
      return { total: r.total, books: r.items.map(i => { st.picks.set(i.key, pickOf(i)); return describePick(i); }) };
    }
    if (name === 'downloads_status') {
      if (!monitor || !st.canDownload) return { note: 'Downloads are not available to this reader.' };
      try {
        const wanted = db.prepare("SELECT book, status FROM book_download_wanted WHERE status IN ('wanted', 'review', 'downloading', 'grabbed') ORDER BY rowid DESC LIMIT 30").all()
          .map(w => { try { const b = JSON.parse(w.book); return { title: b.title, authors: (b.authors || []).join(', ') || undefined, status: w.status }; } catch { return null; } }).filter(Boolean);
        return { following: db.prepare('SELECT id, name, kind FROM book_download_follows ORDER BY name LIMIT 60').all().map(f => ({ follow_id: f.id, name: f.name, kind: f.kind })), wanted };
      } catch (e) { return { note: `Downloads could not be read: ${e.message}` }; }
    }
    if (name === 'followed_books') {
      if (!monitor?.membersOf || !st.canDownload) return { note: 'Downloads are not available to this reader.' };
      const f = followRow(input.follow_id, input.name);
      if (!f) return { note: 'No followed series or author by that name. downloads_status lists them.' };
      return followedView(f);
    }
    return { error: `Unknown tool ${name}` };
  }
  // A followed series' or author's card (Downloads), as the page shows it (2026-12-05, user: "is this all the Wheel of
  // Time books I should read?" was answered without the card's list).
  const followRow = (id, name) => {
    try {
      if (id) return db.prepare('SELECT id, name, kind, future, language FROM book_download_follows WHERE id = ?').get(String(id)) || null;
      const want = low(name).replace(/^the\s+/, '').trim();
      return want ? db.prepare('SELECT id, name, kind, future, language FROM book_download_follows').all().find(f => low(f.name).replace(/^the\s+/, '').trim() === want) || null : null;
    } catch { return null; }
  };
  function followedView(f) {
    let members = [];
    try { members = monitor.membersOf(f.id); } catch (e) { return { note: `The list could not be read: ${e.message}` }; }
    const state = m => (m.owned ? 'in the library' : m.status ? `on Wanted (${m.status})` : m.upcoming ? 'upcoming' : 'missing');
    const books = members.map(m => ({
      number: m.position ?? undefined,
      title: m.title,
      authors:
        (m.authors || [])
          .map(a => (typeof a === 'string' ? a : a?.name))
          .filter(Boolean)
          .join(', ') || undefined,
      released: m.released || undefined,
      state: m.extra ? `set aside as an extra: ${m.extra}` : state(m),
      book_id: m.owned && typeof m.owned === 'string' ? m.owned : undefined,
    }));
    const count = k => books.filter(b => b.state.startsWith(k)).length;
    return { follow_id: f.id, name: f.name, kind: f.kind, wants_future_books: !!f.future, listed: books.length,
      summary: { in_library: count('in the library'), on_wanted: count('on Wanted'), upcoming: count('upcoming'), missing: count('missing'), extras: count('set aside') },
      books: books.slice(0, 120), note: 'The list is Hardcover\'s bibliography: novels, novellas, companions and extras together. Extras are kept out of Fill missing.' };
  }

  // A book not in the library, as the reader's card shows it (Discover's item shape), and as the model sees it.
  const pickOf = i => ({
    key: i.key,
    title: i.title,
    authors: i.authors || [],
    year: i.year || null,
    cover: i.cover || null,
    blurb: i.blurb || null,
    link: i.link || null,
    linkSource: i.linkSource || null,
    awards: i.awards || undefined,
    adaptations: i.adaptations || undefined,
    weeks: i.weeks || undefined,
    kind: i.kind || undefined,
    readers: i.readers || undefined,
    free: i.free || undefined,
    series: i.series || undefined,
    genres: i.genres || [],
    moods: i.moods || [],
  });
  const describePick = i => ({ key: i.key, title: i.title, authors: (i.authors || []).join(', '), year: i.year || undefined,
    why: [i.awards?.length ? i.awards.slice(0, 2).map(a => `${a.short} ${a.year}${a.result === 'shortlisted' ? ' (shortlist)' : ''}`).join(', ') : null,
      i.adaptations?.length ? `${i.adaptations[0].kind === 'tv' ? 'TV series' : 'film'} ${i.adaptations[0].year || ''}`.trim() : null,
      i.weeks ? `NYT #1 for ${i.weeks} week${i.weeks === 1 ? '' : 's'}` : null, i.readers ? `${i.readers.toLocaleString()} Hardcover readers` : null, i.free ? 'free at Project Gutenberg' : null]
      .filter(Boolean).join('; ') || undefined,
    moods: i.moods?.length ? i.moods.slice(0, 5) : undefined, genres: i.genres?.length ? i.genres.slice(0, 5) : undefined, series: i.series ? `a whole series: ${i.series.name}` : undefined,
    blurb: i.blurb ? synopsisOf(i.blurb, 400) : undefined });

  // The listener's saved place as a chapter and how far into it (the player's chapters, book_audio), for a book that is
  // not playing now (2026-12-06).
  function savedListening(userId, id) {
    try {
      const l = db.prepare('SELECT copy_id, position, fraction, finished FROM book_listening WHERE user_id = ? AND book_id = ?').get(String(userId), id);
      if (!l) return null;
      const a = db.prepare('SELECT chapters, duration FROM book_audio WHERE copy_id = ?').get(l.copy_id);
      const chs = (() => { try { return JSON.parse(a?.chapters || '[]'); } catch { return []; } })();
      const i = chs.findIndex((c, k) => l.position >= c.start && l.position < (c.end ?? chs[k + 1]?.start ?? Infinity));
      const c = chs[i];
      return { fraction: l.fraction, finished: !!l.finished, chapter: c ? { label: c.title, within: (l.position - c.start) / Math.max(1, (c.end ?? a.duration) - c.start) } : null };
    } catch { return null; }
  }
  // The open book and the place: the reader's page, the player's chapter, else the saved place (the further of reading
  // and listening; listening found by its chapter).
  function placeFor(id, input, st) {
    const ctx = st.context || {};
    const n = v => (Number.isFinite(Number(v)) ? Number(v) : undefined);
    if (ctx.page === 'reader' && ctx.bookId === id)
      return {
        format: ctx.format || undefined,
        pageText: ctx.pageText || undefined,
        fraction: Number(ctx.fraction) || 0,
        chapter: ctx.chapter ? { label: ctx.chapter } : undefined,
      };
    const live = ctx.listenBookId === id ? ctx : ctx.page === 'listen' && ctx.bookId === id ? ctx : null;
    if (live && n(live.listenDuration) > 0) {
      const chapter = live.listenChapter ? { label: live.listenChapter, within: n(live.listenWithin) ?? 0 } : undefined;
      return { fraction: n(live.listenPosition) / n(live.listenDuration), chapter };
    }
    const r = reading && st.userId ? reading.get(String(st.userId), id) : null;
    if (r?.finished || input.whole) return { whole: true };
    const l = st.userId ? savedListening(st.userId, id) : null;
    if (l && !l.finished && l.fraction > 0 && l.fraction >= (r?.fraction || 0) - 0.001) return { fraction: l.fraction, chapter: l.chapter || undefined };
    if (r?.fraction > 0) return { fraction: r.fraction };
    return null;
  }
  const openBook = ctx => (['reader', 'listen'].includes(ctx.page) && ctx.bookId ? String(ctx.bookId) : ctx.listenBookId ? String(ctx.listenBookId) : '');

  // The reader's own notes on a book: the player's notepad, the ebook's highlights, notes and bookmarks.
  function myNotes(input, st) {
    const id = String(input.book_id || openBook(st.context || {}) || '');
    const b = id && q.book.get(id);
    if (!b) return { error: 'Which book? Give its book_id.' };
    const user = String(st.userId || '');
    let pad = ''; try { pad = db.prepare('SELECT text FROM book_listen_notes WHERE user_id = ? AND book_id = ?').get(user, id)?.text || ''; } catch { /* none */ }
    let marks = []; try { marks = db.prepare('SELECT kind, text, note, chapter, fraction FROM book_annotations WHERE user_id = ? AND book_id = ? ORDER BY fraction, created_at LIMIT 80').all(user, id); } catch { /* none */ }
    return {
      book: b.title,
      notepad: pad ? clean(pad, 6000) : undefined,
      marks: marks.map(m => ({
        kind: m.kind,
        chapter: m.chapter || undefined,
        at: m.fraction != null ? `${Math.round(m.fraction * 100)}%` : undefined,
        text: m.text ? clean(m.text, 400) : undefined,
        note: m.note ? clean(m.note, 600) : undefined,
      })),
      note: !pad && !marks.length ? 'The reader has no notes, highlights or bookmarks in this book.' : undefined,
    };
  }

  // Chapter summaries (2026-12-09): whether a book has them, or written on the reader's request (those who may
  // download). A PDF that exists is offered as a download button under the answer (reply.files).
  async function summariesTool(input, st) {
    if (!summaries) return { note: 'Chapter summaries are not available here.' };
    const id = String(input.book_id || openBook(st.context || {}) || '');
    const b = id && q.book.get(id);
    if (!b) return { error: 'Which book? Give its book_id.' };
    const offer = s => {
      st.files = [...(st.files || []).filter(f => f.bookId !== id), { bookId: id, label: `Chapter summaries: ${b.title} (PDF)`, url: `/api/bookshelf/books/${encodeURIComponent(id)}/summaries.pdf` }];
      return { book: b.title, ready: true, chapters: s.chapters, written: s.writtenAt, note: 'The download button shows under your answer; the book\'s page has it too. Say it covers the whole book, endings included. Do not retell the summaries.' };
    };
    let s = summaries.status(id);
    if (s.ready && !input.write) return offer(s);
    if (!input.write) {
      if (s.running) return { book: b.title, ready: false, writing: `${s.running.stage}, ${s.running.done} of ${s.running.total}`, note: 'They are being written now; the book\'s page shows them when done.' };
      if (!s.readable) return { book: b.title, ready: false, note: 'This book has no ebook in the library, so there is no text to summarise.' };
      return { book: b.title, ready: false, can_write: !!st.canDownload, note: st.canDownload ? 'None yet. Offer to write them (a minute or a few for a long book); call again with write: true if the reader says yes.' : 'None yet, and this reader may not have them written (only readers who may download can). The book\'s page shows them once someone has.' };
    }
    if (!st.canDownload) return { book: b.title, ready: s.ready, note: 'Only readers who may download can have chapter summaries written.' };
    if (s.ready && !s.older) return offer(s);
    if (!s.readable) return { book: b.title, ready: false, note: 'This book has no ebook in the library, so there is no text to summarise.' };
    try { summaries.start(id, st.userId); } catch (e) { return { error: e.message }; }
    s = await summaries.wait(id, 120000);
    if (s.ready && !s.running) return offer(s);
    if (s.error) return { book: b.title, ready: false, error: s.error };
    return { book: b.title, ready: false, writing: s.running ? `${s.running.stage}, ${s.running.done} of ${s.running.total}` : undefined, note: 'Still being written; the book\'s page shows them, with the download, when done.' };
  }

  async function storyTool(name, input, st) {
    if (!story) return { note: 'The story so far is not available here.' };
    const ctx = st.context || {};
    const id = String(input.book_id || openBook(ctx) || '');
    if (!id) return { error: 'Which book? Give its book_id.' };
    const b = q.book.get(id);
    if (!b) return { error: 'No such book in the library.' };
    const place = placeFor(id, input, st);
    if (!place) return { note: `The reader has not started "${b.title}" in Omnibus. Recap it only if they asked for the whole book: call again with whole: true.` };
    if (!hasText(id)) return { note: `"${b.title}" has no ebook in the library, so its text cannot be read. Answer only from what the reader tells you.` };
    if (name === 'passages') return { book: b.title, ...(await story.passages(id, clean(input.query, 120), place.whole ? { fraction: 1.01 } : place)) };
    if (name === 'story_detail') return { book: b.title, ...(await story.storyDetail(id, clean(input.chapter, 40), { ...place, userId: st.userId, title: b.title })) };
    const r = await story.storySoFar(id, { ...place, userId: st.userId, title: b.title });
    if (r.error) return r;
    const total = r.parts.reduce((t, p) => t + p.notes.length, 0);
    if (total > STORY_BUDGET) {
      const each = Math.max(300, Math.floor(STORY_BUDGET / r.parts.length));
      r.parts = r.parts.map(p => ({ ...p, notes: p.notes.length > each ? `${p.notes.slice(0, each).replace(/\s+\S*$/, '')}…` : p.notes }));
    }
    st.story = (st.story || 0) + (r.written_now || 0);
    return { book: b.title, book_id: id, ...r };
  }

  async function findBook(input, st) {
    const title = clean(input.title, 200), author = clean(input.author, 120);
    if (!title) return { error: 'Which book?' };
    const want = new Set([titleKey(title), titleKey(mainPart(title))]);
    const sn = surname(author);
    // In the library?
    const lib = suggestBooks(db, `${title} ${author}`.trim(), { limit: 8 }).filter(h => h.type === 'book');
    const owned = lib.find(h => want.has(titleKey(h.label)) || want.has(titleKey(mainPart(h.label))));
    if (owned) return { in_library: true, book_id: owned.id, title: owned.label, about: owned.sub || undefined, reader: stateOf(st.userId, owned.id) || undefined };
    // Discover's pool, then Hardcover.
    if (discover) {
      const hit = discover
        .search(null, st.userId, title, { limit: 20 })
        .items.find(
          i =>
            (want.has(titleKey(i.title)) || want.has(titleKey(mainPart(i.title)))) &&
            (!sn || (i.authors || []).some(a => surname(a) === sn))
        );
      if (hit) { st.picks.set(hit.key, pickOf(hit)); return { in_library: false, ...describePick(hit) }; }
    }
    if (hardcover) {
      try {
        const hits = (await hardcover.search({ title, author, limit: 5 })).filter(h => !h.error);
        const same = hits.filter(h => (want.has(titleKey(h.title)) || want.has(titleKey(mainPart(h.title)))) && (!sn || (h.authors || []).some(a => surname(a.name) === sn)))
          .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))[0];
        if (same) {
          const authors = (same.authors || []).map(a => a.name).filter(Boolean);
          const item = { key: `${titleKey(mainPart(same.title))}|${surname(authors[0] || author)}`, title: same.title, authors, year: Number(same.firstPublished) || null,
            cover: /^https:\/\//.test(same.coverUrl || '') ? same.coverUrl : null, blurb: synopsisOf(same.description, 900), link: same.url || null, linkSource: same.url ? 'hardcover' : null,
            readers: same.popularity || undefined, genres: (same.subjects || []).slice(0, 6), moods: (same.raw?.search?.moods || []).slice(0, 6) };
          st.picks.set(item.key, pickOf(item));
          return { in_library: false, ...describePick(item), series: same.series?.[0]?.name ? `book ${same.series[0].position ?? '?'} of ${same.series[0].name}` : undefined };
        }
      } catch (e) { return { note: `Hardcover could not be asked (${e.message}). Recommend it by name only, with no pick.` }; }
    }
    return { not_found: true, note: 'Not in the library and not found. Recommend it by name only, with no pick, if you are sure it exists.' };
  }

  // ── His recent openings, endings and catchphrases (as Comic Book Guy's; his own table, so the two do not mix) ──
  function phrasesOf(answer) {
    const text = String(answer || '').replace(/\s+/g, ' ').trim();
    if (text.length < 40) return null;
    const sentences = text.split(/(?<=[.!?…])\s+(?=["'“A-Z0-9])/).filter(Boolean);
    const clip = (x, n, fromEnd) => { const w = x.split(' '); return w.length <= n ? x : fromEnd ? `…${w.slice(-n).join(' ')}` : `${w.slice(0, n).join(' ')}…`; };
    const stock = STOCK_PHRASES.filter(p => new RegExp(`(^|\\W)${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`, 'i').test(text));
    return { opening: clip(sentences[0], 8, false), ending: sentences.length > 1 ? clip(sentences[sentences.length - 1], 12, true) : null, stock, catchphrase: CATCHPHRASE.test(text) ? 1 : 0 };
  }
  function rememberPhrases(userId, answer) {
    const p = phrasesOf(answer); if (!p) return;
    try {
      db.prepare('INSERT INTO book_assistant_phrases (user_id, opening, ending, stock, catchphrase) VALUES (?,?,?,?,?)').run(userId || '', p.opening, p.ending, p.stock.join('|') || null, p.catchphrase);
      db.prepare('DELETE FROM book_assistant_phrases WHERE user_id = ? AND id NOT IN (SELECT id FROM book_assistant_phrases WHERE user_id = ? ORDER BY id DESC LIMIT ?)').run(userId || '', userId || '', PHRASES_KEPT);
    } catch (e) { logger?.warn?.('books-assistant', 'Could not save recent phrases', { error: e.message }); }
  }
  function recentNote(userId) {
    try {
      const rows = db.prepare('SELECT opening, ending, stock, catchphrase FROM book_assistant_phrases WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId || '', PHRASES_SHOWN);
      const uniq = xs => [...new Set(xs.filter(Boolean))];
      const o = uniq(rows.map(r => r.opening)), e = uniq(rows.map(r => r.ending));
      const counts = new Map();
      for (const r of rows) for (const p of String(r.stock || '').split('|').filter(Boolean)) counts.set(p, (counts.get(p) || 0) + 1);
      const st = [...counts].sort((a, b) => b[1] - a[1]).map(([p, n]) => `"${p}"${n > 1 ? ` (${n} times)` : ''}`);
      const since = rows.findIndex(r => r.catchphrase), without = since < 0 ? rows.length : since;
      // Paced as Comic Book Guy's (due after two answers without one, rested right after one), and due on a reader's first
      // answer too (user, 2026-12-05: two test questions got none).
      const due = !rows.length ? 'Catchphrase: due. This is your first answer to this reader: introduce yourself properly with one.'
        : since === 0 ? '' : without >= 2 ? `Catchphrase: due. Not in your last ${without} answers.` : '';
      const cp = since === 0 ? 'Catchphrase: you used "Sigh… very well" or "Well, actually…" in your last answer; leave both out of this one.'
        : due ? `${due} This answer must include one: a fresh joke at the request's expense and then "Sigh… very well." as its punchline (never bare, never as the first words), or "Well, actually…" before a correction, unless the reader is genuinely confused or an app problem is being fixed.` : '';
      if (!o.length && !e.length && !st.length && !cp) return '';
      return `RECENT CHARACTER PERFORMANCE (style only, not facts about the reader; fresh phrasing preferred)${o.length ? `\nRecent openings: ${o.map(x => `"${x}"`).join('; ')}` : ''}${e.length ? `\nRecent endings: ${e.map(x => `"${x}"`).join('; ')}` : ''}${st.length ? `\nStock phrases used lately: ${st.join('; ')}` : ''}${cp ? `\n${cp}` : ''}`;
    } catch { return ''; }
  }

  // ── One question ──
  async function converse({ messages, context = {}, userId = null, isAdminUser = false, canDownload = false, tour = false, source = 'live' }) {
    const c = cfg();
    let role = 'quick', model = c.quickModel, task = 'quick_answer', escalated = 0;
    const jobId = crypto.randomUUID();
    const meta = () => ({ task, source, jobId });
    const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content || '';
    const help = tour || HELP_INTENT.test(lastUser);
    const usage = { input_tokens: 0, output_tokens: 0, cache_read: 0, cache_write: 0, model_calls: 0, tool_calls: 0, web_searches: 0 };
    const st = { userId, canDownload, picks: new Map(), lookups: 0, context };
    // "Full recap" goes straight to Long Answers (the whole story so far, in order).
    if (!tour && FULL_RECAP.test(lastUser)) { role = 'long'; model = c.longModel; task = 'long_answer'; }
    const toolLog = [];
    const sources = new Map();

    // The PAGE line, his performance note and (for a how-to) the page guide go with the question.
    let ctxLine = pageLine(context, userId) + nowPlayingLine(context) + clubLine(userId, context?.page === 'club');
    if (tour) ctxLine = `PAGE: the reader is on ${String(context.page || 'a Books page').replace(/_/g, ' ')}. Describe how to use this kind of page in general; do not name a specific book, series or shelf.\n${guideFor(context, isAdminUser)}`;
    else {
      if (help) ctxLine += `\n${guideFor(context, isAdminUser)}`;
      ctxLine += '\n(Stay in character: your first sentence is your reaction to the question, not the answer.)';
      const note = recentNote(userId);
      if (note) ctxLine += `\n${note}`;
    }
    // History: the last turns; earlier answers carry what they linked and picked, so "it" and "that one" resolve.
    const recent = messages.slice(-HISTORY_TURNS);
    while (recent.length && recent[0].role !== 'user') recent.shift();   // the conversation sent to the model starts with the reader
    const history = recent.map((m, i, all) => {
      let text = String(m.content).slice(0, HISTORY_CHARS);
      if (m.role === 'assistant') {
        const linked = (m.refs || []).map(r => `${r.label || r.id} [${r.type}_id ${r.id}]`);
        const picked = (m.picks || []).map(p => `${p.title || p.key} (not in the library)`);
        if (linked.length || picked.length) text += `\n[Earlier answer linked: ${[...linked, ...picked].join('; ')}]`;
        if (m.shelf?.length) text += `\n[Earlier answer proposed a shelf: ${m.shelf.join('; ')}]`;
      }
      if (i === all.length - 1 && m.role === 'user') text = `${ctxLine}\n\nQUESTION: ${text}`;
      return { role: m.role, content: text };
    });
    // Picks named earlier in the conversation stay usable.
    for (const m of messages) if (m.role === 'assistant') for (const p of m.picks || []) if (p?.key && p.title) st.picks.set(String(p.key), pickOf(p));

    // In the reader and the player only what a reading question needs (2026-12-06, cost): no downloads tools.
    const inBook = ['reader', 'listen'].includes(String(context?.page || ''));
    const pageTools = inBook ? TOOL_DEFS.filter(t => !['downloads_status', 'followed_books'].includes(t.name)) : TOOL_DEFS;
    const tools = () => {
      let list = story ? [...pageTools, ...STORY_TOOLS] : [...pageTools];
      if (summaries) list.push(SUMMARY_TOOL);
      if (role === 'quick' && c.webSearch && webLookup && st.lookups < 1) list.push(WEB_LOOKUP);
      if (role === 'quick' && !tour) list.push(HAND_OFF);
      list.push({ ...RESPOND, cache_control: { type: 'ephemeral' } });
      if (role === 'long' && c.webSearch) {
        const left = 3 - usage.web_searches;
        if (left > 0 || usage.web_searches) list = [{ type: 'web_search_20250305', name: 'web_search', max_uses: Math.max(1, left), openai_search_context: 'low' }, ...list];
      }
      return list;
    };
    const system = () => [{ type: 'text', text: systemPrompt({ name: c.name, role, webSearch: c.webSearch }), cache_control: { type: 'ephemeral' } }];
    let convo = history.slice();
    const NUDGE = 'That is all the lookups for this question. Call respond now with your answer, using what you already found.';
    let final = null;
    // The conversation is cached as it grows (2026-12-06, as Comic Book Guy's): the end of what each call sends is
    // marked, and the previous call's end stays marked, so each lookup step reads the conversation so far from the cache
    // (a tenth of the price on Claude; the other providers cache by themselves). Marks go on copies.
    const markLast = msg => {
      const blocks = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : msg.content.map(x => ({ ...x }));
      for (let k = blocks.length - 1; k >= 0; k--) {
        const bk = blocks[k];
        if (['text', 'tool_result', 'tool_use'].includes(bk.type) && !(bk.type === 'text' && !String(bk.text || '').trim())) { blocks[k] = { ...bk, cache_control: { type: 'ephemeral' } }; break; }
      }
      return { ...msg, content: blocks };
    };
    let prevEnd = -1;
    const cacheMarked = msgs => {
      const out = msgs.slice(), end = out.length - 1;
      if (end >= 0) out[end] = markLast(out[end]);
      if (prevEnd >= 0 && prevEnd < end) out[prevEnd] = markLast(out[prevEnd]);
      prevEnd = end;
      return out;
    };
    for (let turn = 0; turn < MAX_TURNS && !final; turn++) {
      const last = turn === MAX_TURNS - 1;
      const msgs = last ? [...cacheMarked(convo), { role: 'user', content: NUDGE }] : cacheMarked(convo);
      const data = await callModel({ model, max_tokens: role === 'long' ? MAX_TOKENS_LONG : MAX_TOKENS, system: system(), messages: msgs, tools: tools(), tool_choice: { type: 'auto' } }, meta());
      usage.model_calls++;
      usage.input_tokens += data.usage?.input_tokens || 0; usage.output_tokens += data.usage?.output_tokens || 0;
      usage.cache_read += data.usage?.cache_read_input_tokens || 0; usage.cache_write += data.usage?.cache_creation_input_tokens || 0;
      usage.web_searches += data.usage?.server_tool_use?.web_search_requests || 0;
      const blocks = Array.isArray(data.content) ? data.content : [];
      for (const b of blocks) if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content) if (r?.url && !sources.has(r.url)) sources.set(r.url, r.title || r.url);
      const uses = blocks.filter(b => b.type === 'tool_use');
      const respond = uses.find(u => u.name === 'respond');
      if (respond) { final = respond.input || {}; break; }
      const hand = uses.find(u => u.name === 'hand_off');
      if (hand && role === 'quick') {
        role = 'long'; model = c.longModel; task = 'long_answer'; escalated = 1; toolLog.push('hand_off');
        logger?.info?.('books-assistant', 'Handed off to Long Answers', { reason: clean(hand.input?.reason, 160) });
        convo = history.slice();   // Long Answers starts clean (another provider cannot read the first stop's tool calls)
        prevEnd = -1;
        continue;
      }
      if (!uses.length) {
        // A plain text reply: take it as the answer.
        const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim();
        if (text) { final = { answer: text }; break; }
        continue;
      }
      const results = [];
      for (const u of uses) {
        usage.tool_calls++; toolLog.push(u.name);
        let out;
        try {
          if (u.name === 'web_lookup') {
            st.lookups++;
            const r = await webLookup.lookup(clean(u.input?.question, 400), { detail: 'short', source, jobId });
            for (const s of (r.sources || []).slice(0, 6)) if (s?.url && !sources.has(s.url)) sources.set(s.url, s.title || s.url);
            out = { notes: r.notes || '(The lookup found nothing.)' };
          } else if (u.name === 'find_book') out = await findBook(u.input || {}, st);
          else if (['story_so_far', 'passages', 'story_detail'].includes(u.name)) out = await storyTool(u.name, u.input || {}, st);
          else if (u.name === 'my_notes') out = myNotes(u.input || {}, st);
          else if (u.name === 'chapter_summaries') out = await summariesTool(u.input || {}, st);
          else out = runTool(u.name, u.input || {}, st);
        } catch (e) { out = { error: e.message }; }
        results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out).slice(0, u.name === 'story_so_far' ? 60000 : 30000) });
      }
      convo = [...convo, { role: 'assistant', content: blocks }, { role: 'user', content: results }];
    }
    if (!final) final = { answer: 'Regrettably, the catalogue defeated me this time. Ask again, perhaps more plainly.' };

    // Links only to things that exist; cards only for keys a tool returned (in this question or earlier turns).
    const refs = [], seenRef = new Set();
    for (const r of Array.isArray(final.refs) ? final.refs : []) {
      const type = String(r?.type || ''), id = String(r?.id || '');
      if (!id || seenRef.has(`${type}:${id}`)) continue;
      const row = type === 'book' ? q.book.get(id) : type === 'series' ? q.series.get(id) : type === 'author' ? q.person.get(id) : null;
      if (!row) continue;
      seenRef.add(`${type}:${id}`);
      // The book open in the reader or the player is no link worth showing (2026-12-06).
      if (type === 'book' && ['reader', 'listen'].includes(String(context?.page || '')) && id === String(context?.bookId || '')) continue;
      refs.push({
        type,
        id,
        label: type === 'book' ? row.title : row.name,
        url:
          type === 'book'
            ? `/books/book/${encodeURIComponent(id)}`
            : type === 'series'
              ? `/books/series/${encodeURIComponent(id)}`
              : `/books/author/${encodeURIComponent(id)}`,
      });
    }
    const picks = [...new Set((Array.isArray(final.picks) ? final.picks : []).map(String))].map(k => st.picks.get(k)).filter(Boolean).slice(0, 6);
    // A proposed shelf (round 3): library books that exist, books it lacks only by keys a tool returned; at least two.
    let shelf = null;
    if (final.shelf && Array.isArray(final.shelf.books)) {
      const seen = new Set(), entries = [];
      for (const e of final.shelf.books.slice(0, 40)) {
        if (e?.book_id) {
          const b = q.book.get(String(e.book_id));
          if (b && !seen.has(`b:${b.id}`)) {
            seen.add(`b:${b.id}`);
            entries.push({
              type: 'book',
              id: b.id,
              title: b.title,
              authors: q.authors.all(b.id).map(a => a.name),
              year: year(b) || null,
              reader: stateOf(userId, b.id) || null,
            });
          }
        } else if (e?.key && st.picks.has(String(e.key)) && !seen.has(`k:${e.key}`)) { seen.add(`k:${e.key}`); entries.push({ type: 'wanted', ...st.picks.get(String(e.key)) }); }
      }
      if (entries.length >= 2) shelf = { name: clean(final.shelf.name, 120) || 'A shelf', description: clean(final.shelf.description, 600) || null, entries };
    }
    const answer = strip(final.answer);
    const kind = tour || help ? 'books-help' : role === 'long' ? 'books-long' : 'books-quick';
    logger?.info?.('books-assistant', 'Answered', {
      route: role,
      model,
      kind: tour || help ? 'books-help' : role === 'long' ? 'books-long' : 'books-quick',
      shelf: final.shelf ? 1 : 0,
      tools: toolLog.join(',') || 'none',
      refs: refs.length,
      picks: picks.length,
      calls: usage.model_calls,
      web: usage.web_searches + st.lookups,
    });
    if (!tour && source === 'live') rememberPhrases(userId, answer);
    const follow_ups = [...new Set((Array.isArray(final.follow_ups) ? final.follow_ups : []).map(x => clean(x, 90)).filter(x => x.length >= 4))].slice(0, tour ? 0 : 3);
    return { reply: { answer, follow_ups, refs, picks, proposed_shelf: shelf, files: st.files || [], sources: [...sources].slice(0, 8).map(([url, title]) => ({ url, title })), route: role }, usage, model, escalated, kind };
  }

  const tourKey = (context, admin) =>
    `books-tour|${String(context?.page || '')}|${admin ? 'admin' : 'user'}|${cfg().name}|${crypto
      .createHash('md5')
      .update(systemPrompt({ name: cfg().name }) + JSON.stringify(PAGE_GUIDES) + APP_GUIDE)
      .digest('hex')
      .slice(0, 10)}`;

  // The chat, as the route runs it (the limits, the cached tour, the usage row).
  async function chat({ messages, context, userId, isAdminUser, canDownload }) {
    const c = cfg();
    if (!c.enabled) return { status: 403, body: { error: `${c.name} is not taking questions right now.` } };
    const isTour = messages.length === 1 && messages[0].content.trim().toLowerCase() === TOUR_Q;
    const counts = () => ({ used_today: usedToday(userId), daily_limit: c.dailyLimit, unlimited: !!isAdminUser });
    if (isTour) {
      const hit = db.prepare(`SELECT reply FROM ai_answer_cache WHERE key = ? AND created_at >= datetime('now', ?)`).get(tourKey(context, isAdminUser), `-${TOUR_TTL_DAYS} days`);
      if (hit) {
        const r = db
          .prepare(`INSERT INTO ai_usage (user_id, day, model, kind, ok) VALUES (?,?,'cache','books-help',1)`)
          .run(userId, today());
        return { status: 200, body: { ...JSON.parse(hit.reply), cached: true, usage_id: Number(r.lastInsertRowid), ...counts() } };
      }
    }
    // A full recap at the same place in the same book is the same for every reader: kept 30 days (2026-12-06, cost; as
    // Comic Book Guy's recaps). Keyed by the part of the text the reader is in.
    let recapKey = null;
    const lastQ = messages[messages.length - 1]?.content || '';
    const open = openBook(context || {});
    if (!isTour && story && open && FULL_RECAP.test(lastQ)) {
      try {
        const place = placeFor(open, {}, { context, userId });
        const at = place && !place.whole ? await story.placeOf(open, place) : null;
        if (at) recapKey = `books-recap|${open}|${at.key}|${at.part}|${c.name}`;
      } catch { /* no cache */ }
      const hit = recapKey && db.prepare(`SELECT reply FROM ai_answer_cache WHERE key = ? AND created_at >= datetime('now', '-30 days')`).get(recapKey);
      if (hit) {
        const r = db.prepare(`INSERT INTO ai_usage (user_id, day, model, kind, ok) VALUES (?,?,'cache','books-long',1)`).run(userId, today());
        logger?.info?.('books-assistant', 'Full recap from the cache', { book: open });
        return { status: 200, body: { ...JSON.parse(hit.reply), name: c.name, cached: true, usage_id: Number(r.lastInsertRowid), ...counts() } };
      }
    }
    if (!isAdminUser && c.dailyLimit && usedToday(userId) >= c.dailyLimit)
      return {
        status: 429,
        body: { error: `That is ${c.dailyLimit} questions today. The back room is closed until tomorrow.`, ...counts() },
      };
    if (!isAdminUser && c.monthlyCap && monthCost() >= c.monthlyCap)
      return {
        status: 429,
        body: { error: `The month's budget is spent. ${c.name} has locked the back room until the 1st.`, ...counts() },
      };
    try {
      const out = await run({ label: `${c.name}: ${clean(messages[messages.length - 1].content, 80)}`, userId }, () => converse({ messages, context, userId, isAdminUser, canDownload, tour: isTour }));
      const ins = db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, cache_read, cache_write, model_calls, tool_calls, escalated, web_searches, kind, ok)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)`).run(userId, today(), out.model, out.usage.input_tokens, out.usage.output_tokens, out.usage.cache_read, out.usage.cache_write,
        out.usage.model_calls, out.usage.tool_calls, out.escalated, out.usage.web_searches, out.kind);
      if (isTour && out.reply.answer) db.prepare(`INSERT INTO ai_answer_cache (key, reply, created_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET reply = excluded.reply, created_at = excluded.created_at`)
        .run(tourKey(context, isAdminUser), JSON.stringify({ answer: out.reply.answer, refs: [], picks: [], sources: [] }));
      if (recapKey && out.reply.answer) db.prepare(`INSERT INTO ai_answer_cache (key, reply, created_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET reply = excluded.reply, created_at = excluded.created_at`)
        .run(recapKey, JSON.stringify({ answer: out.reply.answer, refs: out.reply.refs || [], picks: [], sources: [] }));
      return { status: 200, body: { ...out.reply, name: c.name, usage_id: Number(ins.lastInsertRowid), model: out.model, ...counts() } };
    } catch (e) {
      const msg = e.response?.data?.error?.message || e.message;
      logger?.error?.('books-assistant', 'Chat failed', { error: msg });
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, kind, ok, error) VALUES (?,?,?,?,0,?)`).run(userId, today(), c.quickModel, 'books-quick', String(msg).slice(0, 300));
      return { status: 502, body: { error: `${c.name} could not answer: ${msg}` } };
    }
  }
  const hasAvatar = () => fs.existsSync(AVATAR_FILE);
  return {
    cfg,
    callModel,
    converse,
    chat,
    pageLine,
    runTool,
    findBook,
    storyTool,
    summariesTool,
    myNotes,
    placeFor,
    recentNote,
    usedToday,
    hasAvatar,
    AVATAR_FILE,
    setSetting,
    story,
    summaries,
    progressOf: userId => story?.progressOf(userId) || null,
  };
}

// His picture as a 256 px square for the round face (2026-12-05): transparent edges trimmed, and a standing figure
// (taller than wide) framed from the top, so the circle shows his head and shoulders rather than a small whole figure.
async function framed(sharp, buf) {
  let img = buf;
  const meta = await sharp(buf).metadata();
  if (meta.hasAlpha) { try { img = await sharp(buf).trim().toBuffer(); } catch { /* nothing to trim */ } }
  const { width = 1, height = 1 } = await sharp(img).metadata();
  return sharp(img).resize(256, 256, { fit: 'cover', position: height > width * 1.1 ? 'north' : 'centre' }).png().toBuffer();
}

function registerBookseller({ app, express = require('express'), requireAuth, requireAdmin, canDownload = () => false, ...deps }) {
  const B = createBookseller(deps);
  const userOf = req => String(req.user?.sub || req.user?.id || '');
  const admin = req => req.user?.role === 'admin';
  app.get('/api/books-assistant/status', requireAuth, (req, res) => {
    const c = B.cfg();
    res.json({
      enabled: c.enabled,
      name: c.name,
      avatar: B.hasAvatar() ? '/api/books-assistant/avatar' : null,
      used_today: B.usedToday(userOf(req)),
      daily_limit: c.dailyLimit,
      unlimited: admin(req),
      admin: admin(req),
    });
  });
  app.post('/api/books-assistant/chat', requireAuth, async (req, res) => {
    const messages = (Array.isArray(req.body?.messages) ? req.body.messages : [])
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-24)
      .map(m => ({
        role: m.role,
        content: m.content.slice(0, 8000),
        refs:
          m.role === 'assistant' && Array.isArray(m.refs)
            ? m.refs.slice(0, 12).map(r => ({ type: clean(r?.type, 10), id: clean(r?.id, 80), label: clean(r?.label, 160) }))
            : undefined,
        picks:
          m.role === 'assistant' && Array.isArray(m.picks)
            ? m.picks
                .slice(0, 6)
                .map(p => ({
                  key: clean(p?.key, 200),
                  title: clean(p?.title, 200),
                  authors: Array.isArray(p?.authors) ? p.authors.slice(0, 4).map(a => clean(a, 100)) : [],
                  cover: /^https:\/\//.test(p?.cover || '') ? clean(p.cover, 500) : null,
                  series: p?.series?.name ? { name: clean(p.series.name, 200) } : undefined,
                }))
            : undefined,
        // A shelf he proposed: its books as lines ("I, Claudius [book_id x]" or "Imperium (not in the library) [key k]"), so "add two more" works.
        shelf: m.role === 'assistant' && Array.isArray(m.shelf) ? m.shelf.slice(0, 40).map(x => clean(x, 260)) : undefined,
      }));
    if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'Ask a question.' });
    const LONG = { pageText: 4000, quote: 1500 };
    const ctx =
      req.body?.context && typeof req.body.context === 'object'
        ? Object.fromEntries(
            Object.entries(req.body.context)
              .slice(0, 24)
              .map(([k, v]) => [clean(k, 30), clean(v, LONG[k] || 200)])
          )
        : {};
    const out = await B.chat({ messages, context: ctx, userId: userOf(req), isAdminUser: admin(req), canDownload: canDownload(req) });
    res.status(out.status).json(out.body);
  });
  // Thumbs up or down on an answer (as Comic Book Guy's, the same ai_feedback table): the question and answer are kept
  // only for a thumbs-down, so the admin can see what went wrong.
  app.post('/api/books-assistant/feedback', requireAuth, (req, res) => {
    const id = parseInt(req.body?.usage_id, 10);
    const rating = req.body?.rating === 1 || req.body?.rating === '1' ? 1 : req.body?.rating === -1 || req.body?.rating === '-1' ? -1 : 0;
    const row = id ? deps.db.prepare('SELECT id, user_id FROM ai_usage WHERE id = ?').get(id) : null;
    if (!row || row.user_id !== userOf(req)) return res.status(404).json({ error: 'Answer not found' });
    if (!rating) { deps.db.prepare('DELETE FROM ai_feedback WHERE usage_id = ?').run(id); return res.json({ ok: true, rating: 0 }); }
    const down = rating === -1;
    deps.db.prepare(`INSERT INTO ai_feedback (usage_id, user_id, rating, question, answer, page, created_at) VALUES (?,?,?,?,?,?, datetime('now'))
      ON CONFLICT(usage_id) DO UPDATE SET rating = excluded.rating, question = excluded.question, answer = excluded.answer, page = excluded.page, created_at = excluded.created_at`)
      .run(id, row.user_id, rating, down ? String(req.body?.question || '').slice(0, 2000) : null, down ? String(req.body?.answer || '').slice(0, 6000) : null,
        down ? `books:${String(req.body?.page || '').slice(0, 110)}` : null);
    res.json({ ok: true, rating });
  });
  // The second opinion (round 3; admins): a follow, a release in review or a book's record (booksellerReview.js).
  const reviewer = require('./booksellerReview').createReviewer({ db: deps.db, callModel: B.callModel, cfg: B.cfg, logger: deps.logger, monitor: deps.monitor, getRoot: deps.getRoot });
  const SUBJECTS = new Set(['follow', 'release', 'record']);
  app.get('/api/books-assistant/review', requireAdmin, (req, res) => {
    if (!SUBJECTS.has(String(req.query.subject))) return res.status(400).json({ error: 'A follow, a release or a record.' });
    res.json({ review: reviewer.latest(req.query.subject, req.query.id) });
  });
  app.post('/api/books-assistant/review', requireAdmin, async (req, res) => {
    const subject = String(req.body?.subject || ''), id = String(req.body?.id || '');
    if (!SUBJECTS.has(subject) || !id) return res.status(400).json({ error: 'A follow, a release or a record.' });
    if (!B.cfg().enabled) return res.status(403).json({ error: `${B.cfg().name} is not taking questions right now.` });
    const out = await reviewer.review({ subject, id, body: req.body, userId: userOf(req) });
    res.status(out.status).json(out.body);
  });
  // The book club's discussion questions (booksellerClub.js, 2026-12-05): a host's click; the whole book's notes.
  const club = deps.club || null;
  const clubQuestions = club ? require('./booksellerClub').createClubQuestions({ db: deps.db, callModel: B.callModel, cfg: B.cfg, story: B.story, logger: deps.logger }) : null;
  if (clubQuestions) app.post('/api/books-assistant/club-questions', requireAuth, async (req, res) => {
    if (!club.isHost(userOf(req))) return res.status(403).json({ error: 'Only the club\'s host can ask for discussion questions.' });
    if (!B.cfg().enabled) return res.status(403).json({ error: `${B.cfg().name} is not taking questions right now.` });
    const r = club.readForQuestions(req.body?.readId);
    if (!r) return res.status(404).json({ error: 'Which book?' });
    const out = await clubQuestions.write({ bookId: r.bookId, title: r.title, userId: userOf(req) });
    if (out.status === 200) { club.saveQuestions(r.read.id, out.body, userOf(req)); return res.json({ questions: club.questionsOf(r.read.id) }); }
    res.status(out.status).json(out.body);
  });
  // Chapter summaries (2026-12-09): the book page's button, and the PDF.
  if (B.summaries) require('./chapterSummaries').registerChapterSummaryRoutes({ app, requireAuth, canDownload, summaries: B.summaries });
  // While a recap writes notes for a book's parts: how many are done (the reader's "reading back" line).
  app.get('/api/books-assistant/recap-progress', requireAuth, (req, res) => res.json(B.progressOf(userOf(req)) || {}));
  app.get('/api/books-assistant/avatar', (req, res) => {
    if (!B.hasAvatar()) return res.status(404).end();
    res.set('Cache-Control', 'no-cache').sendFile(B.AVATAR_FILE);
  });
  if (express) app.post('/api/books-assistant/avatar', requireAdmin, express.raw({ type: () => true, limit: '8mb' }), async (req, res) => {
    try {
      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length < 100) return res.status(400).json({ error: 'Send an image.' });
      const out = deps.sharp ? await framed(deps.sharp, buf) : buf;
      fs.writeFileSync(B.AVATAR_FILE, out);
      res.json({ ok: true, avatar: '/api/books-assistant/avatar' });
    } catch (e) { res.status(400).json({ error: `That image could not be used: ${e.message}` }); }
  });
  app.delete('/api/books-assistant/avatar', requireAdmin, (req, res) => { try { fs.unlinkSync(B.AVATAR_FILE); } catch { /* none */ } res.json({ ok: true }); });
  app.put('/api/books-assistant/settings', requireAdmin, (req, res) => {
    if (!deps.setSetting) return res.status(501).json({ error: 'Settings cannot be saved here.' });
    if (typeof req.body?.enabled === 'boolean') deps.setSetting('books_assistant_enabled', req.body.enabled ? 'true' : 'false');
    if (typeof req.body?.name === 'string') deps.setSetting('books_assistant_name', clean(req.body.name, 60));
    const c = B.cfg();
    res.json({ enabled: c.enabled, name: c.name });
  });
  return B;
}

module.exports = { createBookseller, registerBookseller };
