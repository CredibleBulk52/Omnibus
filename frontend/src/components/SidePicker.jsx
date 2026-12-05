import React, { useEffect } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import OmnibusLogo from './OmnibusLogo';
import { accountSide, chooseSide, homeOf, loadBooksFonts } from './sideChoice';
import { getUser, doLogout } from '../App';
import wood from '../pages/books/assets/wood-dark-oak.jpg';
import './sidePicker.css';

// Comics or Books (2026-11-25; claude/BOOKS_DESIGN.md "Shells"). Each side keeps its own look, so each
// tile previews it: the comics banner, the Books night reading room on a wood shelf.
export default function SidePicker() {
  const navigate = useNavigate();
  const user = getUser();
  useEffect(() => { document.title = 'Omnibus'; loadBooksFonts(); }, []);
  const pick = side => () => chooseSide(side);
  // An account limited to one side goes straight there (2026-12-05).
  const only = accountSide();
  if (only) { chooseSide(only); return <Navigate to={homeOf(only)} replace />; }
  return (
    <div className="sp-page">
      <main className="sp-main">
        <p className="sp-hello">{user ? `Hi ${user.username}` : 'Welcome'}</p>
        <h1 className="sp-ask">What are you reading?</h1>
        <div className="sp-tiles">
          <Link to="/" className="sp-tile sp-comics" onClick={pick('comics')}>
            <span className="sp-comics-dots" aria-hidden="true" />
            <OmnibusLogo className="sp-comics-logo" />
            <span className="sp-comics-word">Comics</span>
            <span className="sp-sub">Series, events, Top Shelf and your pull box</span>
          </Link>
          <Link to="/books" className="sp-tile sp-books" onClick={pick('books')}>
            <span className="sp-books-shelf" aria-hidden="true" style={{ backgroundImage: `linear-gradient(rgba(12,10,8,.55), rgba(12,10,8,.55)), url(${wood})` }}>
              <span className="sp-spine" style={{ background: 'linear-gradient(160deg,#4C86AD,#162B3B)' }} />
              <span className="sp-spine" style={{ background: 'linear-gradient(160deg,#D08A45,#5E2716)' }} />
              <span className="sp-spine sp-spine-tall" style={{ background: 'linear-gradient(160deg,#5C9478,#1B3226)' }} />
              <span className="sp-spine" style={{ background: 'linear-gradient(160deg,#856AAE,#271A3B)' }} />
              <span className="sp-board" style={{ backgroundImage: `url(${wood})` }} />
            </span>
            <span className="sp-books-word">Books</span>
            <span className="sp-sub">Novels and nonfiction, by author and series</span>
          </Link>
        </div>
        <p className="sp-foot">You can switch sides any time from the top bar. <button type="button" className="sp-signout" onClick={() => doLogout(navigate)}>Sign out</button></p>
      </main>
    </div>
  );
}
