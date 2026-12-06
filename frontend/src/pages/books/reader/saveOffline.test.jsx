import { vi } from 'vitest';
const saved = { ebook: new Set(['e1']), audio: new Set() };
vi.mock('./offlineSave', () => ({ saveForOffline: vi.fn(async id => { saved.ebook.add(id); }) }));
vi.mock('./offlineBooks', () => ({ offlineSupported: () => true, savedMeta: async id => (saved.ebook.has(id) ? { id } : null) }));
vi.mock('../../../audio/offlineAudio', () => ({
  audioOfflineSupported: () => true, whyAudioUnsupported: () => '', removeAudio: async () => {},
  savedAudio: async id => (saved.audio.has(id) ? { id } : null),
  saveAudioOffline: vi.fn(async (id, { onProgress }) => { onProgress?.({ part: 1, parts: 1, bytes: 9 }); saved.audio.add(id); }),
}));
import { saveBooks, hasEbook, hasAudio } from './saveOffline';
import { saveForOffline } from './offlineSave';
import { saveAudioOffline } from '../../../audio/offlineAudio';

test('formats: an ebook the reader opens, an audiobook the player plays', () => {
  expect(hasEbook({ formats: ['EPUB'] })).toBe(true); expect(hasEbook({ formats: ['m4b'] })).toBe(false);
  expect(hasAudio({ formats: ['m4b', 'epub'] })).toBe(true); expect(hasAudio({})).toBe(false);
});

test('a series saves its ebooks; the club\'s book its ebook and audiobook; saved ones are left', async () => {
  const books = [{ id: 'e1', title: 'One', formats: ['epub'] }, { id: 'e2', title: 'Two', formats: ['epub', 'm4b'] }, { id: 'a3', title: 'Three', formats: ['mp3'] }];
  expect(await saveBooks(books)).toEqual({ ebooks: 1, audiobooks: 0, failed: 0, stopped: false, error: '', total: 1 });
  expect(saveForOffline.mock.calls.map(c => c[0])).toEqual(['e2']);
  const r = await saveBooks([books[1]], { audiobooks: true });
  expect(r).toEqual({ ebooks: 0, audiobooks: 1, failed: 0, stopped: false, error: '', total: 1 });
  expect(saveAudioOffline.mock.calls.map(c => c[0])).toEqual(['e2']);
});
