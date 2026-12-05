// Comics or Books (2026-11-25; claude/BOOKS_DESIGN.md "Shells"): the side picker is shown each time Omnibus
// opens (a new tab, the installed app starting, or a new sign-in) and when the Omnibus logo is clicked.
// "Opened" = this browser tab has not picked a side yet; sessionStorage lasts as long as the tab.
const KEY = 'omnibus.side';

export function chosenSide() {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}
export function chooseSide(side) {
  try { sessionStorage.setItem(KEY, side); } catch {}
}
export function forgetSide() {
  try { sessionStorage.removeItem(KEY); } catch {}
}

// An account limited to one side (Settings › People, 2026-12-05; claude/USER_ACCESS.md): 'comics' or 'books', or null
// for both. The server refuses the other side; the pages skip the side picker and hide the switch.
export function accountSide() {
  try { const s = JSON.parse(localStorage.getItem('omnibus_user'))?.access?.side; return s === 'comics' || s === 'books' ? s : null; } catch { return null; }
}
export const homeOf = side => (side === 'books' ? '/books' : '/');
// The account as the server has it now (an admin may have changed the user's side or libraries): read on opening.
export async function refreshAccount(token, fetcher = fetch) {
  try {
    const r = await fetcher('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return;
    const me = await r.json();
    const was = JSON.parse(localStorage.getItem('omnibus_user') || 'null') || {};
    const { default_password, ...keep } = me || {};   // eslint-disable-line no-unused-vars
    localStorage.setItem('omnibus_user', JSON.stringify({ ...was, ...keep }));
  } catch {}
}

// The Books side's fonts (Literata, Inter), added once as a stylesheet link. If Google Fonts cannot be reached
// the page falls back to Georgia / the system font instead of failing.
export function loadBooksFonts() {
  if (typeof document === 'undefined' || document.getElementById('omnibus-books-fonts')) return;
  const l = document.createElement('link');
  l.id = 'omnibus-books-fonts'; l.rel = 'stylesheet';
  l.href = 'https://fonts.googleapis.com/css2?family=Literata:opsz,wght@7..72,400;7..72,600&family=Inter:wght@400;500;600&display=swap';
  document.head.appendChild(l);
}
