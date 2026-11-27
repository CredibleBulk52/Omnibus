'use strict';
// ─── Books: the Omnibus genre list (2026-11-26; draft in the design doc's "Metadata standard" tab) ───
// Like comics' 31 genres: one fixed list, up to 4 per book, each with words that sources use for it.
// Subjects from Open Library, Hardcover, Google Books and the files are mapped onto it; what does not map
// stays as a free tag. Kind (fiction / nonfiction) and audience are separate fields, not genres.
// The list is a draft for the user to change; GENRE_VERSION changes with it so books can be mapped again.
const GENRE_VERSION = '2026-11-26';
const GENRES = [
  // Fiction
  ['Literary Fiction', 'fiction', /\bliterary fiction\b|\bliterature\b(?!.*(history|criticism))/i],
  ['Science Fiction', 'fiction', /science[ -]?fiction|\bsci-?fi\b|\bsf\b/i],
  ['Space Opera', 'fiction', /space opera/i],
  ['Military SF', 'fiction', /military (science fiction|sf|sci-?fi)/i],
  ['Dystopian & Post-Apocalyptic', 'fiction', /dystopi|post-?apocalyp|apocalyptic/i],
  ['Fantasy', 'fiction', /\bfantasy\b/i],
  ['Epic Fantasy', 'fiction', /epic fantasy|high fantasy/i],
  ['Urban Fantasy', 'fiction', /urban fantasy|paranormal/i],
  ['Horror', 'fiction', /\bhorror\b|ghost stor/i],
  ['Mystery', 'fiction', /\bmyster(y|ies)\b|detective|whodunit|cozy/i],
  ['Thriller', 'fiction', /thriller|suspense|espionage|spy (fiction|stories)/i],
  ['Crime', 'fiction', /crime fiction|\bcrime\b.*fiction|noir/i],
  ['Romance', 'fiction', /romance|love stories/i],
  ['Historical Fiction', 'fiction', /historical fiction|fiction.*historical|historical novel/i],
  ['Adventure', 'fiction', /adventure (stories|fiction)|action (&|and) adventure/i],
  ['Humor', 'fiction', /\bhumou?r\b|comic (fiction|novel)|satire/i],
  ['Short Stories', 'fiction', /short stories|anthologies/i],
  ['Classics', 'fiction', /\bclassics?\b/i],
  // Nonfiction
  ['History', 'nonfiction', /\bhistory\b|historical(?! fiction)/i],
  ['Military History', 'nonfiction', /military history|\bwarfare\b|world war|\bwars?\b.*history/i],
  ['Politics & Government', 'nonfiction', /politic|government|public administration|democracy|nationalism|ideolog/i],
  ['International Relations', 'nonfiction', /international relations|foreign (policy|relations)|international law|geopolitic|globali[sz]ation/i],
  ['Economics', 'nonfiction', /econom|finance|capitalism|business/i],
  ['Philosophy', 'nonfiction', /philosoph|ethics|existential/i],
  ['Religion', 'nonfiction', /religio|theolog|islam|christian|judaism|buddhis|bible|protestant/i],
  ['Science', 'nonfiction', /(?<!(?:political|social|library|military|computer|information|health|cognitive|behavioral|behavioural) )\bscience\b(?! fiction)|physics|biology|chemistry|astronomy|mathematic/i],
  ['Nature & Environment', 'nonfiction', /nature|environment|ecolog|climate|natural history/i],
  ['Technology', 'nonfiction', /technolog|computer|engineering|internet|artificial intelligence/i],
  ['Biography & Memoir', 'nonfiction', /biograph|memoir|autobiograph/i],
  ['Society & Culture', 'nonfiction', /social science|sociolog|anthropolog|cultur|gender|feminis|social movements/i],
  ['Law', 'nonfiction', /\blaw\b|legal|jurisprudence/i],
  ['Psychology', 'nonfiction', /psycholog|mental health|neuroscience/i],
  ['Art & Design', 'nonfiction', /\bart\b|\barts\b|design|architecture|photograph|museum/i],
  ['Travel', 'nonfiction', /\btravel\b|guidebook/i],
  ['Self-Help', 'nonfiction', /self-help|self help|personal development|productivity/i],
  ['Reference', 'nonfiction', /reference|dictionar|encyclopedi|handbook/i],
];
const NAMES = new Set(GENRES.map(g => g[0]));
const NAME_OF = new Map(GENRES.map(g => [g[0].toLowerCase(), g[0]]));   // "Epic fantasy" → "Epic Fantasy"
// Subjects that say fiction or nonfiction outright.
const FICTION = /\bfiction\b|\bnovels?\b/i, NONFICTION = /non-?fiction/i;
const AUDIENCE = [['children', /juvenile|children'?s|picture book/i], ['young adult', /young adult|\bya\b|teen/i]];
// Shelf and reading-status labels readers give their own copies, from any source: never genres or tags.
const KIND_ONLY = /^(?:fiction|non-?fiction|general|novels?|literature (?:&|and) fiction|fiction (?:&|and) literature)$/i;
const NOISE = /^(?:to[- ]?read|currently[- ]?reading|read|owned|own|wish[- ]?list|tbr|favou?rites?|e-?books?|audio-?books?|kindle(?:[- ].*)?|.*[- ]import(?:ed)?|calibre|library|books?|default)$/i;

// Source subjects → { genres (up to 4, most specific first), tags (the rest), kind, audience }.
function mapSubjects(subjects, { max = 4 } = {}) {
  const hits = new Map(), tags = [];
  let fiction = 0, nonfiction = 0, audience = null;
  for (const raw of subjects || []) {
    const s = String(raw || '').trim();
    if (!s || NOISE.test(s)) continue;
    // "Fiction", "Nonfiction", "General": they say the kind, nothing more (not a tag).
    if (KIND_ONLY.test(s)) { if (NONFICTION.test(s)) nonfiction++; else if (FICTION.test(s)) fiction++; continue; }
    const named = NAME_OF.get(s.toLowerCase());
    if (named) { hits.set(named, (hits.get(named) || 0) + 3); continue; }
    if (NONFICTION.test(s)) nonfiction++; else if (FICTION.test(s)) fiction++;
    for (const [a, re] of AUDIENCE) if (!audience && re.test(s)) audience = a;
    let mapped = false;
    // A bookshop's combined shelf ("Science Fiction & Fantasy") says science fiction, not fantasy too.
    const combined = /science[ -]?fiction/i.test(s) && /fantasy/i.test(s) && !/fantasy fiction|epic fantasy|urban fantasy/i.test(s);
    for (const [name, , re] of GENRES) if (re.test(s) && !(combined && name === 'Fantasy')) { hits.set(name, (hits.get(name) || 0) + 1); mapped = true; }
    if (!mapped && tags.length < 15) tags.push(s);
  }
  // Broad genres that one stray subject suggests are noise ("Political science" once, "Biography" as a catalogue
  // subdivision, "Philosophies" in a title): they need two mentions (a source's own genre name counts as three)
  // when other genres have them (2026-11-26). Specific ones (Military History from "World War, 1939-1945") stay.
  const BROAD = new Set(['Science', 'Philosophy', 'Psychology', 'Biography & Memoir', 'Art & Design', 'Fantasy', 'Adventure', 'Classics', 'Reference', 'Society & Culture', 'Literary Fiction']);
  if ([...hits.values()].some(n => n >= 2)) for (const [name, n] of [...hits]) if (n < 2 && BROAD.has(name)) hits.delete(name);
  // A specific genre also implies its parent (Space Opera → Science Fiction); the specific one is listed first.
  const PARENT = { 'Space Opera': 'Science Fiction', 'Military SF': 'Science Fiction', 'Epic Fantasy': 'Fantasy', 'Urban Fantasy': 'Fantasy', 'Military History': 'History' };
  for (const [child, parent] of Object.entries(PARENT)) if (hits.has(child)) hits.set(parent, Math.max(hits.get(parent) || 0, hits.get(child)));
  const kindOf = name => GENRES.find(g => g[0] === name)?.[1];
  let ranked = [...hits.entries()].sort((a, b) => b[1] - a[1]);
  // Fiction and nonfiction genres do not mix: the side with more evidence wins.
  const fic = ranked.filter(([n]) => kindOf(n) === 'fiction').reduce((s, [, c]) => s + c, 0) + fiction;
  const non = ranked.filter(([n]) => kindOf(n) === 'nonfiction').reduce((s, [, c]) => s + c, 0) + nonfiction;
  const kind = fic || non ? (fic >= non ? 'fiction' : 'nonfiction') : null;
  if (kind) ranked = ranked.filter(([n]) => kindOf(n) === kind);
  // The specific genre goes just before its parent: Epic Fantasy, Fantasy.
  let names = ranked.map(([n]) => n);
  for (const [child, parent] of Object.entries(PARENT)) {
    const c = names.indexOf(child), p = names.indexOf(parent);
    if (c > p && p >= 0) { names.splice(c, 1); names.splice(p, 0, child); }
  }
  return { genres: names.slice(0, max), tags, kind, audience: audience || (kind ? 'adult' : null) };
}

module.exports = { GENRES, GENRE_VERSION, mapSubjects };
