'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { formats, norm } = require('./downloadClients');
const { readEpub } = require('./sidecars');
const { readMobi } = require('./mobi');
const { readPdf } = require('./pdf');

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function completedPath(protocol, reported, env = process.env) {
  const sab = protocol === 'usenet';
  const prefix = (env[sab ? 'BOOKS_SAB_CLIENT_DIR' : 'BOOKS_QBT_CLIENT_DIR'] || '/downloads/books').replace(/\\/g, '/').replace(/\/+$/, '');
  const mount = env[sab ? 'BOOKS_SAB_MOUNT' : 'BOOKS_QBT_MOUNT'] || (sab ? '/book-downloads/sab' : '/book-downloads/qbt');
  const clientPath = String(reported || '').replace(/\\/g, '/');
  if (!clientPath.startsWith(prefix + '/') || clientPath.split('/').includes('..')) throw Error('The client path is outside its configured completed books folder.');
  const root = await fs.realpath(mount);
  const file = await fs.realpath(path.join(root, clientPath.slice(prefix.length + 1)));
  if (file === root || !inside(root, file)) throw Error('The completed file is outside the books download mount.');
  return file;
}

async function candidates(start) {
  const todo = [start], files = [];
  let count = 0;
  while (todo.length) {
    const file = todo.pop(), stat = await fs.lstat(file);
    if (++count > 500) throw Error('This download contains too many files to import automatically.');
    if (stat.isDirectory()) {
      for (const entry of await fs.readdir(file, { withFileTypes: true })) {
        if (!entry.isSymbolicLink() && !entry.name.startsWith('.')) todo.push(path.join(file, entry.name));
      }
    } else if (stat.isFile() && stat.size && stat.size <= 512 * 1024 * 1024 && formats.includes(path.extname(file).slice(1).toLowerCase())) {
      files.push(file);
    }
  }
  return files.sort((a, b) => formats.indexOf(path.extname(a).slice(1).toLowerCase()) - formats.indexOf(path.extname(b).slice(1).toLowerCase()) || a.localeCompare(b));
}

function sameBook(book, embedded) {
  if (!embedded) return false;
  if ([embedded.isbn, ...(embedded.isbns || [])].some(v => v && book.isbns.includes(String(v).replace(/[-\s]/g, '')))) return true;
  const authors = (embedded.authors || []).map(a => norm(a.name || a));
  return !!norm(book.title) && norm(book.title) === norm(embedded.title) && book.authors.some(a => authors.includes(norm(a)));
}

async function verified(book, file, ext) {
  const reader = ext === '.epub' ? readEpub : ext === '.pdf' ? readPdf : readMobi;
  return sameBook(book, await reader(file).catch(() => null));
}

function fileStem(book) {
  const text = [book.title, book.authors[0]].filter(Boolean).join(' - ').normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ');
  let name = '';
  for (const char of text) {
    if (Buffer.byteLength(name + char) > 180) break;
    name += char;
  }
  return name.trim().replace(/[. ]+$/, '').replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i, '_$&') || 'Book';
}

async function importBook({ book, completed, getRoot, db, scanner }) {
  let source;
  for (const file of await candidates(completed)) {
    const ext = path.extname(file).toLowerCase();
    if (await verified(book, file, ext)) { source = file; break; }
  }
  if (!source) throw Error('No supported ebook with matching embedded ISBN or title and author. Inspect the completed download or choose another release.');
  const root = await fs.realpath(getRoot());
  const folderName = createHash('sha256').update(book.id).digest('hex').slice(0, 24);
  let dir = root;
  for (const component of ['Imports', folderName]) {
    dir = path.join(dir, component);
    try { await fs.mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if ((await fs.realpath(dir)) !== dir) throw Error('The library import folder points somewhere else.');
  }
  const ext = path.extname(source).toLowerCase();
  const dest = path.join(dir, fileStem(book) + ext);
  // Publish a complete copy in one step. An interrupted scan can reuse this job's private copy.
  let existing;
  try { existing = await fs.lstat(dest); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (existing && (!existing.isFile() || !await verified(book, dest, ext))) throw Error('The existing import copy could not be verified. Inspect the library import folder.');
  if (!existing) {
    const partial = path.join(dir, '.' + randomUUID() + '.part');
    try {
      await fs.copyFile(source, partial);
      if (!await verified(book, partial, ext)) throw Error('The copied ebook failed verification. Retry when the download has finished writing.');
      await fs.rename(partial, dest);
    }
    finally { await fs.rm(partial, { force: true }); }
  }
  const scan = await scanner.scanFolders([dir]);
  if (scan?.error) throw Error('The Books scanner could not import the file.');
  const copy = db.prepare('SELECT book_id FROM book_copies WHERE path = ?').get(dest);
  if (!copy) throw Error('The scanner did not catalogue the verified ebook.');
  return copy.book_id;
}
module.exports = { importBook, completedPath, sameBook };

