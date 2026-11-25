import React, { useEffect, useState } from 'react';
import { Routes, Route, Link, NavLink, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { getUser, isAdmin, doLogout } from '../../App';
import { chosenSide, chooseSide, loadBooksFonts } from '../../components/sideChoice';
import BooksHomePage from './BooksHomePage';
import BooksLibrary from './BooksHome';
import BookDetail from './BookDetail';
import BookGroupPage from './BookGroupPage';
import BooksScanReport from './BooksScanReport';
import './books.css';

// The Books shell (2026-11-25; claude/BOOKS_DESIGN.md "Shells"): its own header, navigation and look
// (night reading room). Loaded only when Books is opened. Shared with comics underneath: sign-in, the
// server, the account. The Omnibus name goes back to the side picker.
export default function BooksShell() {
  const location = useLocation();
  useEffect(() => {
    document.body.dataset.side = 'books';
    return () => { delete document.body.dataset.side; };
  }, []);
  useEffect(() => { chooseSide('books'); loadBooksFonts(); }, []);
  // Omnibus opened straight at the Books home in a new tab: the picker first.
  if (!chosenSide() && location.pathname.replace(/\/$/, '') === '/books') return <Navigate to="/start" replace />;
  return (
    <div className="bks-shell">
      <BooksHeader />
      <main className="bks-main">
        <Routes>
          <Route index element={<BooksHomePage />} />
          <Route path="library" element={<BooksLibrary tab="books" />} />
          <Route path="authors" element={<BooksLibrary tab="authors" />} />
          <Route path="series" element={<BooksLibrary tab="series" />} />
          <Route path="book/:id" element={<BookDetail />} />
          <Route path="author/:id" element={<BookGroupPage key="author" kind="author" />} />
          <Route path="series/:id" element={<BookGroupPage key="series" kind="series" />} />
          <Route path="report" element={isAdmin() ? <BooksScanReport /> : <Navigate to="/books" replace />} />
          <Route path="*" element={<Navigate to="/books" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function BooksHeader() {
  const navigate = useNavigate();
  const location = useLocation();
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState(false);
  const user = getUser();
  useEffect(() => { setMenu(false); }, [location.pathname]);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menu]);
  const search = e => { e.preventDefault(); navigate(`/books/library${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`); };
  const nav = [['/books', 'Home', true], ['/books/library', 'Library'], ['/books/authors', 'Authors'], ['/books/series', 'Series']];
  return (
    <header className="bks-header">
      <Link to="/start" className="bks-brand" title="Choose Comics or Books">Omnibus</Link>
      <nav className="bks-side" aria-label="Side">
        <Link to="/" onClick={() => chooseSide('comics')}>Comics</Link>
        <span aria-current="page">Books</span>
      </nav>
      <nav className="bks-nav" aria-label="Books">
        {nav.map(([to, label, end]) => <NavLink key={to} to={to} end={!!end} className={({ isActive }) => (isActive ? 'on' : '')}>{label}</NavLink>)}
      </nav>
      <form className="bks-search" role="search" onSubmit={search}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search the library" aria-label="Search books" />
      </form>
      {user && (
        <div className="bks-account" onClick={e => e.stopPropagation()}>
          <button type="button" className="bks-avatar" aria-haspopup="menu" aria-expanded={menu} aria-label={`Account: ${user.username}`} onClick={() => setMenu(m => !m)}>{user.username[0].toUpperCase()}</button>
          {menu && (
            <div className="bks-menu" role="menu">
              <div className="bks-menu-who"><strong>{user.username}</strong><span>{user.role}</span></div>
              <Link role="menuitem" to="/" onClick={() => chooseSide('comics')}>Switch to Comics</Link>
              {isAdmin() && <Link role="menuitem" to="/books/report">Books scan report</Link>}
              <button type="button" role="menuitem" className="bks-menu-out" onClick={() => doLogout(navigate)}>Sign out</button>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
