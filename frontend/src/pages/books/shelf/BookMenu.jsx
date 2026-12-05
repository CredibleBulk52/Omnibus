import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { markRead, useFinished } from './readState';
import { useShelf } from './shelfContext';
import AddToShelf, { SHELVES_CHANGED } from './AddToShelf';
import Nominate from '../club/Nominate';
import { useClubSummary } from '../club/NominateButton';
import { getJson } from '../booksApi';

// ─── ⋮ on a book's cover (2026-12-01; user: the same menu as comics, with add to and remove from a shelf) ───
// Mark as read / unread, Add to a shelf…, and on one of the reader's own shelves, Remove from this shelf. The panel is
// drawn in the Books shell (its colours), placed under the button so a shelf never clips it; it closes on a click
// outside, Escape, scrolling or resizing.
// Outside the Books shell (the reader), a layer that only carries the shell's colours (display: contents).
export const booksLayer = () => {
  const shell = document.querySelector('.bks-shell:not(.bks-float)');
  if (shell) return shell;
  let layer = document.getElementById('bks-float');
  if (!layer) { layer = document.createElement('div'); layer.id = 'bks-float'; layer.className = 'bks-shell bks-float'; document.body.appendChild(layer); }
  return layer;
};

export function MenuPanel({ anchor, onClose, heading, children }) {
  const panel = useRef(null);
  const [pos, setPos] = useState(null);
  useEffect(() => {
    const r = anchor.current?.getBoundingClientRect();
    if (r) setPos({ top: Math.min(r.bottom + 6, window.innerHeight - 220), left: Math.max(8, Math.min(r.left, window.innerWidth - 238)) });
    const outside = e => { if (!panel.current?.contains(e.target) && !anchor.current?.contains(e.target)) onClose(); };
    const escape = e => { if (e.key === 'Escape') { onClose(); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', onClose, true); window.removeEventListener('resize', onClose);
    };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (pos) panel.current?.querySelector('button')?.focus(); }, [pos]);
  if (!pos) return null;
  return createPortal(
    <div className="bks-menu-panel" role="menu" ref={panel} style={{ top: pos.top, left: pos.left }} onClick={e => e.stopPropagation()}>
      {heading && <div className="bks-menu-panel-title">{heading}</div>}
      {children}
    </div>, booksLayer());
}

// ⋮ also opens from the hover card (2026-12-05, user: the card keeps Read and Listen; the Nightstand, the book club and
// shelves are in this menu, as on the thumbnail). inline: drawn in a row, not over a cover. onHold(true|false): the
// card stays open while the menu or one of its dialogs is open.
export default function BookMenu({ book, finished: given, inline = false, onHold = null }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [nominating, setNominating] = useState(false);   // the book club (2026-12-05)
  const [stand, setStand] = useState(null);   // on the Nightstand? (read when the menu opens)
  const club = useClubSummary();
  const clubState = club?.books?.[book.id];
  const holding = open || adding || nominating, first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } onHold?.(holding); }, [holding]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    getJson(`/api/bookshelf/books/${encodeURIComponent(book.id)}/shelves`).then(d => { if (live) setStand(!!d?.shelves?.find(s => s.kind === 'nightstand')?.hasBook); }, () => {});
    return () => { live = false; };
  }, [open, book.id]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const toggle = useRef(null);
  const known = useFinished(book.id);
  const finished = known ?? !!given;
  const shelf = useShelf();
  const removable = shelf?.canEdit && shelf.singles?.has(book.id);
  const stop = e => { e.stopPropagation(); e.preventDefault(); };
  async function act(fn) {
    setBusy(true); setNote('');
    try { await fn(); setOpen(false); } catch (e) { setNote(e.message || 'That did not work. Try again.'); }
    setBusy(false);
  }
  return <>
    <button type="button" ref={toggle} className={`bks-book-menu${inline ? ' is-inline' : ''}${open ? ' is-open' : ''}`} aria-label={`More for ${book.title}`} aria-haspopup="menu" aria-expanded={open}
      onClick={e => { stop(e); setNote(''); setOpen(o => !o); }}><span aria-hidden="true">⋮</span></button>
    {open && <MenuPanel anchor={toggle} heading={book.title} onClose={() => setOpen(false)}>
      {finished
        ? <button type="button" role="menuitem" disabled={busy} onClick={() => act(() => markRead(book.id, false))}>↺ Mark as unread</button>
        : <button type="button" role="menuitem" disabled={busy} onClick={() => act(() => markRead(book.id, true))}>✓ Mark as read</button>}
      {stand !== null && <button type="button" role="menuitem" disabled={busy} onClick={() => act(async () => {
        if (stand) await getJson(`/api/bookshelf/shelves/nightstand/items/book/${encodeURIComponent(book.id)}`, { method: 'DELETE' });
        else await getJson('/api/bookshelf/shelves/nightstand/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'book', id: book.id }) });
        window.dispatchEvent(new Event(SHELVES_CHANGED));
      })}>{stand ? '− Take off my Nightstand' : '＋ Put on my Nightstand'}</button>}
      <button type="button" role="menuitem" onClick={() => { setOpen(false); setAdding(true); }}>＋ Add to a shelf…</button>
      {club?.member && (clubState ? <a role="menuitem" className="bks-menu-link" href="/books/club" onClick={() => setOpen(false)}>{clubState === 'pool' ? '★ On the club’s shelf' : clubState === 'reading' ? '★ The club’s read' : '★ Read by the club'}</a>
        : <button type="button" role="menuitem" onClick={() => { setOpen(false); setNominating(true); }}>☆ Nominate for the book club…</button>)}
      {removable && <button type="button" role="menuitem" className="bks-menu-danger" disabled={busy} onClick={() => act(() => shelf.remove(book))}>− Remove from this shelf</button>}
      {note && <div className="bks-menu-note" role="alert">{note}</div>}
    </MenuPanel>}
    {adding && <AddToShelf bookId={book.id} title={book.title} onClose={() => setAdding(false)} />}
    {nominating && <Nominate bookId={book.id} title={book.title} onClose={() => setNominating(false)} />}
  </>;
}
