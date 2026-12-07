import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

// The Library page's shared pieces (split from BooksHome.jsx, 2026-12 clean-up): the departments, the section row that
// keeps to one line, the audience chips and the A–Z jump.
// A department's own views (2026-12-01): the Fiction Library is Books, Series and Authors of fiction only.
export const DEPTS = { fiction: { title: 'Fiction Library', all: 'All fiction', noun: 'fiction' }, nonfiction: { title: 'Non-fiction Library', all: 'All non-fiction', noun: 'non-fiction' } };

export const SECTION_ROW = 40;

// ── The Fiction Library's header (2026-12-01; the user's browsing brief) ──
// All fiction and the department's genres in this library, the largest first; the rest under More genres. (A genre's
// subgenre chips were removed on 2026-12-02, user: the Tag filter under Filters already has them.)
export const GENRES_SHOWN = 6;
// On a phone the section row scrolls sideways: keep the chosen one in view (without moving the page).
export function useChosenInView(key) {
  const ref = useRef(null);
  useEffect(() => {
    const bar = ref.current, on = bar?.querySelector('button[aria-pressed="true"]:not([role="menuitem"])');
    if (!bar || !on || bar.scrollWidth <= bar.clientWidth) return;
    bar.scrollLeft = Math.max(0, on.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2);
  }, [key]);
  return ref;
}
// The section row stays on one line (user, 2026-12-02: the header got busy): where it would wrap, one more section moves
// under "More" until it fits. A phone scrolls the row sideways instead (no wrapping there, so nothing moves).
export function useTabsThatFit(ref, max, key) {
  const [fit, setFit] = useState({ n: max, key });
  const n = fit.key === key ? fit.n : max;
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || n <= 2 || getComputedStyle(bar).flexWrap !== 'wrap') return;
    const kids = [...bar.children].filter(c => c.offsetParent);
    if (kids.length > 1 && kids[kids.length - 1].offsetTop > kids[0].offsetTop + 8) setFit({ n: n - 1, key });
  });
  useEffect(() => {
    const bar = ref.current;
    if (!bar || typeof ResizeObserver === 'undefined') return undefined;
    let width = bar.clientWidth;
    const ro = new ResizeObserver(() => { if (bar.clientWidth !== width) { width = bar.clientWidth; setFit(f => ({ ...f, n: max })); } });
    ro.observe(bar);
    return () => ro.disconnect();
  }, [ref, max]);
  return n;
}
export function MobileSectionSelect({ label, all, options, value, onChange }) {
  return <select className="bks-section-select" aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
    <option value="">{all}</option>
    {options.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
  </select>;
}

// Young Adult and Children's (2026-12-02; user: a choice in the genre bar): second copies of the books for younger
// readers, as a filter on the audience (shown only when the department has some).
export const AUDIENCES = [['young adult', 'Young Adult'], ['children', 'Children’s']];
export function AudienceChips({ books, params, replaceParams }) {
  const current = (params.get('audience') || '').toLowerCase();
  const counts = AUDIENCES.map(([key, name]) => [key, name, books.filter(b => (b.cls?.audience || b.audience || '').toLowerCase() === key).length]).filter(x => x[2] > 0);
  if (!counts.length) return null;
  const choose = key => { const next = new URLSearchParams(params); if (key && key !== current) next.set('audience', key); else next.delete('audience'); replaceParams(next); };
  return <>
    <span className="bks-bar-sep" aria-hidden="true" />
    {counts.map(([key, name, n]) => <button key={key} type="button" className="bks-audience-chip" aria-pressed={current === key} onClick={() => choose(key)}>{name}<span className="bks-tab-count">{n}</span></button>)}
  </>;
}

// Jump to an author letter: a small A–Z menu in the toolbar (the bookend of each letter stands on the shelf; on a
// phone, the brass tab on the letter's first book).
export function LetterJump({ books }) {
  const letters = [...new Set(books.map(b => b.letter).filter(Boolean))];
  if (letters.length < 3) return null;
  const go = (e, l) => {
    e.currentTarget.closest('details').open = false;
    const el = document.getElementById(`bks-letter-${l}`);
    (el?.closest('.bks-shelf-slot') || el)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  return <details className="bks-letter-pop">
    <summary className="bks-filter-toggle" aria-label="Jump to an author letter">A–Z</summary>
    <div role="menu" aria-label="Jump to authors by letter">{letters.map(l => <button key={l} type="button" role="menuitem" onClick={e => go(e, l)}>{l}</button>)}</div>
  </details>;
}
