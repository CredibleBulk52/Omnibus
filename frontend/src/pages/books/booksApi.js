// Books side (phase 1a, 2026-11-25; claude/BOOKS_DESIGN.md): small helpers shared by the Books pages.
// The app's fetch adds the sign-in header for /api requests (App.jsx).
// The library being browsed (2026-11-27, libraries like comics): '' is All libraries. Kept per browser.
const LIB_KEY = 'omnibus.books.library';
export const BOOKS_ATTENTION_EVENT = 'omnibus:books-attention';
let scanInProgress = false;
export function chosenLibrary() { try { return localStorage.getItem(LIB_KEY) || ''; } catch { return ''; } }
export function chooseLibrary(id) { try { if (id) localStorage.setItem(LIB_KEY, id); else localStorage.removeItem(LIB_KEY); } catch {} }
// The reader's pages (/api/bookshelf/…, not covers) show the chosen library only.
function withLibrary(url) {
  const lib = chosenLibrary();
  if (!lib || !/^\/api\/bookshelf\/(?!covers\/|libraries(?:\?|$))/.test(url) || /[?&]library=/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}library=${encodeURIComponent(lib)}`;
}
export async function getJson(url, opts) {
  const r = await fetch(withLibrary(url), opts);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  if (url === '/api/admin/bookshelf/overview' && Number.isFinite(body.badge)) {
    window.dispatchEvent(new CustomEvent(BOOKS_ATTENTION_EVENT, { detail: body.badge }));
  } else if (url === '/api/admin/bookshelf/scan') {
    if (body.started || body.running) scanInProgress = true;
    else if (scanInProgress && body.running === false) {
      scanInProgress = false;
      window.dispatchEvent(new Event(BOOKS_ATTENTION_EVENT));
    }
  } else if (url.startsWith('/api/admin/bookshelf/') && opts?.method && opts.method !== 'GET') {
    window.dispatchEvent(new Event(BOOKS_ATTENTION_EVENT));
  }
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
