'use strict';
// ─── Books: the language a book is written in, read from its own text (2026-12-01) ───
// User: Antony and Cleopatra, an English text, was recorded as a Spanish edition. Its file's metadata (from Calibre)
// carried a Spanish ISBN, publisher and language, and the ISBN lookup confirmed that edition. The text itself is the
// one thing that cannot be wrong about its language, so it decides: no AI, no cost. A few thousand words of a novel
// are a third or more little words ("the", "and", "of" / "que", "de", "la"); the language whose little words are
// most common, well ahead of the next, is the book's. Other scripts are told by their letters.
// A first check of the live library (270 EPUBs): every book was told apart clearly, the nearest second language
// scoring half the first or less.
const fs = require('fs');
const STD = require('./standard');

const LITTLE = {
  en: 'the and of to a in that was he it his her with had for as you not on at but she they be is said have from by were him all which this one there would what',
  es: 'que de la el en y los se del las un por con no una su para es al lo como más pero sus le ha me si sin sobre este ya entre cuando todo esta ser',
  fr: 'de la le et les des en un du une que est pour qui dans par plus pas au sur se ne il sont elle avec ce mais ou nous vous était',
  de: 'der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach war',
  it: 'di che e la il un a per non in una sono mi ho lo ma ha le si con cosa questo io gli del della era',
  pt: 'de que e o a do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das',
  nl: 'de en van ik te dat die in een hij het niet zijn is was op aan met als voor had er maar om',
  sv: 'och i att det som en på är av för med till den har de inte om ett han men var jag hon',
};
const SETS = Object.fromEntries(Object.entries(LITTLE).map(([k, v]) => [k, new Set(v.split(' '))]));
const SCRIPTS = [['ru', /\p{Script=Cyrillic}/gu], ['el', /\p{Script=Greek}/gu], ['ar', /\p{Script=Arabic}/gu], ['he', /\p{Script=Hebrew}/gu],
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu], ['zh', /\p{Script=Han}/gu], ['ko', /\p{Script=Hangul}/gu]];
const MIN_WORDS = 300;

// text → { language: 'en', ratio, words } or null (too little text, or no clear answer).
function detectLanguage(text) {
  const t = String(text || '').slice(0, 200000);
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters < 1000) return null;
  // Another script for most of the letters: that script's language (kana before Han: Japanese uses both).
  for (const [lang, re] of SCRIPTS) {
    const n = (t.match(re) || []).length;
    if (n / letters > 0.4) return { language: lang, ratio: null, words: null, script: true };
  }
  const words = t.toLowerCase().normalize('NFC').split(/[^\p{L}']+/u).filter(Boolean).slice(0, 8000);
  if (words.length < MIN_WORDS) return null;
  const scores = Object.entries(SETS).map(([lang, set]) => [lang, words.filter(w => set.has(w)).length / words.length]).sort((a, b) => b[1] - a[1]);
  const [[lang, top], [, next]] = scores;
  const ratio = next ? top / next : Infinity;
  if (top < 0.12 || ratio < 1.5) return null;
  return { language: lang, ratio: +ratio.toFixed(2), words: words.length };
}

// Same language? Codes as standard.js gives them ('en', 'es'…); anything unreadable is not a disagreement.
const differs = (a, b) => { const x = STD.language(a), y = STD.language(b); return !!(x && y && x !== y); };

// The text of a book's best copy: EPUB, then Kindle, then PDF (a scanned PDF has none).
const ORDER = ['epub', 'azw3', 'mobi', 'azw', 'pdf'];
async function sampleText(copy) {
  const f = String(copy.format || '').toLowerCase();
  if (f === 'epub') return require('./sidecars').epubText(copy.path, { maxChars: 60000, maxDocs: 40 });
  if (['azw3', 'mobi', 'azw'].includes(f)) return require('./mobi').mobiText(copy.path, { maxChars: 60000 });
  if (f === 'pdf') return require('./pdf').pdfText(copy.path, { pages: 30, maxChars: 60000 });
  return '';
}

// The book's text language, read once per file (kept in books.text_language with the file it came from).
// → 'en' | 'es' | … | null (no copy with text, or no clear answer).
function createTextLanguage(db, { logger = null, read = sampleText } = {}) {
  const cols = new Set(db.prepare('PRAGMA table_info(books)').all().map(c => c.name));
  if (!cols.has('text_language')) db.exec('ALTER TABLE books ADD COLUMN text_language TEXT');
  if (!cols.has('text_language_key')) db.exec('ALTER TABLE books ADD COLUMN text_language_key TEXT');
  return async function textLanguageOf(bookId) {
    const copies = db.prepare('SELECT id, format, path, mtime, size FROM book_copies WHERE book_id = ?').all(bookId)
      .filter(c => ORDER.includes(String(c.format).toLowerCase()))
      .sort((a, b) => ORDER.indexOf(String(a.format).toLowerCase()) - ORDER.indexOf(String(b.format).toLowerCase()));
    if (!copies.length) return null;
    const c = copies[0], key = `${c.id}:${c.mtime || ''}:${c.size || ''}`;
    const had = db.prepare('SELECT text_language, text_language_key FROM books WHERE id = ?').get(bookId);
    if (had?.text_language_key === key) return had.text_language || null;
    let found = null;
    try { if (fs.existsSync(c.path)) found = detectLanguage(await read(c)); }
    catch (e) { logger?.warn?.('books-language', `Could not read the text of ${c.path}`, e.message); }
    db.prepare('UPDATE books SET text_language = ?, text_language_key = ? WHERE id = ?').run(found?.language || '', key, bookId);
    return found?.language || null;
  };
}

module.exports = { detectLanguage, differs, createTextLanguage, sampleText };
