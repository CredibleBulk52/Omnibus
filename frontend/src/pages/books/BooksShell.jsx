import React, { useEffect, useState } from 'react';
import { Routes, Route, Link, NavLink, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { getUser, isAdmin, doLogout, useAppSettings } from '../../App';
import BookDownloads from './BookDownloads';
import { chosenSide, chooseSide, accountSide, loadBooksFonts } from '../../components/sideChoice';
import BooksHomePage from './BooksHomePage';
import BooksLibrary from './BooksHome';
import BookDetail from './BookDetail';
import BookGroupPage from './BookGroupPage';
import BooksSearchPage from './BooksSearchPage';
import BooksScanReport from './BooksScanReport';
import TopShelfPage from './topshelf/TopShelfPage';
import DiscoverPage from './discover/DiscoverPage';
import DiscoverShelfPage from './discover/DiscoverShelfPage';
import MyShelvesPage from './shelf/MyShelves';
import ShelfPage from './shelf/ShelfPage';
import { loadFinished } from './shelf/readState';
import { BooksLibraryAdmin, BooksReviewPage, BooksSettingsPage } from './admin/BooksAdmin';
import BooksSearch from './BooksSearch';
import BookListen from './BookListen';
import MiniPlayer from '../../audio/MiniPlayer';
import OfflineSaveChip from '../../components/OfflineSaveChip';
import OfflineBooks from './OfflineBooks';
import BooksAssistant from './assistant/BooksAssistant';
import ClubPage from './club/ClubPage';
import BkIcon from './icons';
import { getJson, chosenLibrary, chooseLibrary, BOOKS_ATTENTION_EVENT } from './booksApi';
import { AiActivity } from '../../components/AiInfo';
import BooksLogo, { BooksSplash } from '../../components/BooksLogo';
import './books.css';

// The Books shell (2026-11-25; claude/BOOKS_DESIGN.md "Shells"): its own sidebar, top bar and look
// (night reading room). Loaded only when Books is opened. Shared with comics underneath: sign-in, the
// server, the account. The Omnibus name goes back to the side picker.
function BooksBrand({ mobile = false }) {
  return (
    <Link to="/start" className={`bks-brand${mobile ? ' bks-brand-mobile' : ''}`} aria-label="Omnibus Books — choose Comics or Books">
      <BooksLogo size="sm" className="bks-brand-mark" />
      <span className="bks-brand-name">Omnibus<small>Books</small></span>
    </Link>
  );
}

export default function BooksShell() {
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const settings = useAppSettings();
  const canDownload = isAdmin() || settings.download_manager_admin_only !== 'true';
  // The library being browsed (2026-11-27): changing it reloads the page shown (the routes remount).
  const [library, setLibrary] = useState(chosenLibrary);
  const pickLibrary = id => { chooseLibrary(id); setLibrary(id); };
  // No connection: a banner points to the books saved on this device (2026-12-01).
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  useEffect(() => {
    document.body.dataset.side = 'books';
    return () => { delete document.body.dataset.side; };
  }, []);
  useEffect(() => { chooseSide('books'); loadBooksFonts(); }, []);
  // The splash (user 2026-12-05: the Books logo there): at least 1.2 s, as the Comics shell does.
  const [splashDone, setSplashDone] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSplashDone(true), 1200); return () => clearTimeout(t); }, []);
  // The ✓ on finished covers: read again on each visit (a book may have been finished in the reader).
  useEffect(() => { loadFinished(true); }, []);
  useEffect(() => { setNavOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = e => { if (e.key === 'Escape') setNavOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navOpen]);
  // Omnibus opened straight at the Books home in a new tab: the picker first.
  if (!chosenSide() && location.pathname.replace(/\/$/, '') === '/books') return <Navigate to="/start" replace />;
  if (!splashDone) return <BooksSplash />;
  return (
    <div className={`bks-shell${navOpen ? ' is-nav-open' : ''}`}>
      <BooksSidebar onClose={() => setNavOpen(false)} library={library} onLibrary={pickLibrary} canDownload={canDownload} />
      {navOpen && <button type="button" className="bks-scrim" aria-label="Close menu" onClick={() => setNavOpen(false)} />}
      <div className="bks-body">
        {!online && <div className="bks-offline-banner" role="status">You are offline. <Link to="/books/offline">Books on this device</Link> still open.</div>}
        <BooksTopbar onMenu={() => setNavOpen(true)} />
        <main className="bks-main" id="bks-main">
          <Routes key={library || 'all'}>
            <Route index element={<BooksHomePage />} />
            <Route path="downloads" element={canDownload ? <BookDownloads /> : <Navigate to="/books" replace />} />
            <Route path="library" element={<BooksLibrary tab="books" />} />
            <Route path="authors" element={<BooksLibrary tab="authors" />} />
            <Route path="series" element={<BooksLibrary tab="series" />} />
            <Route path="genres" element={<BooksLibrary tab="genres" />} />
            {/* The Fiction Library (2026-12-01; claude/BOOKS_ROADMAP.md): genres as a bookstore's sections, books by author. */}
            <Route path="fiction" element={<BooksLibrary key="fiction-books" tab="books" dept="fiction" />} />
            <Route path="fiction/series" element={<BooksLibrary key="fiction-series" tab="series" dept="fiction" />} />
            <Route path="fiction/authors" element={<BooksLibrary key="fiction-authors" tab="authors" dept="fiction" />} />
            {/* The Non-fiction Library (2026-12-01): sections and shelves like a library's stacks (placement.js). */}
            <Route path="nonfiction" element={<BooksLibrary key="nonfiction-books" tab="books" dept="nonfiction" />} />
            <Route path="nonfiction/series" element={<BooksLibrary key="nonfiction-series" tab="series" dept="nonfiction" />} />
            <Route path="nonfiction/authors" element={<BooksLibrary key="nonfiction-authors" tab="authors" dept="nonfiction" />} />
            <Route path="search" element={<BooksSearchPage />} />
            <Route path="book/:id" element={<BookDetail />} />
            {/* The audiobook player (2026-12-06; BookListen.jsx). */}
            <Route path="listen/:id" element={<BookListen />} />
            <Route path="author/:id" element={<BookGroupPage key="author" kind="author" />} />
            <Route path="series/:id" element={<BookGroupPage key="series" kind="series" />} />
            <Route path="genre/:id" element={<BookGroupPage key="genre" kind="genre" />} />
            <Route path="tag/:id" element={<BookGroupPage key="tag" kind="tag" />} />
            <Route path="top-shelf" element={<TopShelfPage isAdmin={isAdmin()} />} />
            <Route path="discover" element={<DiscoverPage canDownload={canDownload} />} />
            <Route path="discover/:shelf" element={<DiscoverShelfPage canDownload={canDownload} />} />
            {/* Reading Orders retired (user, 2026-12-01): series are in order in the Library; reading orders are shelves. */}
            <Route path="reading-orders" element={<Navigate to="/books/series" replace />} />
            <Route path="shelves" element={<MyShelvesPage />} />
            <Route path="shelves/:id" element={<ShelfPage />} />
            {/* The book club (2026-12-05; claude/BOOKS_CLUB_PLAN.md). */}
            <Route path="club" element={<ClubPage canDownload={canDownload} />} />
            <Route path="offline" element={<OfflineBooks />} />
            <Route path="report" element={isAdmin() ? <BooksScanReport /> : <Navigate to="/books" replace />} />
            {/* Admin (2026-11-26): Library, Metadata review, a book's metadata, and the shared settings in the Books look. */}
            <Route path="admin" element={isAdmin() ? <BooksLibraryAdmin /> : <Navigate to="/books" replace />} />
            <Route path="admin/review" element={isAdmin() ? <BooksReviewPage /> : <Navigate to="/books" replace />} />
            <Route path="book/:id/metadata" element={isAdmin() ? <BookDetail toolsOpen /> : <Navigate to="/books" replace />} />
            <Route path="settings" element={isAdmin() ? <BooksSettingsPage /> : <Navigate to="/books" replace />} />
            <Route path="*" element={<Navigate to="/books" replace />} />
          </Routes>
        </main>
      </div>
      {/* The bookseller (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md): on every Books page, once a library is open. */}
      <BooksAssistant canDownload={canDownload} />
      {/* The audiobook playing, on every Books page but the player (2026-12-06; audio/MiniPlayer.jsx). */}
      <MiniPlayer side="books" />
      <OfflineSaveChip side="books" />
    </div>
  );
}

// Kept tight (user, 2026-11-26: "we're starting to proliferate tabs"). Metadata review and the scan report open from
// Manage library (its badge counts what waits for review).
const GROUPS = [
  // Fiction and Non-fiction replace the Library entry (2026-12-01); /books/library still works for links and unsorted books.
  // The same four groups as the Comics sidebar (2026-12-09, user: "Browse/Must reads/Mine/Tools"): Browse, Must reads
  // (Top Shelf and Discover), Mine (the reader's own) and Tools (Downloads for those allowed; admins add Manage library
  // and Settings below).
  ['Browse', [['/books', 'Home', 'home', true], ['/books/fiction', 'Fiction', 'fiction'], ['/books/nonfiction', 'Non-fiction', 'library']]],
  ['Must reads', [['/books/top-shelf', 'Top Shelf', 'top'], ['/books/discover', 'Discover', 'compass']]],
  ['Mine', [['/books/shelves', 'My Shelves', 'shelves'], ['/books/club', 'Book Club', 'club'], ['/books/offline', 'On this device', 'device']]],
  ['Tools', [['/books/downloads', 'Downloads', 'orders', false, 0, 'download']]],
];

function BooksSidebar({ onClose, library, onLibrary, canDownload }) {
  const location = useLocation();
  const librarySection = /^\/books\/(?:book|authors?|series|genres?|tag)(?:\/|$)/.test(location.pathname);
  // Book management stays with its book in the Library.
  const careSection = /^\/books\/(?:admin|report)(?:\/|$)/.test(location.pathname);
  const admin = isAdmin();
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (!admin) return;
    let latest = 0;
    function refresh(event) {
      const request = ++latest;
      if (Number.isFinite(event?.detail)) {
        setWaiting(event.detail);
        return;
      }
      getJson('/api/admin/bookshelf/attention').then(d => {
        if (request === latest) setWaiting(d.total || 0);
      }).catch(() => {});
    }
    refresh();
    const timer = setInterval(refresh, 120000);
    window.addEventListener(BOOKS_ATTENTION_EVENT, refresh);
    return () => {
      latest++;
      clearInterval(timer);
      window.removeEventListener(BOOKS_ATTENTION_EVENT, refresh);
    };
  }, [admin]);
  // Admins: the Books library tools and the settings both sides share (like the comics sidebar's admin items).
  const groups = GROUPS.map(([label, items]) => [label, label === 'Tools' && admin
    ? [...items, ['/books/admin', 'Manage library', 'library', false, waiting], ['/books/settings', 'Settings', 'settings']] : items]);
  return (
    <aside className="bks-sidebar" aria-label="Books">
      <div className="bks-sidebar-top">
        <BooksBrand />
        <button type="button" className="bks-iconbtn bks-sidebar-close" aria-label="Close menu" onClick={onClose}><BkIcon name="close" /></button>
      </div>
      {/* A Books-only account (2026-12-05) has no other side to switch to. */}
      {!accountSide() && <nav className="bks-side" aria-label="Side">
        <Link to="/" onClick={() => chooseSide('comics')}>Comics</Link>
        <span aria-current="page">Books</span>
      </nav>}
      <LibrarySwitch library={library} onLibrary={onLibrary} />
      <nav className="bks-sidenav" aria-label="Books sections">
        {groups.map(([label, all]) => [label, all.filter(i => i[5] !== 'download' || canDownload)]).filter(([, items]) => items.length).map(([label, items]) => (
          <div className="bks-sidegroup" key={label}>
            <p className="bks-sidegroup-label">{label}</p>
            {items.map(([to, text, icon, end, badge]) => (
              <NavLink key={to} to={to} end={!!end} className={({ isActive }) => (isActive || (librarySection && to === '/books/library') || (careSection && to === '/books/admin') ? 'on' : '')}>
                <BkIcon name={icon} /><span>{text}</span>
                {badge > 0 && <span className="bks-badge" title={`${badge} need${badge === 1 ? 's' : ''} you (Manage library)`}>{badge > 99 ? '99+' : badge}</span>}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="bks-sidebar-foot" aria-hidden="true" />
    </aside>
  );
}

// Libraries (2026-11-27, like comics): shown once there is more than one. "All libraries" browses every book.
// Hidden while every library is a kind's own folder (Fiction, Non-fiction): the two Library links below already are
// those (user, 2026-12-02). A library with no kind brings it back.
function LibrarySwitch({ library, onLibrary }) {
  const location = useLocation();
  const [libs, setLibs] = useState(null);
  useEffect(() => { getJson('/api/bookshelf/libraries').then(d => setLibs(d), () => setLibs(null)); }, [location.pathname]);
  const shown = Boolean(libs) && libs.libraries.length >= 2 && libs.libraries.some(l => !l.kind);
  // A library that has gone (removed in Manage library), or a choice saved before the switch was hidden: back to all.
  useEffect(() => { if (libs && library && (!shown || !libs.libraries.some(l => l.id === library))) onLibrary(''); }, [libs, library, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shown) return null;
  return (
    <label className="bks-libswitch">
      <span>Library</span>
      <select value={library || ''} onChange={e => onLibrary(e.target.value)} aria-label="Library">
        <option value="">All libraries ({libs.total})</option>
        {libs.libraries.map(l => <option key={l.id} value={l.id}>{l.name} ({l.books})</option>)}
      </select>
    </label>
  );
}

function BooksTopbar({ onMenu }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [menu, setMenu] = useState(false);
  const user = getUser();
  useEffect(() => { setMenu(false); }, [location.pathname]);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menu]);
  return (
    <header className="bks-topbar">
      <button type="button" className="bks-iconbtn bks-menu-btn" aria-label="Open menu" onClick={onMenu}><BkIcon name="menu" /></button>
      <BooksBrand mobile />
      <BooksSearch />
      {/* The AI activity feed (shared with comics; admins only, Appearance switch). */}
      <AiActivity />
      {user && (
        <div className="bks-account" onClick={e => e.stopPropagation()}>
          <button type="button" className="bks-avatar" aria-haspopup="menu" aria-expanded={menu} aria-label={`Account: ${user.username}`} onClick={() => setMenu(m => !m)}>{user.username[0].toUpperCase()}</button>
          {menu && (
            <div className="bks-menu" role="menu">
              <div className="bks-menu-who"><strong>{user.username}</strong><span>{user.role}</span></div>
              {!accountSide() && <Link role="menuitem" to="/" onClick={() => chooseSide('comics')}>Switch to Comics</Link>}
              {isAdmin() && <Link role="menuitem" to="/books/admin">Books library</Link>}
              {isAdmin() && <Link role="menuitem" to="/books/settings">Settings</Link>}
              <button type="button" role="menuitem" className="bks-menu-out" onClick={() => doLogout(navigate)}>Sign out</button>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
