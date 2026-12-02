import { numbersOnlyInExtras } from './BookMonitoring';

test('a series number whose every record is an extra is named; a number with a plain record, and part numbers, are not', () => {
  const books = [{ title: 'Nieskończoność', position: 1, extra: 'Other-language title' },
    { title: 'Invincible', position: '2', extra: null }, { title: 'Invincible (German)', position: 2, extra: 'Other edition or translation' },
    { title: 'Blutmagie', position: 0.5, extra: 'Little-read record' }, { title: 'Box Set', position: null, extra: 'Box set or collection' },
    { title: 'Tres', position: 3, extra: 'Other-language title' }, { title: 'Drei', position: 3, extra: 'Other-language title' }];
  expect(numbersOnlyInExtras(books).map(g => [g.number, g.books.map(b => b.title)])).toEqual([[1, ['Nieskończoność']], [3, ['Tres', 'Drei']]]);
  expect(numbersOnlyInExtras(null)).toEqual([]);
});
