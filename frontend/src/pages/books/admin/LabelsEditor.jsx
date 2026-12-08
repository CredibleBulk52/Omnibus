import React from 'react';

// A book's genres and tags, the labels that place it (2026-12-08; moved out of BookMetadata.jsx so the series page can
// edit a whole series the same way). f: { kind, genres, tags }; setF takes an updater, as React's setState does.
// lists: the scheme's genres and tags (/api/admin/bookshelf/genres).
export default function LabelsEditor({ f, setF, lists }) {
  return <>
    <fieldset className="bka-field bka-span2 bka-genres">
      <legend>Genres (1 to 3)</legend>
      {lists.genres
        .filter(g => !f.kind || g.kind === f.kind || f.genres.includes(g.name))
        .map(g => (
          <label key={g.name} className={f.genres.includes(g.name) ? 'on' : ''}>
            <input
              type="checkbox"
              checked={f.genres.includes(g.name)}
              disabled={!f.genres.includes(g.name) && f.genres.length >= 3}
              onChange={e =>
                setF(x => {
                  const genres = e.target.checked ? [...x.genres, g.name] : x.genres.filter(n => n !== g.name);
                  // A tag goes with its genre.
                  return {
                    ...x,
                    genres,
                    tags: x.tags.filter(t => {
                      const p = lists.tags.find(y => y.name === t)?.genre;
                      return !p || genres.includes(p);
                    }),
                  };
                })
              }
            />
            {g.name}
          </label>
        ))}
    </fieldset>
    {/* Tags, grouped (2026-12-08, user: "Tags only"): the shelves and sub-genres of the genres ticked above are what
        place the book; then periods, places and forms. Changing them by hand locks them: the book then stands on every
        shelf ticked (no limit of three) and the classifier leaves it alone. Earlier topics and any-genre tags are now
        additional tags: shown only when the book still has one, to take it off. */}
    {(() => {
      const has = n => f.tags.includes(n);
      const toggle = n => e => setF(x => ({ ...x, tags: e.target.checked ? [...x.tags, n] : x.tags.filter(y => y !== n) }));
      const box = t => <label key={t.name} className={has(t.name) ? 'on' : ''}><input type="checkbox" checked={has(t.name)} onChange={toggle(t.name)} />{t.name}</label>;
      const inGenres = t => t.genre && f.genres.includes(t.genre);
      const fictionGenre = g => lists.genres.find(x => x.name === g)?.kind === 'fiction';
      const groups = [
        ['Shelves (non-fiction)', 'Each ticked shelf is a place the book stands, under the subject ticked above.', t => inGenres(t) && t.group === 'Shelf'],
        ['Sub-genres (fiction)', 'Filters inside the genres ticked above.', t => inGenres(t) && !t.group && fictionGenre(t.genre)],
        ['Periods', 'History\'s shelves for non-fiction; the period a novel is set in.', t => t.group === 'Period'],
        ['Places', 'A country brings its region (Regional Studies).', t => t.group === 'Region' || t.group === 'Country'],
        ['Form', null, t => !t.genre && !t.group && !t.kind],
        ['Earlier tags (now additional tags)', 'Untick to take one off; additional tags are kept apart.',
          t => !t.group && has(t.name) && (t.genre ? !fictionGenre(t.genre) : !!t.kind)],
      ];
      const shelfCount = f.tags.filter(n => lists.tags.some(t => t.name === n && inGenres(t) && t.group === 'Shelf')).length;
      return groups.map(([title, help, test]) => {
        const list = lists.tags.filter(test);
        if (!list.length) return null;
        return <fieldset key={title} className="bka-field bka-span2 bka-genres">
          <legend>{title}{title.startsWith('Shelves') && shelfCount > 3 ? ` (${shelfCount}: more than three, kept because you chose them)` : ''}</legend>
          {help && <small className="bka-field-help">{help}</small>}
          {list.map(box)}
        </fieldset>;
      });
    })()}
  </>;
}
