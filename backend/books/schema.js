'use strict';
// ─── Books: catalogue tables (phase 1a, 2026-11-25; claude/BOOKS_DESIGN.md "Data model") ───
// The book is the unit; a copy is one file of it in one format (EPUB, PDF …; audiobooks join in phase 2).
// People (authors now, narrators later) and series group books. Ids are stable across rescans: a book's id
// comes from its title and first author, a copy's from its path.
function initBooksSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id            TEXT PRIMARY KEY,
      title         TEXT NOT NULL,
      subtitle      TEXT,
      sort_title    TEXT,
      description   TEXT,
      language      TEXT,
      year          INTEGER,
      publisher     TEXT,
      isbn          TEXT,
      asin          TEXT,
      genres        TEXT,                 -- JSON array
      identified_by TEXT,                 -- metadata.opf | metadata.json | epub | file name
      notes         TEXT,                 -- JSON array: what disagreed or was missing during the scan
      cover_copy_id TEXT,
      created_at    TEXT DEFAULT (datetime('now')),
      updated_at    TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS book_copies (
      id            TEXT PRIMARY KEY,
      book_id       TEXT NOT NULL,
      kind          TEXT NOT NULL DEFAULT 'ebook',   -- ebook | audio (phase 2)
      format        TEXT NOT NULL,                   -- epub, pdf, mobi, azw3 …
      path          TEXT NOT NULL UNIQUE,
      size          INTEGER,
      mtime         INTEGER,
      calibre_id    TEXT,
      calibre_uuid  TEXT,
      identified_by TEXT,
      cover_path    TEXT,                            -- cover.jpg beside the file, when it belongs to this book
      cover_entry   TEXT,                            -- the cover image inside the EPUB
      seen_at       TEXT
    );
    -- Catalog deletions keep source files; these copy IDs identify the paths to skip on rescans.
    CREATE TABLE IF NOT EXISTS book_excluded_copies (id TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS book_copies_book ON book_copies(book_id);
    CREATE TABLE IF NOT EXISTS book_people (
      id        TEXT PRIMARY KEY,
      name      TEXT NOT NULL,
      sort_name TEXT
    );
    CREATE TABLE IF NOT EXISTS book_credits (
      book_id   TEXT NOT NULL,
      person_id TEXT NOT NULL,
      role      TEXT NOT NULL DEFAULT 'author',      -- author (narrator, translator … later)
      position  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (book_id, person_id, role)
    );
    CREATE INDEX IF NOT EXISTS book_credits_person ON book_credits(person_id);
    CREATE TABLE IF NOT EXISTS book_series (
      id        TEXT PRIMARY KEY,
      name      TEXT NOT NULL,
      parent_id TEXT                                  -- nesting (Cosmere > Stormlight Archive), not filled yet
    );
    CREATE TABLE IF NOT EXISTS book_series_entries (
      book_id   TEXT NOT NULL,
      series_id TEXT NOT NULL,
      position  TEXT,                                 -- as written: "3", "1.5", "0"
      sort      REAL,
      PRIMARY KEY (book_id, series_id)
    );
    CREATE INDEX IF NOT EXISTS book_series_entries_series ON book_series_entries(series_id);
    CREATE TABLE IF NOT EXISTS book_scan_runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      root        TEXT,
      started_at  TEXT DEFAULT (datetime('now')),
      finished_at TEXT,
      stats       TEXT,                             -- JSON
      error       TEXT
    );
    CREATE TABLE IF NOT EXISTS book_scan_notes (
      run_id  INTEGER NOT NULL,
      path    TEXT,
      level   TEXT NOT NULL,                        -- warning | conflict | error | skipped
      message TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS book_scan_notes_run ON book_scan_notes(run_id);
    -- The standard record (2026-11-26; design doc "Metadata standard"): every identifier a book has.
    CREATE TABLE IF NOT EXISTS book_identifiers (
      book_id TEXT NOT NULL,
      scheme  TEXT NOT NULL,                          -- isbn | asin | openlibrary_work | openlibrary_edition | hardcover | google | calibre_uuid
      value   TEXT NOT NULL,
      PRIMARY KEY (book_id, scheme, value)
    );
    CREATE INDEX IF NOT EXISTS book_identifiers_value ON book_identifiers(scheme, value);
    -- Answers from Open Library, Hardcover and Google Books, kept so the same question is not asked twice.
    CREATE TABLE IF NOT EXISTS book_lookup_cache (
      source     TEXT NOT NULL,
      query      TEXT NOT NULL,
      status     INTEGER,
      body       TEXT,
      fetched_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (source, query)
    );
    -- Possible matches waiting for an admin (Metadata review).
    CREATE TABLE IF NOT EXISTS book_candidates (
      book_id    TEXT NOT NULL,
      source     TEXT NOT NULL,
      source_id  TEXT NOT NULL,
      score      REAL,
      data       TEXT,                              -- JSON: the candidate in the standard shape
      found_at   TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (book_id, source, source_id)
    );
    -- The book enricher (2026-11-26, enricher.js): every answer the AI gave about a book, what was applied
    -- (with the book as it was before, for Undo) and what was only suggested (shown on Metadata review).
    CREATE TABLE IF NOT EXISTS book_ai_answers (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id    TEXT NOT NULL,
      run_id     TEXT,                               -- the enricher run (Undo by run)
      job_id     TEXT,                               -- ai_calls.job_id (cost details)
      kind       TEXT NOT NULL,                      -- enrich | genres
      reason     TEXT,                               -- import | backlog | manual
      model      TEXT,
      asked_at   TEXT DEFAULT (datetime('now')),
      answer     TEXT,                               -- JSON: the AI's answer as parsed
      applied    TEXT,                               -- JSON [field]
      suggestion TEXT,                               -- JSON: likely answers not applied
      snapshot   TEXT,                               -- JSON: the book before (Undo)
      status     TEXT,                               -- applied | suggested | nothing | failed | undone | accepted | dismissed
      cost       REAL,
      error      TEXT
    );
    CREATE INDEX IF NOT EXISTS book_ai_answers_book ON book_ai_answers(book_id);
    CREATE INDEX IF NOT EXISTS book_ai_answers_run ON book_ai_answers(run_id);
    -- Libraries (libraries.js, 2026-11-27): folders inside the books folder, each taking one kind of book.
    CREATE TABLE IF NOT EXISTS book_libraries (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      folder     TEXT NOT NULL UNIQUE,               -- relative to the books folder: "Fiction"
      kind       TEXT,                               -- fiction | nonfiction | NULL (no rule)
      position   INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- One name per author (people.js, 2026-11-27): spellings joined to another, the joins (for Undo), and
    -- pairs an admin said are two people.
    CREATE TABLE IF NOT EXISTS book_person_aliases (
      alias_key  TEXT PRIMARY KEY,                   -- names.personKey of the spelling that was joined
      person_id  TEXT NOT NULL,
      name       TEXT NOT NULL                       -- the spelling kept
    );
    CREATE TABLE IF NOT EXISTS book_person_merges (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id    TEXT, from_name TEXT, from_sort TEXT,
      to_id      TEXT, to_name TEXT,
      credits    TEXT,                               -- JSON [{ book_id, role, position }] moved
      auto       INTEGER DEFAULT 0,
      why        TEXT,
      at         TEXT DEFAULT (datetime('now')),
      undone     INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS book_person_dismissed (
      key        TEXT PRIMARY KEY,                   -- the two person ids, sorted, joined by |
      at         TEXT DEFAULT (datetime('now'))
    );
    -- Files Omnibus moved (post-processing: renaming and filing, 2026-11-27), so a batch can be undone.
    CREATE TABLE IF NOT EXISTS book_moves (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      batch      TEXT NOT NULL,
      book_id    TEXT,
      kind       TEXT,                               -- book (a book file) | sidecar | leftover (an old folder's metadata and cover)
      from_path  TEXT NOT NULL,
      to_path    TEXT NOT NULL,
      at         TEXT DEFAULT (datetime('now')),
      undone     INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS book_moves_batch ON book_moves(batch);
    -- Audiobooks (2026-12-05; claude/BOOKS_AUDIOBOOKS_PLAN.md): an audio copy is one book_copies row (kind 'audio', path =
    -- its first part); its parts, length, chapters and narrators are here. Narrators stay off book_credits, so author
    -- lists and pages are unchanged.
    CREATE TABLE IF NOT EXISTS book_audio (
      copy_id    TEXT PRIMARY KEY,
      folder     TEXT,                 -- the folder its parts are in
      parts      TEXT NOT NULL,        -- JSON [{ path, size, duration }] in playing order
      duration   REAL,                 -- seconds, all parts
      chapters   TEXT,                 -- JSON [{ title, start, end }] in seconds on the whole timeline
      narrators  TEXT,                 -- JSON ["name"]
      sidecar    TEXT,                 -- the metadata.json it was read from (Audiobookshelf's), if any
      abridged   INTEGER,
      title      TEXT,                 -- what its files call it (the book's own title may differ)
      author     TEXT
    );
    -- Each audio file's tags as last read (its size and time say whether to read it again): a rescan of 500 parts reads none.
    CREATE TABLE IF NOT EXISTS book_audio_probe (path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, tags TEXT NOT NULL);
    -- How an audio copy found its book: matched by the scan, or attached / detached by an admin (kept across scans).
    -- A copy the scan could not place for sure keeps its own book and names the likely one (candidate) for review.
    CREATE TABLE IF NOT EXISTS book_audio_links (
      copy_id    TEXT PRIMARY KEY,
      book_id    TEXT,                 -- the admin's choice (null: the scan decides)
      how        TEXT,                 -- matched | new | attached | detached
      candidate  TEXT,                 -- a book it may belong to, for review
      dismissed  INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    -- Duplicate groups an admin said are not duplicates (Library care › Duplicate copies).
    CREATE TABLE IF NOT EXISTS book_duplicate_dismissed (
      key        TEXT PRIMARY KEY,                   -- the group's key (sorted book ids)
      at         TEXT DEFAULT (datetime('now'))
    );
  `);
  // Listening (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 2, listenRoutes.js): each listener's place in an
  // audiobook, kept apart from the reader's place (book_reading, readerRoutes.js, made here too so the view below can
  // name it). User: "separate, furthest counts": book_progress is one row per reader and book with the further of the
  // two, and the places that show progress (Continue, the Nightstand, the club, hover cards, Top Shelf, the bookseller)
  // read it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_reading (
      user_id TEXT NOT NULL, book_id TEXT NOT NULL, format TEXT, cfi TEXT, fraction REAL NOT NULL DEFAULT 0, chapter TEXT,
      finished INTEGER NOT NULL DEFAULT 0, started_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), finished_at TEXT,
      PRIMARY KEY (user_id, book_id)
    );
    CREATE TABLE IF NOT EXISTS book_listening (
      user_id    TEXT NOT NULL,
      book_id    TEXT NOT NULL,
      copy_id    TEXT,                          -- the audio copy listened to
      position   REAL NOT NULL DEFAULT 0,       -- seconds into the whole book (all parts)
      duration   REAL,                          -- the book's length when last saved
      fraction   REAL NOT NULL DEFAULT 0,
      chapter    TEXT,
      finished   INTEGER NOT NULL DEFAULT 0,
      started_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), finished_at TEXT,
      PRIMARY KEY (user_id, book_id)
    );
    CREATE INDEX IF NOT EXISTS book_listening_recent ON book_listening(user_id, finished, updated_at);
    CREATE VIEW IF NOT EXISTS book_progress AS
      SELECT user_id, book_id, MAX(fraction) AS fraction, MAX(finished) AS finished, MIN(started_at) AS started_at,
             MAX(updated_at) AS updated_at, MAX(finished_at) AS finished_at
      FROM (SELECT user_id, book_id, fraction, finished, started_at, updated_at, finished_at FROM book_reading
            UNION ALL SELECT user_id, book_id, fraction, finished, started_at, updated_at, finished_at FROM book_listening)
      GROUP BY user_id, book_id;
  `);
  // Columns added after the first tables (2026-11-26). ADD COLUMN fails when it exists; that is fine.
  const cols = new Set(db.prepare('PRAGMA table_info(books)').all().map(c => c.name));
  for (const [name, type] of [
    ['first_published', 'INTEGER'],   // the work's first year (year = this edition's)
    ['edition_date', 'TEXT'], ['pages', 'INTEGER'],
    ['line', 'TEXT'], ['line_index', 'TEXT'],          // publisher's line: Very Short Introductions #87
    ['kind', 'TEXT'], ['audience', 'TEXT'],            // fiction | nonfiction; adult | young adult | children
    ['tags', 'TEXT'],                                  // JSON: free subjects
    ['library_id', 'TEXT'],                            // the library whose folder holds its files (libraries.js)
    ['library_pin', 'TEXT'],                           // a library an admin put it in by hand (else its kind decides)
    ['field_sources', 'TEXT'],                         // JSON { field: 'file' | 'openlibrary' | 'hardcover' | 'google' | 'edit' }
    ['locked', 'TEXT'],                                // JSON [field]: edited by hand, never replaced
    ['metadata_status', 'TEXT'],                       // null (not looked up) | matched | review | none | edited
    ['looked_up_at', 'TEXT'],
    ['junk_title', 'INTEGER'],                         // the title says nothing (admin, a file slug)
    ['written_hash', 'TEXT'], ['written_at', 'TEXT'],  // the record last written to disk (writer.js); written again when it changes
    ['cover_file', 'TEXT'],                            // a cover saved from a source (<data>/book-covers/src-…), shown first
    ['ai_enriched_at', 'TEXT'],                        // the book enricher has looked at it (once per book on its own)
    ['genre_version', 'TEXT'],                         // genres.js GENRE_VERSION the AI last tagged it with
    ['ai_version', 'INTEGER'],                         // enricher.js REVIEW_VERSION of its last review (older: backlog again, on a click)
    ['narrators', 'TEXT'],                             // JSON [name]: the catalog's narrators, for an audio copy whose files name none (2026-12-06)
  ]) if (!cols.has(name)) db.exec(`ALTER TABLE books ADD COLUMN ${name} ${type}`);
  // A book that is only an audiobook is in the library for its kind (libraries.js assignLibraries). When its kind or its
  // pinned library changes (a lookup, the classifier, an edit, a pin), it moves at once, not at the next read of the
  // audiobook folder (2026-12-06, user). The same rule: the pinned library, else the one for its kind, else none.
  db.exec(`CREATE TRIGGER IF NOT EXISTS books_audio_only_library AFTER UPDATE OF kind, library_pin ON books
    WHEN (NEW.kind IS NOT OLD.kind OR NEW.library_pin IS NOT OLD.library_pin)
      AND EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id = NEW.id AND c.kind = 'audio')
      AND NOT EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id = NEW.id AND c.kind <> 'audio')
    BEGIN
      UPDATE books SET library_id = COALESCE((SELECT id FROM book_libraries WHERE id = NEW.library_pin),
        (SELECT id FROM book_libraries WHERE kind = NEW.kind ORDER BY position, name LIMIT 1)) WHERE id = NEW.id;
    END`);
  // A book in several series (series.js, 2026-11-27): main = 1 for the one it is filed under, 0 for the others.
  const ecols = new Set(db.prepare('PRAGMA table_info(book_series_entries)').all().map(c => c.name));
  if (!ecols.has('main')) db.exec('ALTER TABLE book_series_entries ADD COLUMN main INTEGER NOT NULL DEFAULT 1');
  // What each series is (series.js, 2026-11-27): by its id, so a decision outlives the series row.
  db.exec(`CREATE TABLE IF NOT EXISTS book_series_rules (
    id        TEXT PRIMARY KEY,                        -- book_series.id ('bs_' + hash of the name)
    name      TEXT,                                    -- the name as found
    kind      TEXT NOT NULL DEFAULT 'series',          -- series | world | line | none
    parent_id TEXT,                                    -- the world it is part of
    display   TEXT,                                    -- a name an admin gave it
    by        TEXT,                                    -- 'auto' (Omnibus) | 'admin'
    sure      INTEGER DEFAULT 1,                       -- 0: Omnibus was not sure (Needs you › Series to check)
    why       TEXT,
    removed   TEXT,                                    -- JSON [{ book, position, main }] taken off books (set aside), for going back
    at        TEXT DEFAULT (datetime('now'))
  )`);
}
module.exports = { initBooksSchema };
