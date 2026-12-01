// The reader's calls to the server (backend/books/readerRoutes.js). The app's fetch adds the sign-in header.
// A call that cannot reach the server throws an error with .offline set; one the server refuses, .status.
const base = '/api/bookshelf';

async function call(url, opts = {}) {
  let res;
  try { res = await fetch(base + url, opts.body ? { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, body: JSON.stringify(opts.body) } : opts); }
  catch { throw Object.assign(new Error('No connection.'), { offline: true }); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status, offline: !!body.offline || res.status === 503 });
  return body;
}

export const getReading = (id, format) => call(`/books/${encodeURIComponent(id)}/reading${format ? `?format=${encodeURIComponent(format)}` : ''}`);
export async function getFile(copyId) {
  let res;
  try { res = await fetch(`${base}/copies/${encodeURIComponent(copyId)}/file`); }
  catch { throw Object.assign(new Error('No connection.'), { offline: true }); }
  if (!res.ok) { const b = await res.json().catch(() => ({})); throw Object.assign(new Error(b.error || `The book file could not be loaded (${res.status}).`), { status: res.status, offline: res.status === 503 }); }
  return res.blob();
}
export const putPlace = (id, body) => call(`/books/${encodeURIComponent(id)}/reading`, { method: 'PUT', body });
export const addNote = (id, body) => call(`/books/${encodeURIComponent(id)}/annotations`, { method: 'POST', body });
export const updateNote = (noteId, body) => call(`/annotations/${encodeURIComponent(noteId)}`, { method: 'PUT', body });
export const deleteNote = noteId => call(`/annotations/${encodeURIComponent(noteId)}`, { method: 'DELETE' });
export const putPrefs = body => call('/reader/prefs', { method: 'PUT', body });
export const define = word => call(`/define?word=${encodeURIComponent(word)}`);
export const continueReading = () => call('/reading');

// A change made offline (offlineBooks.queue), sent now. A note or book that no longer exists is dropped.
export async function sendPending(change) {
  try {
    if (change.kind === 'place') return await putPlace(change.bookId, change.body);
    if (change.kind === 'add') return await addNote(change.bookId, change.body);
    if (change.kind === 'update') return await updateNote(change.id, change.body);
    if (change.kind === 'delete') return await deleteNote(change.id);
  } catch (e) {
    if (e.status === 404 || e.status === 403 || e.status === 400) throw Object.assign(e, { gone: true });
    throw e;
  }
}
