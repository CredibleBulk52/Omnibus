import { jobState, needsYou } from './downloadPills';
import { sortReleases } from './BookDownloads';

test('a request\'s state as a pill: gold needs you, grey on it, blue downloading, violet you pick', () => {
  expect(jobState('wanted')).toEqual({ tone: 'wait', label: 'Searching' });
  expect(jobState('import-review')).toEqual({ tone: 'need', label: 'Check import' });
  expect(jobState('tracking').tone).toBe('dl');
  expect(jobState('review', true)).toEqual({ tone: 'pick', label: 'You pick' });
  expect(needsYou('review', true)).toBe(true);
  expect(needsYou('wanted', true)).toBe(false);
  expect(needsYou('setup')).toBe(true);
});

test('releases sorted by best match (as found), size, seeders or newest', () => {
  const rows = [{ id: 'a', size: 5, availability: 1, ageDays: 9 }, { id: 'b', size: 9, availability: 40, ageDays: null }, { id: 'c', size: 1, availability: 3, ageDays: 2 }];
  expect(sortReleases(rows, 'best').map(r => r.id)).toEqual(['a', 'b', 'c']);
  expect(sortReleases(rows, 'size').map(r => r.id)).toEqual(['b', 'a', 'c']);
  expect(sortReleases(rows, 'seeders').map(r => r.id)).toEqual(['b', 'c', 'a']);
  expect(sortReleases(rows, 'newest').map(r => r.id)).toEqual(['c', 'a', 'b']);
});
