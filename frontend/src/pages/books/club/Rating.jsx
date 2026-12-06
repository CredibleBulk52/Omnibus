import React, { useState } from 'react';
import { clubSend } from './clubCore';

// ─── Stars and rating a read (half stars, or "I didn't read it"); shared by both club pages (2026-12-05) ───
// Stars in halves (2026-12-05): a half star is the left half lit.
export function Stars({ value }) {
  const v = Math.round((Number(value) || 0) * 2) / 2;
  return <span className="bkc-stars" role="img" aria-label={`${value} out of 5`}>{[1, 2, 3, 4, 5].map(i => <span key={i} aria-hidden="true" className={i <= v ? 'is-on' : i - 0.5 === v ? 'is-half' : ''}>★</span>)}</span>;
}
const starsText = n => `${n} star${n === 1 ? '' : 's'}`;

export function RateRead({ read, onAct, compact = false }) {
  const mine = read.rating?.mine;
  const [open, setOpen] = useState(false);
  const [stars, setStars] = useState(mine?.dnr ? 0 : mine?.stars || 0);
  const [line, setLine] = useState(mine?.line || '');
  const save = () => onAct(() => clubSend(`/api/bookshelf/club/reads/${read.id}/rating`, { stars, line }, 'PUT'), 'Thanks — your rating is in.').then(ok => { if (ok) setOpen(false); });
  const dnr = () => onAct(() => clubSend(`/api/bookshelf/club/reads/${read.id}/rating`, { dnr: true, line }, 'PUT'), 'Marked as not read.').then(ok => { if (ok) setOpen(false); });
  if (!open) return <p className="bkc-rate-line">
    {!compact && read.rating?.count > 0 && <span className="bkc-avg"><Stars value={read.rating.average} /> {read.rating.average} <small>({read.rating.count})</small></span>}
    <button type="button" className="bks-linkbtn" onClick={() => setOpen(true)}>{mine?.dnr ? 'You didn’t read it · change' : mine ? `Your rating: ${mine.stars} ★ · change` : 'Rate it'}</button></p>;
  // A star's left half gives a half star; arrow keys move in halves.
  const pick = (e, i) => { const r = e.currentTarget.getBoundingClientRect(); setStars(e.clientX && e.clientX - r.left < r.width / 2 ? i - 0.5 : i); };
  const keys = e => { if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); setStars(s => Math.min(5, (s || 0) + 0.5)); } if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); setStars(s => Math.max(1, (s || 1) - 0.5)); } };
  return (
    <div className="bkc-rate">
      <div className="bkc-rate-stars" role="radiogroup" aria-label={`Your rating: ${stars ? starsText(stars) : 'none yet'} (arrow keys move by a half)`} onKeyDown={keys}>
        {[1, 2, 3, 4, 5].map(i => <button key={i} type="button" role="radio" aria-checked={stars === i || stars === i - 0.5} aria-label={starsText(i)}
          className={i <= stars ? 'is-on' : i - 0.5 === stars ? 'is-half' : ''} onClick={e => pick(e, i)}>★</button>)}
        {stars > 0 && <span className="bkc-rate-n" aria-hidden="true">{stars}</span>}
      </div>
      <input className="bkc-rate-input" maxLength={300} value={line} onChange={e => setLine(e.target.value)} placeholder="A line for the club (optional)" aria-label="A line for the club" />
      <p className="bkc-dialog-actions"><button type="button" className="bks-btn bks-btn-primary" disabled={!stars} onClick={save}>Save</button>
        <button type="button" className="bks-btn" onClick={() => setOpen(false)}>Cancel</button>
        {!mine?.dnr && <button type="button" className="bks-linkbtn" onClick={dnr}>I didn’t read it</button>}
        {mine && <button type="button" className="bks-linkbtn" onClick={() => onAct(() => clubSend(`/api/bookshelf/club/reads/${read.id}/rating`, { stars: null }, 'PUT')).then(() => { setStars(0); setLine(''); setOpen(false); })}>Take it back</button>}</p>
    </div>
  );
}

