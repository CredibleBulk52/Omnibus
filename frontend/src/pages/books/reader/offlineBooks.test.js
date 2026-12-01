import * as store from './offlineBooks';

// Books on this device (2026-12-01): saved files, the snapshot, and changes made offline sent in order when back.
// A small stand-in for the browser's private file storage (OPFS).
function fakeOpfs() {
  const dir = () => {
    const files = new Map(), dirs = new Map();
    return {
      kind: 'directory',
      async getDirectoryHandle(name, { create } = {}) { if (!dirs.has(name)) { if (!create) throw new DOMException('nf', 'NotFoundError'); dirs.set(name, dir()); } return dirs.get(name); },
      async getFileHandle(name, { create } = {}) {
        if (!files.has(name) && !create) throw new DOMException('nf', 'NotFoundError');
        if (!files.has(name)) files.set(name, new Blob([]));
        return { getFile: async () => files.get(name), createWritable: async () => { let data; return { write: async d => { data = d; }, close: async () => { files.set(name, data instanceof Blob ? data : new Blob([data])); } }; } };
      },
      async removeEntry(name) { if (!dirs.delete(name) && !files.delete(name)) throw new DOMException('nf', 'NotFoundError'); },
      async *entries() { for (const [n, d] of dirs) yield [n, d]; },
    };
  };
  const top = dir();
  return { getDirectory: async () => top };
}

beforeEach(() => { vi.stubGlobal('navigator', { storage: fakeOpfs() }); });
afterEach(() => vi.unstubAllGlobals());

test('a saved book opens from the device with its snapshot; removing it forgets it', async () => {
  expect(store.offlineSupported()).toBe(true);
  await store.saveBook('b1', { blob: new Blob(['EPUB']), format: 'epub', copyId: 'c1', snapshot: { book: { title: 'Dune' }, place: { fraction: 0.2 } } });
  const got = await store.loadBook('b1');
  expect(await got.blob.text()).toBe('EPUB');
  expect(got.meta).toMatchObject({ id: 'b1', format: 'epub', copyId: 'c1', snapshot: { book: { title: 'Dune' } } });
  await store.updateSnapshot('b1', s => ({ ...s, place: { fraction: 0.5 } }));
  expect((await store.savedMeta('b1')).snapshot.place.fraction).toBe(0.5);
  expect((await store.listBooks()).map(m => m.id)).toEqual(['b1']);
  await store.removeBook('b1');
  expect(await store.loadBook('b1')).toBe(null);
});

test('a cover is kept with the book for the On this device page; changes waiting are counted', async () => {
  await store.saveBook('b2', { blob: new Blob(['PDF']), format: 'pdf', copyId: 'c2', cover: new Blob(['JPG']), snapshot: { book: { title: 'Maps' } } });
  expect((await store.savedMeta('b2')).hasCover).toBe(true);
  expect(await (await store.loadCover('b2')).text()).toBe('JPG');
  await store.saveBook('b3', { blob: new Blob(['EPUB']), format: 'epub', copyId: 'c3', snapshot: {} });
  expect((await store.savedMeta('b3')).hasCover).toBe(false);
  expect(await store.loadCover('b3')).toBe(null);
  expect(await store.pendingCount()).toBe(0);
  await store.queue({ kind: 'place', bookId: 'b2', body: { fraction: 0.4 } });
  expect(await store.pendingCount()).toBe(1);
  expect(store.whyUnsupported()).toBe(null);
});

test('changes made offline go in order; a newer place replaces an older one; a failure stops and keeps the rest; a gone one is dropped', async () => {
  await store.queue({ kind: 'place', bookId: 'b1', body: { fraction: 0.1 } });
  await store.queue({ kind: 'add', bookId: 'b1', body: { id: 'an_1' } });
  await store.queue({ kind: 'place', bookId: 'b1', body: { fraction: 0.3 } });
  await store.queue({ kind: 'delete', id: 'an_gone' });
  await store.queue({ kind: 'update', id: 'an_1', body: { note: 'x' } });
  const sent = [];
  let online = false;
  const send = async c => { if (c.kind === 'delete') throw Object.assign(new Error('gone'), { gone: true }); if (!online && c.kind === 'update') throw new Error('offline'); sent.push(c.kind + (c.body?.fraction ?? '')); };
  expect(await store.flush(send)).toBe(3);
  expect(sent).toEqual(['add', 'place0.3']);
  online = true;
  expect(await store.flush(send)).toBe(1);
  expect(sent).toEqual(['add', 'place0.3', 'update']);
  expect(await store.flush(send)).toBe(0);
});
