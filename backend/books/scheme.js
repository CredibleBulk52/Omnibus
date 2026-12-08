'use strict';
// ─── Books: the Omnibus scheme (2026-12-01; claude/BOOKS_METADATA_PLAN.md, "Revised scheme") ───
// The user's revision: standard bookstore subjects; one home and at most one second subject or genre that earns its
// place (a reader browsing it would expect the book there); Regional Studies and the young-adult and children's views
// as second copies across every subject; sub-topics that belong to one subject only. Science fiction and fantasy never
// pair: a book that mixes them keeps one home and the tag Science Fantasy.
// For now only the classifier's trial uses this scheme; the live genres and pages change when answers are applied.
const G = require('./genres');

// ── Fiction ──
const FICTION = [
  ['Science Fiction', 'Futures, space, science and technology; strange worlds explained by science (bred dragons on a colony world are science fiction)',
    ['Space Opera', 'Military SF', 'Hard SF', 'Cyberpunk', 'Dystopian', 'Post-Apocalyptic', 'First Contact', 'Alternate History', 'Planetary Romance']],
  ['Fantasy', 'Magic and invented worlds, where the impossible is not explained by science', ['Epic Fantasy', 'Urban Fantasy', 'Grimdark', 'Sword & Sorcery']],
  ['Horror', 'Fear, the supernatural, dread as the point of the book', []],
  ['Mystery & Crime', 'A crime or puzzle, and those who solve or commit it', ['Detective', 'Police Procedural', 'Cozy', 'Noir']],
  ['Thriller', 'Suspense, danger, espionage', ['Espionage', 'Techno-Thriller', 'Psychological']],
  ['Romance', 'The love story is the main plot', []],
  ['Historical Fiction', 'Set in a real past that is the main draw', []],
  ['Literary Fiction', 'Character- and style-driven novels that fit no genre above', []],
  ['Humor', 'Comic novels and satire', []],
  ['Poetry', 'Poems: collections, long poems, verse', []],
  ['Drama', 'Plays written for the stage or screen', []],
];
// Tags for any fiction genre (strict notes in genres.js TAG_NOTES); form tags are decided for each book, never a series.
const FICTION_ANY = ['Science Fantasy', 'Love Story', 'War', 'Coming of Age', 'Adventure', 'Classics', 'Time Travel'];
const FORMS = ['Novella', 'Short Stories', 'Anthology'];
const NEVER_PAIR = [['Science Fiction', 'Fantasy']];
// Fiction takes a period only when it is set in a real past.
const PERIOD_GENRES = new Set(['Historical Fiction', 'Literary Fiction']);

// ── Non-fiction: 17 subjects, each with its shelves (one per book) and filters (topics of that subject only) ──
const PERIODS = ['Ancient', 'Medieval', 'Early modern', '19th century', '20th century', 'Contemporary'];
// Society's topics, also allowed on History without a second subject (2026-12-01: Impossible Exodus lost Migration & Diaspora).
const SOCIAL = ['Human Rights', 'Gender & Women', 'Migration & Diaspora', 'Race & Ethnicity', 'Social Movements'];
const SUBJECTS = [
  ['History', 'Past events, eras, civilisations and historical figures', ['Surveys', ...PERIODS], ['Military History', 'Colonialism & Empire', 'Revolutions', 'Cold War', ...SOCIAL]],
  ['Science, Technology and Nature', 'Natural sciences, technology and the natural world', ['Natural Sciences', 'Technology & Computing', 'Environment & Climate'], []],
  ['Politics and Social Sciences', 'Government, international relations, law, society and psychology',
    ['International Relations', 'Political Theory', 'Security & Conflict', 'Law', 'Government & Institutions', 'Society', 'Psychology'],
    ['Human Rights', 'International Law', 'Constitutional Law', 'Terrorism', 'Gender & Women', 'Migration & Diaspora', 'Race & Ethnicity', 'Social Movements']],
  ['Business and Economics', 'Markets, finance, management and economic theory', ['Economic Theory', 'Economic History', 'Political Economy & Development', 'Business & Marketing'], []],
  ['Philosophy and Religion', 'Ethics, logic, metaphysics, theology and spiritual traditions',
    ['Philosophers', 'Ethics', 'Movements & Ideas', 'Islam', 'Christianity', 'Judaism', 'Other traditions', 'Comparative Religion', 'Religion & Politics'], []],
  ['Arts, Culture and Humanities', 'Visual arts, music, literature, language and cultural criticism', ['Visual Arts', 'Literature & Language'], []],
  ['Biography and Autobiography', 'A whole life: told by another author (biography) or by the subject from childhood on (autobiography)', [], []],
  ['Memoir', 'The author\'s own account of one part of their life: years in office, a war, a journey, an illness (a statesman\'s memoir of their years in office is Memoir)', [], []],
  ['Journalism and True Crime', 'Real-world reporting, investigation and true crime', [], []],
  ['Travel Writing', 'Journeys, places and cultures; travel guides', [], []],
  ['Essays', 'Collections of essays and reflections', [], []],
  ['Self-Help and Personal Development', 'Habits, productivity, mindset and personal growth', [], []],
  ['Health and Wellness', 'Fitness, nutrition, medicine and mental well-being', [], []],
  ['How-To, Crafts and Hobbies', 'Practical skills, DIY and pastimes', [], []],
  ['Food and Drink', 'Cookbooks, culinary history and drinks', [], []],
  ['Parenting and Relationships', 'Family life, raising children and relationships', [], []],
  ['Reference', 'Dictionaries, handbooks and guides to look things up in', [], []],
];
const SHELF_NOTES = {
  'Surveys': 'A history across several periods: a whole country, people or theme over the centuries (A Concise History of Russia)',
  'International Relations': 'Relations between states: diplomacy, foreign policy, world order', 'Political Theory': 'Political ideas and ideologies',
  'Security & Conflict': 'War, terrorism, insurgency and peace-making as political problems', 'Law': 'Legal systems, international and constitutional law',
  'Government & Institutions': 'How one country or bloc is governed: parties, elections, constitutions', 'Society': 'Sociology and anthropology: gender, migration, race, movements',
  'Psychology': 'The mind and behaviour (self-help goes to its own subject)', 'Economic Theory': 'How economies work in theory', 'Economic History': 'How economies changed over time',
  'Political Economy & Development': 'Economic policy, trade, oil and markets as political questions; poverty and development', 'Business & Marketing': 'Running businesses, management, marketing',
  'Philosophers': 'An introduction to one thinker', 'Ethics': 'Moral philosophy and practical ethics', 'Movements & Ideas': 'A school of thought: existentialism, humanism, utopianism',
  'Other traditions': 'Buddhism, Hinduism and other faiths',
  'Comparative Religion': 'Religion as a whole, several faiths side by side, interfaith relations, religion and science (2026-12-02)', 'Religion & Politics': 'Religious movements, religious law or faith-based politics are the subject',
  'Natural Sciences': 'Physics, biology, chemistry, astronomy, mathematics', 'Technology & Computing': 'Engineering, computing, AI and the internet', 'Environment & Climate': 'Ecology, climate and the natural world',
  'Visual Arts': 'Painting, prints, photography, architecture and design', 'Literature & Language': 'Writing about literature and language',
  'Terrorism': 'Terrorism and counter-terrorism', 'Military History': 'Wars, battles and armies', 'Colonialism & Empire': 'Empires, colonial rule and its end', 'Revolutions': 'A revolution or uprising is the subject',
  'Cold War': 'Mainly about the Cold War (1947–1991)',
};
// Today's genres → the subjects (until the classifier has answered, and for the call numbers' mapping).
const FROM_GENRE = {
  History: 'History', Science: 'Science, Technology and Nature', Technology: 'Science, Technology and Nature', 'Nature & Environment': 'Science, Technology and Nature',
  'Politics & Government': 'Politics and Social Sciences', Law: 'Politics and Social Sciences', 'Society & Culture': 'Politics and Social Sciences', Psychology: 'Politics and Social Sciences',
  'Economics & Business': 'Business and Economics', Philosophy: 'Philosophy and Religion', Religion: 'Philosophy and Religion', 'Art & Design': 'Arts, Culture and Humanities',
  'Biography & Memoir': 'Biography and Autobiography', Travel: 'Travel Writing', 'Self-Help': 'Self-Help and Personal Development', Reference: 'Reference',
};

// ── Places (Regional Studies: a book joins its main place's region, and a second place's only for a book about two) ──
function places() {
  const T = G.taxonomy();
  const regions = T.tags.filter(t => t.group === 'Region').map(t => t.name);
  const countries = T.tags.filter(t => t.group === 'Country').map(t => ({ name: t.name, region: t.within }));
  return { regions, countries };
}
function regionOf(place) {
  if (!place) return null;
  const { regions, countries } = places();
  const r = regions.find(x => x.toLowerCase() === String(place).toLowerCase());
  return r || countries.find(c => c.name.toLowerCase() === String(place).toLowerCase())?.region || null;
}
const AUDIENCE_VIEWS = { 'young adult': 'Young Adult', children: 'Children\'s' };

// ── Call numbers → subject (a check on the classifier; a disagreement is flagged, not decided) ──
function lccSubject(c) {
  if (!c) return null;
  const a = c.cls, f = a[0], n = c.num;
  if (f === 'B') return a === 'BF' ? 'Politics and Social Sciences' : 'Philosophy and Religion';
  if (f === 'C' || f === 'D' || f === 'E' || f === 'F') return 'History';
  if (['HB', 'HC', 'HD', 'HE', 'HF', 'HG', 'HJ'].includes(a)) return 'Business and Economics';
  if (f === 'H' || f === 'J' || f === 'K' || f === 'L' || f === 'U' || f === 'V' || a === 'GN' || a === 'GT') return 'Politics and Social Sciences';
  if (a === 'TX' && n >= 641 && n <= 840) return 'Food and Drink';
  if (f === 'Q' || f === 'S' || f === 'T' || a === 'GB' || a === 'GE') return 'Science, Technology and Nature';
  if (f === 'R') return 'Health and Wellness';
  if (f === 'M' || f === 'N' || f === 'P') return 'Arts, Culture and Humanities';
  if (a === 'G' || a === 'GV') return a === 'GV' ? 'How-To, Crafts and Hobbies' : 'Travel Writing';
  if (f === 'Z' || f === 'A') return 'Reference';
  return null;
}

// ── Terms an admin added from the classifier's suggestions (2026-12-05; genres.js setAdded keeps the lists in step).
// The scheme's arrays are changed in place, so every reader of FICTION, FICTION_ANY, SUBJECTS and SHELF_NOTES sees them.
const clone = x => JSON.parse(JSON.stringify(x));
const BASE = { FICTION: clone(FICTION), FICTION_ANY: FICTION_ANY.slice(), SUBJECTS: clone(SUBJECTS), SHELF_NOTES: { ...SHELF_NOTES } };
const ADD_AS = ['subject', 'shelf', 'topic', 'tag', 'any'];
function setAdded(list) {
  const add = (Array.isArray(list) ? list : []).filter(a => a && a.term && ADD_AS.includes(a.as));
  FICTION.splice(0, FICTION.length, ...clone(BASE.FICTION));
  FICTION_ANY.splice(0, FICTION_ANY.length, ...BASE.FICTION_ANY);
  SUBJECTS.splice(0, SUBJECTS.length, ...clone(BASE.SUBJECTS));
  for (const k of Object.keys(SHELF_NOTES)) if (!(k in BASE.SHELF_NOTES)) delete SHELF_NOTES[k];
  for (const a of add) {
    const into = list2 => list2.find(x => x[0] === a.parent);
    if (a.as === 'subject') SUBJECTS.push([a.term, String(a.note || ''), [], []]);
    else if (a.as === 'shelf' && into(SUBJECTS)) into(SUBJECTS)[2].push(a.term);
    else if (a.as === 'topic' && into(SUBJECTS)) into(SUBJECTS)[3].push(a.term);
    else if (a.as === 'tag' && into(FICTION)) into(FICTION)[2].push(a.term);
    else if (a.as === 'any') FICTION_ANY.push(a.term);
    // A former topic or any-genre tag made a shelf or sub-genre (2026-12-08, Grow the scheme) leaves those lists.
    if (a.as === 'shelf' || a.as === 'tag') {
      const k = a.term.toLowerCase();
      for (const x of SUBJECTS) x[3] = x[3].filter(t => t.toLowerCase() !== k);
      FICTION_ANY.splice(0, FICTION_ANY.length, ...FICTION_ANY.filter(t => t.toLowerCase() !== k));
    }
    if (a.note && a.as !== 'subject') SHELF_NOTES[a.term] = String(a.note).slice(0, 160);
  }
  G.setAdded(add);
}

// ── Look-ups ──
const fiction = name => FICTION.find(g => g[0].toLowerCase() === String(name || '').trim().toLowerCase()) || null;
const subject = name => SUBJECTS.find(s => s[0].toLowerCase() === String(name || '').trim().toLowerCase()) || null;
const named = (list, n) => list.find(x => x.toLowerCase() === String(n || '').trim().toLowerCase()) || null;
const neverPair = (a, b) => NEVER_PAIR.some(([x, y]) => (a === x && b === y) || (a === y && b === x));

// The scheme as the classifier reads it (version 7, 2026-12-07; claude/BOOKS_TAGGING_V2.md): genres and their
// sub-genres, subjects and their shelves, periods and places. Topics and the any-genre fiction tags are additional
// tags now (classifier.js lists the ones in use).
function vocabulary() {
  const T = G.taxonomy(), note = n => T.tagOf.get(n.toLowerCase())?.note || SHELF_NOTES[n] || '';
  const withNote = n => (note(n) ? `${n} (${note(n)})` : n);
  const { regions, countries } = places();
  const lines = ['FICTION genres (a genre, and at most one second genre that earns its place; Science Fiction and Fantasy never together):'];
  for (const [g, n, subs] of FICTION) lines.push(`- ${g} — ${n}${subs.length ? `\n    sub-genres: ${subs.map(withNote).join('; ')}` : ''}`);
  lines.push(`Sub-genre for Science Fiction or Fantasy: ${withNote('Science Fantasy')}`);
  lines.push(`Fiction periods (only for a story set in a real past): ${PERIODS.map(withNote).join('; ')}`);
  lines.push('', 'NON-FICTION subjects (a subject with 1 to 3 of its shelves, and at most one second subject that earns its place):');
  for (const [s, n, shelves] of SUBJECTS) {
    lines.push(`- ${s} — ${n}`);
    if (shelves.length) lines.push(`    shelves: ${shelves.map(withNote).join('; ')}`);
  }
  lines.push('', `Places — regions: ${regions.join(', ')}`, `Countries (region in brackets): ${countries.map(c => `${c.name} [${c.region}]`).join(', ')}`);
  return lines.join('\n');
}

module.exports = { setAdded, ADD_AS, SOCIAL, FICTION, FICTION_ANY, FORMS, PERIODS, PERIOD_GENRES, SUBJECTS, FROM_GENRE, AUDIENCE_VIEWS, SHELF_NOTES, places, regionOf, lccSubject, fiction, subject, named, neverPair, vocabulary };
