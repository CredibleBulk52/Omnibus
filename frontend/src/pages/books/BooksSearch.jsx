import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getJson } from './booksApi';
import BkIcon from './icons';

// The Books top-bar search (2026-12-01, like the comics' TopbarSearch): suggestions as you type, from
// /api/bookshelf/suggest (bookSearch.js: books, series, authors, genres; forgiving matching; an ISBN; "<series> 3").
// ↑/↓ choose, Enter opens the chosen hit (or the results page, BooksSearchPage.jsx), Escape closes.
const TYPE = { book: 'Book', series: 'Series', author: 'Author', genre: 'Genre', tag: 'Tag' };

export default function BooksSearch() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const box = useRef(null), input = useRef(null), seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setItems([]); return undefined; }
    const n = ++seq.current;
    const t = setTimeout(() => {
      getJson(`/api/bookshelf/suggest?q=${encodeURIComponent(q)}`)
        .then(d => { if (n === seq.current) { setItems(d.results || []); setHi(-1); } }, () => {});
    }, 180);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const away = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);

  const done = () => { setOpen(false); setItems([]); setQuery(''); input.current?.blur(); };
  const go = url => { done(); navigate(url); };
  // Enter with nothing chosen, or All results: the results page (2026-12-08).
  const all = () => { const q = query.trim(); done(); navigate(q ? `/books/search?q=${encodeURIComponent(q)}` : '/books/library'); };
  const submit = e => {
    e.preventDefault();
    if (open && hi >= 0 && items[hi]) go(items[hi].url); else all();
  };
  const key = e => {
    if (e.key === 'Escape') { if (open && items.length) setOpen(false); else { setQuery(''); input.current?.blur(); } return; }
    if (!items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi(h => Math.min(items.length - 1, h + 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(-1, h - 1)); }
  };
  const show = open && items.length > 0 && query.trim().length >= 2;

  return (
    <form className="bks-search" role="search" ref={box} onSubmit={submit}>
      <BkIcon name="search" size={18} />
      <input ref={input} value={query} placeholder="Search books, authors, series" aria-label="Search books"
        role="combobox" aria-expanded={show} aria-controls="bks-suggest" aria-autocomplete="list"
        aria-activedescendant={show && hi >= 0 ? `bks-suggest-${hi}` : undefined}
        onChange={e => { setQuery(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={key} />
      {show && <ul id="bks-suggest" className="bks-suggest" role="listbox" aria-label="Suggestions">
        {items.map((it, i) => (
          <li key={`${it.type}-${it.id}`} id={`bks-suggest-${i}`} role="option" aria-selected={i === hi} className={i === hi ? 'is-on' : ''}
            onMouseEnter={() => setHi(i)} onMouseDown={e => { e.preventDefault(); go(it.url); }}>
            <span className={`bks-suggest-thumb t-${it.type}`} aria-hidden="true">
              {it.thumb ? <img src={it.thumb} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} />
                : <span>{it.label.replace(/^the\s+/i, '').slice(0, 1).toUpperCase()}</span>}
            </span>
            <span className="bks-suggest-text"><b>{it.label}</b>{it.sub ? <small>{it.sub}</small> : null}</span>
            <span className={`bks-suggest-type t-${it.type}`}>{TYPE[it.type] || it.type}</span>
          </li>))}
        <li className="bks-suggest-all" role="option" aria-selected={false} onMouseDown={e => { e.preventDefault(); all(); }}>
          All results for “{query.trim()}” ↵</li>
      </ul>}
    </form>
  );
}
