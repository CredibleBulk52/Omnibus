import React, { useEffect, useState } from 'react';
import { getJson } from '../booksApi';
import { Face, useBooksellerStatus } from './BooksAssistant';
import { AiInfo } from '../../../components/AiInfo';
import './booksAssistant.css';

// ─── The bookseller's second opinion (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md round 3; admins) ───
// On a followed series or author, a release waiting for a choice, and a book's record (Manage book). He advises; the
// admin decides; nothing here starts or changes a download. A record's flags on fixable fields have Apply (the user's
// choice), which is the same edit as Manage book's Edit (the field is then locked). The latest review is shown again.
// subject: follow | release | record. nameOf(target): what a flag is about, as the page names it (a book, a release).
const VERDICT = { fine: 'Looks right', check: 'Worth a look', problem: 'Something is wrong' };
const FIELD = { title: 'Title', subtitle: 'Subtitle', authors: 'Authors', series: 'Series', seriesIndex: 'Series number', firstPublished: 'First published', language: 'Language', kind: 'Fiction or non-fiction', other: 'Other' };
const send = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export default function SecondOpinion({ subject, id, releases = null, nameOf = null, onApplied = null, what = null }) {
  const [status] = useBooksellerStatus();
  const [review, setReview] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [applied, setApplied] = useState({}), [open, setOpen] = useState(true);
  useEffect(() => {
    setReview(null); setApplied({});
    let live = true;
    getJson(`/api/books-assistant/review?subject=${subject}&id=${encodeURIComponent(id)}`).then(d => { if (live) setReview(d?.review || null); }, () => {});
    return () => { live = false; };
  }, [subject, id]);
  if (!status?.enabled || !status.admin) return null;   // admins only (the route is too)
  const name = status.name || 'Mortimer Vellum';
  async function ask() {
    setBusy(true); setError(''); setApplied({}); setOpen(true);
    try { setReview(await send('/api/books-assistant/review', { subject, id, ...(releases ? { releases } : {}) })); } catch (e) { setError(e.message); }
    setBusy(false);
  }
  async function apply(flag, i) {
    setApplied(a => ({ ...a, [i]: 'busy' }));
    try { await send(`/api/admin/bookshelf/books/${encodeURIComponent(id)}`, { fields: flag.fix }, 'PUT'); setApplied(a => ({ ...a, [i]: 'done' })); await onApplied?.(); }
    catch (e) { setApplied(a => ({ ...a, [i]: e.message })); }
  }
  const label = t => (subject === 'record' ? FIELD[t] || t : nameOf?.(t) || t);
  return (
    <div className={`bks-so bks-so-${subject}`}>
      <div className="bks-so-bar">
        <button type="button" className="bks-btn bks-so-ask" onClick={ask} disabled={busy} title={`${name} reviews ${what || 'this'}; he only advises`}>
          <Face status={status} />{busy ? `${name.split(' ')[0]} is looking it over…` : review ? 'Ask again' : 'Second opinion'}</button>
        {review && !busy && <button type="button" className="bks-linkbtn" onClick={() => setOpen(o => !o)} aria-expanded={open}>{open ? 'Hide' : 'Show'} his review</button>}
      </div>
      {error && <p className="bks-as-error" role="alert">{error}</p>}
      {review && open && !busy && (
        <section className={`bks-so-card is-${review.verdict}`} aria-label={`${name}'s second opinion`}>
          <p className="bks-so-head"><span className="bks-so-verdict">{VERDICT[review.verdict] || review.verdict}</span>
            <small>{new Date(review.at).toLocaleString()} · advice only</small><AiInfo request={review.ai_request} /></p>
          <div className="bks-as-say"><p>{review.summary}</p></div>
          {review.flags.length > 0 && <ul className="bks-so-flags">{review.flags.map((f, i) => (
            <li key={`${f.target}-${i}`}>
              <span className="bks-so-chip">{f.label}</span>
              <div><strong>{label(f.target)}</strong>
                {f.suggested != null && <span className="bks-so-suggest"> → {f.suggested || '(none)'}</span>}
                <p>{f.note}</p>
                {f.fix && (applied[i] === 'done' ? <span className="bks-so-done">Applied ✓</span>
                  : <button type="button" className="bks-btn" disabled={applied[i] === 'busy'} onClick={() => apply(f, i)}>{applied[i] === 'busy' ? 'Applying…' : 'Apply'}</button>)}
                {applied[i] && !['busy', 'done'].includes(applied[i]) && <p className="bks-as-error" role="alert">{applied[i]}</p>}
              </div>
            </li>))}</ul>}
        </section>
      )}
    </div>
  );
}
