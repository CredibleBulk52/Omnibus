'use strict';
// ─── Books: a downloaded audiobook, filed into the audiobook folder (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 4) ───
// User: "Downloader, filing new ones tidily". A finished download (one file, or a folder of parts) is checked and copied
// into the audiobook folder the organiser's way (stage 3, still to come for the books already there):
//   <Author>/<Series>/<NN - Title (Year)>/<NN - Title.ext>      (a book in a series)
//   <Author>/<Title (Year)>/<Title.ext>                          (one file; parts numbered "01 - Title.mp3" …)
// with cover.jpg and metadata.json (Audiobookshelf's shape; a metadata.json that came with the download is kept, its
// blanks filled, Omnibus's own keys under "omnibus"). The download client keeps its copy until clean-up removes it.
// The audiobook folder is then read again (audio.js); an audiobook wanted for a book the library has as an ebook is
// attached to that book (book_audio_links), as an admin's Attach would.
// Checks: there are audio files; one format (the best: m4b, m4a/AAC, mp3, opus/ogg, FLAC); not abridged; the files'
// titles (album tag, file or folder name) name the book wanted. A failed check: e.review (a person looks) or e.reject
// (the release is given up and the next one tried).
const fs = require('node:fs/promises');
const path = require('node:path');
const N = require('./names');
const { probe, ordered, partBase, cleanName, copyIdFor } = require('./audio');
const { reportedCode, languageName } = require('./releaseLanguage');
const { norm } = require('./downloadClients');

const ORDER = ['m4b', 'm4a', 'aac', 'mp3', 'opus', 'ogg', 'flac'];
const COVER = /^(cover|folder|front)\.(jpe?g|png|webp)$/i;
const MAX_FILES = 1000;

const safe = s => String(s || '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || 'Unknown';
const pad = (n, width) => String(n).padStart(width, '0');
const fail = (message, extra) => Object.assign(Error(message), extra);

async function walk(start) {
  const files = [], images = [], metadata = [];
  const stat = await fs.stat(start);
  if (stat.isFile()) return { files: [start], images: [], metadata: [], root: path.dirname(start) };
  const todo = [start];
  let seen = 0;
  while (todo.length) {
    const dir = todo.pop();
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (++seen > MAX_FILES) throw fail('This download holds too many files to import on its own. Look at the folder.', { review: true });
      if (e.isDirectory()) todo.push(p);
      else if (N.AUDIO_FORMATS.has(N.extOf(e.name))) files.push(p);
      else if (/\.(jpe?g|png|webp)$/i.test(e.name)) images.push(p);
      else if (/^metadata\.json$/i.test(e.name)) metadata.push(p);
    }
  }
  return { files, images, metadata, root: start };
}

// The parts to import: the best format there is, samples left out. → [{ name, path, size }]
async function partsOf(files) {
  const withSize = [];
  for (const p of files) {
    const st = await fs.stat(p);
    if (/\bsample\b/i.test(path.basename(p)) && st.size < 20 * 1024 * 1024) continue;
    if (st.size) withSize.push({ name: path.basename(p), path: p, size: st.size, ext: N.extOf(p) });
  }
  const ext = ORDER.find(x => withSize.some(f => f.ext === x));
  return ext ? withSize.filter(f => f.ext === ext) : [];
}

// Does this name the wanted book? The album tag, the first part's title, the download's folder, the parts' names.
function namesBook(book, names) {
  const want = norm(book.title);
  if (!want) return false;
  const valid = new Set([want, norm([book.title, book.subtitle].filter(Boolean).join(' '))]);
  return names.filter(Boolean).some(name => {
    let value = ' ' + norm(name) + ' ';
    for (const credit of [...(book.authors || []), ...(book.narrators || [])]) {
      if (norm(credit) !== want) value = value.replace(' ' + norm(credit) + ' ', ' ');
    }
    value = value.replace(/\b(?:disc|disk|cd|chapter|part|track)\s*\d+\b/g,' ')
      .replace(/\b(?:audiobook|unabridged|m4b|mp3|flac|ogg|opus|m4a|aac)\b/g,' ').replace(/\s+/g,' ').trim();
    return valid.has(value) || valid.has(value.replace(/^\d+\s+|\s+\d+$/g,''));
  });
}

function folderFor(root, book) {
  const author = safe(book.authors?.[0] || 'Unknown author');
  const series = (book.series || [])[0] || null;
  const position = series && book.seriesPositions ? book.seriesPositions[series] : null;
  const year = Number(String(book.year || '').slice(0, 4)) || null;
  const lead = position != null && Number.isFinite(Number(position)) ? `${pad(Number(position), 2)} - ` : '';
  const name = `${lead}${safe(book.title)}${year ? ` (${year})` : ''}`;
  return series ? path.join(root, author, safe(series), name) : path.join(root, author, name);
}

// A folder that is not there yet (a second copy of the same book gets " (2)").
async function freeFolder(dir) {
  for (let n = 1; n < 50; n++) {
    const p = n === 1 ? dir : `${dir} (${n})`;
    try { await fs.access(p); } catch { return p; }
  }
  throw fail('There are already many copies of this audiobook in the audiobook folder.', { review: true });
}

// metadata.json: the download's own (its keys kept, blanks filled) or a new one in Audiobookshelf's shape.
function sidecar(book, own, narrators) {
  const out = own && typeof own === 'object' ? { ...own } : {};
  const fill = (k, v) => { if ((out[k] == null || out[k] === '' || (Array.isArray(out[k]) && !out[k].length)) && v != null && !(Array.isArray(v) && !v.length)) out[k] = v; };
  fill('title', book.title); fill('subtitle', book.subtitle || null);
  fill('authors', book.authors || []); fill('narrators', narrators);
  const series = (book.series || [])[0];
  if (series) fill('series', [book.seriesPositions?.[series] != null ? `${series} #${book.seriesPositions[series]}` : series]);
  fill('publishedYear', book.year ? String(book.year).slice(0, 4) : null); fill('description', book.description || null);
  fill('isbn', book.isbns?.[0] || null); fill('language', book.language || null);
  if (out.abridged == null) out.abridged = false;
  out.omnibus = { ...(out.omnibus || {}), wanted: book.work || book.id, ids: book.ids || {}, imported: new Date().toISOString() };
  return out;
}

// → { folder, first, copyId, parts }
async function importAudiobook({ book, completed, getAudioRoot, language = null, db = null, libraryBookId = null, probeFile = probe, logger = null }) {
  const root = getAudioRoot();
  if (!root) throw fail('Set the audiobook folder first (Settings › Folders).', { review: true });
  try { await fs.access(root, require('node:fs').constants.W_OK); } catch { throw fail(`Omnibus cannot write to the audiobook folder (${root}). Check that it is not mounted read-only.`, { review: true }); }
  const found = await walk(completed);
  const parts = await partsOf(found.files);
  if (!parts.length) throw fail('No audio files in this download.', { reject: true });
  const names = [found.root, ...parts.map(p => p.path)].map(p => path.basename(p)).join(' ');
  if (/\babridged\b/i.test(names.replace(/\bunabridged\b/gi, ' '))) throw fail('This is an abridged edition.', { reject: true });
  const total = parts.reduce((n, p) => n + p.size, 0);
  if (total < 5 * 1024 * 1024) throw fail('The audio files are too small for an audiobook.', { reject: true });
  // The parts in playing order (track tags, else the number after the name), with their tags.
  const tagged = [];
  for (const p of parts) { let tags = {}; try { tags = await probeFile(p.path); } catch { /* no tags */ } tagged.push({ ...p, tags }); }
  const list = ordered(tagged);
  const t = list[0].tags || {};
  const albums = [...new Set(list.map(p => p.tags.album).filter(Boolean))];
  const wrongAlbum = albums.find(album => !namesBook(book,[album]));
  if (wrongAlbum) throw fail('The files are “' + wrongAlbum + '”, not “' + book.title + '”. Check the download.', { review: true });
  for (const part of list) {
    // With no album tags, a folder name alone cannot identify multiple standalone books.
    if (!part.tags.album && list.length > 1 && !part.tags.track && !part.tags.disc &&
        !/\b(?:chapter|part|track|disc|cd)\s*[-_. ]*\d+|^\d+\b/i.test(part.name) &&
        !namesBook(book,[cleanName(partBase(part.name))]))
      throw fail('Cannot verify that “'+part.name+'” belongs to “'+book.title+'”. Check the download.', {review:true});
    const tagLanguage = reportedCode(part.tags.language);
    if (language && language !== 'any' && tagLanguage && tagLanguage !== language)
      throw fail('Audio track reports ' + languageName(tagLanguage) + '; ' + languageName(language) + ' was requested.', {review:true});
    if (/\babridged\b/i.test([part.tags.album,part.tags.title].join(' '))) throw fail('This is an abridged edition.', {reject:true});
  }
  if (!namesBook(book, [t.album, t.title, path.basename(found.root), cleanName(partBase(list[0].name)), ...(found.root === completed ? [path.basename(completed)] : [])]))
    throw fail(`The files are “${t.album || cleanName(partBase(list[0].name)) || path.basename(found.root)}”, not “${book.title}”. Check the download.`, { review: true });
  // Where it goes, and the parts' new names.
  const folder = await freeFolder(folderFor(root, book));
  await fs.mkdir(folder, { recursive: true });
  const width = Math.max(2, String(list.length).length);
  const title = safe(book.title);
  const out = [];
  try {
    for (const [i, p] of list.entries()) {
      const name = list.length === 1 ? `${title}.${p.ext}` : `${pad(i + 1, width)} - ${title}.${p.ext}`;
      const to = path.join(folder, name);
      await fs.copyFile(p.path, to);
      out.push(to);
    }
    // The cover: cover.jpg (or folder.jpg) from the download, else its largest picture.
    const covers = found.images.filter(p => COVER.test(path.basename(p)));
    let cover = covers[0] || null;
    if (!cover && found.images.length) { let best = 0; for (const p of found.images) { const s = (await fs.stat(p)).size; if (s > best) { best = s; cover = p; } } }
    if (cover) await fs.copyFile(cover, path.join(folder, 'cover' + path.extname(cover).toLowerCase().replace('.jpeg', '.jpg')));
    let own = null;
    if (found.metadata[0]) { try { own = JSON.parse(await fs.readFile(found.metadata[0], 'utf8')); } catch { /* unreadable: a new one */ } }
    // Narrators as the audiobook folder reads them (audio.js): a narrator tag, else an artist who is not the author;
    // else the catalog's for the book wanted (2026-12-06).
    const author = N.personKey(book.authors?.[0] || '');
    const tagged = [...new Set(list.flatMap(p => (p.tags?.narrator ? N.splitPeople(p.tags.narrator) : [])))];
    const artists = [...new Set(list.flatMap(p => (p.tags?.artist && N.personKey(p.tags.artist) !== author ? N.splitPeople(p.tags.artist) : [])))];
    const narrators = tagged.length ? tagged : artists.length ? artists : (book.narrators || []);
    await fs.writeFile(path.join(folder, 'metadata.json'), JSON.stringify(sidecar(book, own, narrators), null, 2));
  } catch (e) {
    // Nothing half-filed is left behind.
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    throw fail(`The audiobook could not be copied into the audiobook folder: ${e.message}`, { review: true });
  }
  const copyId = copyIdFor(out[0]);
  // Wanted for a book the library has (as an ebook): attached to it.
  if (db && libraryBookId) {
    db.prepare(`INSERT INTO book_audio_links (copy_id, book_id, how, updated_at) VALUES (?, ?, 'attached', datetime('now'))
      ON CONFLICT(copy_id) DO UPDATE SET book_id = excluded.book_id, how = 'attached', candidate = NULL, updated_at = datetime('now')`).run(copyId, libraryBookId);
  }
  logger?.info?.('books-download', `${book.title}: filed the audiobook as ${path.relative(root, folder)}`, { parts: out.length });
  return { folder, first: out[0], copyId, parts: out.length };
}

module.exports = { importAudiobook, folderFor, namesBook, sidecar };
