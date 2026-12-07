import { homesFor, OTHER_SUBJECTS, REGIONAL, UNPLACED } from './nonfiction';

const scheme = { subjects: [{ name: 'Philosophy and Religion', shelves: ['Ethics', 'Christianity', 'Islam'] }, { name: 'Essays', shelves: [] }], regions: ['Europe'] };
const book = (id, shelves, extra = {}) => ({ id, title: id, cls: { shelves, regions: [], ...extra } });
const pr = shelf => ({ subject: 'Philosophy and Religion', shelf });

test('every shelf a book is placed on, with no home among them (tagging v2 step 1); small subjects on Other subjects; unplaced books wait', () => {
  const books = [
    book('ce', [pr('Ethics'), pr('Christianity')], { regions: ['Europe'] }),
    ...[1, 2, 3, 4].map(n => book(`e${n}`, [pr('Ethics')])),
    book('es', [{ subject: 'Essays', shelf: null }]),
    { id: 'new', title: 'new' },
  ];
  const p = homesFor(books, scheme);
  const ce = books[0];
  expect(p.of(ce)).toEqual([{ section: 'Philosophy and Religion', shelf: 'Ethics' }, { section: 'Philosophy and Religion', shelf: 'Christianity' }, { section: REGIONAL, shelf: 'Europe' }]);
  expect(p.at(ce, 'Philosophy and Religion', 'Christianity')).toEqual({ section: 'Philosophy and Religion', shelf: 'Christianity' });
  // A subject counts each book once, however many of its shelves: five books, so not a small subject.
  expect(p.sections.find(([s]) => s === 'Philosophy and Religion')[1]).toBe(5);
  expect(p.shelvesOf('Philosophy and Religion')).toEqual([['Ethics', 5], ['Christianity', 1]]);
  expect(p.of(books[5])).toEqual([{ section: OTHER_SUBJECTS, shelf: 'Essays' }]);
  expect(p.of(books[6])).toEqual([{ section: OTHER_SUBJECTS, shelf: UNPLACED }]);
});
