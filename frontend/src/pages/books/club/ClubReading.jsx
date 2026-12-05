import React, { useState } from 'react';
import { Face, useBooksellerStatus } from '../assistant/BooksAssistant';
import { clubSend } from './Nominate';

// ─── The book club, stage 2 (2026-12-05; claude/BOOKS_CLUB_PLAN.md) ───
// Progress on the club's book (each member's choice: full, on track or behind, or not shared; off by default), the
// optional reading plan, ratings, and Mortimer's discussion questions.
const SHARE = [['off', 'Not shared'], ['status', 'On track or behind'], ['full', 'How far I am']];
const STATE = { finished: 'Finished', 'on track': 'On track', behind: 'Behind', reading: 'Reading', 'not started': 'Not started' };
const day = iso => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

export function ClubProgress({ progress, sharing, onAct }) {
  const { people, plan, meetingAt } = progress;
  return (
    <section className="bkc-panel bkc-progress" aria-labelledby="bkc-progress">
      <p className="bks-kicker" id="bkc-progress">Who’s where</p>
      {plan?.finished ? <p className="bkc-plan">You’ve finished it.</p>
        : plan?.minutesPerDay ? <p className="bkc-plan">To finish by {day(plan.by)}: about <strong>{plan.minutesPerDay} minute{plan.minutesPerDay === 1 ? '' : 's'} a day</strong> ({plan.daysLeft} day{plan.daysLeft === 1 ? '' : 's'} left).</p> : null}
      <ul className="bkc-people">{people.map(p => <li key={p.id} className={`is-${p.state.replace(' ', '-')}`}>
        <span className="bkc-person">{p.name}</span>
        {p.fraction != null && <span className="bkc-bar" role="img" aria-label={`${Math.round(p.fraction * 100)}%`}><i style={{ width: `${Math.round(p.fraction * 100)}%` }} /></span>}
        <span className="bkc-state">{STATE[p.state] || p.state}{p.fraction != null && p.state !== 'finished' && p.fraction > 0 ? ` · ${Math.round(p.fraction * 100)}%` : ''}</span>
      </li>)}</ul>
      {people.length <= 1 && <p className="bks-note">Nobody else shares their progress yet.</p>}
      <div className="bkc-share" role="radiogroup" aria-label="Share my progress with the club">
        <span>Share my progress:</span>
        {SHARE.map(([m, label]) => <label key={m} className={sharing === m ? 'is-on' : ''}><input type="radio" name="bkc-share" checked={sharing === m}
          onChange={() => onAct(() => clubSend('/api/bookshelf/club/sharing', { mode: m }, 'PUT'))} />{label}</label>)}
      </div>
      {!meetingAt && <p className="bks-note">“On track” starts once a meeting is set for this book.</p>}
    </section>
  );
}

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

// Mortimer's discussion questions: hidden behind a fold (they talk about the ending). A host asks for them.
export function Questions({ questions, readId = null, host = false, onAct = null, hasText = true }) {
  const [status] = useBooksellerStatus();
  const [busy, setBusy] = useState(false);
  const name = status?.name || 'Mortimer Vellum';
  async function ask() {
    setBusy(true);
    await onAct(() => clubSend('/api/books-assistant/club-questions', { readId }), 'The discussion questions are ready.');
    setBusy(false);
  }
  return (
    <div className="bkc-questions">
      {questions && <details>
        <summary>Discussion questions <small>(spoilers — for after reading)</small></summary>
        {questions.intro && <p className="bkc-q-intro">{questions.intro}</p>}
        <ol>{questions.questions.map((q, i) => <li key={i}>{q.about && <span className="bkc-tag">{q.about}</span>} {q.question}</li>)}</ol>
        <p className="bks-note">From {name}{questions.from === 'text' ? ', after reading the whole book' : ', from the book’s description and what he knows of it'}.</p>
      </details>}
      {host && readId && status?.enabled && <button type="button" className="bks-btn bkc-ask-q" disabled={busy} onClick={ask}
        title={hasText ? 'He reads the whole book once (notes are kept), then writes the questions' : 'From the description and what he knows'}>
        <Face status={status} />{busy ? `${name.split(' ')[0]} is reading…` : questions ? 'Ask for new questions' : `Ask ${name.split(' ')[0]} for discussion questions`}</button>}
    </div>
  );
}
