'use strict';
// A followed list keeps one record a book (followEditions.js, 2026-12-02): the user's own case, The Hollows.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extras, usualReaders } = require('./followEditions');
const { looksForeign } = require('./language');

let next = 1;
const by = (author, title, position, readers, releaseDate = '2005-01-01') => ({ sourceId: String(next++), title, position, readers, releaseDate, authors: [{ name: author, role: 'author' }] });
const kh = (...a) => by('Kim Harrison', ...a);
const hollows = () => [
  kh('The Turn: The Hollows Begins with Death', 0.1, 400, '2017-02-07'), kh('Blood Work: An Original Hollows Graphic Novel', 0.2, 150, '2011-07-12'),
  kh('Blood Crime', 0.3, 90, '2012-10-30'), kh('Blutmagie', 0.5, 2, null),
  kh('Dead Witch Walking', 1, 9000, '2004-01-01'), kh('Bruja mala nunca muere', 1, 6, '2004-04-01'), kh('Il bacio di mezzanotte', 1, 4, '2004-04-01'),
  kh('Bruxa e Detetive', 2, 3, '2005-01-25'), kh('The Good, the Bad, and the Undead', 2, 6000, '2005-01-25'), by('Lisa Unger', 'Gnade Deiner Seele', 2, 40, '2011-01-01'),
  kh('Every Which Way But Dead', 3, 5000), kh('A Fistful of Charms', 4, 4500), kh('For a Few Demons More', 5, 4200), kh('The Outlaw Demon Wails', 6, 4000),
  by('John Skipp', 'Demons: Encounters with the Devil and His Minions, Fallen Angels, and the Possessed', 6.1, 60),
  kh('White Witch, Black Curse', 7, 3800), kh('White Witch, Black Curse: Library Edition', 7, 5),
  kh('The Witch With No Name', 13, 2500, '2014-01-01'),
  kh('The Witch with No Name: A Witchy Urban Fantasy with a Twist of Mystery, Perfect for Fall Spooky Season 2024, Follow Rachel Morgan on Her Perilous Journey to Save the World', 13, 30, '2014-01-01'),
  kh('Demons of Good and Evil', 17, 0, '2099-06-01'),
];
const named = (hits, opts) => Object.fromEntries([...extras(hits, { kind: 'series', since: '2026-12-01', ...opts })].map(([h, why]) => [h.title, why]));

test('The Hollows: translations, another edition, a selling-line title and another author\'s book are extras; the series\' books stay', () => {
  const hits = hollows(), marks = named(hits);
  assert.deepEqual(hits.filter(h => !marks[h.title]).map(h => `#${h.position} ${h.title}`), [
    '#0.1 The Turn: The Hollows Begins with Death', '#0.2 Blood Work: An Original Hollows Graphic Novel', '#0.3 Blood Crime',
    '#1 Dead Witch Walking', '#2 The Good, the Bad, and the Undead', '#3 Every Which Way But Dead', '#4 A Fistful of Charms', '#5 For a Few Demons More',
    '#6 The Outlaw Demon Wails', '#7 White Witch, Black Curse', '#13 The Witch With No Name', '#17 Demons of Good and Evil']);
  assert.equal(marks['Bruja mala nunca muere'], 'Other-language title');
  assert.equal(marks['Il bacio di mezzanotte'], 'Other-language title');
  assert.equal(marks['Bruxa e Detetive'], 'Other edition or translation');        // the title cannot be read as another language; its number can
  assert.equal(marks['Gnade Deiner Seele'], 'Not by the series’ author');
  assert.match(marks['Demons: Encounters with the Devil and His Minions, Fallen Angels, and the Possessed'], /Not by the series/);
  assert.equal(marks['White Witch, Black Curse: Library Edition'], 'Another edition');
  assert.equal(Object.entries(marks).find(([t]) => t.startsWith('The Witch with No Name:'))[1], 'Another edition');
  assert.equal(marks.Blutmagie, 'Little-read record');                              // alone at its number, unreadable, hardly read, undated
  // The usual readers are those of the series' books (the better-read half of the numbers), not of everything listed.
  assert.equal(usualReaders(hits, 'series'), 4500);
});

test('without reader counts the list still tells: same title, edition words, another language at a taken number, another author', () => {
  const hits = hollows().map(h => ({ ...h, readers: null })), marks = named(hits);
  for (const t of ['Bruja mala nunca muere', 'Il bacio di mezzanotte', 'Gnade Deiner Seele', 'White Witch, Black Curse: Library Edition']) assert.ok(marks[t], t);
  assert.ok(Object.keys(marks).some(t => t.startsWith('The Witch with No Name:')));
  // Not told without readers: a translation whose title cannot be read, and a record alone at its number.
  for (const t of ['Bruxa e Detetive', 'Blutmagie', 'Dead Witch Walking', 'The Good, the Bad, and the Undead', 'White Witch, Black Curse', 'The Witch With No Name']) assert.equal(marks[t], undefined, t);
});

test('what is not an extra: two well-read stories at one number, a subtitled book of its own, a little-read new book, a co-written series', () => {
  const two = [kh('One', 1, 900), kh('Two', 2, 800), kh('Three', 3, 700), kh('A Story', 1.5, 300), kh('Another Story', 1.5, 250)];
  assert.deepEqual(named(two), {});
  // The same words before a subtitle, but its own number, date and no edition words: its own book.
  const own = [kh('Hollows', 1, 900, '2001-01-01'), kh('Hollows: The Return', 2, 800, '2003-01-01'), kh('Three', 3, 700)];
  assert.deepEqual(named(own), {});
  // A book just out (dated since the follow began) has no readers yet.
  const fresh = [kh('One', 1, 9000), kh('Two', 2, 8000), kh('Three', 3, 7000), kh('Four', 4, 1, '2026-12-15')];
  assert.deepEqual(named(fresh), {});
  // No author writes most of the series: the author rule says nothing.
  const shared = [by('A', 'One', 1, 900), by('B', 'Two', 2, 800), by('C', 'Three', 3, 700)];
  assert.deepEqual(named(shared), {});
  // A record already an extra by itself (a box set) is left to that reason, and is not the book at its number.
  const boxed = [kh('One', 1, 900), kh('One Box Set', 1, 5000), kh('Two', 2, 800), kh('Three', 3, 700)];
  assert.deepEqual(named(boxed, { skip: h => /Box Set/.test(h.title) }), {});
});

test('an author\'s list: the same book twice is one, by title; the series rules stay out', () => {
  const hits = [kh('Dead Witch Walking', null, 9000), kh('Dead Witch Walking', null, 3), kh('The Witch With No Name', null, 2500, '2014-01-01'),
    kh('The Witch with No Name: A Witchy Urban Fantasy with a Twist of Mystery, Perfect for Fall Spooky Season 2024', null, 30, '2014-01-01'),
    kh('Bruja mala nunca muere', null, 6), by('Someone Else', 'Shared Anthology', null, 50)];
  const marks = Object.fromEntries([...extras(hits, { kind: 'author' })].map(([h, why]) => [`${h.title.slice(0, 24)}|${h.readers}`, why]));
  assert.deepEqual(marks, { 'Dead Witch Walking|3': 'Another edition', 'The Witch with No Name: |30': 'Another edition',
    'Bruja mala nunca muere|6': 'Other-language title' });
});

test('Chronicles of Nick: the series\' name as a subtitle is the same book; a one-word Polish title reads as another language', () => {
  const sk = (...a) => by('Sherrilyn Kenyon', ...a);
  const nick = () => [sk('Nieskończoność', 1, 4, '2010-05-25'), sk('Invincible', 2, 3000, '2011-03-22'), sk('Infamous', 3, 2800, '2012-01-01'), sk('Inferno', 4, 2500, '2013-01-01'),
    sk('Illusion', 5, 2300, '2014-04-01'), sk('Instinct', 6, 2000, '2015-01-01'), sk('Invision', 7, 1800, '2016-01-01'), sk('Invision: Chronicles of Nick', 7, 900, '2016-05-03'), sk('Intensity', 8, 1500, '2017-01-01')];
  const marks = named(nick(), { name: 'Chronicles of Nick' });
  assert.equal(marks['Invision: Chronicles of Nick'], 'Another edition');
  assert.equal(marks.Invision, undefined);
  assert.equal(looksForeign('Nieskończoność'), true);
  assert.equal(marks['Nieskończoność'], 'Little-read record');   // (downloadMonitoring names it Other-language title first: it reads the title before the list)
  // With no number on the second record, the series' name as its subtitle still tells.
  const loose = nick().map(h => (h.title.startsWith('Invision:') ? { ...h, position: null } : h));
  assert.equal(named(loose, { name: 'Chronicles of Nick' })['Invision: Chronicles of Nick'], 'Another edition');
  // The same record well read is the series' book one under a translated title: it stays.
  const read = nick().map(h => (h.position === 1 ? { ...h, readers: 5000 } : h));
  assert.equal(named(read, { name: 'Chronicles of Nick' })['Nieskończoność'], undefined);
});

test('Shadows of Fire: a working title\'s record at the book\'s whole number gives way to the book', () => {
  const sk = (title, position, readers, releaseDate, coverUrl = null) => ({ ...by('Sherrilyn Kenyon', title, position, readers, releaseDate), coverUrl });
  const list = readers => [sk('Sabotage', 1, 300, '2023-01-01', 'c1'), sk('Last Christmas: A Shadow of Fire Holiday Novella', 1.5, 80, '2023-01-01', 'c2'),
    sk('Will of Iron', 2, readers[0], '2023-01-01'), sk('Savage', 2, readers[1], '2024-06-25'), sk('Simi', 3, 120, '2025-02-25', 'c3'), sk('Sanctify', 4, 60, '2025-08-31', 'c4')];
  // Read alike, or not counted at all: the record with a day for its date is the book.
  for (const readers of [[70, 60], [60, 70], [null, null], [0, 0]]) assert.deepEqual(named(list(readers), { name: 'Shadows of Fire' }), { 'Will of Iron': 'Other record at this number' }, String(readers));
  // Far more read than the other: the readers decide, whatever the dates.
  assert.deepEqual(named(list([5, 400]), { name: 'Shadows of Fire' }), { 'Will of Iron': 'Other edition or translation' });
  // A jacket counts before the date.
  const jacket = list([70, 60]).map(h => (h.title === 'Will of Iron' ? { ...h, coverUrl: 'c' } : h));
  assert.deepEqual(named(jacket, { name: 'Shadows of Fire' }), { Savage: 'Other record at this number' });
  // Nothing to tell them apart (both dated to a day, neither with a jacket): both stay for a person to choose.
  const alike = list([70, 60]).map(h => (h.title === 'Will of Iron' ? { ...h, releaseDate: '2024-03-05' } : h));
  assert.deepEqual(named(alike, { name: 'Shadows of Fire' }), {});
});

// User, 2026-12-03: Dune listed each novel cut in two as books between the numbers.
test('split editions between the numbers are set aside; a novella between books is not', () => {
  const fh = (...a) => by('Frank Herbert', ...a);
  const dune = () => [fh('Dune', 1, 9000, '1965-06-01'), fh('Dune: Part 1 of 2', 1.1, 30, '1987-01-01'), fh('Dune: Parte I', 1.2, 20, '2018-01-01'), fh('The Prophet', 1.3, 10, '1965-01-01'),
    fh('Dune Messiah', 2, 7000, '1969-01-01'), fh('Dune Messiah (1 of 2)', 2.1, 12, '1999-01-01'), fh('Dune Messiah (2 of 2)', 2.2, 11, '1992-01-01'), fh('Children of Dune', 3, 6000, '1976-04-01'),
    fh('Children of Dune (2 of 2)', 3.2, 9, '1976-01-01'), fh('God Emperor of Dune', 4, 5000, '1981-05-01'), fh('God Emperor of Dune: Volume Two', 4.2, 9, '1996-01-01')];
  const marks = named(dune(), { name: 'Dune' });
  assert.deepEqual(Object.entries(marks).filter(([, why]) => why === 'Split edition').map(([t]) => t).sort(),
    ['Children of Dune (2 of 2)', 'Dune Messiah (1 of 2)', 'Dune Messiah (2 of 2)', 'Dune: Part 1 of 2', 'Dune: Parte I', 'God Emperor of Dune: Volume Two', 'The Prophet']);
  for (const t of ['Dune', 'Dune Messiah', 'Children of Dune', 'God Emperor of Dune']) assert.equal(marks[t], undefined, t);
  // A story between books, out after book x (Last Christmas, #1.5, the same year as Sabotage), stays; so does one
  // with "Part" in its own title when it is not book x's title.
  const sk = (...a) => by('Sherrilyn Kenyon', ...a);
  // A novella known only by its year, the same year as a book with a full date and well read: not "earlier".
  assert.deepEqual(named([by('A', 'One', 1, 900, '2012-06-26'), by('A', 'One and a Half', 1.5, 200, '2012-01-01'), by('A', 'Two', 2, 800, '2013-05-01')]), {});
  // A book by another hand at a whole number of its own (a series finished by someone else) stays; at a taken number it goes.
  const da = (...a) => by('Douglas Adams', ...a);
  const hh = [da('The Hitchhiker\'s Guide to the Galaxy', 1, 9000), da('The Restaurant at the End of the Universe', 2, 7000), da('Life, the Universe and Everything', 3, 6000),
    da('So Long, and Thanks for All the Fish', 4, 5000), da('Mostly Harmless', 5, 4000), by('Eoin Colfer', 'And Another Thing...', 6, 2000)];
  assert.deepEqual(named(hh), {});
  assert.deepEqual(named([...hh, by('Someone Else', 'Guide Notes', 3, 30)]), { 'Guide Notes': 'Not by the series’ author' });
  assert.deepEqual(named([sk('Sabotage', 1, 300, '2023-01-01'), sk('Last Christmas: A Shadow of Fire Holiday Novella', 1.5, 80, '2023-01-01'), sk('Savage', 2, 250, '2024-06-25'),
    sk('Part of the Night', 2.5, 60, '2024-09-01')], { name: 'Shadows of Fire' }), {});
});

test('"die" is an English word too: Die Trying is English, Die Stadt der Träumenden Bücher is not', () => {
  assert.deepEqual(['Die Trying', 'Die Hard', 'Dead Witch Walking', 'Big Sur'].map(looksForeign), [false, false, false, false]);
  assert.deepEqual(['Die Stadt der Träumenden Bücher', 'Bruja mala nunca muere', 'Il bacio di mezzanotte', 'Der Herr der Ringe'].map(looksForeign), [true, true, true, true]);
});

test('The Wheel of Time: Finnish volumes numbered after the last book but published years before it are extras; New Spring (#0, later) and the books stay', () => {
  const rj = (title, position, releaseDate, readers) => by('Robert Jordan', title, position, readers, releaseDate);
  const books = [rj('New Spring', 0, '2004-01-13', 20000), rj('The Eye of the World', 1, '1990-01-15', 90000), rj('The Great Hunt', 2, '1990-11-15', 60000),
    rj('Lord of Chaos', 6, '1994-10-15', 38000), rj('Knife of Dreams', 11, '2005-10-11', 31000), rj('The Gathering Storm', 12, '2009-11-07', 30000),
    rj('Towers of Midnight', 13, '2010-11-02', 29000), rj('A Memory of Light', 14, '2013-01-01', 29000)];
  const finnish = [rj('Mustan tornin miehet', 15, '1994-01-01', 3), rj('Keulakuva', 16, '1996-01-01', 2), rj('Tuulten kulho', 18, '1993-01-01', 1),
    rj('Unten veitsi', 24, '2005-01-01', null), rj('Käsipuoli', 25, '2005-01-01', 0)];
  for (const counts of [true, false]) {
    const list = [...books, ...finnish].map(h => (counts ? h : { ...h, readers: null }));
    const marks = named(list, { name: 'The Wheel of Time' });
    assert.deepEqual(Object.keys(marks).sort(), finnish.map(h => h.title).sort(), counts ? 'with reader counts' : 'without reader counts');
    assert.ok(Object.values(marks).every(w => w === 'Out of order (older than the books before it)'));
  }
  // A well-read book out of date order (a reissue's date) stays.
  const reissue = [...books, rj('Book Fifteen', 15, '2001-01-01', 25000)];
  assert.equal(named(reissue, { name: 'The Wheel of Time' })['Book Fifteen'], undefined);
});

test('Mario Puzo: same-day records are one book, a translation beside the English book of its year, an anthology, records with no date or jacket; his own books stay', () => {
  const mp = (title, readers, releaseDate, extra = {}) => ({ ...by('Mario Puzo', title, null, readers, releaseDate), coverUrl: 'https://x/c.jpg', ...extra });
  const hits = [
    mp('The Godfather', 40000, '1969-03-10'), mp('Kummisetä', null, '1969-03-10'),
    mp('The Sicilian', 6000, '1984-11-01'), mp('O Siciliano', 3, '1984-11-01'),
    mp('The Godfather Papers and Other Confessions', 300, '1972-01-01'), mp('Los documentos de "El Padrino" y otras confesiones', 1, '1972-01-01'),
    mp('The Dark Arena', 900, '1955-01-01'), mp('The Fortunate Pilgrim', 1500, '1965-01-01'), mp('Fools Die', 3000, '1978-10-01'),
    mp('The Last Don', 2500, '1996-01-01'), mp('Omertà', 2000, '0020-01-01'), mp('The Family', 700, '2001-10-02'),
    { ...mp('Weasels Ripped My Flesh!', 40, '2013-01-01'), authors: [{ name: 'Robert Deis', role: 'author' }, { name: 'Wyatt Doyle', role: 'author' }, { name: 'Mario Puzo', role: 'author' }] },
    mp('The Godfather @Crime', null, null, { coverUrl: null }),
  ];
  const marks = Object.fromEntries([...extras(hits, { kind: 'author', name: 'Mario Puzo' })].map(([h, why]) => [h.title, why]));
  assert.deepEqual(marks, {
    'Kummisetä': 'Other edition or translation', 'O Siciliano': 'Other edition or translation',
    'Los documentos de "El Padrino" y otras confesiones': 'Other-language title',
    'Weasels Ripped My Flesh!': 'Anthology or another writer’s book', 'The Godfather @Crime': 'Incomplete record (no date or jacket)' });
  // Without reader counts the same-day pair still keeps the English title.
  const bare = extras(hits.map(h => ({ ...h, readers: null })), { kind: 'author', name: 'Mario Puzo' });
  assert.equal([...bare].find(([h]) => h.title === 'Kummisetä')?.[1], 'Other edition or translation');
  assert.equal([...bare].some(([h]) => h.title === 'The Godfather'), false);
});

test('The Wheel of Time as Hardcover lists it: German, Swedish and Finnish volumes up to #36 do not pull the usual readers down', () => {
  const rj = (title, position, releaseDate, readers) => by('Robert Jordan', title, position, readers, releaseDate);
  const english = ['The Eye of the World', 'The Great Hunt', 'The Dragon Reborn', 'The Shadow Rising', 'The Fires of Heaven', 'Lord of Chaos', 'A Crown of Swords',
    'The Path of Daggers', "Winter's Heart", 'Crossroads of Twilight', 'Knife of Dreams', 'The Gathering Storm', 'Towers of Midnight', 'A Memory of Light']
    .map((t, i) => rj(t, i + 1, `${1990 + i}-06-01`, 30000 - i * 1000));
  const foreign = Array.from({ length: 22 }, (_, i) => rj(`Band ${i + 15}`, i + 15, `${1993 + (i % 12)}-01-01`, i % 3));   // a reader or two each
  const hits = [...english, ...foreign];
  assert.ok(usualReaders(hits, 'series') >= 17000);
  const marks = named(hits, { name: 'The Wheel of Time' });
  assert.deepEqual(Object.keys(marks).sort(), foreign.map(h => h.title).sort());
});

