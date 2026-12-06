import { enqueue, stop, getJobs, _reset } from './offlineQueue';

const tick = () => new Promise(r => setTimeout(r, 0));
afterEach(() => _reset());

test('saves run one at a time, in order; the same save twice is one; each reports how it went', async () => {
  const order = [];
  let release;
  enqueue({ key: 'a', label: 'Saga', run: async ctl => { order.push('a'); ctl.set({ done: 1, total: 2 }); await new Promise(r => { release = r; }); return { note: 'A done' }; } });
  enqueue({ key: 'b', label: 'X-Men', run: async () => { order.push('b'); return { note: 'B done' }; } });
  enqueue({ key: 'a', label: 'Saga again', run: async () => { order.push('a2'); } });
  await tick();
  expect(getJobs().map(j => [j.key, j.status])).toEqual([['a', 'running'], ['b', 'queued']]);
  expect(getJobs()[0]).toMatchObject({ done: 1, total: 2, label: 'Saga' });
  release(); await tick(); await tick();
  expect(order).toEqual(['a', 'b']);
  expect(getJobs().map(j => [j.key, j.status, j.note])).toEqual([['a', 'done', 'A done'], ['b', 'done', 'B done']]);
});

test('Stop: a running save sees it and ends as stopped; a waiting one never starts; a failure is said', async () => {
  let saw = null;
  enqueue({ key: 'a', label: 'A', run: async ctl => { await new Promise(r => setTimeout(r, 5)); saw = ctl.stopped(); return {}; } });
  enqueue({ key: 'b', label: 'B', run: async () => { throw new Error('should not run'); } });
  enqueue({ key: 'c', label: 'C', run: async () => { throw new Error('No space left'); } });
  await tick();
  stop('b'); stop('a');
  await new Promise(r => setTimeout(r, 20));
  expect(saw).toBe(true);
  expect(getJobs().map(j => [j.key, j.status])).toEqual([['a', 'stopped'], ['b', 'stopped'], ['c', 'failed']]);
  expect(getJobs()[2].note).toBe('No space left');
});
