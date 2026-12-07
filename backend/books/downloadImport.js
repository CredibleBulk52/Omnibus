'use strict';
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { formats, norm } = require('./downloadClients');
const { isbn13, normalizePerson, language: languageCode } = require('./standard');
const { languageName } = require('./releaseLanguage');
const { detectLanguage, sampleText } = require('./textLanguage');
const { bookMapping, autoLocal } = require('./downloadSettings');
const { readEpub } = require('./sidecars');
const { readMobi } = require('./mobi');
const { readPdf, pdfProblem } = require('./pdf');

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function completedPath(protocol, reported, env = process.env, getSetting, kind = 'ebook') {
  // The folder the client reports is one Omnibus sees already (2026-12-06, user: "less things to get wrong"): SABnzbd in
  // Docker with the same /downloads reports /downloads/…, and a client on the drive reports a folder inside the
  // Downloads folder (DOWNLOADS_HOST_PATH). Used as it is, as the comics side does; nothing to set for it.
  const direct = autoLocal(reported, env);
  if (direct) {
    try {
      const file = await fs.realpath(direct);
      for (const r of ['/downloads', '/book-downloads']) {
        let root; try { root = await fs.realpath(r); } catch { continue; }
        if (file !== root && inside(root, file)) return file;
      }
    } catch { /* not there: the folders set in Settings › Folders */ }
  }
  const { client, mount } = bookMapping(protocol, getSetting, env, kind);
  if (!mount) throw Error('Choose where Omnibus reads finished audiobook downloads in Settings › Folders.');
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

// A label after the title that names one of the book's series in its own words (2026-12-05, user: "The Path of Daggers:
// Book Eight of 'The Wheel of Time' (Wheel of Time Other 8)" was held for review): the series it names, and the number
// it carries (digits or a word), checked like any other.
const SPELLED = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15,
  sixteen:16, seventeen:17, eighteen:18, nineteen:19, twenty:20, first:1, second:2, third:3, fourth:4, fifth:5, sixth:6, seventh:7, eighth:8, ninth:9, tenth:10 };
// (2026-12-06, user: "All in Scarlet Uniform (Napoleonic War 4)" for the series Napoleonic Wars: a plural is the same name.)
const singular = text => text.split(' ').map(w => (w.length > 3 ? w.replace(/s$/,'') : w)).join(' ');
function seriesInLabel(text, series) {
  for (const name of series) {
    const plain = singular(name.replace(/^(?:the|a|an) /,'')), loose = singular(text);
    if (plain.length < 4 || !(' '+loose+' ').includes(' '+plain+' ')) continue;
    const rest = (' '+loose+' ').replace(' '+plain+' ',' ').trim();
    const digits = rest.match(/(?:^|\s)(\d+(?:\.\d+)?)(?:\s|$)/);
    const word = rest.split(' ').find(w => SPELLED[w]);
    const position = digits && Number(digits[1]) < 300 ? Number(digits[1]) : word ? SPELLED[word] : null;
    return { name, position };
  }
  return null;
}
// Words after a title that name no other book (user, same day: "New Spring: The Novel").
const GENERIC_LABEL = /^(?:(?:a|the) )?(?:novel|novella)$|^(?:\d+(?:st|nd|rd|th) )?anniversary edition$/;

// A label after the title that lists the books inside (2026-12-06, user: "Ambergris: City of Saints and Madmen ; Shriek ;
// Finch", the omnibus wanted): two or more titles, each named in the catalog's subtitle or description.
function listsContents(label, book) {
  const items = String(label || '').split(/\s*[;,/]\s*/).map(norm).filter(Boolean);
  const known = ' ' + norm([book.subtitle, book.description].filter(Boolean).join(' ')) + ' ';
  return items.length >= 2 && items.every(item => known.includes(' ' + item + ' '));
}

// British and US spellings read as one (2026-12-07, user: Masters of Rome did not see Fortune's Favourites, which the
// catalog spells Fortune's Favorites). Applied to both sides of a title comparison; the authors must still match.
const SPELLING_WORDS = { grey:'gray', greys:'grays', plough:'plow', defence:'defense', offence:'offense', licence:'license',
  pretence:'pretense', catalogue:'catalog', jewellery:'jewelry', mould:'mold', smoulder:'smolder', sceptic:'skeptic',
  sceptics:'skeptics', sceptical:'skeptical', aeroplane:'airplane', aeroplanes:'airplanes', programme:'program',
  programmes:'programs', ageing:'aging', artefact:'artifact', artefacts:'artifacts', manoeuvre:'maneuver',
  manoeuvres:'maneuvers', encyclopaedia:'encyclopedia', mediaeval:'medieval', anaesthesia:'anesthesia', paediatric:'pediatric' };
const RE_WORDS = new Set(['centre', 'theatre', 'metre', 'litre', 'fibre', 'sombre', 'spectre', 'meagre', 'sabre', 'calibre',
  'lustre', 'mitre', 'sceptre', 'ochre', 'saltpetre', 'reconnoitre']);
function usSpelling(text) {
  return String(text || '').split(' ').map(word => {
    if (SPELLING_WORDS[word]) return SPELLING_WORDS[word];
    const re = word.match(/^(.+)re(s|d)?$/);
    if (re && RE_WORDS.has(re[1] + 're')) return re[1] + 'er' + (re[2] || '');
    return word
      .replace(/^(\w{2,})our(s|ed|ing|ite|ites|itism|able|ably|less|er|ers|ful|ism)?$/, '$1or$2')   // favour, colour, honourable
      .replace(/^(\w{3,})is(e|es|ed|ing|ation|ations|er|ers)$/, '$1iz$2')                           // realise, civilisation
      .replace(/^(\w{3,}[aeiou])ll(ed|ing|er|ers|ous)$/, '$1l$2');                                   // travelled, marvellous
  }).join(' ');
}

function titleEvidence(title, book, series) {
  const subtitle = norm(book.subtitle);
  const numbers = [];
  // A library's inverted article in the middle (2026-12-06, user: "New Complete Dog Book, The, 23rd Edition").
  let value = String(title || '').trim().replace(/^([^,:()[\]]+),\s*(the|a|an)\s*,\s*/i, '$2 $1, ');
  while (value) {
    const tail = value.match(/\s*[([]([^()[\]]+)[)\]]$|\s*:\s*([^:]+)$|\s+(\d+(?:st|nd|rd|th) anniversary edition)$/i);
    if (!tail) break;
    const label = tail[1] || tail[2] || tail[3];
    const text = norm(label), numbered = numberedSeries(label);
    const named = !(numbered && series.has(numbered.name)) && !series.has(text) ? seriesInLabel(text, series) : null;
    if (numbered && series.has(numbered.name)) {
      numbers.push(numbered);
    } else if (numbered && !series.size && /[([]/.test(tail[0])) {
      // The catalog names no series: a numbered series label in brackets after the title says nothing against it
      // (2026-12-06, user: "The Silence of the Lambs (Hannibal Lecter Book 2)" for a book with no series given).
    } else if (named) {
      if (named.position != null) numbers.push(named);
    } else if (text !== subtitle && !series.has(text) && !GENERIC_LABEL.test(text) && !listsContents(label, book)) {
      break;
    }
    value = value.slice(0,tail.index).trim();
  }
  return {title:usSpelling(norm(value.replace(/,\s*(the|a|an)$/i,'')).replace(/^(?:the|a|an) /,'')), numbers};
}

// A series label before the title, as Calibre and many releases write it (2026-12-02; user: "Chronicles of Nick 05 -
// Illusion" was not taken for Illusion): "Series 05 - Title", "Series, Book 5: Title", "[Series 5] Title", "05 - Title".
// → { name (normalised; null for a bare number), position, rest } or null.
function headLabel(value) {
  const text = String(value || '').trim();
  let m = text.match(/^(\d+(?:\.\d+)?)\s*(?:[-–—.]\s+|\s+[-–—]\s*)(\S.*)$/);
  if (m) return { name:null, position:Number(m[1]), rest:m[2] };
  m = text.match(/^[[(]\s*(.+?)[\s,]*(?:#\s*|book\s+|volume\s+|vol\.?\s+)?(\d+(?:\.\d+)?)\s*[\])]\s*[-–—:.]?\s*(\S.*)$/i)
    || text.match(/^(.+?)[\s,]+(?:#\s*|book\s+|volume\s+|vol\.?\s+)?(\d+(?:\.\d+)?)\s*(?:[-–—:]\s+|\s+[-–—]\s*)(\S.*)$/i);   // a space before the number: "Catch-22: …" is a title
  return m && norm(m[1]) ? { name:norm(m[1]), position:Number(m[2]), rest:m[3] } : null;
}

function sameBook(book, embedded) {
  if (!embedded) return false;
  const expected = new Set((book.isbns || []).map(isbn13).filter(Boolean));
  if ([embedded.isbn, ...(embedded.isbns || [])].some(v => expected.has(isbn13(v)))) return true;
  // (2026-12-06, user: files crediting "The American Kennel Club The American Kennel Club" and "Watford, Chris, 1963-":
  // a leading "the", a name written twice and a library's life dates are not part of the name.)
  const person = a => {
    const words = norm(normalizePerson(a?.name || a)?.name).split(' ').filter(w => w && w !== 'the' && !/^\d{4}$/.test(w));
    const half = words.length / 2;
    // (in any order: "Watford, Chris, 1963-" is not turned round as "Watford, Chris" is)
    return (half >= 1 && Number.isInteger(half) && words.slice(0, half).join(' ') === words.slice(half).join(' ') ? words.slice(0, half) : words).sort().join(' ');
  };
  const authors = new Set((embedded.authors || []).map(person).filter(Boolean));
  if (!(book.authors || []).some(a => authors.has(person(a)))) return false;

  const series = new Set((book.series || []).map(norm).filter(Boolean));
  const subtitle = numberedSeries(book.subtitle);
  if (subtitle) series.add(subtitle.name);
  const wanted = titleEvidence(book.title,book,series);
  const fileTitle = String(embedded.title || '');
  const byline = fileTitle.match(/:\s*([^:]+)$/);
  const repeatsAuthor = byline && authors.has(person(byline[1])) && book.authors.some(a => person(a) === person(byline[1]));
  const stated = repeatsAuthor && norm(fileTitle) !== norm(book.title) ? fileTitle.slice(0,byline.index) : fileTitle;
  let file = titleEvidence(stated,book,series);
  if (wanted.title && wanted.title !== file.title) {
    // The file's title opens with a series label and what follows is the wanted title. The label must be one of the
    // book's series, where the catalog names any (another series' label is another book, as with a label in brackets
    // after the title); its number is then checked like any other. A bare number counts for the book's one series.
    // (2026-12-06, user: "02 The Encircling Sea": a bare number and a space, taken only for a book in one series, whose
    // number it must match.)
    const spaced = series.size === 1 && String(stated).trim().match(/^(\d{1,3})\s+(\S.*)$/);
    const head = headLabel(stated) || (spaced ? { name:null, position:Number(spaced[1]), rest:spaced[2] } : null), plain = name => name.replace(/^(?:the|a|an) /,'');
    const known = head?.name ? [...series].find(name => plain(name) === plain(head.name)) : series.size === 1 ? [...series][0] : null;
    if (head && (known || !series.size)) {
      const rest = titleEvidence(head.rest,book,series);
      if (rest.title === wanted.title) file = { title:rest.title, numbers:[...rest.numbers, ...(known ? [{name:known, position:head.position}] : [])] };
    }
  }
  if (wanted.title && wanted.title !== file.title && file.title) {
    // The file gives only the main title of a catalog title with a long second part (2026-12-06, user: "Babel" for
    // "Babel: Or the Necessity of Violence: An Arcane History of …"). Not when the main title is the book's series
    // name, and not for a short second part ("Dune: The Machine Crusade" is not "Dune").
    const colon = String(book.title || '').indexOf(':');
    const main = colon > 0 ? titleEvidence(book.title.slice(0, colon), { ...book, subtitle:null }, series).title : null;
    const second = colon > 0 ? norm(book.title.slice(colon + 1)).split(' ').filter(Boolean).length : 0;
    const plain = name => name.replace(/^(?:the|a|an) /,'');
    if (main && main === file.title && second >= 4 && ![...series].some(name => usSpelling(plain(name)) === main)) file = { ...file, title:wanted.title };
  }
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
  const seriesOnly = [...series].find(name => usSpelling(name.replace(/^(?:the|a|an) /,'')) === wanted.title);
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

// Is this the kind of file its name says, where its own title and author cannot be read (2026-12-02; user: the right
// release, "book.epub has insufficient readable metadata", and nothing to confirm)? An EPUB is a zip; a Kindle file
// names its kind in its header. A file like this is kept for a person to confirm; a file that is not an ebook at all
// (a text file named .epub) still is not. A PDF too (user, later that day: a PDF that opens on disk, whose pages the
// import could not count): one that begins as a PDF is kept; one that does not is not.
async function ebookByShape(file, ext) {
  const kind = (await sniff(file)).kind;
  return ext === '.pdf' ? kind === 'pdf' : ext === '.epub' ? kind === 'zip' : kind === 'kindle';
}
// Nothing of the book could be read: no record at all, or a PDF whose pages could not be counted.
const lacking = (record, ext) => !record || (ext === '.pdf' && !record.pages);
// What a file is by its first bytes, whatever its name says (2026-12-02; user: "book.epub has no title or author that
// can be read", with nothing kept to confirm: a file named .epub that is not an EPUB). → { kind, ext, says }:
// ext: the ebook format it really is (.pdf, .epub, .mobi), or null; says: words for the message.
async function sniff(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(512), 0, 512, 0);
    const head = buffer.subarray(0, bytesRead), text = head.toString('latin1');
    if (!bytesRead) return { kind:'empty', ext:null, says:'an empty file' };
    if (text.startsWith('%PDF-')) return { kind:'pdf', ext:'.pdf', says:'a PDF' };
    if (bytesRead >= 4 && head.readUInt32LE(0) === 0x04034b50) return { kind:'zip', ext:'.epub', says:'a zip file' };
    if (bytesRead >= 68 && text.slice(60, 68) === 'BOOKMOBI') return { kind:'kindle', ext:'.mobi', says:'a Kindle file' };
    if (text.startsWith('Rar!')) return { kind:'rar', ext:null, says:'a RAR archive' };
    if (text.startsWith('7z\xbc\xaf')) return { kind:'7z', ext:null, says:'a 7-Zip archive' };
    if (text.startsWith('AT&TFORM')) return { kind:'djvu', ext:null, says:'a DjVu file' };
    if (/^\s*(?:\xef\xbb\xbf)?\s*<(?:!doctype html|html|head|body|\?xml)/i.test(text)) return { kind:'page', ext:null, says:'a web page, not a book (often an error page from the source)' };
    return { kind:'unknown', ext:null, says:'not a kind of file Omnibus knows' };
  } catch { return { kind:'unknown', ext:null, says:'not a file Omnibus could open' }; }
  finally { await handle?.close().catch(() => {}); }
}
const KIND_NAME = { '.epub':'an EPUB', '.pdf':'a PDF', '.mobi':'a Kindle file', '.azw3':'a Kindle file' };
// A file read as what it is: by its name first, then by its content when the name is wrong (a PDF named book.epub).
// → { record, ext, kind } (ext: the format it was read as; record null when nothing could be read).
async function readAsItIs(file) {
  const named = path.extname(file).toLowerCase();
  const record = await metadata(file, named);
  if (!lacking(record, named)) return { record, ext:named, kind:null };
  const kind = await sniff(file);
  if (record && kind.kind === 'pdf') return { record, ext:named, kind };   // a PDF by name and by content, its pages not counted
  const real = kind.ext && kind.ext !== named && !(kind.kind === 'kindle' && named === '.azw3') ? kind.ext : null;
  const other = real ? await metadata(file, real) : null;
  return other ? { record:other, ext:real, kind } : { record:null, ext:named, kind };
}

function reviewDirectory(root, id) {
  return path.join(root, createHash('sha256').update(id).digest('hex'));
}

async function retain(file, directory) {
  await fs.mkdir(directory,{recursive:true});
  const named = path.extname(file).toLowerCase();
  const temp = path.join(directory, randomUUID()+named);   // (kept under its own ending, so it is read as the original is)
  try {
    await fs.copyFile(file,temp);
    const { record, ext } = await readAsItIs(temp);
    // unreadable: an ebook by its shape that could not be read (no title and author; a PDF's pages not counted); a
    // person may still confirm it.
    const unreadable = lacking(record,ext) && await ebookByShape(temp,ext);
    if (lacking(record,ext) && !unreadable) return null;
    const key = await digest(temp) + ext;
    await fs.rename(temp,path.join(directory,key));
    return {key, filename:path.basename(file), title:record?.title || null,
      authors:(record?.authors || []).map(a => a.name || a), format:ext.slice(1), ...(unreadable ? {unreadable:true} : {}),
      ...(ext !== named ? {misnamed:named.slice(1)} : {})};   // misnamed: the ending its name had ("epub" for a PDF named book.epub)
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
  let source, sourceExt, first, catalogIdentity = false, stated = null;
  const languages = [];   // what each readable file says of its language
  for (const file of files) {
    // (read as what it is: a PDF named book.epub is a PDF, imported as one)
    const { record, ext, kind } = await readAsItIs(file);
    const pick = () => { source = file; sourceExt = ext; };
    if (record) languages.push(languageCode(record.language));
    if (confirmed) {
      // (A confirmed file whose metadata cannot be read is still the file the person confirmed, by its digest.)
      if ((lacking(record,ext) && !await ebookByShape(file,ext)) || await digest(file)+ext !== confirmed) throw Error('The retained ebook has changed. Review the completed file again.');
      pick(); catalogIdentity = true; break;
    }
    if (sameBook(book,record)) { pick(); stated = languageCode(record?.language); break; }
    if (files.length === 1 && selectedMatch(book,record,evidence,ext)) { pick(); catalogIdentity = true; stated = languageCode(record?.language); break; }
    if (!first) {
      const author = (record?.authors || []).map(a => a.name || a).join(', ');
      const identity = [record?.title,author].filter(Boolean).join(' by ');
      const named = path.extname(file).toLowerCase(), size = (await fs.stat(file).catch(() => null))?.size;
      // Not the kind of file its name says, and not an ebook Omnibus reads: say what it is, and how big.
      const sameKind = kind && (kind.ext === named || (kind.kind === 'kindle' && named === '.azw3'));
      const wrongKind = !record && kind && !sameKind ? ' is not '+(KIND_NAME[named] || 'an ebook')+': it is '+kind.says+(size != null ? ' ('+(size < 1024 ? size+' bytes' : size < 1048576 ? Math.round(size/1024)+' kB' : (size/1048576).toFixed(1)+' MB')+')' : '') : null;
      // (a file read as another kind than its name says: "book.epub is a PDF, named as an EPUB, and …")
      const really = record && ext !== named ? ' is '+KIND_NAME[ext]+', named as '+(KIND_NAME[named] || 'another kind')+', and' : '';
      // (a PDF whose pages could not be counted: why, in poppler's words)
      const unread = record && ext === '.pdf' && !record.pages ? await pdfProblem(file) : null;
      first = path.basename(file) + really + (identity ? ' identifies itself as “' + identity.slice(0,180) + '”' : unread ? ' could not be read as a PDF ('+unread+')' : record ? ' has insufficient readable metadata' : wrongKind || ' has no title or author that can be read');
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
      (options.length ? ' Review the retained file before importing.' : ' Nothing here can be imported: reject this release to try another, or inspect the completed download.')+
      (limited ? ' Additional files exceed the review storage limit and remain in the completed folder.' : ''));
    error.options = options;
    throw error;
  }
  if (language && language !== 'any' && stated && stated !== language) {
    throw Object.assign(Error('The file says it is in '+languageName(stated)+'; '+languageName(language)+' was wanted.'), { language: stated });
  }
  // The text itself (2026-12-06, user: a "The Winds of Winter" in Portuguese whose file said nothing of its language):
  // for a release Omnibus picked on its own, a text clearly in another language is refused like a file that says so.
  if (language && language !== 'any') {
    let read = null;
    try { read = detectLanguage(await sampleText({ format: path.extname(source).slice(1), path: source })); } catch { /* no text to read */ }
    if (read?.language && read.language !== language) {
      throw Object.assign(Error('The text is in '+languageName(read.language)+'; '+languageName(language)+' was wanted.'), { language: read.language });
    }
  }
  const root = await fs.realpath(getRoot());
  const folderName = createHash('sha256').update(book.id).digest('hex').slice(0, 24);
  let dir = root;
  for (const component of ['Imports', folderName]) {
    dir = path.join(dir, component);
    try { await fs.mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if ((await fs.realpath(dir)) !== dir) throw Error('The library import folder points somewhere else.');
  }
  const ext = sourceExt;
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
module.exports = { importBook, completedPath, candidates, sameBook, reviewDirectory, usSpelling };

