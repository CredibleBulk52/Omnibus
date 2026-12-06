'use strict';
// ─── Books: the Omnibus book record (2026-11-26; Books design doc, tab "Metadata standard") ───
// Sources (Calibre's metadata.opf, Audiobookshelf's metadata.json, the EPUB, a PDF, the file name, and later
// Open Library, Hardcover and Google Books) write the same facts many ways. Everything goes through these
// rules so a book has one shape whatever its source. Seen in D:\Books on 2026-11-26 (309 books):
//   93 titles with the subtitle inside ("Armed Struggle: The History of the IRA"), repeated subtitles
//   ("…: A Very Short Introduction: A Very Short Introduction"), the series in brackets ("Kant: A Very Short
//   Introduction (Very Short Introductions)"), all lower case ("Nationalism: a very short introduction"),
//   junk ("admin", "dokumen.pub the-globalization-…-9780192898142", "Soliman, Samer(Author)"), and a
//   publisher's line used as a series (Very Short Introductions, 103 books).
const { tidy, titleKey, splitPeople, personName } = require('./names');
const { looksForeign } = require('./language');

// ── Capitals ───────────────────────────────────────────────────────
const SMALL = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'so', 'yet', 'as', 'at', 'by', 'in', 'of', 'off', 'on', 'per', 'to', 'up', 'via', 'vs', 'from', 'into', 'onto', 'with', 'over']);
const letters = s => String(s || '').replace(/[^\p{L}]/gu, '');
const allUpper = s => { const l = letters(s); return l.length > 1 && l === l.toUpperCase() && l !== l.toLowerCase(); };
const allLower = s => { const l = letters(s); return l.length > 1 && l === l.toLowerCase() && l !== l.toUpperCase(); };
// Title case for text written all in capitals or all in small letters; anything else keeps its own capitals.
function titleCase(s) {
  const words = String(s).toLowerCase().split(/(\s+)/);
  let first = true;
  return words.map((w, i) => {
    if (/^\s+$/.test(w)) return w;
    const prev = words.slice(0, i).join('').trim();
    const afterColon = /[:—–-]$/.test(prev);
    const isLast = !words.slice(i + 1).some(x => x.trim());
    const bare = w.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
    const keepSmall = SMALL.has(bare) && !first && !afterColon && !isLast;
    first = false;
    return keepSmall ? w : w.replace(/\p{L}/u, c => c.toUpperCase());
  }).join('');
}
const fixCase = s => (allUpper(s) || allLower(s) ? titleCase(s) : s);

// ── Titles ─────────────────────────────────────────────────────────
// Bracketed tails that are not part of a title: format and edition words, "Book 3", a series or line name.
const TAIL_WORDS = /\b(book|bk\.?|vol\.?|volume|novel|novella|edition|ed\.|kindle|ebook|e-book|epub|pdf|mobi|unabridged|abridged|annotated|illustrated|series|trilogy|saga|#\s*\d)/i;
// Titles that say nothing about the book (from uploaders, converters and word processors).
const JUNK = [/^(admin|untitled|unknown|document\d*|new document|book\d*|ebook|scan\d*|title)$/i, /^microsoft word\b/i, /\((author|editor)\)/i, /^dokumen\.pub\b/i, /^\d{6,}[-_ ]/];
// A file-name slug: no spaces, words joined by hyphens ("the-globalization-of-world-politics").
const isSlug = s => !/\s/.test(String(s).replace(/^dokumen\.pub\s+/i, '')) && (String(s).match(/-/g) || []).length >= 3;
function isJunkTitle(t) {
  const s = String(t || '').trim();
  if (!s) return true;
  return JUNK.some(r => r.test(s)) || isSlug(s);
}
// Words to drop from a subtitle that only says what kind of book it is.
const SUBTITLE_NOISE = /^(a novel|a novella|novel|a memoir|a thriller|a mystery|a romance|stories|a story)$/i;
const wordCount = s => String(s || '').trim().split(/\s+/).filter(Boolean).length;

// Is a subtitle junk? (2026-12-06, user: many non-fiction books, and some fiction, carry subtitles in another language,
// the series again, a bare number ("5"), or the start of a review ("a sweet and sweeping story of the ancient Roman
// conflict betwee…")). → the reason, or null for a real subtitle. language: the book's text language; another language
// is judged only for English books whose own title is not in another language. Used by every source (normalizeTitle,
// the lookups' merge), the enricher and the second opinion; existing subtitles are swept once (subtitleSweep).
const PRAISE = /\b(sweet|sweeping|gripping|stunning|masterful|masterpiece|brilliant|captivating|unforgettable|page[- ]turner|best[- ]?sell\w*|must[- ]read|riveting|spellbinding|breathtaking|acclaimed|award[- ]winning|heart[- ]?warming|heart[- ]?breaking|unputdownable|compelling|enthralling|evocative|haunting|lyrical|tour de force|now a major|from the (?:author|creator|bestselling)|reviews?|praise for|five stars?|\d stars?)\b/i;
const KIND_LINE = /^(?:an?\s+)?(?:[\p{L}'’.-]+\s+){0,5}(?:novel|novella|thriller|mystery|romance|saga|story|tale|adventure|book)$/iu;
const NUMBER_ONLY = /^(?:(?:book|bk|vol(?:ume)?|part|no|number|issue|episode|#)\.?\s*)?(?:\d+(?:\.\d+)?|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)$/i;
function junkSubtitle(sub, { title = '', series = null, line = null, language: lang = null } = {}) {
  const s = tidy(String(sub ?? '')).replace(/^[\s:;,–—-]+|[\s:;,–—-]+$/g, '');
  if (!s) return null;
  const key = titleKey(s);
  if (!key || NUMBER_ONLY.test(s.replace(/[()[\]]/g, '').trim())) return 'a number, not a subtitle';
  if (title && key === titleKey(title)) return 'the title again';
  const names = [series, line].filter(Boolean).map(n => titleKey(n).replace(/^the /, '')).filter(n => n.length >= 3);
  // The series named again with a word that says so ("An Expanse Novella", "Dragonriders of Pern, Book 16"), or a
  // subtitle that is mostly the series' name; a real subtitle may name the place or person the series is named after
  // ("Moreta: Dragonlady of Pern", "I, Claudius: From the Autobiography of Tiberius Claudius …").
  const marked = /\b(?:book|novel|novella|novelette|story|stories|tales?|series|saga|trilogy|volume|vol|part|chronicles?|collection|fiction)\b|#\s*\d/i.test(s) || (wordCount(s) <= 8 && /\d/.test(s));
  if (names.some(n => key.includes(n) && (marked || n.length >= key.length * 0.5))) return 'the series again';
  if (/\b(?:series|trilogy|duology|quartet|cycle|sequence|saga)\b.*\b(?:book|volume|vol|part|no|number|#)\s*\d+/i.test(s) || /\b(?:book|volume|part)\s+(?:\d+|[ivx]+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:of|in)\s+(?:the\s+)?\S/i.test(s)) return 'the series again';
  if (/(?:…|\.\.\.)$/.test(s) || /!/.test(s) || PRAISE.test(s)) return 'a review or blurb, not a subtitle';
  if (s.length > 300) return 'a review or blurb, not a subtitle';
  if (SUBTITLE_NOISE.test(s) || (KIND_LINE.test(s) && wordCount(s) <= 6 && !/\bof\b/i.test(s))) return 'only says what kind of book it is';
  if ((!lang || language(lang) === 'en') && looksForeign(s) && !looksForeign(title)) return lang ? 'another language' : null;
  return null;
}

// → { title, subtitle }. `subtitle` given by the source wins; `series` and `line` names are removed from the
// title's tail and dropped as subtitles. A colon splits title from subtitle when what follows has 3+ words
// ("Star Wars: Thrawn" stays whole; lookups give the real split when a source has it).
function normalizeTitle(rawTitle, { subtitle = null, series = null, line = null, keepSubtitle = false } = {}) {
  // Junk is kept as it is (marked by isJunkTitle) for a lookup or an edit to replace.
  if (isJunkTitle(rawTitle)) return { title: String(rawTitle || '').trim(), subtitle: subtitle ? tidy(subtitle) : null };
  // Calibre writes ":" as "_" in names ("Science and Religion_A Very Short Introduction"): one "_" between words.
  let t = String(rawTitle || '');
  if (/\s/.test(t) && (t.match(/_/g) || []).length === 1) t = t.replace(/\s*_\s*/, ': ');
  t = tidy(t).replace(/\s*[,;:–—-]\s*$/, '');
  // A filing code before the title: "PolUni09 - The Voyage of the Sable Keech".
  t = t.replace(/^(?=\S*\d)[A-Za-z0-9]{3,12}\s+-\s+(?=\S)/, '');
  const names = [series, line].filter(Boolean).map(titleKey);
  // Bracketed tails, possibly several: "Kant: A Very Short Introduction (Very Short Introductions)".
  for (let guard = 0; guard < 3; guard++) {
    const m = /\s*[([]([^()[\]]+)[)\]]\s*$/.exec(t);
    if (!m) break;
    const inner = m[1].trim();
    if (TAIL_WORDS.test(inner) || names.includes(titleKey(inner)) || names.some(n => n && titleKey(inner).startsWith(n))) t = t.slice(0, m.index).trim();
    else break;
  }
  let sub = subtitle ? tidy(subtitle) : null;
  // "A Very Short Introduction: A Very Short Introduction" → once (before comparing it with the title).
  const once = x => { const parts = []; for (const p of String(x).split(/:\s+/)) if (p.trim() && !parts.some(y => titleKey(y) === titleKey(p))) parts.push(p.trim()); return parts.join(': '); };
  if (sub) sub = once(sub);
  // The subtitle repeated in the title: "Crisis: The Anatomy of …" with the subtitle "The Anatomy of …" (2026-11-26).
  if (sub && titleKey(t) !== titleKey(sub)) {
    const i = t.indexOf(': ');
    if (i > 0 && titleKey(t.slice(i + 2)).startsWith(titleKey(sub))) t = t.slice(0, i).trim();
    else if (titleKey(t).endsWith(' ' + titleKey(sub))) { const cut = t.lastIndexOf(':'); if (cut > 0 && titleKey(t.slice(cut + 1)) === titleKey(sub)) t = t.slice(0, cut).trim(); }
  }
  if (!sub) {
    const i = t.indexOf(': ');
    if (i > 0 && (wordCount(t.slice(i + 2)) >= 3 || lineFromSubtitle(t.slice(i + 2)))) { sub = once(t.slice(i + 2).trim()); t = t.slice(0, i).trim(); }
  }
  let lineName = null;
  if (sub) {
    // A publisher's line written as a subtitle: "Abolitionism: A Very Short Introduction" (user, 2026-11-26).
    lineName = lineFromSubtitle(sub);
    // A series tail as the subtitle: "Abaddon's Gate: Expanse, Book 3".
    const rest = names.reduce((k, n) => (n ? k.replace(n, ' ') : k), titleKey(sub)).replace(/\s+/g, ' ').trim();
    const seriesTail = names.length > 0 && rest !== titleKey(sub) && /^(?:(?:the )?series )?(?:book|volume|vol|part|no|number)?\s*\d+(?:\s\d+)?$/.test(rest);
    if (lineName || seriesTail || titleKey(sub) === titleKey(t) || names.includes(titleKey(sub)) || SUBTITLE_NOISE.test(sub)) sub = null;
    else if (!keepSubtitle && junkSubtitle(sub, { title: t, series, line })) sub = null;   // Omnibus's own record was judged already
  }
  return { title: fixCase(t), subtitle: sub ? fixCase(sub) : null, ...(lineName ? { line: lineName } : {}) };
}
// Sort under the first word that is not an article: "The Salt Archive" → "salt archive, the".
function sortTitle(title) {
  const m = /^(the|a|an)\s+(.+)$/i.exec(String(title || '').trim());
  return (m ? `${m[2]}, ${m[1]}` : String(title || '')).toLowerCase();
}

// ── People ─────────────────────────────────────────────────────────
// "J.R.R. Tolkien" → "J. R. R. Tolkien"; "TOLKIEN, J.R.R." → "J. R. R. Tolkien"; "Soliman, Samer(Author)" →
// "Samer Soliman". → { name, role } or null for names that are not people.
const ROLE = /\(?\b(author|editor|ed\.|eds\.|translator|trans\.|illustrator|narrator)\)?\s*$/i;
const ROLES = { author: 'author', editor: 'editor', 'ed.': 'editor', 'eds.': 'editor', translator: 'translator', 'trans.': 'translator', illustrator: 'illustrator', narrator: 'narrator' };
function normalizePerson(raw) {
  let s = tidy(raw), role = 'author';
  const r = ROLE.exec(s);
  if (r) { role = ROLES[r[1].toLowerCase()] || 'author'; s = s.slice(0, r.index).trim(); }
  // "J.R.R." → "J. R. R."; a bare initial before another name gets its full stop: "Charles L Cohen" → "Charles L. Cohen".
  s = personName(s).replace(/\b(\p{Lu})\.(?=\p{Lu})/gu, '$1. ').replace(/(?<![\p{L}.'])(\p{Lu})(?=\s+\p{Lu})/gu, '$1.').replace(/\s+/g, ' ').trim();
  if (!s || /^(unknown|various|anonymous|admin)$/i.test(s)) return null;
  return { name: fixCase(s), role };
}
// A list of author strings (each may hold several people) → [{ name, role }], duplicates removed.
function normalizePeople(list) {
  const out = [];
  for (const raw of list || []) {
    // "Soliman, Samer(Author)": the role goes before the name is split and turned round.
    let s = String(typeof raw === 'string' ? raw : raw?.name || ''), role = null;
    s = s.replace(/\s*\((author|editor|ed\.|eds\.|translator|trans\.|illustrator|narrator)\)/gi, (m, r) => { role = ROLES[r.toLowerCase()] || null; return ''; });
    for (const one of splitPeople(s)) {
    const p = normalizePerson(one);
    if (p && role) p.role = role;
    if (p && !out.some(x => titleKey(x.name) === titleKey(p.name))) out.push(p);
    }
  }
  return out;
}

// ── Identifiers ────────────────────────────────────────────────────
const digits = s => String(s || '').toUpperCase().replace(/[^0-9X]/g, '');
function isbn10Valid(d) { if (!/^\d{9}[\dX]$/.test(d)) return false; let sum = 0; for (let i = 0; i < 10; i++) sum += (d[i] === 'X' ? 10 : +d[i]) * (10 - i); return sum % 11 === 0; }
function isbn13Valid(d) { if (!/^97[89]\d{10}$/.test(d)) return false; let sum = 0; for (let i = 0; i < 13; i++) sum += +d[i] * (i % 2 ? 3 : 1); return sum % 10 === 0; }
function isbn13Check(d12) { let sum = 0; for (let i = 0; i < 12; i++) sum += +d12[i] * (i % 2 ? 3 : 1); return String((10 - (sum % 10)) % 10); }
// Any ISBN → valid ISBN-13, or null.
function isbn13(raw) {
  const d = digits(raw);
  if (d.length === 13) return isbn13Valid(d) ? d : null;
  if (d.length === 10 && isbn10Valid(d)) { const b = '978' + d.slice(0, 9); return b + isbn13Check(b); }
  return null;
}
// ISBNs written in text (a copyright page, a file name). Ones labelled "ISBN" first; checksums must pass.
function isbnsInText(text) {
  const s = String(text || ''), found = [];
  const add = (raw, labelled) => { const v = isbn13(raw); if (v && !found.some(f => f.isbn === v)) found.push({ isbn: v, labelled }); };
  for (const m of s.matchAll(/ISBN(?:-1[03])?[:\s]*((?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dXx])/gi)) add(m[1], true);
  for (const m of s.matchAll(/(?<![\d])(97[89](?:[\s-]?\d){10})(?![\d])/g)) add(m[1], false);
  return found.sort((a, b) => b.labelled - a.labelled).map(f => f.isbn);
}

// ── Languages ──────────────────────────────────────────────────────
const LANG = { en: ['eng', 'english'], fr: ['fre', 'fra', 'french', 'français', 'francais'], de: ['ger', 'deu', 'german', 'deutsch'], es: ['spa', 'spanish', 'español', 'espanol'],
  it: ['ita', 'italian'], pt: ['por', 'portuguese'], nl: ['dut', 'nld', 'dutch'], ar: ['ara', 'arabic'], ja: ['jpn', 'japanese'], zh: ['chi', 'zho', 'chinese'], ru: ['rus', 'russian'],
  he: ['heb', 'hebrew'], fa: ['per', 'fas', 'persian', 'farsi'], tr: ['tur', 'turkish'], pl: ['pol', 'polish'], sv: ['swe', 'swedish'], la: ['lat', 'latin'], el: ['gre', 'ell', 'greek'] };
function language(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (!s) return null;
  const base = s.split('-')[0];
  if (LANG[base]) return base;
  for (const [code, names] of Object.entries(LANG)) if (names.includes(s) || names.includes(base)) return code;
  return /^[a-z]{2}$/.test(base) ? base : null;
}

// ── Years, positions, descriptions ─────────────────────────────────
const validYear = y => { const n = Number(String(y || '').match(/\d{4}/)?.[0]); return n >= 1450 && n <= new Date().getFullYear() + 1 ? n : null; };
// "1.0" → "1", "Book 3" → "3", "03" → "3", "1.50" → "1.5"; nothing numeric → null.
function position(raw) {
  const m = /(\d+(?:\.\d+)?)/.exec(String(raw ?? ''));
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? String(n) : null;
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
// Plain text in paragraphs: HTML and entities gone, "About the author" and review sections cut, about 3,000
// characters at most (cut at a sentence end).
function cleanDescription(raw, max = 3000) {
  if (!raw) return null;
  let s = String(raw).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n\n').replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m));
  s = s.replace(/^\s*(product description|description|from the publisher|book description|synopsis)\s*:?\s*$/gim, '');
  const cut = /^\s*(about the author|about the authors|praise for\b|reviews?\s*:?$|editorial reviews)/im.exec(s);
  if (cut && cut.index > 20) s = s.slice(0, cut.index);   // not when the whole text is about the author
  // The same inside a paragraph, after a sentence (2026-11-27: every Very Short Introduction's Google text ends
  // "… ABOUT THE SERIES: The Very Short Introductions series from Oxford University Press contains …").
  const inline = /(?<=[.!?”"]\s+)(about the (?:series|authors?)\s*:)/i.exec(s);
  if (inline && inline.index > 80) s = s.slice(0, inline.index);
  s = s.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');
  if (s.length > max) { const part = s.slice(0, max); const end = Math.max(part.lastIndexOf('. '), part.lastIndexOf('.\n')); s = (end > max * 0.6 ? part.slice(0, end + 1) : part.trim() + '…'); }
  return s || null;
}

// The same publisher, by name: "Tor UK" and "Tor", "Simon & Schuster" and "Simon and Schuster, Limited"
// (country, company and imprint words aside).
const PUB_NOISE = /\b(?:uk|us|usa|au|nz|ltd|limited|inc|incorporated|llc|plc|co|books?|publishing|publishers?|press|group|imprint|an|of|the|and)\b/g;
function samePublisher(a, b) {
  const k = v => titleKey(String(v || '').replace(/&/g, ' and ')).replace(PUB_NOISE, ' ').replace(/\s+/g, ' ').trim();
  const x = k(a), y = k(b);
  return !!x && !!y && (x === y || x.split(' ')[0] === y.split(' ')[0]);
}

// ── Series and publisher lines ─────────────────────────────────────
// Lines whose books carry the line as their subtitle (2026-11-26): the subtitle becomes the line.
const LINE_SUBTITLES = [
  [/^an? very short introduction$/i, 'Very Short Introductions'],
  [/^an? beginner'?s guide$/i, "Beginner's Guides"],
  [/^an? brief insight$/i, 'Brief Insights'],
  [/^an? ladybird expert book$/i, 'Ladybird Expert'],
];
function lineFromSubtitle(sub) { const s = String(sub || '').trim(); const m = LINE_SUBTITLES.find(([re]) => re.test(s)); return m ? m[1] : null; }
// "The Expanse Series" → "The Expanse"; "Outlander (Book 12)" → "Outlander"; "Discworld #3" → "Discworld".
function seriesName(raw) {
  let s = tidy(raw).replace(/\s*[([][^)\]]*[)\]]\s*$/, '').replace(/\s*#\s*\d+(\.\d+)?\s*$/, '').replace(/\s*,?\s*(book|vol\.?|volume)\s*\d+(\.\d+)?\s*$/i, '');
  if (/\s+series$/i.test(s) && wordCount(s) > 1) s = s.replace(/\s+series$/i, '');
  return s ? fixCase(s.trim()) : null;
}
// Publisher lines: a label on many unrelated books, not a story read in order. Known names, or (from the
// catalogue's counts) several books by mostly different first authors.
const KNOWN_LINES = /\b(very short introductions?|penguin (modern )?classics|oxford world'?s classics|everyman'?s library|modern library|vintage (international|classics)|penguin great ideas|for dummies|cambridge companions?|studies in|handbooks? (of|in)|readers? in|library of)\b/i;
// A university press's monograph series: "Yale Agrarian Studies", "Princeton Studies in …" (2026-11-27).
const PRESS_LINE = /^(yale|harvard|oxford|cambridge|princeton|stanford|chicago|columbia|cornell|california|toronto|manchester|edinburgh|routledge|palgrave)\b.*\b(studies|series|monographs|library)$/i;
function isPublisherLine(name, { books = 0, firstAuthors = 0 } = {}) {
  if (KNOWN_LINES.test(String(name || '')) || PRESS_LINE.test(String(name || '').trim())) return true;
  return books >= 4 && firstAuthors >= 3 && firstAuthors / books >= 0.5;
}

// Publisher names without the company form: "Oxford University Press, Incorporated" → "Oxford University Press".
function publisherName(raw) {
  const s = tidy(raw).replace(/,?\s+(incorporated|inc\.?|ltd\.?|limited|llc|l\.l\.c\.|plc|gmbh|co\.)$/i, '').replace(/[,;]\s*$/, '').trim();
  return s || null;
}
// Dates as written by the sources → "2005-04-18", "2005-04" or "2005"; anything else as it was.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function isoDate(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let m;
  if ((m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/.exec(s))) return [m[1], m[2] && m[2].padStart(2, '0'), m[3] && m[3].padStart(2, '0')].filter(Boolean).join('-');
  if ((m = /^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s)) || (m = /^(\d{1,2})\s+([A-Za-z]{3,})\.?,?\s+(\d{4})$/.exec(s))) {
    const [mon, day] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
    const i = MONTHS.indexOf(mon.slice(0, 3).toLowerCase());
    if (i >= 0) return `${m[3]}-${String(i + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  if ((m = /^([A-Za-z]{3,})\.?,?\s+(\d{4})$/.exec(s))) { const i = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()); if (i >= 0) return `${m[2]}-${String(i + 1).padStart(2, '0')}`; }
  const y = validYear(s);
  return y ? String(y) : s;
}
// Text that stands in for a description: "Publisher Description", "No description available".
const PLACEHOLDER = /^(publisher'?s? description|description|no description( available)?|summary|synopsis|n\/?a|tbd|coming soon)\.?$/i;
const isPlaceholderDescription = s => !String(s || '').trim() || PLACEHOLDER.test(String(s).trim());

// One source's facts (the scanner's shape) → the standard shape. Keeps what it cannot judge.
function standardize(f) {
  const people = normalizePeople((f.authors || []).map(a => a.name || a));
  const authors = people.filter(p => p.role === 'author' || p.role === 'editor');
  const series = f.series ? seriesName(f.series) : null;
  const { title, subtitle, line } = normalizeTitle(f.title, { subtitle: f.subtitle, series, keepSubtitle: !!f.omnibus });
  // The subtitle names a publisher's line (2026-11-26): the book's line; a "series" of that line is its line number.
  const seriesIsLine = !!(line && !f.line && series && isPublisherLine(series));
  const lineFields = line && !f.line ? (seriesIsLine ? { line, lineIndex: position(f.seriesIndex) } : { line }) : {};
  return {
    ...f, title, subtitle, sortTitle: sortTitle(title), junkTitle: isJunkTitle(f.title), ...lineFields,
    authors: (authors.length ? authors : people).map(p => ({ name: p.name, role: p.role })),
    series: seriesIsLine ? null : series, seriesIndex: series && !seriesIsLine ? position(f.seriesIndex) : null,
    year: validYear(f.year), language: language(f.language), isbn: isbn13(f.isbn) || null,
    description: isPlaceholderDescription(f.description) ? null : cleanDescription(f.description), publisher: f.publisher ? publisherName(f.publisher) : null,
  };
}

module.exports = { samePublisher, titleCase, fixCase, normalizeTitle, sortTitle, isJunkTitle, normalizePerson, normalizePeople, isbn13, isbnsInText, language, validYear,
  position, cleanDescription, seriesName, junkSubtitle, isPublisherLine, standardize, KNOWN_LINES, lineFromSubtitle, publisherName, isoDate, isPlaceholderDescription };
