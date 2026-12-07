import React from 'react';
import { Link } from 'react-router-dom';
import { BooksIcon, ComicsIcon } from './NavigationIcons';
import { chooseSide } from './sideChoice';

// The Comics side's switch to Books (2026-12-07, user: the Books side's Comics | Books toggle, which users like, in the
// Comics sidebar's style): Comics lit, Books a link. Under the logo where the sidebar shows; in the top bar where it is
// hidden (phones).
export default function SideToggle({ className = '' }) {
  return (
    <nav className={`side-toggle ${className}`} aria-label="Side">
      <span className="side-toggle-on" aria-current="page" title="Comics"><ComicsIcon /><span className="side-toggle-name">Comics</span></span>
      <Link to="/books" onClick={() => chooseSide('books')} data-tip="Switch to Books">
        <BooksIcon /><span className="side-toggle-name">Books</span>
      </Link>
    </nav>
  );
}
