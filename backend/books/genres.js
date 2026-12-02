'use strict';
// ─── Books: genres and tags (2026-11-27; user: "there is value with broad genres like Sci-Fi. Maybe more specific
// ones should be tags") ───
// Two levels, both fixed lists an admin can change (Manage library › Genres):
//   genres  the shelves: broad (Science Fiction, History), 1 to 3 a book, every book at least one. Discover's
//           rows, the library filters and the genre pages use them.
//   tags    the specifics (Space Opera, Military History, Short Stories): up to 6 a book, each belonging to one
//           genre (or to none: forms such as Short Stories). A tag brings its genre with it, so a Space Opera
//           book is always on the Science Fiction shelf. Every tag is a link to the books that have it.
// Subjects from Open Library, Hardcover, Google Books and the files are mapped onto the lists by the words the
// sources use; what maps to nothing is dropped (free source tags were mostly noise: "Owned", other languages).
// Kind (fiction / nonfiction) and audience are separate fields.
// The lists are kept in code (the defaults) and, once an admin edits them, in the setting books_taxonomy (set
// with setTaxonomy at start and on every save). genreVersion() changes with the lists, so books can be mapped again.
const crypto = require('crypto');

const BASE_VERSION = '2026-12-01b';  // 2026-12-01: nonfiction tags, regions and countries; b: the agreed vocabulary (claude/BOOKS_METADATA_PLAN.md)
// [name, kind, words the sources use, what it covers]
const DEFAULT_GENRES = [
  ['Science Fiction', 'fiction', /science[ -]?fiction|\bsci-?fi\b|\bsf\b|speculative fiction/i, 'Futures, space, science and technology; strange worlds explained by science (bred dragons on a colony world are science fiction)'],
  ['Fantasy', 'fiction', /\bfantasy\b/i, 'Magic and invented worlds, where the impossible is not explained by science'],
  ['Horror', 'fiction', /\bhorror\b|ghost stor/i, 'Fear, the supernatural, dread'],
  ['Mystery & Crime', 'fiction', /\bmyster(y|ies)\b|detective|whodunit|crime fiction|\bcrime\b.*fiction|fiction.*\bcrime\b|\bnoir\b/i, 'A crime or puzzle, and those who solve or commit it'],
  ['Thriller', 'fiction', /thriller|suspense|espionage|spy (fiction|stories)/i, 'Suspense, danger, espionage'],
  ['Romance', 'fiction', /romance|love stories/i, 'The love story is the main plot; a love story inside another genre is the tag Love Story'],
  ['Historical Fiction', 'fiction', /historical fiction|fiction.*historical|historical novel/i, 'Set in a real past that is the main draw (no magic or science fiction as the point)'],
  ['Literary Fiction', 'fiction', /\bliterary fiction\b|\bliterature\b(?!.*(history|criticism))/i, 'Character- and style-driven novels that fit no genre above'],
  ['Humor', 'fiction', /\bhumou?r\b|comic (fiction|novel)|satire/i, 'Comic novels and satire'],
  ['History', 'nonfiction', /(?<!alternat(?:e|ive) )\bhistory\b|historical(?! fiction| novel)/i, 'The past, from any period'],
  ['Politics & Government', 'nonfiction', /politic|government|public administration|democracy|nationalism|ideolog/i, 'Political systems, ideas, parties and diplomacy'],
  ['Economics & Business', 'nonfiction', /econom|finance|capitalism|business|management/i, 'Economies, money, business'],
  ['Philosophy', 'nonfiction', /philosoph|ethics|existential/i, 'Ideas, ethics, thought'],
  ['Religion', 'nonfiction', /religio|theolog|islam|christian|judaism|buddhis|bible|protestant/i, 'Faiths, theology, scripture'],
  ['Science', 'nonfiction', /(?<!(?:political|social|library|military|computer|information|health|cognitive|behavioral|behavioural) )\bscience\b(?! fiction)|physics|biology|chemistry|astronomy|mathematic/i, 'The natural sciences and mathematics'],
  ['Nature & Environment', 'nonfiction', /nature|environment|ecolog|climate|natural history/i, 'The natural world and climate'],
  ['Technology', 'nonfiction', /technolog|computer|engineering|internet|artificial intelligence/i, 'Computing, engineering, the internet'],
  ['Biography & Memoir', 'nonfiction', /biograph|memoir|autobiograph/i, 'Lives, told by others or themselves'],
  ['Society & Culture', 'nonfiction', /social science|sociolog|anthropolog|cultur|gender|feminis|social movements/i, 'Sociology, anthropology, culture'],
  ['Law', 'nonfiction', /\blaw\b|legal|jurisprudence/i, 'Legal systems and cases'],
  ['Psychology', 'nonfiction', /psycholog|mental health|neuroscience/i, 'The mind and behaviour'],
  ['Art & Design', 'nonfiction', /\bart\b|\barts\b|design|architecture|photograph|museum/i, 'Art, architecture, design, photography'],
  ['Travel', 'nonfiction', /\btravel\b|guidebook/i, 'Places and journeys'],
  ['Self-Help', 'nonfiction', /self-help|self help|personal development|productivity/i, 'Personal development'],
  ['Reference', 'nonfiction', /reference|dictionar|encyclopedi|handbook/i, 'Dictionaries, handbooks, guides'],
];
// [name, genre (null: any genre), words the sources use]
const DEFAULT_TAGS = [
  ['Space Opera', 'Science Fiction', /space opera/i],
  ['Military SF', 'Science Fiction', /military (science fiction|sf|sci-?fi)|science fiction\s*\/\s*military/i],
  ['Hard SF', 'Science Fiction', /hard (science fiction|sf|sci-?fi)|science fiction\s*\/\s*hard/i],
  ['Cyberpunk', 'Science Fiction', /cyberpunk/i],
  ['Dystopian', 'Science Fiction', /dystopi/i],
  ['Post-Apocalyptic', 'Science Fiction', /post-?apocalyp|apocalyptic/i],
  ['First Contact', 'Science Fiction', /first contact|alien contact|human-alien encounters/i],
  ['Alternate History', 'Science Fiction', /alternat(e|ive) histor/i],
  ['Planetary Romance', 'Science Fiction', /planetary romance|sword (&|and) planet/i],   // 2026-12-01b (Pern)
  ['Epic Fantasy', 'Fantasy', /epic fantasy|high fantasy|fantasy\s*\/\s*epic/i],
  ['Urban Fantasy', 'Fantasy', /urban fantasy|paranormal|fantasy\s*\/\s*urban/i],
  ['Grimdark', 'Fantasy', /grimdark|dark fantasy|fantasy\s*\/\s*dark/i],
  ['Sword & Sorcery', 'Fantasy', /sword (&|and) sorcery/i],
  ['Detective', 'Mystery & Crime', /detective|private investigator/i],
  ['Police Procedural', 'Mystery & Crime', /police procedural|police (stories|fiction)/i],
  ['Cozy', 'Mystery & Crime', /\bcozy\b|\bcosy\b/i],
  ['Noir', 'Mystery & Crime', /\bnoir\b|hard-?boiled/i],
  ['Espionage', 'Thriller', /espionage|spy (fiction|stories)|\bspies\b/i],
  ['Techno-Thriller', 'Thriller', /techno-?thriller|thrillers?\s*\/\s*technological/i],
  ['Psychological', 'Thriller', /psychological (thriller|suspense|fiction)/i],
  ['Military History', 'History', /military history|\bwarfare\b|world war|\bwars?\b.*history|military art/i],
  // Ancient History and Medieval History became the periods Ancient and Medieval (2026-12-01b; TAG_RENAMED).
  ['Cold War', 'History', /cold war/i],
  ['International Relations', 'Politics & Government', /international relations|foreign (policy|relations)|geopolitic|globali[sz]ation|world politics|diplomacy/i],
  ['Political Theory', 'Politics & Government', /political (theory|philosophy|thought)/i],
  // Nonfiction, 2026-12-01 (user: "we may have to firm up the tags for non-fiction especially"; only eight were in use
  // on 206 nonfiction books, so the AI review chose near misses: Police Procedural on a geopolitics book).
  ['Political Economy', 'Politics & Government', /political economy|economic policy|international economic relations/i],
  ['Security & Terrorism', 'Politics & Government', /terroris|national security|security, international|international security|counterterror|insurgen|intelligence service/i],
  ['Conflict & Peace', 'Politics & Government', /\bpeace\b|peace-?building|conflict (resolution|management)|civil war|ethnic conflict|political violence|arab-israeli conflict/i],
  ['Development', 'Politics & Government', /economic development|developing countries|development studies|resource curse|foreign aid|poverty/i],
  ['Human Rights', 'Politics & Government', /human rights|civil rights/i],
  ['International Law', 'Law', /international law|law of nations|public international law/i],
  // Modern History went (2026-12-01b): on 97 books it told nothing; the periods say when.
  ['Colonialism & Empire', 'History', /coloni[sz]|imperialis|\bempires?\b|decoloni/i],
  ['Revolutions', 'History', /\brevolutions?\b(?! in (science|technology))|arab spring/i],
  ['Islam', 'Religion', /\bislam|muslim|qur.?an|koran|wahhab|sharia/i],
  ['Christianity', 'Religion', /christian|church history|protestant|catholic|evangelical|\bbible\b|new testament/i],
  ['Judaism', 'Religion', /judaism|jewish|\bjews\b|torah|talmud/i],
  ['Buddhism', 'Religion', /buddhis/i],
  ['Hinduism', 'Religion', /hindu/i],
  ['Religion & Politics', 'Religion', /religion and politics|political (islam|theology)|islamism|religious (right|nationalism|fundamentalism)|church and state/i],
  // The agreed vocabulary (2026-12-01b): Philosophy, Economics and Law get topics of their own.
  ['Philosophers', 'Philosophy', /\bphilosophers\b/i],
  ['Ethics', 'Philosophy', /\bethics\b|moral philosophy/i],
  ['Movements & Ideas', 'Philosophy', /existentialism|humanism|utopia|stoicism|pragmatism/i],
  ['Economic Theory', 'Economics & Business', /economic theory|microeconomics|macroeconomics|neoliberalism/i],
  ['Economic History', 'Economics & Business', /economic history/i],
  ['Constitutional Law', 'Law', /constitutional law|constitutional history/i],
  ['Gender & Women', 'Society & Culture', /\bwomen\b|feminis|\bgender\b/i],
  ['Migration & Diaspora', 'Society & Culture', /emigration|immigration|migration|diaspora|refugee|exile/i],
  ['Race & Ethnicity', 'Society & Culture', /race relations|racism|\bethnicity\b|ethnic (groups|relations)|african americans/i],
  ['Social Movements', 'Society & Culture', /social movements|protest movements|\bactivism\b/i],
  ['Business & Marketing', 'Economics & Business', /marketing|advertising|branding|entrepreneur|business management|^management\b/i],
  // Forms and themes found in any genre (Time Travel: Outlander is romance, not science fiction).
  ['Time Travel', null, /time travel/i],
  ['Short Stories', null, /short stories/i],
  ['Anthology', null, /antholog/i],
  ['Classics', null, /\bclassics?\b/i],
  ['Adventure', null, /adventure (stories|fiction)|action (&|and) adventure/i],
  // Fiction across genres (2026-12-01b): a crossover is a tag, not a second genre (user: one home genre per novel).
  ['Science Fantasy', null, /science fantasy/i, { kind: 'fiction' }],
  ['Love Story', null, /love stor(y|ies)|romantic (comedy|fiction)/i, { kind: 'fiction' }],
  ['War', null, /war (stories|fiction)|military fiction/i, { kind: 'fiction' }],
  ['Coming of Age', null, /coming of age|bildungsroman/i, { kind: 'fiction' }],
  ['Novella', null, /\bnovellas?\b/i, { kind: 'fiction' }],
  // Periods (2026-12-01b): when a book is about, for any book (a historical novel's setting too).
  ['Ancient', null, /ancient (history|world|greece|rome|egypt)|antiquity|classical civili[sz]ation/i, { group: 'Period' }],
  ['Medieval', null, /medieval|middle ages/i, { group: 'Period' }],
  ['Early modern', null, /early modern|renaissance|reformation|(16th|17th|18th|sixteenth|seventeenth|eighteenth) century|enlightenment/i, { group: 'Period' }],
  ['19th century', null, /19th century|nineteenth century|victorian/i, { group: 'Period' }],
  ['20th century', null, /20th century|twentieth century|world war|cold war|interwar/i, { group: 'Period' }],
  ['Contemporary', null, /21st century|twenty-first century|post-cold war|contemporary (history|politics|world)/i, { group: 'Period' }],
  // Regions and countries (nonfiction only: a novel set in Egypt is not tagged Egypt). A country brings its region,
  // as a tag brings its genre. Countries are the ones the library has several books on (2026-12-01).
  ['Middle East & North Africa', null, /middle east|\barab (countries|states|world|spring)|\barabs?\b|north africa|maghreb|levant|persian gulf|gulf states|\bmena\b|algeri|morocc|tunisi|libya|syria|leban|jordan|yemen|saudi|kuwait|qatar|emirates|bahrain|\boman\b|kurd/i, { kind: 'nonfiction', group: 'Region' }],
  ['Europe', null, /\beurope|european union/i, { kind: 'nonfiction', group: 'Region' }],
  ['Russia & Eurasia', null, /eurasia|soviet union|former soviet|caucasus|central asia/i, { kind: 'nonfiction', group: 'Region' }],
  ['East Asia', null, /east asia|far east|korea|japan|taiwan|mongolia/i, { kind: 'nonfiction', group: 'Region' }],
  ['South Asia', null, /south asia|india|pakistan|afghanistan|bangladesh|sri lanka|nepal/i, { kind: 'nonfiction', group: 'Region' }],
  ['Southeast Asia', null, /southeast asia|south-east asia|vietnam|indonesia|thailand|burma|myanmar|philippines|malaysia|cambodia|laos/i, { kind: 'nonfiction', group: 'Region' }],
  ['Africa', null, /(?<!north )\bafrica(?!n[- ]americans?)(?!,? north)|sub-saharan/i, { kind: 'nonfiction', group: 'Region' }],
  ['Latin America', null, /latin america|south america|central america|caribbean|mexic|brazil|argentin|chile|cuba|colombia|venezuela|peru/i, { kind: 'nonfiction', group: 'Region' }],
  ['North America', null, /north america|canada/i, { kind: 'nonfiction', group: 'Region' }],
  ['United States', null, /united states|\bu\.\s?s\.(?! army)|(?<!(?:latin|south|central|north) )\bamerica'?s?\b|american (foreign|politics|history|military|presiden|cultural|revolution)/i, { kind: 'nonfiction', group: 'Country', within: 'North America' }],
  ['China', null, /\bchina\b|chinese|\bprc\b|taiwan strait|tibet/i, { kind: 'nonfiction', group: 'Country', within: 'East Asia' }],
  ['Russia', null, /\brussia|soviet|\bussr\b|kremlin/i, { kind: 'nonfiction', group: 'Country', within: 'Russia & Eurasia' }],
  ['Israel & Palestine', null, /israel|palestin|zionis|\bgaza\b|west bank/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Iraq', null, /\biraq/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Iran', null, /\biran\b|iranian|persia\b/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Egypt', null, /egypt/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['United Kingdom', null, /united kingdom|great britain|\bbritain|\bbritish\b|\bengland\b|\bscotland\b|\bnorthern ireland\b/i, { kind: 'nonfiction', group: 'Country', within: 'Europe' }],
  // More countries (2026-12-01b): those two or more of the library's books are about, each in one region.
  ['Gulf States', null, /gulf states|persian gulf|qatar|united arab emirates|\buae\b|kuwait|bahrain|\boman\b/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Lebanon', null, /leban/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Saudi Arabia', null, /saudi/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Turkey', null, /\bturkey\b|turkish|ottoman/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Syria', null, /\bsyria/i, { kind: 'nonfiction', group: 'Country', within: 'Middle East & North Africa' }],
  ['Japan', null, /japan/i, { kind: 'nonfiction', group: 'Country', within: 'East Asia' }],
  ['Korea', null, /korea/i, { kind: 'nonfiction', group: 'Country', within: 'East Asia' }],
  ['France', null, /\bfrance\b|french (revolution|history|politics)/i, { kind: 'nonfiction', group: 'Country', within: 'Europe' }],
  ['Germany', null, /\bgermany\b|german (history|politics)|\bnazi|third reich|weimar/i, { kind: 'nonfiction', group: 'Country', within: 'Europe' }],
  ['India', null, /\bindia\b/i, { kind: 'nonfiction', group: 'Country', within: 'South Asia' }],
  ['Afghanistan', null, /afghan/i, { kind: 'nonfiction', group: 'Country', within: 'South Asia' }],
  ['Vietnam', null, /vietnam/i, { kind: 'nonfiction', group: 'Country', within: 'Southeast Asia' }],
  ['Mexico', null, /mexic/i, { kind: 'nonfiction', group: 'Country', within: 'Latin America' }],
  ['South Africa', null, /south africa/i, { kind: 'nonfiction', group: 'Country', within: 'Africa' }],
];
// Old one-level names (before 2026-11-27) → what they are now, for books tagged before the split.
const RENAMED = { Mystery: 'Mystery & Crime', Crime: 'Mystery & Crime', Economics: 'Economics & Business', 'Dystopian & Post-Apocalyptic': 'Science Fiction' };
// Tags that became others (2026-12-01b): the history tags that were periods.
const TAG_RENAMED = { 'Ancient History': 'Ancient', 'Medieval History': 'Medieval' };
// Tags taken off the lists that must simply go, not be read again as words ("Modern History" read as a subject says
// History, which would move 67 books' main genre: 2026-12-01b).
const RETIRED = new Set(['Modern History']);

// Scope notes (2026-12-01b; user: strict definitions, so the classifier applies a term only where it fits). Shown in
// the lists and given to the classifier. Countries and regions say themselves.
const TAG_NOTES = {
  'Space Opera': 'Adventure across space: fleets, empires, many worlds', 'Military SF': 'Soldiers, wars and military life in a science-fiction setting',
  'Hard SF': 'Real science taken seriously and central to the story', 'Cyberpunk': 'Hackers, megacorporations, near-future cities and body tech',
  'Dystopian': 'A society that has gone wrong is the subject', 'Post-Apocalyptic': 'Life after the collapse of civilisation',
  'First Contact': 'Meeting alien intelligence is central', 'Alternate History': 'History changed at a turning point is the premise',
  'Planetary Romance': 'Adventure on one strange planet whose world is the draw (Pern, Barsoom)',
  'Epic Fantasy': 'A large invented world, a long quest or war, many characters', 'Urban Fantasy': 'Magic in a modern city', 'Grimdark': 'Brutal, morally grey fantasy',
  'Sword & Sorcery': 'Personal adventures of warriors and wizards, small in scale', 'Detective': 'An investigator solves the case', 'Police Procedural': 'Police work, step by step',
  'Cozy': 'A gentle mystery, violence off the page', 'Noir': 'Hard-boiled, cynical crime', 'Espionage': 'Spies and intelligence work', 'Techno-Thriller': 'Technology or military hardware drives the suspense',
  'Psychological': 'The suspense is in the mind: unreliable narrators, obsession',
  'Military History': 'Wars, battles, armies and how they fought', 'Cold War': 'Mainly about the Cold War (1947–1991)', 'Colonialism & Empire': 'Empires, colonial rule and its end',
  'Revolutions': 'A revolution or uprising is the subject', 'International Relations': 'Relations between states: diplomacy, foreign policy, world order',
  'Political Theory': 'Political ideas and ideologies, not one country\'s politics', 'Political Economy': 'Economic policy, trade, oil and markets as political questions (not influence or lobbying in general)', 'Security & Terrorism': 'Terrorism, insurgency, national security, intelligence',
  'Conflict & Peace': 'Wars and civil conflicts as political problems; peace-making', 'Development': 'Poverty, aid and economic development of poorer countries', 'Human Rights': 'Human and civil rights',
  'International Law': 'The law between states', 'Constitutional Law': 'Constitutions and the law of government',
  'Islam': 'Islam and Muslim societies as faith or history', 'Christianity': 'Christian faith, churches and their history', 'Judaism': 'Jewish faith, people and history',
  'Buddhism': 'Buddhist faith and history', 'Hinduism': 'Hindu faith and history', 'Religion & Politics': 'Religious movements, religious law or faith-based politics are the subject (not every book about a religious group)',
  'Philosophers': 'An introduction to one thinker', 'Ethics': 'Moral philosophy and practical ethics', 'Movements & Ideas': 'A school of thought: existentialism, humanism, utopianism',
  'Economic Theory': 'How economies work in theory', 'Economic History': 'How economies changed over time', 'Business & Marketing': 'Running businesses, management, marketing',
  'Gender & Women': 'Women\'s lives, feminism and gender', 'Migration & Diaspora': 'People moving between countries: migrants, refugees, diasporas',
  'Race & Ethnicity': 'Race, racism and ethnic groups', 'Social Movements': 'Protest and organised movements for change',
  'Time Travel': 'Travel in time is part of the plot', 'Short Stories': 'A collection of short stories', 'Anthology': 'Works by several authors',
  'Classics': 'Only a widely recognised classic, usually published more than 50 years ago', 'Adventure': 'Only when adventure is the main pull: a journey, a quest, a chase',
  'Science Fantasy': 'Science fiction and fantasy mixed so that neither alone fits', 'Love Story': 'A love story matters to the plot without being the genre',
  'War': 'War is the setting of the story', 'Coming of Age': 'Growing up is the story', 'Novella': 'A short novel or novella, often between the books of a series',
  'Ancient': 'Before about 500 CE', 'Medieval': 'About 500 to 1500', 'Early modern': 'About 1500 to 1800', '19th century': '1800 to 1914', '20th century': '1914 to 1991', 'Contemporary': 'Since 1991',
  'Gulf States': 'Kuwait, Qatar, Bahrain, the UAE and Oman',
};
const MAX_GENRES = 3, MAX_TAGS = 8;   // 8 tags since 2026-12-01 (a region and a country beside the subject tags)
// Labels that one stray subject suggests are noise ("Political science" once, "Biography" as a catalogue
// subdivision, "Classics" on a reissue): they need two mentions (a source's own name counts as three) when
// others have them (2026-11-26).
const NOISY = new Set(['Science', 'Philosophy', 'Psychology', 'Biography & Memoir', 'Art & Design', 'Fantasy', 'Reference', 'Society & Culture', 'Literary Fiction', 'Thriller', 'Adventure', 'Classics']);
const FICTION = /\bfiction\b|\bnovels?\b/i, NONFICTION = /non-?fiction/i;
const AUDIENCE = [['children', /juvenile|children'?s|picture book/i], ['young adult', /young adult|\bya\b|teen/i]];
// Shelf and reading-status labels readers give their own copies, from any source: never genres or tags.
const KIND_ONLY = /^(?:fiction|non-?fiction|general|novels?|literature (?:&|and) fiction|fiction (?:&|and) literature)$/i;
const NOISE = /^(?:to[- ]?read|currently[- ]?reading|read|owned|own|wish[- ]?list|tbr|favou?rites?|e-?books?|audio-?books?|kindle(?:[- ].*)?|.*[- ]import(?:ed)?|calibre|library|books?|default)$/i;

// ── The lists in use ──────────────────────────────────────────────
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tidyName = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
const wordsRe = words => { const w = (words || []).map(tidyName).filter(Boolean); return w.length ? new RegExp(`(?:^|\\b)(?:${w.map(esc).join('|')})(?:\\b|$)`, 'i') : null; };
let saved = null, cache = null;
function defaults() {
  return {
    genres: DEFAULT_GENRES.map(([name, kind, , note]) => ({ id: name, name, kind, note, words: [] })),
    tags: DEFAULT_TAGS.map(([name, genre, , extra]) => ({ id: name, name, genre, words: [], ...(TAG_NOTES[name] ? { note: TAG_NOTES[name] } : {}), ...(extra || {}) })),
  };
}
// A tag's extras (2026-12-01): kind 'nonfiction' / 'fiction' (only books of that kind take it), group (Region,
// Country: how the lists show it) and within (a country's region, brought with it).
const tagExtra = t => ({ ...(t.note ? { note: String(t.note).trim().slice(0, 160) } : {}), ...(['fiction', 'nonfiction'].includes(t.kind) ? { kind: t.kind } : {}), ...(t.group ? { group: tidyName(t.group).slice(0, 20) } : {}),
  ...(t.within ? { within: tidyName(t.within) } : {}) });
// The admin's lists, checked: names unique, every tag's genre on the list, kinds known.
function check(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.genres) || !Array.isArray(s.tags)) throw new Error('The lists are not readable');
  const seen = new Set();
  const uniq = name => { const k = name.toLowerCase(); if (!name) throw new Error('Every genre and tag needs a name'); if (seen.has(k)) throw new Error(`"${name}" is on the lists twice`); seen.add(k); return name; };
  const genres = s.genres.map(g => ({ id: tidyName(g.id) || tidyName(g.name), name: uniq(tidyName(g.name)), kind: g.kind === 'nonfiction' ? 'nonfiction' : 'fiction', note: String(g.note || '').trim().slice(0, 200), words: (Array.isArray(g.words) ? g.words : []).map(tidyName).filter(Boolean).slice(0, 12) }));
  if (!genres.length) throw new Error('Keep at least one genre');
  const gnames = new Set(genres.map(g => g.name));
  const tags = s.tags.map(t => ({ id: tidyName(t.id) || tidyName(t.name), name: uniq(tidyName(t.name)), genre: t.genre && gnames.has(t.genre) ? t.genre : null, words: (Array.isArray(t.words) ? t.words : []).map(tidyName).filter(Boolean).slice(0, 12) , ...tagExtra(t) }));
  const tnames = new Set(tags.map(t => t.name));
  for (const t of tags) if (t.within && !tnames.has(t.within)) delete t.within;
  return { genres, tags };
}
function setTaxonomy(s) { try { saved = s ? check(typeof s === 'string' ? JSON.parse(s) : s) : null; } catch { saved = null; } cache = null; }
function taxonomy() {
  if (cache) return cache;
  const lists = saved || defaults();
  const builtinG = new Map(DEFAULT_GENRES.map(g => [g[0], g[2]])), builtinT = new Map(DEFAULT_TAGS.map(t => [t[0], t[2]]));
  const matcher = (entry, builtin) => { const a = builtin.get(entry.id) || null, b = wordsRe(entry.words); return s => (a && a.test(s)) || (b && b.test(s)) || false; };
  const genres = lists.genres.map(g => ({ ...g, test: matcher(g, builtinG) }));
  const tags = lists.tags.map(t => ({ ...t, test: matcher(t, builtinT) }));
  const version = saved ? `${BASE_VERSION}+${crypto.createHash('sha1').update(JSON.stringify(saved)).digest('hex').slice(0, 8)}` : BASE_VERSION;
  cache = { genres, tags, version, genreOf: new Map(genres.map(g => [g.name.toLowerCase(), g])), tagOf: new Map(tags.map(t => [t.name.toLowerCase(), t])) };
  return cache;
}
const genreVersion = () => taxonomy().version;
const lists = () => { const T = taxonomy(); return { genres: T.genres.map(({ test, ...g }) => g), tags: T.tags.map(({ test, ...t }) => t), version: T.version, edited: !!saved }; };

// A genre list and a tag list made consistent: names from the lists (any case), every tag's genre on the book,
// at most 3 genres (a tag's genre is never the one dropped) and 6 tags.
function settle(genres, tags, { maxGenres = MAX_GENRES, maxTags = MAX_TAGS, kind = null } = {}) {
  const T = taxonomy();
  const g = [...new Set((genres || []).map(n => T.genreOf.get(String(n || '').toLowerCase())?.name).filter(Boolean))];
  // A book's kind: from its genres when not given. Tags for the other kind come off (a region on a novel).
  const k = kind || (g.length && g.every(n => T.genreOf.get(n.toLowerCase())?.kind === 'fiction') ? 'fiction' : g.length && g.every(n => T.genreOf.get(n.toLowerCase())?.kind === 'nonfiction') ? 'nonfiction' : null);
  let t = [...new Set((tags || []).map(n => T.tagOf.get(String(n || '').toLowerCase())).filter(x => x && !(k && x.kind && x.kind !== k)).map(x => x.name))];
  // A country brings its region (right after it), as a tag brings its genre.
  t = t.flatMap(n => { const w = T.tagOf.get(n.toLowerCase())?.within; return w && T.tagOf.has(w.toLowerCase()) && !t.includes(w) ? [n, w] : [n]; });
  t = [...new Set(t)].slice(0, maxTags);
  const parent = n => T.tagOf.get(n.toLowerCase())?.genre || null;
  for (;;) {
    const need = [...new Set(t.map(parent).filter(Boolean))];
    // The order: the genres as given, with any a tag brings added after them.
    const ordered = [...g, ...need.filter(x => !g.includes(x))];
    if (ordered.length <= maxGenres) return { genres: ordered, tags: t };
    const spare = [...ordered].reverse().find(x => !need.includes(x));
    if (spare) { g.splice(g.indexOf(spare), 1); continue; }
    t = t.slice(0, -1);   // every genre is a tag's: the last tag goes
  }
}

// Source subjects → { genres (1-3, best first), tags (up to 6), kind, audience }.
function mapSubjects(subjects, { maxGenres = MAX_GENRES, maxTags = MAX_TAGS } = {}) {
  const T = taxonomy();
  const gh = new Map(), th = new Map();
  let fiction = 0, nonfiction = 0, audience = null;
  const add = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
  for (const raw of subjects || []) {
    const s = String(raw || '').trim();
    if (!s || NOISE.test(s)) continue;
    // "Fiction", "Nonfiction", "General": they say the kind, nothing more.
    if (KIND_ONLY.test(s)) { if (NONFICTION.test(s)) nonfiction++; else if (FICTION.test(s)) fiction++; continue; }
    // A name on the lists, as it is ("Epic fantasy", or a book's own genres read back): counts as three.
    const ng = T.genreOf.get(s.toLowerCase()), nt = T.tagOf.get(s.toLowerCase());
    const old = RENAMED[s] && T.genreOf.get(RENAMED[s].toLowerCase());
    const oldT = TAG_RENAMED[s] && T.tagOf.get(TAG_RENAMED[s].toLowerCase());
    if (ng || nt || old || oldT) { if (ng) add(gh, ng.name, 3); if (nt) add(th, nt.name, 3); if (old) add(gh, old.name, 3); if (oldT) add(th, oldT.name, 3); continue; }
    if (NONFICTION.test(s)) nonfiction++; else if (FICTION.test(s)) fiction++;
    for (const [a, re] of AUDIENCE) if (!audience && re.test(s)) audience = a;
    // A bookshop's combined shelf ("Science Fiction & Fantasy") says science fiction, not fantasy too.
    const combined = /science[ -]?fiction/i.test(s) && /fantasy/i.test(s) && !/fantasy fiction|epic fantasy|urban fantasy/i.test(s);
    for (const g of T.genres) if (g.test(s) && !(combined && g.name === 'Fantasy')) add(gh, g.name, 1);
    for (const t of T.tags) if (t.test(s)) add(th, t.name, 1);
  }
  if ([...gh.values(), ...th.values()].some(n => n >= 2)) {
    for (const [k, n] of [...gh]) if (n < 2 && NOISY.has(k)) gh.delete(k);
    for (const [k, n] of [...th]) if (n < 2 && NOISY.has(k)) th.delete(k);
  }
  // A tag brings its genre with it, as strongly as it was named.
  const parentOf = n => T.tagOf.get(n.toLowerCase())?.genre || null;
  for (const [t, n] of th) { const p = parentOf(t); if (p) gh.set(p, Math.max(gh.get(p) || 0, n)); }
  const kindOf = name => T.genreOf.get(name.toLowerCase())?.kind;
  // Fiction and nonfiction genres do not mix: the side with more evidence wins.
  const sum = k => [...gh].filter(([n]) => kindOf(n) === k).reduce((s, [, c]) => s + c, 0);
  const fic = sum('fiction') + fiction, non = sum('nonfiction') + nonfiction;
  const kind = fic || non ? (fic >= non ? 'fiction' : 'nonfiction') : null;
  const genres = [...gh].filter(([n]) => !kind || kindOf(n) === kind).sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, maxGenres);
  // Tags of the genres the book has (a stray "Space Opera" does not put a romance on the science-fiction shelf).
  const tags = [...th].filter(([n]) => { const p = parentOf(n); return !p || genres.includes(p); }).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const out = settle(genres, tags, { maxGenres, maxTags, kind });
  return { ...out, kind, audience: audience || (kind ? 'adult' : null) };
}

// A book's labels on the current lists (after the split, or after an admin renamed or removed a name).
// renames: { old name: new name } from the edit; old one-level names are converted too. Anything off the lists is dropped.
function relabel(genres, tags, renames = {}) {
  const T = taxonomy();
  const g = [], t = [];
  for (const raw of [...(genres || []), ...(tags || [])]) {
    const n = renames[raw] ?? raw;
    if (!n) continue;
    const k = String(n).toLowerCase();
    if (T.tagOf.has(k)) t.push(T.tagOf.get(k).name);
    else if (T.genreOf.has(k)) g.push(T.genreOf.get(k).name);
    else if (RENAMED[n] && T.genreOf.has(RENAMED[n].toLowerCase())) g.push(RENAMED[n]);
    else if (TAG_RENAMED[n] && T.tagOf.has(TAG_RENAMED[n].toLowerCase())) t.push(TAG_RENAMED[n]);
  }
  // "Dystopian & Post-Apocalyptic" said both; the tags it named come back from the subjects on the next lookup.
  return settle(g, t);
}

// A rename map from the old lists to new ones (same id, new name) and the names that went.
function changesBetween(before, after) {
  const renames = {};
  const byId = new Map([...after.genres, ...after.tags].map(x => [x.id, x.name]));
  for (const x of [...before.genres, ...before.tags]) {
    const now = byId.get(x.id);
    if (now === undefined) renames[x.name] = null; else if (now !== x.name) renames[x.name] = now;
  }
  return renames;
}

// ── Changing the lists (Manage library › Genres, and a new tag accepted from a review) ──
// Saves them, and puts every book on them: renamed names follow, removed ones go. Books whose genres came from
// the sources or the files are mapped again from their labels (so a genre that became a tag moves); genres an
// admin set keep what they were, converted. → the number of books changed
function relabelBooks(db, renames = {}) {
  const rows = db.prepare('SELECT id, genres, tags, field_sources FROM books').all();
  const up = db.prepare('UPDATE books SET genres = ?, tags = ? WHERE id = ?');
  const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      const g = parse(r.genres, []), t = parse(r.tags, []), src = parse(r.field_sources, {});
      const ren = x => (x in renames ? renames[x] : x);
      const labels = [...g, ...t].map(ren).filter(x => x && !RETIRED.has(x));
      const out = src.genres === 'edit' || src.tags === 'edit' ? relabel(labels, []) : mapSubjects(labels);
      if (JSON.stringify(out.genres) !== JSON.stringify(g) || JSON.stringify(out.tags) !== JSON.stringify(t)) { up.run(JSON.stringify(out.genres), JSON.stringify(out.tags), r.id); n++; }
    }
  })();
  return n;
}
function saveLists(db, setSetting, next) {
  const before = lists(), checked = check(next);
  const renames = changesBetween(before, checked);
  // Back to the built-in lists when they are the same again.
  const same = JSON.stringify(checked) === JSON.stringify(check(defaults()));
  setSetting('books_taxonomy', same ? '' : JSON.stringify(checked));
  setTaxonomy(same ? null : checked);
  const changed = relabelBooks(db, renames);
  setSetting('books_taxonomy_applied', genreVersion());
  return { changed, version: genreVersion() };
}
// At start: the saved lists, and books put on them once after the lists changed (the 2026-11-27 split too).
function initTaxonomy(db, getSetting, setSetting) {
  setTaxonomy(getSetting('books_taxonomy') || null);
  if (getSetting('books_taxonomy_applied') === genreVersion()) return 0;
  const n = relabelBooks(db);
  setSetting('books_taxonomy_applied', genreVersion());
  return n;
}

// ── Once (2026-12-01): the new nonfiction tags put on the books the words already show ──
// The new tags (regions, countries, religions, topics) are added to nonfiction books whose title or subtitle names
// them, or which two of their matched records' subjects name; nothing is taken off, and tags an admin edited are left
// alone. The AI review of nonfiction (Manage library › Genres › Retag nonfiction, on a click) decides the final tags.
// → { tagged }
const NEW_TAGS_2026_12 = new Set(['Political Economy', 'Security & Terrorism', 'Conflict & Peace', 'Development', 'Human Rights', 'International Law', 'Modern History',
  'Colonialism & Empire', 'Revolutions', 'Islam', 'Christianity', 'Judaism', 'Buddhism', 'Hinduism', 'Gender & Women', 'Migration & Diaspora', 'Race & Ethnicity',
  'Business & Marketing', 'Middle East & North Africa', 'Europe', 'Russia & Eurasia', 'East Asia', 'South Asia', 'Southeast Asia', 'Africa', 'Latin America', 'North America',
  'United States', 'China', 'Russia', 'Israel & Palestine', 'Iraq', 'Iran', 'Egypt', 'United Kingdom']);
function newTagsFor(texts, subjects) {
  const T = taxonomy(), score = new Map();
  for (const t of T.tags) {
    if (!NEW_TAGS_2026_12.has(t.id)) continue;
    let n = texts.some(x => x && t.test(x)) ? 3 : 0;
    n += new Set(subjects.filter(x => t.test(x)).map(x => x.toLowerCase())).size;
    if (n >= 2) score.set(t.name, n);
  }
  return [...score].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}
function nonfictionTagsOnce(db, getSetting, setSetting, logger = null) {
  const KEY = 'books_tags_2026_12';
  if (getSetting(KEY) === '1') return null;
  const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
  const subjectsOf = id => { try { return db.prepare('SELECT data FROM book_candidates WHERE book_id = ? AND score >= 0.9').all(id).flatMap(r => parse(r.data, {}).subjects || []).map(String); } catch { return []; } };
  const up = db.prepare('UPDATE books SET genres = ?, tags = ? WHERE id = ?');
  let tagged = 0;
  db.transaction(() => {
    for (const b of db.prepare("SELECT id, title, subtitle, genres, tags, kind, locked, field_sources FROM books WHERE kind = 'nonfiction'").all()) {
      const locked = parse(b.locked, []), src = parse(b.field_sources, {});
      if (locked.includes('tags') || src.tags === 'edit') continue;
      const add = newTagsFor([b.title, b.subtitle], subjectsOf(b.id));
      if (!add.length) continue;
      const oldG = parse(b.genres, []), oldT = parse(b.tags, []);
      const out = settle(oldG, [...oldT, ...add], { kind: 'nonfiction' });
      if (locked.includes('genres') || src.genres === 'edit') out.genres = oldG;
      if (JSON.stringify(out.tags) !== JSON.stringify(oldT) || JSON.stringify(out.genres) !== JSON.stringify(oldG)) { up.run(JSON.stringify(out.genres), JSON.stringify(out.tags), b.id); tagged++; }
    }
  })();
  setSetting(KEY, '1');
  logger?.info?.('books', 'New nonfiction tags put on books from their titles and subjects', { tagged });
  return { tagged };
}

// The old flat list's shape [name, kind, re] for callers that list genres (kept: name and kind).
const GENRES = DEFAULT_GENRES.map(([name, kind, re]) => [name, kind, re]);
const GENRE_VERSION = BASE_VERSION;

module.exports = { nonfictionTagsOnce, newTagsFor, relabelBooks, saveLists, initTaxonomy, GENRES, GENRE_VERSION, DEFAULT_GENRES, DEFAULT_TAGS, MAX_GENRES, MAX_TAGS, mapSubjects, settle, relabel, changesBetween, taxonomy, lists, genreVersion, setTaxonomy, check, defaults };
