import { chapterAt, partAt, clock, span } from './AudioPlayer';

// The player's timeline (2026-12-06): parts played as one book, chapters on the whole timeline.
const parts = [{ start: 0, duration: 60.056 }, { start: 60.056, duration: 60.055 }, { start: 120.111, duration: 60.056 }];
const chapters = [{ title: 'One', start: 0, end: 50 }, { title: 'Two', start: 50, end: 130 }, { title: 'Three', start: 130, end: 180.167 }];
test('a place in the book: its part and the offset into it, its chapter', () => {
  expect(partAt(parts, 0)).toEqual({ index: 0, offset: 0 });
  expect(partAt(parts, 75).index).toBe(1);
  expect(partAt(parts, 75).offset).toBeCloseTo(14.944, 3);
  expect(partAt(parts, 120.06).index).toBe(2);   // within a tenth of a second of a part's end: the next part
  expect(partAt(parts, 999).index).toBe(2);
  expect(chapterAt(chapters, 49.9).chapter.title).toBe('One');
  expect(chapterAt(chapters, 50).index).toBe(1);
  expect(chapterAt(chapters, 180.2).index).toBe(2);
  expect(chapterAt([], 10)).toEqual({ index: -1, chapter: null });
});
test('times as the player shows them', () => {
  expect(clock(65)).toBe('1:05');
  expect(clock(3725)).toBe('1:02:05');
  expect(span(8)).toBe('1 min');
  expect(span(1080)).toBe('18 min');
  expect(span(34080)).toBe('9 h 28 m');
});
