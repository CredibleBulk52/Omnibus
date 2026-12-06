import React, { useState } from 'react';
import { Face, useBooksellerStatus } from '../assistant/BooksAssistant';
import { clubSend } from './clubCore';
import { Stars, RateRead } from './Rating';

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

export { Stars, RateRead };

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
        <p className="bks-note">{questions.by === 'cbg' ? `From ${questions.byName || 'Comic Book Guy'}${questions.from === 'text' ? ', from the notes kept on its issues' : ', from the summaries and what he knows of it'}.`
          : <>From {questions.byName || name}{questions.from === 'text' ? ', after reading the whole book' : ', from the book’s description and what he knows of it'}.</>}</p>
      </details>}
      {host && readId && status?.enabled && <button type="button" className="bks-btn bkc-ask-q" disabled={busy} onClick={ask}
        title={hasText ? 'He reads the whole book once (notes are kept), then writes the questions' : 'From the description and what he knows'}>
        <Face status={status} />{busy ? `${name.split(' ')[0]} is reading…` : questions ? 'Ask for new questions' : `Ask ${name.split(' ')[0]} for discussion questions`}</button>}
    </div>
  );
}
