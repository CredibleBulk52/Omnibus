import React, { useEffect } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import OmnibusLogo from './OmnibusLogo';
import { accountSide, chooseSide, homeOf, loadBooksFonts } from './sideChoice';
import { getUser, doLogout } from '../App';
import BooksLogo from './BooksLogo';
import './sidePicker.css';

// Comics or Books (2026-11-25; claude/BOOKS_DESIGN.md "Shells"). Each side keeps its own look, so each
// tile previews it. Since 2026-12-05 (claude/LANDING_AND_LOGOS.md) the tiles are two covers: a comic book and a hardcover.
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
          {/* Two covers (user 2026-12-05, mockup A on the "Omnibus landing page" canvas): Comics as a comic-book cover,
              Books as a clothbound hardcover; the two logos the same size. */}
          <Link to="/" className="sp-tile sp-comics" onClick={pick('comics')}>
            <span className="sp-comics-dots" aria-hidden="true" />
            <span className="sp-comics-rays" aria-hidden="true" />
            <span className="sp-mast">
              <span className="sp-comics-word">Comics</span>
              <span className="sp-issue" aria-hidden="true"><small>Omnibus</small>No.1</span>
            </span>
            <span className="sp-emblem"><OmnibusLogo className="sp-comics-logo" /></span>
            <span className="sp-pow" aria-hidden="true">Pow!</span>
            <span className="sp-caption">Your collection, series, events and pull box</span>
          </Link>
          <Link to="/books" className="sp-tile sp-books" onClick={pick('books')}>
            <span className="sp-cloth">
              <span className="sp-weave" aria-hidden="true" />
              <span className="sp-hinge" aria-hidden="true" />
              <span className="sp-foil-frame" aria-hidden="true" />
              <span className="sp-imprint">Omnibus</span>
              <span className="sp-emblem"><span className="sp-medallion"><BooksLogo className="sp-books-logo" /></span></span>
              <span className="sp-books-word">Books</span>
              <span className="sp-books-sub">Novels, nonfiction and audiobooks</span>
            </span>
            <span className="sp-pages" aria-hidden="true" />
          </Link>
        </div>
        <p className="sp-foot">You can switch sides any time from the top bar. <button type="button" className="sp-signout" onClick={() => doLogout(navigate)}>Sign out</button></p>
      </main>
    </div>
  );
}
