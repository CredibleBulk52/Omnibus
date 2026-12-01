// ─── Books saved on this device (2026-12-01; user: offline in the first version) ───
// Like the comics' Offline (offlineStorage.js), in the browser's private file storage (OPFS), in its own folder:
//   omnibus-books/<bookId>/book.<format>   the file the reader opened
//   omnibus-books/<bookId>/meta.json       { id, format, copyId, size, savedAt, hasCover, snapshot }  (snapshot: the
//                                          reader's last /reading answer: title, place, notes, settings)
//   omnibus-books/<bookId>/cover           the cover image, for the On this device page with no connection
//   omnibus-books/pending.json             changes made with no connection, sent in order when it is back
// The reader opens a saved book from here first, so it works with no connection; the place and notes made offline are
// kept in the snapshot and queued for the server.

const ROOT = 'omnibus-books';
const PENDING = 'pending.json';

export const offlineSupported = () => typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;
// Why this browser cannot save books, in words for the reader (null when it can).
export function whyUnsupported() {
  if (offlineSupported()) return null;
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'Saving books needs a secure address: open Omnibus over https, or at localhost on this computer.';
  return 'This browser does not offer the storage saved books need. A private window often does not; a current Chrome, Edge, Firefox or Safari does.';
}

async function root() {
  const top = await navigator.storage.getDirectory();
  return top.getDirectoryHandle(ROOT, { create: true });
}
async function writeFile(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}
async function readJson(dir, name, fallback) {
  try { const f = await (await dir.getFileHandle(name)).getFile(); return f.size ? JSON.parse(await f.text()) : fallback; } catch { return fallback; }
}
async function bookDir(id, create = false) {
  try { return await (await root()).getDirectoryHandle(id, { create }); } catch { return null; }
}

// Save the open book. The file is written before meta.json, so a half-saved book never looks saved.
export async function saveBook(id, { blob, format, copyId, snapshot, cover = null }) {
  const dir = await bookDir(id, true);
  await writeFile(dir, `book.${format}`, blob);
  if (cover) { try { await writeFile(dir, 'cover', cover); } catch { cover = null; } }
  await writeFile(dir, 'meta.json', JSON.stringify({ id, format, copyId, size: blob.size, savedAt: new Date().toISOString(), hasCover: !!cover, snapshot }));
  try { await navigator.storage.persist?.(); } catch { /* the browser decides */ }
}
export async function savedMeta(id) {
  const dir = await bookDir(id);
  return dir ? readJson(dir, 'meta.json', null) : null;
}
// → { meta, blob } or null
export async function loadBook(id) {
  const dir = await bookDir(id);
  if (!dir) return null;
  const meta = await readJson(dir, 'meta.json', null);
  if (!meta) return null;
  try { return { meta, blob: await (await dir.getFileHandle(`book.${meta.format}`)).getFile() }; } catch { return null; }
}
export async function updateSnapshot(id, change) {
  const dir = await bookDir(id);
  const meta = dir && await readJson(dir, 'meta.json', null);
  if (!meta) return;
  meta.snapshot = typeof change === 'function' ? change(meta.snapshot || {}) : { ...meta.snapshot, ...change };
  await writeFile(dir, 'meta.json', JSON.stringify(meta));
}
export async function loadCover(id) {
  const dir = await bookDir(id);
  try { return dir ? await (await dir.getFileHandle('cover')).getFile() : null; } catch { return null; }
}
// Changes made offline that wait to be sent.
export async function pendingCount() {
  if (!offlineSupported()) return 0;
  try { return (await readJson(await root(), PENDING, [])).length; } catch { return 0; }
}
export async function removeBook(id) {
  try { await (await root()).removeEntry(id, { recursive: true }); } catch { /* not saved */ }
}
export async function listBooks() {
  if (!offlineSupported()) return [];
  const out = [];
  try {
    for await (const [name, handle] of (await root()).entries()) {
      if (handle.kind !== 'directory') continue;
      const meta = await readJson(handle, 'meta.json', null);
      if (meta) out.push(meta);
    }
  } catch { /* none */ }
  return out.sort((a, b) => String(b.snapshot?.place?.updatedAt || b.savedAt).localeCompare(String(a.snapshot?.place?.updatedAt || a.savedAt)));
}

// Changes made offline: { kind: 'place' | 'add' | 'update' | 'delete', bookId, id, body }. A newer place for a book
// replaces an older one still waiting.
let pendingWrite = Promise.resolve();
export function queue(change) {
  pendingWrite = pendingWrite.then(async () => {
    const dir = await root();
    let list = await readJson(dir, PENDING, []);
    if (change.kind === 'place') list = list.filter(c => !(c.kind === 'place' && c.bookId === change.bookId));
    list.push({ ...change, at: Date.now() });
    await writeFile(dir, PENDING, JSON.stringify(list));
  }).catch(() => {});
  return pendingWrite;
}
// Send what is waiting, oldest first; stops at the first failure (still offline) and keeps the rest. → sent count
export async function flush(send) {
  if (!offlineSupported()) return 0;
  let sent = 0;
  await (pendingWrite = pendingWrite.then(async () => {
    const dir = await root();
    const list = await readJson(dir, PENDING, []);
    while (list.length) {
      try { await send(list[0]); } catch (e) { if (!e?.gone) break; }   // gone: the server refused it for good (deleted book)
      list.shift(); sent++;
    }
    await writeFile(dir, PENDING, JSON.stringify(list));
  }).catch(() => {}));
  return sent;
}
