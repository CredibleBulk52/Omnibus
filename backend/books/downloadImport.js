'use strict';
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { formats, norm } = require('./downloadClients');
const { isbn13, normalizePerson, language: languageCode } = require('./standard');
const { languageName } = require('./releaseLanguage');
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

// Keep the series label separate from the work title. A missing catalog position
// carries no evidence either way; two different numbers for the same series do.
function numberedSeries(label) {
  const match = String(label || '').trim().match(/^(.+?)[\s,]+(?:series[\s.,]+)?(?:book\s+|volume\s+|vol\.?\s+|#\s*)(\d+(?:\.\d+)?)$/i);
  return match && { name:norm(match[1]), position:Number(match[2]) };
}

function titleEvidence(title, book, series) {
  const subtitle = norm(book.subtitle);
  const numbers = [];
  let value = String(title || '').trim();
  while (value) {
    const tail = value.match(/\s*[([]([^()[\]]+)[)\]]$|\s*:\s*([^:]+)$|\s+(\d+(?:st|nd|rd|th) anniversary edition)$/i);
    if (!tail) break;
    const label = tail[1] || tail[2] || tail[3];
    const text = norm(label), numbered = numberedSeries(label);
    if (numbered && series.has(numbered.name)) {
      numbers.push(numbered);
    } else if (text !== subtitle && !series.has(text)
      && !/^(?:a novel|(?:\d+(?:st|nd|rd|th) )?anniversary edition)$/.test(text)) {
      break;
    }
    value = value.slice(0,tail.index).trim();
  }
  return {title:norm(value.replace(/,\s*(the|a|an)$/i,'')).replace(/^(?:the|a|an) /,''), numbers};
}

function sameBook(book, embedded) {
  if (!embedded) return false;
  const expected = new Set((book.isbns || []).map(isbn13).filter(Boolean));
  if ([embedded.isbn, ...(embedded.isbns || [])].some(v => expected.has(isbn13(v)))) return true;
  const person = a => norm(normalizePerson(a?.name || a)?.name);
  const authors = new Set((embedded.authors || []).map(person).filter(Boolean));
  if (!(book.authors || []).some(a => authors.has(person(a)))) return false;

  const series = new Set((book.series || []).map(norm).filter(Boolean));
  const subtitle = numberedSeries(book.subtitle);
  if (subtitle) series.add(subtitle.name);
  const wanted = titleEvidence(book.title,book,series);
  const fileTitle = String(embedded.title || '');
  const byline = fileTitle.match(/:\s*([^:]+)$/);
  const repeatsAuthor = byline && authors.has(person(byline[1])) && book.authors.some(a => person(a) === person(byline[1]));
  const file = titleEvidence(repeatsAuthor && norm(fileTitle) !== norm(book.title) ? fileTitle.slice(0,byline.index) : fileTitle,book,series);
  if (!wanted.title || wanted.title !== file.title) return false;

  const positions = new Map();
  function agrees(name, position) {
    if (!series.has(name) || position == null || String(position).trim() === '' || !Number.isFinite(Number(position))) return true;
    const number = Number(position);
    if (positions.has(name)) return positions.get(name) === number;
    positions.set(name,number);
    return true;
  }
  for (const [name,position] of Object.entries(book.seriesPositions || {})) {
    if (!agrees(norm(name),position)) return false;
  }
  if (subtitle && !agrees(subtitle.name,subtitle.position)) return false;
  if (series.size === 1 && !agrees([...series][0],book.position)) return false;
  for (const item of wanted.numbers) if (!agrees(item.name,item.position)) return false;
  // A series name alone cannot distinguish its volumes.
  const seriesOnly = [...series].find(name => name.replace(/^(?:the|a|an) /,'') === wanted.title);
  if (seriesOnly && !positions.has(seriesOnly) && (file.numbers.length || embedded.seriesIndex != null)) return false;
  for (const item of file.numbers) if (!agrees(item.name,item.position)) return false;
  return agrees(norm(embedded.series),embedded.seriesIndex);
}

async function metadata(file, ext) {
  const reader = ext === '.epub' ? readEpub : ext === '.pdf' ? readPdf : readMobi;
  return reader(file).catch(() => null);
}
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function selectedMatch(book, record, evidence, ext) {
  if (!record?.title || record.authors?.length || evidence?.selection !== 'manual' ||
      !evidence.confident || evidence.format !== ext.slice(1)) return false;
  const identifiers = [record.isbn, ...(record.isbns || [])].map(isbn13).filter(Boolean);
  if (identifiers.length && book.isbns?.length && !identifiers.some(id => book.isbns.includes(id))) return false;
  // The selected release supplies the missing author only. Its embedded title and series must still agree.
  return sameBook(book, { ...record, authors:book.authors, isbn:null, isbns:[] });
}

function reviewDirectory(root, id) {
  return path.join(root, createHash('sha256').update(id).digest('hex'));
}

async function retain(file, directory) {
  const ext = path.extname(file).toLowerCase();
  await fs.mkdir(directory,{recursive:true});
  const temp = path.join(directory, randomUUID()+'.part');
  try {
    await fs.copyFile(file,temp);
    const record = await metadata(temp,ext);
    if (!record || (ext === '.pdf' && !record.pages)) return null;
    const key = await digest(temp) + ext;
    await fs.rename(temp,path.join(directory,key));
    return {key, filename:path.basename(file), title:record.title || null,
      authors:(record.authors || []).map(a => a.name || a), format:ext.slice(1)};
  } finally { await fs.rm(temp,{force:true}); }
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

// language (2026-12-02): the language wanted, for a release Omnibus picked on its own. The file's own language (an
// EPUB's or a Kindle file's metadata) must not be another one; a file that states none passes. The error carries
// `language` so the caller can try the next release.
async function importBook({ book, completed, getRoot, db, scanner, evidence, reviewDir, confirmed, language = null }) {
  const files = await candidates(completed);
  if (!files.length) throw Error('No supported ebook found in the completed download. Check the folder for an EPUB, AZW3, MOBI or PDF.');
  let source, first, catalogIdentity = false, stated = null;
  const languages = [];   // what each readable file says of its language
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const record = await metadata(file,ext);
    if (record) languages.push(languageCode(record.language));
    if (confirmed) {
      if (!record || (ext === '.pdf' && !record.pages) || await digest(file)+ext !== confirmed) throw Error('The retained ebook has changed. Review the completed file again.');
      source = file; catalogIdentity = true; break;
    }
    if (sameBook(book,record)) { source = file; stated = languageCode(record?.language); break; }
    if (files.length === 1 && selectedMatch(book,record,evidence,ext)) { source = file; catalogIdentity = true; stated = languageCode(record?.language); break; }
    if (!first) {
      const author = (record?.authors || []).map(a => a.name || a).join(', ');
      const identity = [record?.title,author].filter(Boolean).join(' by ');
      first = path.basename(file) + (identity ? ' identifies itself as “' + identity.slice(0,180) + '”' : ' has insufficient readable metadata');
    }
  }
  // Not the book by its own title, and every file says another language than the one wanted: a translation under its
  // own title. The caller moves on to the next release instead of keeping it for a person.
  if (!source && !confirmed && language && language !== 'any' && languages.length && languages.every(l => l && l !== language)) {
    throw Object.assign(Error('The file says it is in '+languageName(languages[0])+'; '+languageName(language)+' was wanted.'), { language: languages[0] });
  }
  if (!source) {
    const options = [];
    let limited = false;
    if (reviewDir) {
      let remaining = 512 * 1024 * 1024;
      for (const file of files) {
        const {size} = await fs.stat(file);
        if (size > remaining) { limited = true; continue; }
        const option = await retain(file,reviewDir);
        if (option && !options.some(item => item.key === option.key)) { remaining -= size; options.push(option); }
      }
    }
    const error = Error('Could not verify “'+book.title+'” by '+book.authors.join(', ')+'. '+first+
      (files.length > 1 ? ' ('+files.length+' ebook files checked).' : '.')+
      (options.length ? ' Review the retained file before importing.' : ' Inspect the completed download.')+
      (limited ? ' Additional files exceed the review storage limit and remain in the completed folder.' : ''));
    error.options = options;
    throw error;
  }
  if (language && language !== 'any' && stated && stated !== language) {
    throw Object.assign(Error('The file says it is in '+languageName(stated)+'; '+languageName(language)+' was wanted.'), { language: stated });
  }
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
  const expectedHash = confirmed?.slice(0,64) || (catalogIdentity ? await digest(source) : null);
  const verified = async file => {
    if (expectedHash && await digest(file) !== expectedHash) return false;
    if (confirmed) return true;
    const record = await metadata(file,ext);
    return sameBook(book,record) || (catalogIdentity && selectedMatch(book,record,evidence,ext));
  };
  // Publish a complete copy in one step. An interrupted scan can reuse this job's private copy.
  let existing;
  try { existing = await fs.lstat(dest); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (existing && (!existing.isFile() || !await verified(dest))) throw Error('The existing import copy could not be verified. Inspect the library import folder.');
  if (!existing) {
    const partial = path.join(dir, '.' + randomUUID() + '.part');
    try {
      await fs.copyFile(source, partial);
      if (!await verified(partial)) throw Error('The copied ebook failed verification. Retry when the download has finished writing.');
      await fs.rename(partial, dest);
    }
    finally { await fs.rm(partial, { force: true }); }
  }
  if (catalogIdentity) {
    const sidecar = path.join(dir,'metadata.json');
    const identity = JSON.stringify({title:book.title, authors:book.authors});
    try { await fs.writeFile(sidecar,identity,{flag:'wx'}); }
    catch (error) {
      if (error.code !== 'EEXIST' || await fs.readFile(sidecar,'utf8') !== identity) throw Error('The existing catalog sidecar differs from the confirmed book.');
    }
  }
  const scan = await scanner.scanFolders([dir]);
  if (scan?.error) throw Error('The Books scanner could not import the file.');
  const copy = db.prepare('SELECT book_id FROM book_copies WHERE path = ?').get(dest);
  if (!copy) throw Error('The scanner did not catalogue the verified ebook.');
  return copy.book_id;
}
module.exports = { importBook, completedPath, candidates, sameBook, reviewDirectory };

