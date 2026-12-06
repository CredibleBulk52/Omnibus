import React from 'react';
import logo512 from '../assets/logo/books-logo-512.png';
import logo160 from '../assets/logo/books-logo-160.png';
import './booksLogo.css';

// The Books logo (user's art, 2026-12-05): the reader with round glasses on the green swirl, the Books side's
// counterpart to the Omnibus comics logo. size 'sm' uses the 160 px image (sidebar), anything else the 512 px one.
export default function BooksLogo({ size = 'lg', className = '', style }) {
  return <img src={size === 'sm' ? logo160 : logo512} className={`bk-logo ${className}`} style={style} alt="Omnibus Books" draggable={false} />;
}

// The Books splash (as the Comics shell has): the logo, breathing, on the reading room's dark.
export function BooksSplash({ label = 'Omnibus · Books' }) {
  return (
    <div className="bk-splash" role="status">
      <BooksLogo className="bk-splash-logo" />
      <span className="bk-splash-text">{label}</span>
    </div>
  );
}
