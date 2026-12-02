'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { formats, norm } = require('./downloadClients');
const { isbn13, normalizePerson } = require('./standard');
const { bookMapping } = require('./downloadSettings');
const { readEpub } = require('./sidecars');
const { readMobi } = require('./mobi');
const { readPdf } = require('./pdf');

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function completedPath(protocol, reported, env = process.env, getSetting) {
  const { client, mount } = bookMapping(protocol, getSetting, env);
  const prefix = client.replace(/\\/g, '/').replace(/\/+$/, '');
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
    if (++count > 500) throw Error('This download contains too many files to import automatically. Inspect the completed folder.');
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

// A catalogue may put a series in the subtitle while an edition puts it in parentheses.
function titleKey(title, book) {
  const subtitle = norm(book.subtitle);
  const serial = subtitle.match(/^(.+?) (?:series )?(?:book|volume|vol) (\d+)$/);
  const names = (book.series || []).map(norm);
  if (serial) names.push(serial[1]);
  const position = book.position ?? serial?.[2];
  function removable(tail) {
    const text = norm(tail);
    if (!text) return false;
    if (text === subtitle || names.includes(text)) return true;
    if (/^(?:a novel|(?:\d+(?:st|nd|rd|th) )?anniversary edition)$/.test(text)) return true;
    const numbered = text.match(/^(.+?) (?:book|volume|vol) (\d+)$/);
    return !!numbered && names.includes(numbered[1]) && position != null && Number(numbered[2]) === Number(position);
  }
  let value = String(title || '').trim();
  while (value) {
    const tail = value.match(/\s*[([]([^()[\]]+)[)\]]$|\s*:\s*([^:]+)$|\s+(\d+(?:st|nd|rd|th) anniversary edition)$/i);
    if (!tail || !removable(tail[1] || tail[2] || tail[3])) break;
    value = value.slice(0,tail.index).trim();
  }
  const words = norm(value.replace(/,\s*(the|a|an)$/i,''));
  return words.replace(/^(?:the|a|an) /,'');
}

function sameBook(book, embedded) {
  if (!embedded) return false;
  const expected = new Set((book.isbns || []).map(isbn13).filter(Boolean));
  if ([embedded.isbn, ...(embedded.isbns || [])].some(v => expected.has(isbn13(v)))) return true;
  const title = titleKey(book.title,book);
  if (!title || title !== titleKey(embedded.title,book)) return false;
  const person = a => norm(normalizePerson(a?.name || a)?.name);
  const authors = new Set((embedded.authors || []).map(person).filter(Boolean));
  return (book.authors || []).some(a => authors.has(person(a)));
}

async function metadata(file, ext) {
  const reader = ext === '.epub' ? readEpub : ext === '.pdf' ? readPdf : readMobi;
  return reader(file).catch(() => null);
}
async function verified(book, file, ext) {
  return sameBook(book, await metadata(file,ext));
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
  const files = await candidates(completed);
  if (!files.length) throw Error('No supported ebook found in the completed download. Check the folder for an EPUB, AZW3, MOBI or PDF.');
  let source, first;
  for (const file of files) {
    const record = await metadata(file,path.extname(file).toLowerCase());
    if (sameBook(book,record)) { source = file; break; }
    if (!first) {
      const author = (record?.authors || []).map(a => a.name || a).join(', ');
      const identity = [record?.title,author].filter(Boolean).join(' by ');
      first = path.basename(file) + (identity ? ' identifies itself as “' + identity.slice(0,180) + '”' : ' has insufficient readable metadata');
    }
  }
  if (!source) throw Error('Could not verify “'+book.title+'” by '+book.authors.join(', ')+'. '+first+
    (files.length > 1 ? ' ('+files.length+' ebook files checked).' : '.')+' Inspect the completed download or choose another release.');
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
module.exports = { importBook, completedPath, candidates, sameBook };

