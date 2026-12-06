'use strict';
// ─── Books: the language of a release, and the language wanted (2026-12-02) ───
// User: the automatic scan took Spanish releases of a series wanted in English; the release names said "Spanish".
// Until now a language word in a release name counted as harmless. Now every wanted book has a language (its own, else
// its followed series' or author's, else the default in Settings › Ebook downloads; "any" switches the check off), and
// a release that names another language is not picked without a person. A release that names no language passes when
// English is wanted (most English releases do not say so); when another language is wanted it waits for a person.
// The import checks the file's own language as well (downloadImport.js).
//
// How a release names its language:
//   - a language's name in the release name, in English or its own tongue (Spanish, Español, Castellano), outside the
//     book's own title, subtitle, series and authors ("The English Patient", "The German Girl" say nothing);
//   - a three-letter code in brackets or parentheses ("[SPA / EPUB]", "(ENG)"), or in capitals in a name that is not all
//     capitals ("Title.Author.SPA.epub"); a two-letter code in capitals inside brackets ("[ES]");
//   - what the indexer reports (languages / language), when it does;
//   - an ISBN it carries (2026-12-02; user: a release listed as English, ISBN 9783570303337, publisher cbj, was the
//     German Eragon). An ISBN's first digits name the language area of its publisher (978-3: German; 978-2: French;
//     978-84: Spain). When that is not the language wanted the release waits for a person, whatever its name says.
//     Not, for English, when the wanted book's own ISBNs are all of that area (an English book from a German or
//     Dutch academic press): then the area says nothing about the language.
const flat = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// code, name, names in a release (accents and case ignored), three-letter codes
const LANGUAGES = [
  ['en', 'English', ['english', 'ingles', 'anglais', 'englisch'], ['eng']],
  ['es', 'Spanish', ['spanish', 'espanol', 'castellano', 'espanola', 'spanisch'], ['spa', 'esp']],
  ['fr', 'French', ['french', 'francais', 'francaise', 'franzosisch'], ['fre', 'fra']],
  ['de', 'German', ['german', 'deutsch', 'aleman', 'allemand'], ['ger', 'deu']],
  ['it', 'Italian', ['italian', 'italiano'], ['ita']],
  ['pt', 'Portuguese', ['portuguese', 'portugues', 'brazilian', 'brasileiro'], ['por', 'ptbr']],
  ['nl', 'Dutch', ['dutch', 'nederlands'], ['dut', 'nld']],
  ['ru', 'Russian', ['russian', 'russkij', 'russkiy'], ['rus']],
  ['pl', 'Polish', ['polish', 'polski'], ['pol']],
  ['sv', 'Swedish', ['swedish', 'svenska'], ['swe']],
  ['da', 'Danish', ['danish', 'dansk'], ['dan']],
  ['no', 'Norwegian', ['norwegian', 'norsk'], ['nor']],
  ['fi', 'Finnish', ['finnish', 'suomi'], ['fin']],
  ['cs', 'Czech', ['czech', 'cesky'], ['cze', 'ces']],
  ['hu', 'Hungarian', ['hungarian', 'magyar'], ['hun']],
  ['tr', 'Turkish', ['turkish', 'turkce'], ['tur']],
  ['el', 'Greek', ['greek'], ['gre', 'ell']],
  ['ja', 'Japanese', ['japanese'], ['jpn']],
  ['zh', 'Chinese', ['chinese', 'mandarin'], ['chi', 'zho']],
  ['ko', 'Korean', ['korean'], ['kor']],
  ['ar', 'Arabic', ['arabic'], ['ara']],
  ['he', 'Hebrew', ['hebrew'], ['heb']],
  ['ca', 'Catalan', ['catalan', 'catala'], ['cat']],
  ['la', 'Latin', ['latin'], ['lat']],
];
const NAME = new Map(LANGUAGES.map(l => [l[0], l[1]]));
const BY_WORD = new Map(LANGUAGES.flatMap(l => l[2].map(w => [w, l[0]])));
const BY_CODE3 = new Map(LANGUAGES.flatMap(l => l[3].map(w => [w, l[0]])));
const MANY = new Set(['multi', 'multilingual', 'multilanguage', 'multilang', 'dual', 'bilingual']);
const languageName = code => NAME.get(code) || String(code || '').toUpperCase();
const OPTIONS = LANGUAGES.map(([code, name]) => ({ code, name }));

// The language area of an ISBN-13's publisher (its registration group), where one language is the rule. India (81,
// 93), the small shared groups and the rest say nothing.
const ISBN_AREAS = [['9780', 'en'], ['9781', 'en'], ['9798', 'en'], ['9782', 'fr'], ['97910', 'fr'], ['9783', 'de'], ['9784', 'ja'], ['9785', 'ru'], ['9787', 'zh'],
  ['97880', 'cs'], ['97882', 'no'], ['97883', 'pl'], ['97884', 'es'], ['97885', 'pt'], ['97887', 'da'], ['97888', 'it'], ['97912', 'it'], ['97889', 'ko'], ['97911', 'ko'],
  ['97890', 'nl'], ['97894', 'nl'], ['97891', 'sv'], ['978951', 'fi'], ['978952', 'fi'], ['978963', 'hu'], ['978972', 'pt'], ['978989', 'pt'], ['978975', 'tr'], ['978605', 'tr'],
  ['978960', 'el'], ['978618', 'el'], ['978950', 'es'], ['978987', 'es'], ['978956', 'es'], ['978958', 'es'], ['978968', 'es'], ['978970', 'es'], ['978607', 'es']];
const validIsbn13 = n => /^97[89]\d{10}$/.test(n) && [...n].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) % 10 === 0;
const isbnArea = isbn => ISBN_AREAS.find(([prefix]) => String(isbn).startsWith(prefix))?.[1] || null;
// The ISBN-13s a release carries: in its name ("9783570303337", "978-3-570-30333-7") or as the source gives them.
function isbnsOf(release) {
  const found = [...String(release.title || '').matchAll(/(?<!\d)97[89](?:[- ]?\d){10}(?!\d)/g)].map(m => m[0].replace(/\D/g, ''));
  for (const v of [release.isbn, release.isbn13, ...(Array.isArray(release.isbns) ? release.isbns : [])]) if (v) found.push(String(v).replace(/\D/g, ''));
  return [...new Set(found.filter(validIsbn13))];
}
// → { isbn, code } for the first ISBN whose area is another language than `want` (unless English is wanted and the
// book's own ISBNs are all of that area); { code } alone when an ISBN's area is the wanted language; else null.
function isbnLanguage(release, book, want) {
  let same = false;
  const own = (book?.isbns || []).map(v => String(v).replace(/\D/g, '')).map(isbnArea).filter(Boolean);
  for (const isbn of isbnsOf(release)) {
    const code = isbnArea(isbn);
    if (!code) continue;
    if (code === want) { same = true; continue; }
    if (want === 'en' && own.length && own.every(area => area === code)) continue;   // an English book from that area's press
    return { isbn, code };
  }
  return same ? { code: want } : null;
}

// "en" | … | "any"; anything else is null (use the default).
function wantedLanguage(value) {
  const v = String(value || '').trim().toLowerCase();
  return v === 'any' || NAME.has(v) ? v : null;
}
// A language as a source reports it: a code ("es", "spa", "es-MX"), a name ("Spanish"), or { name } / { id, name }.
function reportedCode(value) {
  const v = flat(typeof value === 'object' && value ? value.name || value.code || value.value : value);
  if (!v) return null;
  const first = v.split(' ')[0];
  return NAME.has(first) ? first : BY_CODE3.get(first) || BY_WORD.get(first) || BY_WORD.get(v) || null;
}

// → { codes: ['es'], many: false }: the languages a release names (see the head of this file).
function languagesNamed(title, book = {}, reported = null) {
  const codes = new Set();
  let many = false;
  const raw = String(title || '');
  const own = new Set([book.title, book.subtitle, ...(book.series || []), ...(book.authors || [])].flatMap(t => flat(typeof t === 'string' ? t : t?.name).split(' ')));
  for (const w of flat(raw).split(' ')) {
    if (!w || own.has(w)) continue;
    if (BY_WORD.has(w)) codes.add(BY_WORD.get(w));
    if (MANY.has(w)) many = true;
  }
  if (/\bAUDIOBOOK[-_. ]WEB[-_. ]SE[-_. ](?:19|20)\d{2}\b/i.test(raw)) codes.add('sv');
  for (const seg of raw.matchAll(/[[({]([^\])}]*)[\])}]/g)) {
    for (const token of seg[1].split(/[^\p{L}]+/u).filter(Boolean)) {
      const t = flat(token);
      if (own.has(t)) continue;
      if (BY_CODE3.has(t)) codes.add(BY_CODE3.get(t));
      else if (token.length === 2 && token === token.toUpperCase() && NAME.has(t)) codes.add(t);
    }
  }
  if (raw !== raw.toUpperCase()) for (const m of raw.matchAll(/(?<![\p{L}\p{N}])([A-Z]{3,4})(?![\p{L}\p{N}])/gu)) {
    const t = m[1].toLowerCase();
    if (BY_CODE3.has(t) && !own.has(t)) codes.add(BY_CODE3.get(t));
  }
  for (const r of [].concat(reported ?? [])) { const c = reportedCode(r); if (c) codes.add(c); }
  return { codes: [...codes], many };
}

// Marks a release with its language and, when it is not the wanted one, with a doubt (so it is never picked on its
// own). → the release (a copy). want: a code or "any".
function judgeLanguage(release, book, want) {
  const { codes, many } = languagesNamed(release.title, book, release.reportedLanguages ?? release.languages ?? release.language ?? null);
  const out = { ...release, doubts: [...(release.doubts || [])], why: [...(release.why || [])],
    language: codes.length === 1 ? codes[0] : codes.length > 1 || many ? 'several' : null };
  delete out.reportedLanguages;
  out.languageName = out.language === 'several' ? (codes.length ? codes.map(languageName).join(', ') : 'Several languages') : out.language ? languageName(out.language) : null;
  if (!want || want === 'any') return out;
  let doubt = null;
  const byIsbn = release.kind === 'audio' ? null : isbnLanguage(release, book, want);
  if (byIsbn?.isbn) {
    // Its ISBN is another language area's: said before anything its name says (a listing may say "English" of a
    // German edition).
    doubt = `ISBN ${byIsbn.isbn} is from ${/^[aeiou]/i.test(languageName(byIsbn.code)) ? 'an' : 'a'} ${languageName(byIsbn.code)}-language publisher (${languageName(want)} wanted)`;
    out.language = byIsbn.code; out.languageName = languageName(byIsbn.code);
  }
  else if (codes.includes(want)) { if (!out.why.includes(languageName(want))) out.why.push(languageName(want)); }
  else if (codes.length) doubt = `in ${codes.map(languageName).join(', ')}, not ${languageName(want)}`;
  else if (many) doubt = `several languages, ${languageName(want)} not named`;
  else if (byIsbn) { out.why.push(languageName(want) + ' (by its ISBN)'); out.language = want; out.languageName = languageName(want); }   // its ISBN names the language
  else if (want !== 'en') doubt = `language not named (${languageName(want)} wanted)`;
  if (doubt) {
    out.doubts.push(doubt); out.otherLanguage = true;
    if (out.confident) { out.confident = false; if (Number.isFinite(out.score)) out.score -= 1000; }
  }
  return out;
}

module.exports = { OPTIONS, languageName, wantedLanguage, reportedCode, languagesNamed, judgeLanguage, isbnLanguage };
