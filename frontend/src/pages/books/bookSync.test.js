import { numberOf, matchChapter, onlyParts, storySpan, placeIn, audioToEbook, ebookToAudio } from './bookSync';

// An ebook's contents as book fractions, and an audiobook's chapters in seconds.
const ebook = [
  { label: 'Cover', start: 0 }, { label: 'Contents', start: 0.01 }, { label: 'Chapter One', start: 0.02 },
  { label: 'Chapter Two', start: 0.3 }, { label: 'Chapter Three', start: 0.6 }, { label: 'Acknowledgements', start: 0.95 },
];
const audio = { duration: 3000, chapters: [
  { title: 'Opening Credits', start: 0, end: 60 }, { title: 'Chapter 1', start: 60, end: 1000 },
  { title: 'Chapter 2', start: 1000, end: 2000 }, { title: 'Chapter 3', start: 2000, end: 2940 }, { title: 'End Credits', start: 2940, end: 3000 },
] };

test('chapter numbers in words, numerals and Roman numerals', () => {
  expect([numberOf('Chapter Twelve'), numberOf('12: The Ford'), numberOf('Chapter XII'), numberOf('XII'), numberOf('Part 3'), numberOf('Bran')]).toEqual([12, 12, 12, 12, null, null]);
});

test('chapters match by number, by name at the nearest point, then by order only when the counts are close', () => {
  expect(matchChapter({ label: 'Chapter 2', index: 2, count: 5 }, ebook.map(c => c.label))).toBe(3);
  // Two chapters named Bran: the one at the same point in the book.
  expect(matchChapter({ label: 'Bran', index: 8, count: 10 }, ['Prologue', 'Bran', 'Catelyn', 'Daenerys', 'Bran', 'Jon'])).toBe(4);
  expect(matchChapter({ label: 'Untitled', index: 2, count: 4 }, ['a', 'b', 'c', 'd'])).toBe(2);
  expect(matchChapter({ label: 'Untitled', index: 2, count: 40 }, ['a', 'b', 'c', 'd'])).toBe(null);
});

test('file parts are not chapters', () => {
  expect(onlyParts(['Part 1', 'Part 2', 'Part 3'])).toBe(true);
  expect(onlyParts(['Track 01', '02', 'Disc 3'])).toBe(true);
  expect(onlyParts(['Chapter 1', 'Chapter 2'])).toBe(false);
});

test('the story leaves out the front and back matter', () => {
  expect(storySpan(ebook, 1)).toEqual({ start: 0.02, end: 0.95 });
  expect(storySpan(audio.chapters.map(c => ({ label: c.title, ...c })), 3000)).toEqual({ start: 60, end: 2940 });
  const at = placeIn(ebook, 0.45, 1);
  expect(at).toMatchObject({ index: 3, label: 'Chapter Two' }); expect(at.within).toBeCloseTo(0.5);
});

test('listening to halfway through Chapter 2 opens the ebook halfway through Chapter Two, and back', () => {
  const r = audioToEbook({ ...audio, position: 1500 }, ebook);
  expect(r.how).toBe('chapter'); expect(r.label).toBe('Chapter Two'); expect(r.fraction).toBeCloseTo(0.45);
  const back = ebookToAudio({ chapter: 'Chapter Two', fraction: 0.45, sync: { index: 3, count: 6, within: 0.5, story: 0.46 } }, audio);
  expect(back.how).toBe('chapter'); expect(back.label).toBe('Chapter 2'); expect(back.position).toBeCloseTo(1500);
});

test('an audiobook in file parts goes by the share of the story', () => {
  const parts = { duration: 1000, chapters: [0, 1, 2, 3].map(i => ({ title: `Part ${i + 1}`, start: i * 250, end: (i + 1) * 250 })) };
  const r = audioToEbook({ ...parts, position: 500 }, ebook);
  expect(r.how).toBe('story'); expect(r.fraction).toBeCloseTo(0.02 + 0.93 * 0.5);
  const back = ebookToAudio({ chapter: 'Chapter Two', fraction: 0.5, sync: { index: 3, count: 6, within: 0.5, story: 0.5 } }, parts);
  expect(back.how).toBe('story'); expect(back.position).toBeCloseTo(500);
});

test('a contents entry that shares its start with the next (a part and its first chapter) ends at the next later start', () => {
  const list = [{ label: 'Part One', start: 0.1 }, { label: 'Chapter 1', start: 0.1 }, { label: 'Chapter 2', start: 0.3 }];
  const at = placeIn(list, 0.2, 1);
  expect(at.label).toBe('Chapter 1'); expect(at.within).toBeCloseTo(0.5);
});

test('a chapter match far from the same point in the story is not used', () => {
  // The reader is halfway through the story in a contents entry called Chapter 1 (a short contents); the audiobook's
  // Chapter 1 is near its start: the share of the story wins.
  const r = ebookToAudio({ chapter: 'Chapter 1', fraction: 0.5, sync: { label: 'Chapter 1', index: 0, count: 1, within: 0.5, story: 0.5 } }, audio);
  expect(r.how).toBe('story'); expect(r.position).toBeCloseTo(60 + 2880 * 0.5);
});
