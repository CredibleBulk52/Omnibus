import { vi } from 'vitest';
const saved = [{ bookId: 'b1', progress: { page: 3, completed: false, at: 1000 } }, { bookId: 'b2' }, { bookId: 'b3', progress: { page: 9, at: 5000 } }];
const kept = [];
vi.mock('./offlineStorage', () => ({ listOfflineComics: async () => saved, setOfflineProgress: async (id, p) => { kept.push([id, p]); } }));
import { queueProgress, pendingCount, pendingProgress, flushProgress, refreshOfflineProgress } from './comicProgressSync';

afterEach(() => { localStorage.clear(); kept.length = 0; vi.unstubAllGlobals(); });

test('a place kept offline waits, the latest per issue, and is sent with when it was read; still offline: it stays', async () => {
  queueProgress('b1', { page: 4, completed: false }); queueProgress('b1', { page: 6, completed: false }); queueProgress('b2', { page: 1, completed: true });
  expect(pendingCount()).toBe(2);
  expect(pendingProgress().b1.page).toBe(6);
  vi.stubGlobal('fetch', vi.fn(async () => ({ status: 503, ok: false })));
  expect(await flushProgress()).toBe(0);
  expect(pendingCount()).toBe(2);
  const sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, o) => { sent.push([url, JSON.parse(o.body)]); return { status: 200, ok: true }; }));
  expect(await flushProgress()).toBe(2);
  expect(pendingCount()).toBe(0);
  expect(sent[0][0]).toBe('/api/read-progress/b1');
  expect(sent[0][1]).toMatchObject({ page: 6, completed: false });
  expect(sent[0][1].offlineAt).toBeGreaterThan(0);
});

test('the saved copies take a newer place from the server; an older one, or one waiting to be sent, stays', async () => {
  queueProgress('b2', { page: 2, completed: false });
  const asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url, o) => { asked.push([url, JSON.parse(o.body)]); return { ok: true, status: 200, json: async () => ({ b1: { page: 12, completed: 1, updatedAt: 2000 }, b3: { page: 1, completed: 0, updatedAt: 4000 } }) }; }));
  expect(await refreshOfflineProgress()).toBe(1);
  expect(kept).toEqual([['b1', { page: 12, completed: true, at: 2000 }]]);
  // One request for all the saved issues but the one waiting to be sent (2026-12-09).
  expect(asked).toEqual([['/api/read-progress/lookup', { ids: ['b1', 'b3'] }]]);
});
