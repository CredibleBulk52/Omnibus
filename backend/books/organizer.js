'use strict';
// ─── Books: post-processing — renaming and filing book files (2026-11-27) ───
// Like the comics' file naming ($Series $Issue ($Year)): each settled book's files are moved to a path made
// from its record. User's choice (2026-11-27): Author / Series / Title, automatically once a book is settled,
// no format conversion for now.
//   series books   $Author/$Series/$Index - $Title ($Year).epub     Neal Asher/Time's Shadow/02 - Dark Agent (2026).epub
//   other books    $Author/$Title ($Year).epub                      Roger Scruton/Kant (1982).epub
// The templates are settings (books_folder_series, books_file_series, books_folder_single, books_file_single).
// Every format of a book goes to the same place under the same name. $Year is the first-published year (the
// work's), else this edition's.
// Safety: only settled or edited books; only files inside the books folder; nothing is overwritten (a second
// file of the same name gets " (2)"); every move is logged in book_moves so a batch can be undone. A cover.jpg the
// book took from its old folder is copied into Omnibus' own covers first. What is left in an old folder that
// was the book's own (metadata.opf, metadata.json, cover.jpg — no other book) goes to the holding folder, and
// empty folders go. The sidecar (".opf") at the new place is the writer's job, right after the move.
// Windows and macOS drives ignore capitals (2026-12-01): "Todd Mccaffrey" and "Todd McCaffrey" are one folder. A name
// that changes only in capitals is renamed in two steps, folders included, and the catalogue's paths follow; it is
// never taken for another file (which gave "Dragonheart (2008) (2).epub").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./names');
const STD = require('./standard');
const { copyIdFor, COVER_RE, SIDE_RE } = require('./scanner');
const { targetLibrary, assignLibraries } = require('./libraries');

const DEFAULTS = {
  books_folder_series: '$Author/$Series',
  books_file_series: '$Index - $Title ($Year)',
  books_folder_single: '$Author',
  books_file_single: '$Title ($Year)',
};
const TOKENS = ['$Authors', '$Author', '$Series', '$Index', '$Title', '$Subtitle', '$Year', '$Edition', '$Line', '$Publisher'];

// A file or folder name: no characters Windows or macOS refuse, no trailing dots or spaces, at most 120 characters.
function safeName(s) {
  let v = String(s || '').replace(/[:]/g, ' -').replace(/[<>"\\|?*\u0000-\u001f]/g, '').replace(/\//g, '-').replace(/\s+/g, ' ').trim();
  v = v.replace(/^[.\s]+|[.\s]+$/g, '');
  if (v.length > 120) v = v.slice(0, 120).replace(/[\s.-]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(v) ? `${v}_` : v;
}
// A template with its values; parts left empty take their brackets and separators with them.
function render(template, values) {
  let s = String(template || '');
  for (const t of TOKENS) s = s.split(t).join(values[t.slice(1)] ?? '');
  return s.replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+-\s+(?=\s*$)|^\s*-\s+/g, '').replace(/\s+-\s+(?=\/)|(?<=\/)\s*-\s+/g, '').replace(/\s{2,}/g, ' ').trim();
}
const pad = idx => {
  const v = STD.position(idx);
  if (v == null || v === '') return '';
  const [whole, frac] = String(v).split('.');
  return /^\d+$/.test(whole) ? `${whole.padStart(2, '0')}${frac ? `.${frac}` : ''}` : String(v);
};

function createBookOrganizer({ db, getRoot, getSetting = () => null, logger = null, holdingRoot = null, coverDir = null }) {
  const tmpl = k => String(getSetting(k) || '').trim() || DEFAULTS[k];
  const q = {
    book: db.prepare('SELECT * FROM books WHERE id = ?'),
    authors: db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`),
    series: db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1'),
    copies: db.prepare("SELECT * FROM book_copies WHERE book_id = ? AND kind <> 'audio' ORDER BY format"),   // audiobooks are filed by their own stage (later)
  };

  // The same file under another spelling of its name (a drive that ignores capitals)?
  function sameFile(a, b) {
    if (path.resolve(a).toLowerCase() !== path.resolve(b).toLowerCase()) return false;
    try { const x = fs.statSync(a), y = fs.statSync(b); return x.ino === y.ino && x.dev === y.dev && x.size === y.size && x.mtimeMs === y.mtimeMs; } catch { return false; }
  }
  // Rename by way of a temporary name, for a change in capitals only.
  function recase(from, to) {
    const tmp = path.join(path.dirname(to), `.omnibus-rename-${crypto.randomUUID().slice(0, 8)}`);
    fs.renameSync(from, tmp); fs.renameSync(tmp, to);
  }
  // Each folder on the way to dir, under the books folder, spelled as wanted: one that exists in other capitals is
  // renamed, and the catalogue's paths under it follow (else the next scan would take its books for new ones).
  function matchCase(dir) {
    const root = path.resolve(getRoot());
    const want = path.resolve(dir);
    if (!want.startsWith(root + path.sep)) return;
    let at = root;
    for (const part of path.relative(root, want).split(path.sep).filter(Boolean)) {
      let names; try { names = fs.readdirSync(at); } catch { return; }
      if (!names.includes(part)) {
        const other = names.find(n => n.toLowerCase() === part.toLowerCase());
        if (!other) return;   // the rest is made by mkdir
        const from = path.join(at, other), to = path.join(at, part);
        recase(from, to);
        const rows = db.prepare('SELECT id, path, cover_path FROM book_copies WHERE substr(path, 1, ?) = ?').all(from.length + 1, from + path.sep);
        db.transaction(() => {
          for (const r of rows) {
            const p = to + r.path.slice(from.length), nid = copyIdFor(p);
            const cover = r.cover_path && r.cover_path.startsWith(from + path.sep) ? to + r.cover_path.slice(from.length) : r.cover_path;
            db.prepare('UPDATE book_copies SET id = ?, path = ?, cover_path = ? WHERE id = ?').run(nid, p, cover, r.id);
            db.prepare('UPDATE books SET cover_copy_id = ? WHERE cover_copy_id = ?').run(nid, r.id);
          }
        })();
        logger?.info?.('books-organize', `Folder renamed for its capitals: ${path.relative(root, from)} → ${path.relative(root, to)}`, { files: rows.length });
      }
      at = path.join(at, part);
    }
  }

  // Where a book's files belong. → { dir (relative), base } or null when it cannot be named.
  function target(b) {
    const authors = q.authors.all(b.id).map(a => a.name);
    // A publisher's line is not a series folder, even when a record still has it as one (2026-11-27: "S. A.
    // Smith/Very Short Introductions/124 - The Russian Revolution").
    const raw = q.series.get(b.id);
    const s = raw && !STD.isPublisherLine(raw.name) && N.titleKey(raw.name) !== N.titleKey(b.line || '') ? raw : null;
    const values = {
      Author: authors[0] || 'Unknown Author', Authors: authors.length > 3 ? `${authors[0]} et al` : authors.join(', ') || 'Unknown Author',
      Series: s?.name || '', Index: pad(s?.position), Title: b.title, Subtitle: b.subtitle || '', Year: String(b.first_published || b.year || ''),
      Edition: String(b.year || ''), Line: b.line || '', Publisher: b.publisher || '',
    };
    const series = !!s?.name;
    // Inside its library's folder (libraries.js): Fiction/Neal Asher/…, Nonfiction/Roger Scruton/…
    const lib = targetLibrary(db, b);
    const folder = (lib ? lib.folder.split('/') : []).concat(render(tmpl(series ? 'books_folder_series' : 'books_folder_single'), values).split('/')).map(safeName).filter(Boolean);
    const base = safeName(render(tmpl(series ? 'books_file_series' : 'books_file_single'), values)) || safeName(b.title);
    if (!base) return null;
    return { dir: folder.join('/'), base };
  }

  // What would move. → { bookId, title, moves: [{ copyId, from, to }], skip }
  function plan(bookId) {
    const b = q.book.get(bookId);
    if (!b) return null;
    const out = { bookId, title: b.title, moves: [], skip: null };
    if (!['settled', 'edited'].includes(b.metadata_status)) { out.skip = 'not settled yet'; return out; }
    const root = path.resolve(getRoot());
    const copies = q.copies.all(bookId);
    if (!copies.length) { out.skip = 'no files'; return out; }
    if (copies.some(c => !path.resolve(c.path).startsWith(root + path.sep))) { out.skip = 'a file is outside the books folder'; return out; }
    const t = target(b);
    if (!t) { out.skip = 'no title to name it by'; return out; }
    const dir = path.join(root, ...t.dir.split('/').filter(Boolean));
    const taken = new Set();
    for (const c of copies) {
      const ext = path.extname(c.path).toLowerCase();
      let to = path.join(dir, `${t.base}${ext}`);
      if (path.resolve(c.path) === path.resolve(to)) { taken.add(to); continue; }
      // Never over another file (or another format of this book that kept the same extension).
      for (let i = 2; (fs.existsSync(to) && path.resolve(to) !== path.resolve(c.path) && !sameFile(to, c.path)) || taken.has(to); i++) to = path.join(dir, `${t.base} (${i})${ext}`);
      if (path.resolve(c.path) === path.resolve(to)) { taken.add(to); continue; }
      taken.add(to);
      out.moves.push({ copyId: c.id, from: c.path, to });
    }
    return out;
  }
  // Books whose files are not where their record says (settled or edited ones only).
  function due() {
    return db.prepare("SELECT id FROM books WHERE metadata_status IN ('settled', 'edited') ORDER BY sort_title").all().map(r => plan(r.id)).filter(p => p && !p.skip && p.moves.length);
  }

  function move(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (path.resolve(from) !== path.resolve(to) && sameFile(from, to)) { recase(from, to); return; }   // capitals only
    if (fs.existsSync(to)) throw new Error(`${to} is already there`);
    try { fs.renameSync(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(from, to); fs.unlinkSync(from); }   // across drives
  }
  const log = db.prepare('INSERT INTO book_moves (batch, book_id, kind, from_path, to_path) VALUES (?, ?, ?, ?, ?)');
  function holdingPath(file) {
    const root = path.resolve(getRoot());
    const rel = path.resolve(file).startsWith(root + path.sep) ? path.relative(root, file) : path.basename(file);
    let to = path.join(holdingRoot, 'Left after renaming', rel);
    for (let i = 2; fs.existsSync(to); i++) to = path.join(holdingRoot, 'Left after renaming', path.dirname(rel), `${path.basename(rel, path.extname(rel))} (${i})${path.extname(rel)}`);
    return to;
  }

  // Move one book. → { moved: [{ from, to }], skipped }
  function apply(bookId, batch = crypto.randomUUID()) {
    let p = plan(bookId);
    if (!p || p.skip || !p.moves.length) return { moved: [], skipped: p?.skip || null, batch };
    // The folders it goes to, spelled as wanted first (their files' paths follow); then the moves again from there.
    for (const dir of new Set(p.moves.map(m => path.dirname(m.to)))) matchCase(dir);
    p = plan(bookId);
    if (!p || p.skip || !p.moves.length) return { moved: [], skipped: p?.skip || null, batch };
    const root = path.resolve(getRoot());
    const b = q.book.get(bookId);
    const moved = [];
    // A folder cover the book uses (cover.jpg beside it) stays with Omnibus: copied into its covers first.
    const coverCopy = b.cover_copy_id && db.prepare('SELECT cover_path FROM book_copies WHERE id = ?').get(b.cover_copy_id);
    if (!b.cover_file && coverCopy?.cover_path && fs.existsSync(coverCopy.cover_path) && coverDir) {
      fs.mkdirSync(coverDir, { recursive: true });
      const keep = path.join(coverDir, `own-${bookId}${path.extname(coverCopy.cover_path).toLowerCase() || '.jpg'}`);
      fs.copyFileSync(coverCopy.cover_path, keep);
      db.prepare('UPDATE books SET cover_file = ? WHERE id = ?').run(keep, bookId);
    }
    const oldDirs = new Set();
    for (const m of p.moves) {
      if (!fs.existsSync(m.from)) continue;
      move(m.from, m.to);
      log.run(batch, bookId, 'book', m.from, m.to);
      moved.push({ from: m.from, to: m.to });
      oldDirs.add(path.dirname(m.from));
      // Its own sidecar ("Dark Agent.opf") goes with it; the writer rewrites it under the new name next.
      const ownOpf = path.join(path.dirname(m.from), `${path.basename(m.from, path.extname(m.from))}.opf`);
      const newOpf = path.join(path.dirname(m.to), `${path.basename(m.to, path.extname(m.to))}.opf`);
      if (fs.existsSync(ownOpf) && !fs.existsSync(newOpf)) { move(ownOpf, newOpf); log.run(batch, bookId, 'sidecar', ownOpf, newOpf); moved.push({ from: ownOpf, to: newOpf }); }
      // The catalogue follows: the copy's id is made from its path, so the next scan knows it as the same book.
      const nid = copyIdFor(m.to);
      db.transaction(() => {
        db.prepare('UPDATE book_copies SET id = ?, path = ?, cover_path = NULL WHERE id = ?').run(nid, m.to, m.copyId);
        db.prepare('UPDATE books SET cover_copy_id = ? WHERE cover_copy_id = ?').run(nid, m.copyId);
      })();
    }
    // Old folders that were the book's own: metadata files and a cover are all that is left → holding folder.
    for (const dir of oldDirs) {
      if (path.resolve(dir) === root || !fs.existsSync(dir)) continue;
      let left = []; try { left = fs.readdirSync(dir); } catch { continue; }
      if (left.length && holdingRoot && left.every(n => SIDE_RE.test(n) || COVER_RE.test(n) || /\.opf$/i.test(n) || /^(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(n))) {
        for (const n of left) { const f = path.join(dir, n), to = holdingPath(f); try { move(f, to); log.run(batch, bookId, 'leftover', f, to); } catch { /* stays */ } }
      }
      // Empty folders go, up to the books folder.
      for (let d = dir; path.resolve(d) !== root && d.startsWith(root); d = path.dirname(d)) { try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; } }
    }
    try { assignLibraries(db, getRoot(), [bookId]); } catch { /* no libraries */ }
    logger?.info?.('books-organize', `Filed "${b.title}"`, { moves: moved.map(m => `${path.relative(root, m.from)} → ${path.relative(root, m.to)}`) });
    return { moved, skipped: null, batch };
  }

  // The sidecar the writer made at the new place, so Undo can take it away again.
  const noteWritten = (batch, bookId, file) => { if (file) log.run(batch, bookId, 'written', '', file); };
  // Undo a batch: files back where they were (newest first), the catalogue with them.
  function undo(batch) {
    const rows = db.prepare('SELECT * FROM book_moves WHERE batch = ? AND undone = 0 ORDER BY id DESC').all(batch);
    let back = 0; const errors = [];
    for (const r of rows) {
      try {
        if (r.kind === 'written') { fs.rmSync(r.to_path, { force: true }); db.prepare('UPDATE book_moves SET undone = 1 WHERE id = ?').run(r.id); continue; }
        if (!fs.existsSync(r.to_path)) throw new Error(`${path.basename(r.to_path)} is no longer there`);
        move(r.to_path, r.from_path);
        if (r.kind === 'book') {
          const oldId = copyIdFor(r.to_path), nid = copyIdFor(r.from_path);
          db.prepare('UPDATE book_copies SET id = ?, path = ? WHERE id = ?').run(nid, r.from_path, oldId);
          db.prepare('UPDATE books SET cover_copy_id = ? WHERE cover_copy_id = ?').run(nid, oldId);
        }
        db.prepare('UPDATE book_moves SET undone = 1 WHERE id = ?').run(r.id);
        back++;
        for (let d = path.dirname(r.to_path), root = path.resolve(getRoot()); path.resolve(d) !== root && d.startsWith(root); d = path.dirname(d)) { try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; } }
      } catch (e) { errors.push(e.message); }
    }
    try { assignLibraries(db, getRoot(), [...new Set(rows.map(r => r.book_id).filter(Boolean))]); } catch { /* no libraries */ }
    logger?.info?.('books-organize', 'Filing undone', { batch, back, errors });
    return { back, errors };
  }
  function batches(limit = 8) {
    return db.prepare(`SELECT batch, MIN(at) AS at, COUNT(DISTINCT book_id) AS books, SUM(kind = 'book') AS files, SUM(undone AND kind = 'book') AS undone, COUNT(*) AS moves
      FROM book_moves GROUP BY batch ORDER BY MIN(id) DESC LIMIT ?`).all(limit);
  }
  const templates = () => Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, tmpl(k)]));
  return { plan, due, apply, undo, batches, templates, target, noteWritten };
}

module.exports = { createBookOrganizer, render, safeName, DEFAULTS, TOKENS };
