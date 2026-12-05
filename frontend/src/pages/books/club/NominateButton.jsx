import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import Nominate, { CLUB_CHANGED } from './Nominate';

// ─── Nominate for the book club, beside Read and the Nightstand (2026-12-05, user: on book pages, the hover cards and
// the Top Shelf heroes; secondary to Read and Listen) ───
// Members only. A book already the club's says so and leads to the club page instead.
let summary = null, loading = null;
const listeners = new Set();
function loadSummary(force = false) {
  if (!force && (summary || loading)) return loading || Promise.resolve(summary);
  loading = getJson('/api/bookshelf/club/summary').then(d => { summary = d; }, () => { summary = { member: false, books: {} }; })
    .finally(() => { loading = null; listeners.forEach(f => f(summary)); });
  return loading;
}
if (typeof window !== 'undefined') window.addEventListener(CLUB_CHANGED, () => loadSummary(true));
export function useClubSummary() {
  const [s, setS] = useState(summary);
  useEffect(() => { listeners.add(setS); loadSummary(); return () => listeners.delete(setS); }, []);
  return s;
}
const STATE = { pool: '★ On the club’s shelf', reading: '★ The club’s read', read: 'Read by the club' };

export default function NominateButton({ bookId, title, className = 'bks-btn bks-nightstand-btn bkc-nominate-btn', onOpen = null, onClose = null }) {
  const club = useClubSummary();
  const [open, setOpen] = useState(false);
  if (!club?.member || !bookId) return null;
  const state = club.books?.[bookId];
  if (state) return <Link className={`${className} is-on`} to="/books/club" title={`See it on ${club.name || 'the book club'}’s page`}>{STATE[state]}</Link>;
  return <>
    <button type="button" className={className} onClick={() => { onOpen?.(); setOpen(true); }} title={`Put it in ${club.name || 'the book club'}’s pool`}>☆ Nominate for book club</button>
    {open && <Nominate bookId={bookId} title={title} onClose={() => { setOpen(false); onClose?.(); }} />}
  </>;
}
