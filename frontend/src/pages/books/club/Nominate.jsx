import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import { booksLayer } from '../shelf/BookMenu';
import { useClubSummary } from './NominateButton';

// ─── Nominate a book for the book club (2026-12-05; claude/BOOKS_CLUB_PLAN.md) ───
// From a book's ⋮ menu or page (a library book: { bookId }), or a Discover card (a book the library lacks: the card
// itself). A short pitch is optional. The club page listens for CLUB_CHANGED to reload.
export const CLUB_CHANGED = 'omnibus:books-club-changed';
export const clubSend = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

export default function Nominate({ bookId = null, item = null, comic = null, title, onClose }) {
  const [pitch, setPitch] = useState('');
  // A host can nominate for the member who suggested it (2026-12-05).
  const club = useClubSummary();
  const [forWhom, setFor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    box.current?.querySelector('textarea')?.focus();
    const esc = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const by = forWhom ? { nominatedBy: forWhom } : {};
      await clubSend('/api/bookshelf/club/pool', comic ? { comic, pitch, ...by } : bookId ? { bookId, pitch, ...by } : { title: item.title, authors: item.authors || [], book: item, pitch, ...by });
      setDone(true); window.dispatchEvent(new Event(CLUB_CHANGED));
    } catch (e2) { setError(e2.message); }
    setBusy(false);
  }
  return createPortal(
    <div className="bks-dialog-back" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bks-dialog bkc-nominate" role="dialog" aria-modal="true" aria-labelledby="bkc-nominate-title" ref={box}>
        <header className="bks-dialog-head">
          <div><p className="bks-eyebrow">Nominate for the book club</p><h2 id="bkc-nominate-title">{title}</h2></div>
          <button type="button" className="bks-iconbtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        {done ? <>
          <p>It is on the club’s nomination shelf. The host will spin the wheel or call a vote.</p>
          <p className="bkc-dialog-actions"><Link className="bks-btn bks-btn-primary" to="/books/club" onClick={onClose}>See the pool</Link>
            <button type="button" className="bks-btn" onClick={onClose}>Done</button></p>
        </> : <form onSubmit={submit}>
          {club?.host && club.members?.length > 0 && <label className="bkc-field"><span>Nominated by</span>
            <select value={forWhom} onChange={e => setFor(e.target.value)}><option value="">You</option>
              {club.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
          <label className="bkc-field"><span>Why this one? <small>(optional)</small></span>
            <textarea rows={3} maxLength={400} value={pitch} onChange={e => setPitch(e.target.value)} placeholder="A line to make the case for it" /></label>
          {error && <p className="bks-dialog-error" role="alert">{error}</p>}
          <p className="bkc-dialog-actions"><button type="submit" className="bks-btn bks-btn-primary" disabled={busy}>{busy ? 'Nominating…' : 'Nominate'}</button>
            <button type="button" className="bks-btn" onClick={onClose}>Cancel</button></p>
        </form>}
      </div>
    </div>, booksLayer());
}
