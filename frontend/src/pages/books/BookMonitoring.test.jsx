import { numbersOnlyInExtras, numberRuns, formatState, haveLine, share, SKIP } from './BookMonitoring';

test('a series number whose every record is an extra is named; a number with a plain record, and part numbers, are not', () => {
  const books = [{ title: 'Nieskończoność', position: 1, extra: 'Other-language title' },
    { title: 'Invincible', position: '2', extra: null }, { title: 'Invincible (German)', position: 2, extra: 'Other edition or translation' },
    { title: 'Blutmagie', position: 0.5, extra: 'Little-read record' }, { title: 'Box Set', position: null, extra: 'Box set or collection' },
    { title: 'Tres', position: 3, extra: 'Other-language title' }, { title: 'Drei', position: 3, extra: 'Other-language title' }];
  expect(numbersOnlyInExtras(books).map(g => [g.number, g.books.map(b => b.title)])).toEqual([[1, ['Nieskończoność']], [3, ['Tres', 'Drei']]]);
  expect(numbersOnlyInExtras(null)).toEqual([]);
});

test('numbers as runs, for the one line naming many', () => {
  expect(numberRuns([21, 0, 7, 8, 9, 10, 12, 13])).toBe('#0, #7–#10, #12, #13, #21');
  expect(numberRuns([3])).toBe('#3');
});

test('each book\'s ebook and audiobook: owned, a request, upcoming, skipped, or missing', () => {
  expect(formatState({ owned: 'bk1', ownedAudio: null }, 'ebook')).toEqual({ kind: 'owned', id: 'bk1' });
  expect(formatState({ owned: 'bk1', ownedAudio: null }, 'audio')).toEqual({ kind: 'missing' });
  expect(formatState({ audioStatus: 'tracking' }, 'audio')).toEqual({ kind: 'job', status: 'tracking' });
  expect(formatState({ upcoming: true }, 'ebook')).toEqual({ kind: 'upcoming' });
  expect(formatState({ extra: 'Not published yet' }, 'audio')).toEqual({ kind: 'upcoming' });
  expect(formatState({ extra: SKIP }, 'audio')).toEqual({ kind: 'skipped' });
  expect(formatState({ extra: SKIP, owned: 'bk2' }, 'ebook')).toEqual({ kind: 'owned', id: 'bk2' });
  expect(haveLine({ total: 4, ebook: 4, audio: 1 })).toBe('Ebooks 4 of 4 · Audiobooks 1 of 4');
  expect(haveLine({ total: 0, ebook: 0, audio: 0 })).toBe('');
  expect(share(1, 4)).toBe(25); expect(share(0, 0)).toBe(0);
});

test('a book skipped by hand is not taken for a record set aside as an extra', () => {
  expect(numbersOnlyInExtras([{ title: 'Bees', position: 2, extra: SKIP }])).toEqual([]);
});
