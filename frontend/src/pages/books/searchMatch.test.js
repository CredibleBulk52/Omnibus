import { textMatches } from './searchMatch';

// The library filter's forgiving matching (2026-12-01).
test('punctuation, accents, spaces and word order do not matter; every word must be found', () => {
  expect(textMatches(['Spider-Man and Philosophy'], 'spiderman')).toBe(true);
  expect(textMatches(['The Wheel of Time'], 'wheeloftime')).toBe(true);
  expect(textMatches(['Les Misérables'], 'miserables')).toBe(true);
  expect(textMatches(['Dune', 'Frank Herbert'], 'dune herb')).toBe(true);
  expect(textMatches(['Dune', 'Frank Herbert'], 'dune tolkien')).toBe(false);
  expect(textMatches(['Gödel, Escher, Bach'], 'godel escher')).toBe(true);
  expect(textMatches(['978-0-441-17269-7'], '9780441172697')).toBe(true);
  expect(textMatches(['Anything'], '  ')).toBe(true);
});
