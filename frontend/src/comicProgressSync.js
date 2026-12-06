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
export async function refreshOfflineProgress() {
  const saved = await listOfflineComics().catch(() => []);
  const waiting = read();
  let changed = 0;
  for (const c of saved) {
    if (waiting[c.bookId]) continue;                 // this device's own place goes first
    try {
      const r = await fetch(`/api/read-progress/${encodeURIComponent(c.bookId)}`);
      if (!r.ok) { if (r.status === 503) break; continue; }
      const p = await r.json();
      if (p.updatedAt && (!c.progress?.at || p.updatedAt > c.progress.at)) {
        await setOfflineProgress(c.bookId, { page: p.page || 0, completed: !!p.completed, at: p.updatedAt });
        changed++;
      }
    } catch { break; }
  }
  return changed;
}

// Once for the app: send what waits now and whenever the connection comes back; then refresh the saved copies.
let started = false;
export function startProgressSync() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const go = () => flushProgress().then(() => refreshOfflineProgress()).catch(() => {});
  if (navigator.onLine !== false) go();
  window.addEventListener('online', go);
}
