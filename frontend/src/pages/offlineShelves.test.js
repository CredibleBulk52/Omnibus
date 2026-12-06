import { offlineShelves } from './offlineShelves';

test('saved groups in their reading order, an issue in two groups on both; single issues by series in issue order', () => {
  const comics = [
    { bookId: 'b3', title: 'Saga #3', seriesTitle: 'Saga', issueNumber: '3', savedAt: '2026-12-06T10:00:00Z', groups: [{ key: 'list:1', title: 'Best of', kind: 'Reading list', index: 0 }] },
    { bookId: 'b1', title: 'Saga #1', seriesTitle: 'Saga', issueNumber: '1', savedAt: '2026-12-06T10:00:00Z', groups: [{ key: 'list:1', title: 'Best of', kind: 'Reading list', index: 1 }, { key: 'series:s', title: 'Saga', kind: 'Series', index: 0 }] },
    { bookId: 'x10', title: 'X #10', seriesTitle: 'X-Men', issueNumber: '10', savedAt: '2026-12-01T00:00:00Z' },
    { bookId: 'x2', title: 'X #2', seriesTitle: 'X-Men', issueNumber: '2', savedAt: '2026-12-01T00:00:00Z' },
    { bookId: 'z', title: 'Loose', savedAt: '2026-12-02T00:00:00Z' },
  ];
  const shelves = offlineShelves(comics);
  expect(shelves.map(s => [s.title, s.items.map(i => i.bookId)])).toEqual([
    ['Best of', ['b3', 'b1']], ['Saga', ['b1']], ['Other issues', ['z']], ['X-Men', ['x2', 'x10']]]);
});
