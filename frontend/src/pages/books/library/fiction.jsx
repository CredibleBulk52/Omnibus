import React from 'react';
import { Link } from 'react-router-dom';
import { DisplayShelf } from '../shelves';
import { displayMix } from '../shelfDisplay';
import { BkEmpty } from '../ui';
import { shelfOf } from '../booksApi';
import { DEPTS, GENRES_SHOWN, SECTION_ROW, useChosenInView, useTabsThatFit, MobileSectionSelect, AudienceChips } from './sections';

// The Fiction Library (split from BooksHome.jsx, 2026-12 clean-up): its genre row, the notes on what is not in a
// department, and the genre shelves.
export function GenreBar({ dept, books, taxonomy, params, replaceParams }) {
  const D = DEPTS[dept];
  const kindOf = new Map((taxonomy?.genres || []).map(g => [g.name.toLowerCase(), g.kind]));
  const mine = books.filter(b => shelfOf(b) === dept);
  const counts = new Map();
  for (const b of mine) for (const g of new Set(b.genres || [])) if (!kindOf.has(g.toLowerCase()) || kindOf.get(g.toLowerCase()) === dept) counts.set(g, (counts.get(g) || 0) + 1);
  const genres = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const current = (params.get('genre') || '').toLowerCase();
  const barRef = useChosenInView(current);
  const fits = useTabsThatFit(barRef, GENRES_SHOWN, `${current}|${params.get('audience') || ''}|${genres.length}`);
  const shown = genres.slice(0, fits);
  const more = genres.slice(fits);
  const inMore = more.find(([g]) => g.toLowerCase() === current);
  const choose = g => { const next = new URLSearchParams(params); if (g) next.set('genre', g); else next.delete('genre'); next.delete('tag'); next.delete('all'); replaceParams(next); };
  return <>
    <div className="bks-shelf-switch bks-genre-bar" role="group" aria-label={`${D.title} sections`} ref={barRef}>
      <button type="button" aria-pressed={!current} onClick={() => choose('')}>{D.all}<span className="bks-tab-count">{mine.length}</span></button>
      {shown.map(([g, n]) => <button key={g} type="button" aria-pressed={g.toLowerCase() === current} onClick={() => choose(g)}>{g}<span className="bks-tab-count">{n}</span></button>)}
      {more.length > 0 && <details className="bks-more-genres">
        <summary aria-label="More genres" className={inMore ? 'is-on' : ''}>{inMore ? inMore[0] : 'More genres'}</summary>
        <div role="menu">{more.map(([g, n]) => <button key={g} type="button" role="menuitem" aria-pressed={g.toLowerCase() === current}
          onClick={e => { e.currentTarget.closest('details').open = false; choose(g); }}>{g}<span className="bks-tab-count">{n}</span></button>)}</div>
      </details>}
      <MobileSectionSelect label="Browse by genre" all="All genres" options={genres} value={genres.find(([g]) => g.toLowerCase() === current)?.[0] || ''} onChange={choose} />
      <AudienceChips books={mine} params={params} replaceParams={replaceParams} />
    </div>
  </>;
}

// What is not in this department: books not yet sorted into fiction or non-fiction, or a library with none of it.
export function DeptNotes({ dept, counts }) {
  const D = DEPTS[dept];
  if (!counts[dept]) return <BkEmpty title={`No ${D.noun} in this library`}>Choose another library in the sidebar, or <Link to="/books/library">browse every book</Link>.</BkEmpty>;
  if (!counts.unclassified) return null;
  return <p className="bks-dept-note">{counts.unclassified} book{counts.unclassified === 1 ? ' is' : 's are'} not sorted into fiction or non-fiction yet. <Link to="/books/library?shelf=unclassified">See {counts.unclassified === 1 ? 'it' : 'them'}</Link></p>;
}

// ── The Fiction Library's display shelves (2026-12-02; user) ──
// One scrolling shelf for each genre the library has, the largest first, and one for all fiction at the end. A sign
// opens the full bookcase of its genre (no shelves inside a genre); a book with a second genre stands on both, marked
// "Also here" on the second. Search and Filters narrow every shelf.
export function FictionShelves({ books, taxonomy, mix, params, replaceParams }) {
  const open = (genre, all) => {
    const next = new URLSearchParams(params);
    next.delete('tag'); next.delete('genre'); next.delete('all');
    if (genre) next.set('genre', genre); else if (all) next.set('all', '1');
    replaceParams(next); window.scrollTo({ top: 0 });
  };
  const kindOf = new Map((taxonomy?.genres || []).map(g => [g.name.toLowerCase(), g.kind]));
  const groups = new Map();
  for (const b of books) for (const g of new Set(b.genres || [])) {
    if (kindOf.has(g.toLowerCase()) && kindOf.get(g.toLowerCase()) !== 'fiction') continue;
    (groups.get(g) || groups.set(g, []).get(g)).push(b.cls?.home && b.cls.home !== g ? { ...b, also: b.cls.home } : b);
  }
  const order = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const shown = (list, name) => (mix ? displayMix(list, name, { limit: SECTION_ROW }) : list.slice(0, SECTION_ROW));
  return <div className="bks-series-shelves bks-nf-rows">
    {order.map(([name, list]) => <DisplayShelf key={name} name={name} motif={name} count={list.length} books={shown(list, name)} onOpen={() => open(name)} />)}
    <DisplayShelf name="All fiction" motif="All fiction" count={books.length} books={shown(books, 'All fiction')} onOpen={() => open('', true)} />
  </div>;
}
