import { vi } from 'vitest';
vi.mock('../offlineStorage', () => {
  const saved = new Set(['b1']);
  return {
    isOfflineSupported: () => true,
    listOfflineComics: async () => [...saved].map(bookId => ({ bookId })),
    saveComicOffline: vi.fn(async (id, meta) => { if (id === 'bad') throw new Error('no'); saved.add(id); }),
    removeOfflineComic: async id => saved.delete(id),
  };
});
import { offlineIssues, saveIssues } from './SaveGroupOffline';
import { saveComicOffline } from '../offlineStorage';

test('a reading order\'s owned issues, once each, in order', () => {
  expect(offlineIssues([{ scanned_book_id: 'b2', series_name: 'Saga', issue_number: '2' }, { scanned_book_id: null, issue_number: '3' },
    { scanned_book_id: 'b2', series_name: 'Saga', issue_number: '2' }, { scanned_book_id: 'b4', title: 'The End', issue_number: '4' }]))
    .toEqual([{ id: 'b2', title: 'Saga #2', seriesTitle: 'Saga', issueNumber: '2' }, { id: 'b4', title: 'The End', seriesTitle: '', issueNumber: '4' }]);
});

test('a group is saved one issue after another; saved ones are left; a failure does not stop the rest; Stop does', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ count: 22 }) })));
  const seen = [];
  const r = await saveIssues([{ id: 'b1' }, { id: 'b2', pageCount: 20 }, { id: 'bad', pageCount: 5 }, { id: 'b3' }], { onProgress: p => seen.push(p.done) });
  expect(r).toEqual({ saved: 2, failed: 1, already: 1, left: 0 });
  expect(saveComicOffline.mock.calls.map(c => [c[0], c[1].pageCount])).toEqual([['b2', 20], ['bad', 5], ['b3', 22]]);
  expect(seen).toEqual([0, 1, 1]);
  const stopped = await saveIssues([{ id: 'b5', pageCount: 3 }], { stopped: () => true });
  expect(stopped.left).toBe(1);
  vi.unstubAllGlobals();
});
