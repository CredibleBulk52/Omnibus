'use strict';
// Audiobooks in the catalogue (audio.js, 2026-12-05; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 1). The files' tags come from
// a stand-in for music-metadata; the layouts are the ones in D:\AudioBooks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const A = require('./audio');
const { readLibrary, applyCatalog } = require('./scanner');

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-'));
  for (const [rel, body] of Object.entries(files)) { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body ?? 'x'); }
  return root;
}
// Tags by file name (the stand-in reader).
const tagsBy = map => async file => { const t = map[path.basename(file)]; if (t instanceof Error) throw t; return { duration: 600, chapters: [], ...(t || {}) }; };

test('reading the folder: one m4b with metadata.json; parts in true order; loose parts in an author folder; the template folder; tags as fallback', async () => {
  const root = tree({
    'Michelle Obama/Becoming/Becoming.m4b': '', 'Michelle Obama/Becoming/Becoming_1.m4b': '', 'Michelle Obama/Becoming/cover.jpg': '',
    'Michelle Obama/Becoming/metadata.json': JSON.stringify({ title: 'Becoming', authors: ['Michelle Obama'], narrators: ['Michelle Obama'], asin: 'B07B3KSRTM', genres: ['Memoir'],
      chapters: [{ start: 0, end: 52, title: 'Opening Credits' }, { start: 52, end: 769, title: 'Preface' }] }),
    'Andy Weir/Project Hail Mary.mp3': '', 'Andy Weir/Project Hail Mary_1.mp3': '', 'Andy Weir/Project Hail Mary_10.mp3': '', 'Andy Weir/Project Hail Mary_2.mp3': '',
    'George R. R. Martin/A Game of Thrones.mp3': '', 'George R. R. Martin/A Game of Thrones_1.mp3': '',
    'Adrian Tchaikovsky/ {Series Index} - Children of Time/Children of Time.mp3': '', 'Adrian Tchaikovsky/ {Series Index} - Children of Time/Children of Time_1.mp3': '',
    'qntm/There Is No Antimemetics Division/There Is No Antimemetics Division.m4b': '', 'qntm/There Is No Antimemetics Division/There Is No Antimemetics Division_1.m4b': '',
    'Robert Graves/Claudius the God/Claudius the God.mp3': '', 'Robert Graves/Claudius the God/Claudius the God_1.mp3': '', 'Robert Graves/Claudius the God/Claudius the God_2.mp3': '',
    'Robert Graves/Claudius the God/Thumbs.db': '',
  });
  const probe = tagsBy({
    'Project Hail Mary.mp3': { album: 'Project Hail Mary', artist: 'Andy Weir', track: 1 }, 'Project Hail Mary_1.mp3': { album: 'Project Hail Mary', artist: 'Andy Weir', track: 2 },
    'Project Hail Mary_2.mp3': { album: 'Project Hail Mary', artist: 'Andy Weir', track: 3 }, 'Project Hail Mary_10.mp3': { album: 'Project Hail Mary', artist: 'Andy Weir', track: 11 },
    'A Game of Thrones.mp3': { album: 'A Game of Thrones', artist: 'Roy Dotrice' }, 'A Game of Thrones_1.mp3': { album: 'A Game of Thrones', artist: 'Roy Dotrice' },
    'There Is No Antimemetics Division.m4b': { duration: 1000, chapters: [{ title: 'Intro', start: 0 }, { title: 'Chapter 1', start: 300 }] },
    'There Is No Antimemetics Division_1.m4b': { duration: 500, chapters: [{ title: 'Chapter 9', start: 0 }, { title: 'Credits', start: 450 }] },
    // The same m4b twice: one copy.
    'Becoming_1.m4b': { duration: 1000, chapters: [{ title: 'Preface', start: 0 }, { title: 'One', start: 500 }] }, 'Becoming.m4b': { duration: 1000, chapters: [{ title: 'Preface', start: 0 }, { title: 'One', start: 500 }] },
    // Claudius the God's parts carry different album names: still one book.
    'Claudius the God.mp3': { album: 'Claudius the God' }, 'Claudius the God_1.mp3': { album: 'Claudius the God (2)' }, 'Claudius the God_2.mp3': { album: 'Claudius the God' },
  });
  const { books, stats } = await A.readAudioLibrary(root, { probeFile: probe });
  const by = t => books.find(b => b.fields.title === t);
  assert.equal(stats.books, 6);
  const becoming = by('Becoming');
  assert.equal(becoming.fields.identifiedBy, 'metadata.json');
  assert.deepEqual(becoming.narrators, ['Michelle Obama']);
  assert.equal(becoming.fields.asin, 'B07B3KSRTM');
  assert.deepEqual(becoming.copy.chapters.map(c => c.title), ['Opening Credits', 'Preface']);
  assert.ok(becoming.copy.coverPath.endsWith('cover.jpg'));
  assert.equal(becoming.copy.parts.length, 1, 'the same m4b twice is one copy');
  const phm = by('Project Hail Mary');
  assert.deepEqual(phm.copy.parts.map(p => path.basename(p.path)), ['Project Hail Mary.mp3', 'Project Hail Mary_1.mp3', 'Project Hail Mary_2.mp3', 'Project Hail Mary_10.mp3'], 'the track tags');
  assert.deepEqual(phm.copy.parts.map(p => p.start), [0, 600, 1200, 1800]);
  assert.equal(phm.copy.duration, 2400);
  assert.deepEqual(phm.copy.chapters.map(c => c.title), ['Part 1', 'Part 2', 'Part 3', 'Part 4']);
  assert.equal(phm.copy.coverEntry, 'audio', 'no cover.jpg: the picture in the file');
  const got = by('A Game of Thrones');
  assert.deepEqual(got.fields.authors.map(a => a.name), ['George R. R. Martin'], 'the author folder, not the artist tag');
  assert.deepEqual(got.narrators, ['Roy Dotrice'], 'the artist tag is the narrator');
  assert.ok(by('Children of Time'), 'the template braces are gone');
  const tina = by('There Is No Antimemetics Division');
  assert.deepEqual(tina.copy.chapters.map(c => [c.title, c.start]), [['Intro', 0], ['Chapter 1', 300], ['Chapter 9', 1000], ['Credits', 1450]], 'each part\'s chapters, moved to where it starts');
  assert.equal(by('Claudius the God').copy.parts.length, 3);
  assert.equal(A.partNo('Book_10.mp3'), 10); assert.equal(A.partNo('Book.mp3'), 0);
  assert.equal(A.cleanName("Unruly_ A History of England's Kings"), "Unruly: A History of England's Kings");
});

function catalogue() {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)");
  return db;
}

test('the catalogue: an audiobook joins its ebook (same title and author, ASIN, or a subtitle away); otherwise its own book with a likely match to check', async () => {
  const books = tree({
    'Andy Weir/Project Hail Mary (2021).epub': 'x',
    'Robert Graves/I, Claudius.epub': 'x',
    'Michelle Obama/Becoming.epub': 'x',
    'Robert Graves/Goodbye to All That.epub': 'x',
  });
  const db = catalogue();
  const ebooks = await readLibrary(books);
  applyCatalog(db, ebooks, { root: books, runId: 1 });
  const ebookOf = t => db.prepare('SELECT id FROM books WHERE title = ?').get(t)?.id;
  db.prepare("INSERT INTO book_identifiers (book_id, scheme, value) VALUES (?, 'asin', 'B07B3KSRTM')").run(ebookOf('Becoming'));
  const audio = tree({
    'Andy Weir/Project Hail Mary/Project Hail Mary.m4b': '',
    'Robert Graves/I, Claudius_ from the Autobiography of Tiberius Claudius/part.mp3': '', 'Robert Graves/I, Claudius_ from the Autobiography of Tiberius Claudius/part_1.mp3': '',
    'Michelle Obama/Michelle Obama - Becoming (Unabridged)/Becoming.m4b': '', 'Michelle Obama/Michelle Obama - Becoming (Unabridged)/metadata.json': JSON.stringify({ title: 'Becoming (Unabridged)', authors: ['Michelle Obama'], asin: 'B07B3KSRTM' }),
    'Robert Graves/Claudius the God/Claudius the God.mp3': '',
    'qntm/There Is No Antimemetics Division/There Is No Antimemetics Division.m4b': '',
  });
  const probe = tagsBy({ 'Becoming.m4b': { duration: 68601 } });
  const read = await A.readAudioLibrary(audio, { probeFile: probe });
  const out = A.applyAudio(db, read, { root: audio });
  assert.deepEqual([out.attached, out.own, out.review], [3, 2, 1]);
  const audioOf = t => A.audioOf(db, ebookOf(t));
  assert.equal(audioOf('Project Hail Mary').length, 1, 'the same title and author: the ebook\'s book');
  assert.equal(audioOf('I, Claudius').length, 1, 'a subtitle away, by the same author');
  assert.equal(audioOf('Becoming')[0].duration, 68601, 'the ASIN');
  assert.equal(audioOf('Becoming')[0].how, 'matched');
  assert.equal(db.prepare('SELECT title FROM books WHERE id = ?').get(ebookOf('Becoming')).title, 'Becoming', 'the ebook\'s record is not changed by the audio');
  // Claudius the God has no ebook: its own book, with Goodbye to All That? No: no title word in common. I, Claudius? It shares "claudius".
  const god = db.prepare("SELECT id FROM books WHERE title = 'Claudius the God'").get();
  assert.ok(god, 'an audiobook with no ebook is a book of its own');
  const review = A.reviewList(db);
  assert.deepEqual(review.map(r => [r.title, r.candidate.title]), [['Claudius the God', 'I, Claudius']]);
  // The admin: it is a different book. Dismissed, it stays out of the list across scans.
  A.dismissReview(db, review[0].copyId);
  A.applyAudio(db, await A.readAudioLibrary(audio, { probeFile: probe }), { root: audio });
  assert.deepEqual(A.reviewList(db), []);
  // Detach the Project Hail Mary audiobook: its own book, kept across scans; attach it back by hand.
  const phm = audioOf('Project Hail Mary')[0];
  const d = A.detach(db, phm.copyId);
  assert.notEqual(d.bookId, ebookOf('Project Hail Mary'));
  A.applyAudio(db, await A.readAudioLibrary(audio, { probeFile: probe }), { root: audio });
  assert.equal(audioOf('Project Hail Mary').length, 0, 'a detached audiobook stays on its own');
  A.attach(db, phm.copyId, ebookOf('Project Hail Mary'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books WHERE id = ?').get(d.bookId).n, 0, 'the book left with no copy goes');
  A.applyAudio(db, await A.readAudioLibrary(audio, { probeFile: probe }), { root: audio });
  assert.equal(audioOf('Project Hail Mary')[0].how, 'attached');
  // A books rescan keeps the audio copies (they are not in the books folder).
  applyCatalog(db, await readLibrary(books), { root: books, runId: 2 });
  assert.equal(audioOf('Project Hail Mary').length, 1);
  // Files gone: the copy goes; a book that was only an audiobook goes with it.
  fs.rmSync(path.join(audio, 'Robert Graves/Claudius the God'), { recursive: true });
  A.applyAudio(db, await A.readAudioLibrary(audio, { probeFile: probe }), { root: audio });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM books WHERE title = 'Claudius the God'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_audio").get().n, 4);
});

test('libraries: an audiobook with no ebook goes in the library for its kind', async () => {
  const books = tree({ 'Fiction/Someone Else/A Novel.epub': 'x' });
  const db = catalogue();
  db.prepare("INSERT INTO book_libraries (id, name, folder, kind, position) VALUES ('lf', 'Fiction', 'Fiction', 'fiction', 0), ('ln', 'Non-fiction', 'Nonfiction', 'nonfiction', 1)").run();
  applyCatalog(db, await readLibrary(books), { root: books, runId: 1 });
  const audio = tree({ 'Michelle Obama/Becoming/Becoming.m4b': '', 'Michelle Obama/Becoming/metadata.json': JSON.stringify({ title: 'Becoming', authors: ['Michelle Obama'], genres: ['Memoir'] }) });
  A.applyAudio(db, await A.readAudioLibrary(audio, { probeFile: tagsBy({}) }), { root: audio });
  require('./libraries').assignLibraries(db, books);
  assert.equal(db.prepare("SELECT library_id FROM books WHERE title = 'Becoming'").get().library_id, 'ln');
  // Its kind set later (a lookup, the classifier): it moves at once; pinned, it goes where it is pinned; unpinned, back.
  db.prepare("UPDATE books SET kind = 'fiction' WHERE title = 'Becoming'").run();
  assert.equal(db.prepare("SELECT library_id FROM books WHERE title = 'Becoming'").get().library_id, 'lf');
  db.prepare("UPDATE books SET library_pin = 'ln' WHERE title = 'Becoming'").run();
  assert.equal(db.prepare("SELECT library_id FROM books WHERE title = 'Becoming'").get().library_id, 'ln');
  db.prepare("UPDATE books SET library_pin = NULL WHERE title = 'Becoming'").run();
  assert.equal(db.prepare("SELECT library_id FROM books WHERE title = 'Becoming'").get().library_id, 'lf');
  // A book with an ebook is where its file is: the trigger leaves it alone.
  const novel = db.prepare("SELECT id, library_id FROM books WHERE title = 'A Novel'").get();
  db.prepare("UPDATE books SET kind = 'nonfiction' WHERE id = ?").run(novel.id);
  assert.equal(db.prepare('SELECT library_id FROM books WHERE id = ?').get(novel.id).library_id, novel.library_id);
});
