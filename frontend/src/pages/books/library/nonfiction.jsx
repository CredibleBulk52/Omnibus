import React from 'react';
import { Bookcase, DisplayShelf } from '../shelves';
import { displayMix } from '../shelfDisplay';
import { shelfOf } from '../booksApi';
import { GENRES_SHOWN, SECTION_ROW, useChosenInView, useTabsThatFit, MobileSectionSelect, AudienceChips } from './sections';

// ── The Non-fiction Library (2026-12-02; claude/BOOKS_METADATA_PLAN.md, cutover step 2) ──
// Like a bookshop's sections: the 17 subjects, each opening into its shelves (History by period, Politics and Social
// Sciences by International Relations, Society…), books by author on each. A book stands on its home subject and
// shelf; a second copy stands on its second subject and in Regional Studies (its main place's region), marked
// "Also here". A subject with fewer than 5 books at home stands on Other subjects (user, 2026-12-01); books the
// classifier has not placed yet wait there too.
export const OTHER_SUBJECTS = 'Other subjects', REGIONAL = 'Regional Studies', UNPLACED = 'Not classified yet', MIN_SECTION = 5;
export function homesFor(books, scheme) {
  const homeCount = new Map();
  for (const b of books) if (b.cls?.home) homeCount.set(b.cls.home, (homeCount.get(b.cls.home) || 0) + 1);
  const small = s => (homeCount.get(s) || 0) < MIN_SECTION;
  const spot = (section, shelf, also) => (small(section) ? { section: OTHER_SUBJECTS, shelf: section, also } : { section, shelf: shelf || 'General', also });
  // Every place a book stands: home first, then its second subject, then Regional Studies.
  const subjects = new Set((scheme?.subjects || []).map(s => s.name));
  const placesOf = b => {
    const c = b.cls;
    if (!c?.home || (subjects.size && !subjects.has(c.home))) return [{ section: OTHER_SUBJECTS, shelf: UNPLACED, also: null }];
    const out = [spot(c.home, c.shelf, null)];
    // The second copy names its home (another subject, or another shelf of the same one: Islam, also on Christianity).
    if (c.second) out.push(spot(c.second, c.secondShelf, c.shelf ? `${c.home} › ${c.shelf}` : c.home));
    for (const r of c.regions || []) out.push({ section: REGIONAL, shelf: r, also: null });   // a view of every subject: no "Also here" marks
    return out.filter((p, i) => out.findIndex(q => q.section === p.section && q.shelf === p.shelf) === i);
  };
  const memo = new Map(), of = b => memo.get(b.id) || memo.set(b.id, placesOf(b)).get(b.id);
  const total = new Map(), shelves = new Map();
  for (const b of books) {
    const seen = new Set();
    for (const p of of(b)) {
      if (!seen.has(p.section)) { total.set(p.section, (total.get(p.section) || 0) + 1); seen.add(p.section); }
      const m = shelves.get(p.section) || shelves.set(p.section, new Map()).get(p.section);
      m.set(p.shelf, (m.get(p.shelf) || 0) + 1);
    }
  }
  // Subjects: the largest first; Regional Studies, then Other subjects, last. Shelves: the scheme's order, General last.
  const rank = s => (s === OTHER_SUBJECTS ? 2 : s === REGIONAL ? 1 : 0);
  const sections = [...total].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
  const planned = name => (name === REGIONAL ? scheme?.regions : name === OTHER_SUBJECTS ? (scheme?.subjects || []).map(s => s.name) : scheme?.subjects?.find(s => s.name === name)?.shelves) || [];
  const shelvesOf = name => [...(shelves.get(name) || [])].sort((a, b) => (a[0] === 'General' || a[0] === UNPLACED) - (b[0] === 'General' || b[0] === UNPLACED)
    || ((planned(name).indexOf(a[0]) + 1 || 99) - (planned(name).indexOf(b[0]) + 1 || 99)) || b[1] - a[1] || a[0].localeCompare(b[0]));
  // Is the book in this section (and shelf)? → its place there, or null.
  const at = (b, section, shelf) => (!section ? of(b)[0] : of(b).find(p => p.section === section && (!shelf || p.shelf === shelf)) || null);
  return { of, at, sections, shelvesOf, books: books.length };
}

// (The chosen section's shelf chips were removed on 2026-12-02, user: the section's page shows each shelf under its sign.)
export function SectionBar({ places, section, params, replaceParams, books }) {
  const set = (sec, sh) => { const next = new URLSearchParams(params); if (sec) next.set('section', sec); else next.delete('section'); if (sh) next.set('shelf', sh); else next.delete('shelf'); replaceParams(next); };
  const all = places.books;
  const barRef = useChosenInView(section);
  const fits = useTabsThatFit(barRef, GENRES_SHOWN, `${section}|${params.get('audience') || ''}|${places.sections.length}`);
  const shown = places.sections.slice(0, fits), more = places.sections.slice(fits);
  const inMore = more.find(([s]) => s === section);
  return <>
    <div className="bks-shelf-switch bks-genre-bar" role="group" aria-label="Non-fiction Library sections" ref={barRef}>
      <button type="button" aria-pressed={!section} onClick={() => set('', '')}>All non-fiction<span className="bks-tab-count">{all}</span></button>
      {shown.map(([s, n]) => <button key={s} type="button" aria-pressed={s === section} onClick={() => set(s, '')}>{s}<span className="bks-tab-count">{n}</span></button>)}
      {more.length > 0 && <details className="bks-more-genres">
        <summary aria-label="More sections" className={inMore ? 'is-on' : ''}>{inMore ? inMore[0] : 'More sections'}</summary>
        <div role="menu">{more.map(([s, n]) => <button key={s} type="button" role="menuitem" aria-pressed={s === section}
          onClick={e => { e.currentTarget.closest('details').open = false; set(s, ''); }}>{s}<span className="bks-tab-count">{n}</span></button>)}</div>
      </details>}
      <MobileSectionSelect label="Browse by subject" all="All subjects" options={places.sections} value={section} onChange={s => set(s, '')} />
      <AudienceChips books={books.filter(b => shelfOf(b) === 'nonfiction')} params={params} replaceParams={replaceParams} />
    </div>
  </>;
}

// A book standing as a second copy here carries its home ("Also here").
export const marked = (b, p) => (p?.also ? { ...b, also: p.also } : b);
export function NonfictionShelves({ books, places, section, shelf, markers, mix, params, replaceParams }) {
  const set = (sec, sh) => { const next = new URLSearchParams(params); if (sec) next.set('section', sec); else next.delete('section'); if (sh) next.set('shelf', sh); else next.delete('shelf'); replaceParams(next); window.scrollTo({ top: 0 }); };
  // One shelf: the whole bookcase, by author with letter tabs.
  if (section && shelf) return <section className="bks-nf-shelf" aria-label={`${section}: ${shelf}`}>
    <p className="bks-nf-crumb"><button type="button" className="bks-linkbtn" onClick={() => set(section, '')}>{section}</button> › <strong>{shelf}</strong></p>
    <Bookcase books={books.map(b => marked(b, places.at(b, section, shelf)))} label={`${section}: ${shelf}`} showTitles markers={markers} />
  </section>;
  const groups = new Map();
  for (const b of books) {
    const spots = section ? places.of(b).filter(p => p.section === section) : places.of(b);
    for (const p of spots) {
      const k = section ? p.shelf : p.section, list = groups.get(k) || groups.set(k, []).get(k);
      if (!list.some(x => x.id === b.id)) list.push(marked(b, p));
    }
  }
  const order = (section ? places.shelvesOf(section) : places.sections).map(([name]) => name).filter(name => groups.has(name));
  return <div className="bks-series-shelves bks-nf-rows">
    {order.map(name => {
      const list = groups.get(name);
      return <DisplayShelf key={name} name={name} count={list.length} books={mix ? displayMix(list, `${section}|${name}`, { limit: SECTION_ROW }) : list.slice(0, SECTION_ROW)} onOpen={() => (section ? set(section, name) : set(name, ''))}
        byline={section ? null : places.shelvesOf(name).filter(([sh]) => sh !== 'General').slice(0, 4).map(([sh]) => sh).join(' · ')} />;
    })}
  </div>;
}
