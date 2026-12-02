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
//   - what the indexer reports (languages / language), when it does.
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
  if (codes.includes(want)) { if (!out.why.includes(languageName(want))) out.why.push(languageName(want)); }
  else if (codes.length) doubt = `in ${codes.map(languageName).join(', ')}, not ${languageName(want)}`;
  else if (many) doubt = `several languages, ${languageName(want)} not named`;
  else if (want !== 'en') doubt = `language not named (${languageName(want)} wanted)`;
  if (doubt) {
    out.doubts.push(doubt); out.otherLanguage = true;
    if (out.confident) { out.confident = false; if (Number.isFinite(out.score)) out.score -= 1000; }
  }
  return out;
}

module.exports = { OPTIONS, languageName, wantedLanguage, reportedCode, languagesNamed, judgeLanguage };
