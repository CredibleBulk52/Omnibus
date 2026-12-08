import React, { useState } from 'react';
import { Link } from 'react-router-dom';

// A book's additional tags (tagging v2 step 6, 2026-12-08; claude/BOOKS_TAGGING_V2.md): strongest first; a term is a
// link to its books once 2 or more share it. extra: [{ term, weight, books }].
export function ExtraChips({ extra }) {
  // A broader tag (2026-12-08: Ancient Rome over Imperial Rome) comes last, outlined, always a link.
  return <span className="bks-chips bks-extra-chips">{extra.map(({ term, weight, books, broader }) => books >= 2 || broader
    ? <Link key={term} className={`bks-chip bks-chip-tag bks-chip-extra${weight >= 3 ? ' is-strong' : ''}${broader ? ' bks-chip-broader' : ''}`} to={`/books/tag/${encodeURIComponent(term)}`}
        title={broader ? `A broader tag: ${books} books` : `${books} books`}>{term}</Link>
    : <span key={term} className={`bks-chip bks-chip-extra is-alone${weight >= 3 ? ' is-strong' : ''}`} title="Only this book so far">{term}</span>)}</span>;
}

// Under the scheme tags, closed until asked (user, 2026-12-07).
export default function ExtraTags({ extra }) {
  const [open, setOpen] = useState(false);
  if (!extra?.length) return null;
  return (
    <div className="bks-extra">
      <button type="button" className="bks-extra-toggle" aria-expanded={open} aria-controls="book-extra-tags" onClick={() => setOpen(o => !o)}>
        Additional tags ({extra.length}) <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && <div id="book-extra-tags"><ExtraChips extra={extra} /></div>}
    </div>
  );
}
