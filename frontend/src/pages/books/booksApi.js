// Books side (phase 1a, 2026-11-25; claude/BOOKS_DESIGN.md): small helpers shared by the Books pages.
// The app's fetch adds the sign-in header for /api requests (App.jsx).
export async function getJson(url, opts) {
  const r = await fetch(url, opts);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body;
}
export const shelfLabels = { all: 'All books', fiction: 'Fiction', nonfiction: 'Non-fiction', unclassified: 'Unclassified' };
export const shelfOf = book => book.kind === 'fiction' || book.kind === 'nonfiction' ? book.kind : 'unclassified';
export const coverUrl = id => `/api/bookshelf/covers/${encodeURIComponent(id)}`;
export const seriesLabel = s => (s ? `${s.name}${s.position != null && s.position !== '' ? ` #${s.position}` : ''}` : '');
export const authorLine = authors => (authors || []).map(a => a.name).join(', ');
export function fileSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
// SQLite's datetime('now') ("2026-11-25 20:49:45", UTC) as a local date and time.
export const sqlTime = s => (s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString() : '');

// Entries are returned in numeric reading order, followed by unnumbered books.
export function seriesJacket(series) {
  const entries = series.entries || [];
  return entries.find(book => book.hasCover && Number(book.position) === 1)
    || entries.find(book => book.hasCover)
    || { title: series.name, hasCover: false };
}
