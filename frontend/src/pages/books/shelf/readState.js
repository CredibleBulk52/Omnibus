import { useEffect, useState } from 'react';
import { getJson } from '../booksApi';

// The books this reader has finished (2026-12-01): the ✓ on covers everywhere. Loaded once per visit to the Books
// side (BooksShell reloads it, so a book finished in the reader shows at once) and kept up to date by Mark as read.
let finished = null, loading = null;
const subs = new Set();
const tell = () => subs.forEach(f => f());
export function loadFinished(force = false) {
  if (loading && !force) return loading;
  loading = getJson('/api/bookshelf/me/finished').then(d => { finished = new Set(d.ids || []); tell(); return finished; },
    () => { finished = finished || new Set(); tell(); return finished; });
  return loading;
}
export function setFinished(ids, done) {
  finished = new Set(finished || []);
  for (const id of [].concat(ids)) { if (done) finished.add(id); else finished.delete(id); }
  tell();
}
// → true / false once known, undefined before.
export function useFinished(id) {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick(x => x + 1);
    subs.add(f);
    if (!finished && !loading) loadFinished();
    return () => { subs.delete(f); };
  }, []);
  return finished ? finished.has(id) : undefined;
}
// Mark as read or unread on the server, then everywhere on the page.
export async function markRead(ids, read) {
  await getJson('/api/bookshelf/batch/mark-read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookIds: [].concat(ids), read }) });
  setFinished(ids, read);
}
