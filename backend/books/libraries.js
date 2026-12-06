'use strict';
// ─── Books: libraries (2026-11-27; user: "like comics … fiction and non fiction libraries") ───
// A library is a folder inside the books folder (user's choice: D:\Books\Fiction and D:\Books\Nonfiction under the
// one /books mount), with a rule for which books belong in it: a kind (fiction / nonfiction) or none. A book's
// library is the one whose folder holds its files (books.library_id, kept up to date after scans and moves).
// Where a book should be: the library an admin pinned it to (books.library_pin), else the one whose kind is the
// book's, else where it is now. Filing (organizer.js) moves its files there, so a book whose kind changes moves on
// the next write pass (user: move automatically). With no libraries set up, the books folder is one library, as
// before. Later: user access per library (the comics' library access, held for now).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = ['fiction', 'nonfiction'];
const listOf = db => db.prepare('SELECT * FROM book_libraries ORDER BY position, name').all();
const inside = (dir, p) => { const d = path.resolve(dir) + path.sep; return path.resolve(p).startsWith(d); };

// The library a file is in (the deepest library folder holding it). → library row or null
function libraryForPath(libs, root, file) {
  let best = null;
  for (const l of libs) { const dir = path.join(root, l.folder); if (inside(dir, file) && (!best || l.folder.length > best.folder.length)) best = l; }
  return best;
}
// books.library_id from where each book's files are (all books, or the ones given).
function assignLibraries(db, root, ids = null) {
  let libs; try { libs = listOf(db); } catch { return 0; }
  const rows = ids ? ids.map(id => ({ id })) : db.prepare('SELECT id FROM books').all();
  // An ebook's file says where the book is; a book that is only an audiobook (2026-12-05; its files are in the
  // audiobook folder) goes in the library for its kind, or the one an admin pinned it to.
  const first = db.prepare("SELECT path FROM book_copies WHERE book_id = ? AND kind <> 'audio' ORDER BY format LIMIT 1");
  const audioOnly = db.prepare("SELECT b.kind, b.library_pin, b.library_id FROM books b WHERE b.id = ? AND EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id = b.id AND c.kind = 'audio')");
  const set = db.prepare('UPDATE books SET library_id = ? WHERE id = ? AND COALESCE(library_id, \'\') <> COALESCE(?, \'\')');
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      const p = first.get(r.id)?.path;
      let l = p ? libraryForPath(libs, root, p) : null;
      if (!p) { const b = audioOnly.get(r.id); if (b) l = (b.library_pin && libs.find(x => x.id === b.library_pin)) || (b.kind && libs.find(x => x.kind === b.kind)) || null; }
      n += set.run(l?.id || null, r.id, l?.id || null).changes;
    }
  })();
  return n;
}
// Where a book belongs. → library row or null (no libraries, or none fits: it stays where it is)
function targetLibrary(db, b) {
  let libs; try { libs = listOf(db); } catch { return null; }
  if (!libs.length) return null;
  if (b.library_pin) { const p = libs.find(l => l.id === b.library_pin); if (p) return p; }
  const byKind = b.kind && libs.find(l => l.kind === b.kind);
  if (byKind) return byKind;
  return libs.find(l => l.id === b.library_id) || null;
}

function createLibraries({ db, getRoot, logger = null }) {
  const safeFolder = s => String(s || '').replace(/[<>:"\\|?*\u0000-\u001f]/g, '').replace(/^[/.\s]+|[/.\s]+$/g, '').split('/').map(x => x.trim()).filter(x => x && x !== '..').join('/');
  function list() {
    const root = getRoot();
    const count = db.prepare('SELECT COUNT(*) AS n FROM books WHERE library_id = ?');
    return listOf(db).map(l => ({ ...l, books: count.get(l.id).n, exists: fs.existsSync(path.join(root, l.folder)) }));
  }
  function create({ name, folder, kind = null }) {
    name = String(name || '').trim(); folder = safeFolder(folder || name);
    if (!name || !folder) throw new Error('A name and a folder are needed');
    if (kind && !KINDS.includes(kind)) throw new Error('Kind is fiction, nonfiction or none');
    if (listOf(db).some(l => l.folder.toLowerCase() === folder.toLowerCase())) throw new Error('Another library uses that folder');
    if (kind && listOf(db).some(l => l.kind === kind)) throw new Error(`Another library already takes the ${kind} books`);
    const id = 'bl_' + crypto.randomUUID().slice(0, 8);
    const pos = (db.prepare('SELECT MAX(position) AS m FROM book_libraries').get().m ?? -1) + 1;
    db.prepare('INSERT INTO book_libraries (id, name, folder, kind, position) VALUES (?, ?, ?, ?, ?)').run(id, name, folder, kind || null, pos);
    fs.mkdirSync(path.join(getRoot(), folder), { recursive: true });
    assignLibraries(db, getRoot());
    logger?.info?.('books-libraries', `Library added: ${name}`, { folder, kind });
    return id;
  }
  function update(id, { name, kind }) {
    const l = db.prepare('SELECT * FROM book_libraries WHERE id = ?').get(id);
    if (!l) throw new Error('Library not found');
    if (kind !== undefined) {
      if (kind && !KINDS.includes(kind)) throw new Error('Kind is fiction, nonfiction or none');
      if (kind && listOf(db).some(x => x.kind === kind && x.id !== id)) throw new Error(`Another library already takes the ${kind} books`);
    }
    db.prepare('UPDATE book_libraries SET name = COALESCE(?, name), kind = ? WHERE id = ?').run(name ? String(name).trim() : null, kind === undefined ? l.kind : kind || null, id);
  }
  // The library goes; its books stay where they are on disk (they belong to no library until filed again).
  function remove(id) {
    db.prepare('UPDATE books SET library_pin = NULL WHERE library_pin = ?').run(id);
    db.prepare('DELETE FROM book_libraries WHERE id = ?').run(id);
    assignLibraries(db, getRoot());
  }
  // The two the user asked for (2026-11-27).
  function setupKinds() {
    const made = [];
    if (!listOf(db).some(l => l.kind === 'fiction')) made.push(create({ name: 'Fiction', folder: 'Fiction', kind: 'fiction' }));
    if (!listOf(db).some(l => l.kind === 'nonfiction')) made.push(create({ name: 'Nonfiction', folder: 'Nonfiction', kind: 'nonfiction' }));
    return made;
  }
  function pin(bookId, libraryId) {
    if (libraryId && !db.prepare('SELECT 1 FROM book_libraries WHERE id = ?').get(libraryId)) throw new Error('Library not found');
    db.prepare("UPDATE books SET library_pin = ?, updated_at = datetime('now') WHERE id = ?").run(libraryId || null, bookId);
  }
  return { list, create, update, remove, setupKinds, pin, assign: ids => assignLibraries(db, getRoot(), ids), target: b => targetLibrary(db, b), folders: () => listOf(db).map(l => path.join(getRoot(), l.folder)) };
}

module.exports = { createLibraries, assignLibraries, targetLibrary, libraryForPath, KINDS };
