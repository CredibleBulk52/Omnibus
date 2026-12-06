// ─── Audiobooks on this device (2026-12-06; user: "for books and audiobooks, can we do something similar?") ───
// An audiobook saved in this browser (OPFS, like the ebooks in reader/offlineBooks.js): its parts as files, the player's
// own view of it (GET …/listening: the book, the copy's parts, chapters and length), and its cover. The player plays
// the saved parts whenever they are here, online or not; a place kept while offline waits in this browser and is sent
// when the connection is back (flushPlaces).
const DIR = 'omnibus-audio';
const PENDING = 'omnibus.listen.pending';

export const audioOfflineSupported = () => typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;
export function whyAudioUnsupported() {
  return 'This browser cannot keep files for offline use. A recent Chrome, Edge, Firefox or Safari can.';
}

async function root() { return (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create: true }); }
const key = id => encodeURIComponent(String(id));
async function bookDir(id, create = false) {
  try { return await (await root()).getDirectoryHandle(key(id), { create }); } catch { return null; }
}
const partName = i => `part_${String(i).padStart(4, '0')}`;
async function writeBlob(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true }), w = await fh.createWritable();
  try { await w.write(data); await w.close(); } catch (e) { try { await w.abort(); } catch { /* gone */ } throw e; }
}
async function readJson(dir, name) {
  try { return JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text()); } catch { return null; }
}

// One part, streamed into its file (a part may be hundreds of MB: never held whole in memory). onBytes(n): bytes so far.
async function savePart(dir, url, name, onBytes, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok || !r.body) throw new Error(`A part of the audiobook could not be fetched (${r.status}).`);
  const fh = await dir.getFileHandle(name, { create: true }), w = await fh.createWritable();
  let n = 0;
  const count = new TransformStream({ transform(chunk, c) { n += chunk.byteLength; onBytes?.(n); c.enqueue(chunk); } });
  try { await r.body.pipeThrough(count).pipeTo(w, { signal }); } catch (e) { try { await w.abort(); } catch { /* closed */ } throw e; }
  return n;
}

// Save an audiobook. onProgress({ part, parts, bytes }). → its meta. Throws with the reason when it cannot.
export async function saveAudioOffline(bookId, { onProgress, signal } = {}) {
  if (!audioOfflineSupported()) throw new Error(whyAudioUnsupported());
  const r = await fetch(`/api/bookshelf/books/${key(bookId)}/listening`, { signal });
  const view = await r.json().catch(() => ({}));
  if (!r.ok || view.offline) throw new Error(view.error && view.error !== 'offline' ? view.error : 'The audiobook could not be reached. Try again when you are online.');
  try { await navigator.storage.persist?.(); } catch { /* the browser decides */ }
  const dir = await bookDir(bookId, true);
  const parts = view.copy.parts?.length ? view.copy.parts.length : 1;
  let done = 0;
  for (let i = 0; i < parts; i++) {
    const before = done;
    done += await savePart(dir, `/api/bookshelf/audio/${encodeURIComponent(view.copy.id)}/${i}`, partName(i), n => onProgress?.({ part: i + 1, parts, bytes: before + n }), signal);
  }
  let cover = null;
  if (view.book?.hasCover) { try { const c = await fetch(`/api/bookshelf/covers/${key(bookId)}`, { signal }); if (c.ok) cover = await c.blob(); } catch { /* none */ } }
  if (cover) await writeBlob(dir, 'cover', cover);
  const meta = { id: String(bookId), copyId: view.copy.id, parts, size: done, savedAt: new Date().toISOString(), view };
  await writeBlob(dir, 'meta.json', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  return meta;
}

export async function savedAudio(bookId) {
  if (!audioOfflineSupported()) return null;
  const dir = await bookDir(bookId);
  return dir ? readJson(dir, 'meta.json') : null;
}
// A saved part as a URL the player can play (revoke it when done). null: not saved.
export async function partURL(bookId, index) {
  const dir = await bookDir(bookId);
  if (!dir) return null;
  try { return URL.createObjectURL(await (await dir.getFileHandle(partName(index))).getFile()); } catch { return null; }
}
export async function savedCover(bookId) {
  const dir = await bookDir(bookId);
  if (!dir) return null;
  try { return await (await dir.getFileHandle('cover')).getFile(); } catch { return null; }
}
export async function removeAudio(bookId) {
  try { await (await root()).removeEntry(key(bookId), { recursive: true }); } catch { /* not saved */ }
}
export async function listAudio() {
  if (!audioOfflineSupported()) return [];
  const out = [];
  try {
    for await (const [, handle] of (await root()).entries()) {
      if (handle.kind !== 'directory') continue;
      const meta = await readJson(handle, 'meta.json');
      if (meta) out.push(meta);
    }
  } catch { /* nothing saved */ }
  return out.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
}
// Keep the saved view's place up to date, so the book opens where it was left with no connection.
export async function keepPlace(bookId, place) {
  const dir = await bookDir(bookId);
  const meta = dir && await readJson(dir, 'meta.json');
  if (!meta) return;
  meta.view = { ...meta.view, place: { ...(meta.view.place || {}), ...place, updatedAt: new Date().toISOString() } };
  await writeBlob(dir, 'meta.json', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
}

// Places kept while offline: { [bookId]: body } (the latest for each book), sent when the connection is back.
export function queuePlace(bookId, body) {
  try { const all = JSON.parse(localStorage.getItem(PENDING) || '{}'); all[bookId] = { ...body, at: Date.now() }; localStorage.setItem(PENDING, JSON.stringify(all)); } catch { /* private window */ }
}
export function pendingPlaces() {
  try { return JSON.parse(localStorage.getItem(PENDING) || '{}'); } catch { return {}; }
}
export async function flushPlaces() {
  const all = pendingPlaces();
  let sent = 0;
  for (const [bookId, { at, ...body }] of Object.entries(all)) {
    try {
      const r = await fetch(`/api/bookshelf/books/${key(bookId)}/listening`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok && r.status !== 404) continue;
      delete all[bookId]; sent++;
    } catch { /* still offline */ }
  }
  try { localStorage.setItem(PENDING, JSON.stringify(all)); } catch { /* private window */ }
  return sent;
}
