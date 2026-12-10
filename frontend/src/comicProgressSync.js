// ─── Comic reading places, offline and online (2026-12-06; user: "can we sync progress across offline and online
// comics?") ───
// An issue saved on this device keeps its own copy of the place (the Offline storage manifest, offlineStorage.js), so it
// opens where it was left with no connection. A place kept with no connection waits here (localStorage) and is sent when
// the connection is back, with the time it was read: the server keeps whichever place is newer (offlineAt), so reading
// on in the meantime elsewhere is not overwritten. When online, the saved copies take any newer place from the server.
import { listOfflineComics, setOfflineProgress } from './offlineStorage';

const PENDING = 'omnibus.comics.pending';
const read = () => { try { return JSON.parse(localStorage.getItem(PENDING) || '{}'); } catch { return {}; } };
const write = all => { try { localStorage.setItem(PENDING, JSON.stringify(all)); } catch { /* private window */ } };

// A place that could not be sent: kept (the latest for each issue), with when it was read.
export function queueProgress(bookId, body) {
  const all = read();
  all[bookId] = { ...body, offlineAt: Date.now() };
  write(all);
}
export const pendingProgress = () => read();
export const pendingCount = () => Object.keys(read()).length;

let flushing = null;
// Send the places kept offline. → how many were sent (the server may keep a newer one).
export function flushProgress() {
  if (flushing) return flushing;
  flushing = (async () => {
    const all = read();
    let sent = 0;
    for (const [bookId, body] of Object.entries(all)) {
      try {
        const r = await fetch(`/api/read-progress/${encodeURIComponent(bookId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (r.status === 503) break;                 // still offline (the service worker's answer)
        if (r.ok || r.status === 400 || r.status === 404) {
          const now = read();
          if (now[bookId]?.offlineAt === body.offlineAt) { delete now[bookId]; write(now); }
          sent++;
        }
      } catch { break; }
    }
    if (sent) window.dispatchEvent(new CustomEvent('omnibus:progress-synced'));
    return sent;
  })().finally(() => { flushing = null; });
  return flushing;
}

// The saved copies take the server's place where it is newer (read on another device). Offline: nothing.
// One request for all of them (2026-12-09; it was one request per issue, in a row, at every start).
export async function refreshOfflineProgress() {
  const saved = await listOfflineComics().catch(() => []);
  const waiting = read();
  const todo = saved.filter(c => !waiting[c.bookId]);   // this device's own place goes first
  let changed = 0;
  for (let i = 0; i < todo.length; i += 200) {
    const part = todo.slice(i, i + 200);
    let places;
    try {
      const r = await fetch('/api/read-progress/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: part.map(c => c.bookId) }) });
      if (!r.ok) break;                              // 503: offline (the service worker's answer)
      places = await r.json();
    } catch { break; }
    for (const c of part) {
      const p = places?.[c.bookId];
      if (p?.updatedAt && (!c.progress?.at || p.updatedAt > c.progress.at)) {
        await setOfflineProgress(c.bookId, { page: p.page || 0, completed: !!p.completed, at: p.updatedAt }).catch(() => {});
        changed++;
      }
    }
  }
  return changed;
}

// Once for the app: send what waits now and whenever the connection comes back; then refresh the saved copies.
let started = false;
export function startProgressSync() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const go = () => flushProgress().then(() => refreshOfflineProgress()).catch(() => {});
  // At start, after the page has had its own requests (2026-12-09): the check is for later reading, not this page.
  if (navigator.onLine !== false) setTimeout(go, 4000);
  window.addEventListener('online', go);
}
