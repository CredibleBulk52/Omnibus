import React, { useEffect, useState } from 'react';
import { authHeader } from '../App';

// ─── Who sees what, in Settings › People (2026-12-05; claude/USER_ACCESS.md) ───
// For guests and friends: one side of the app (Comics only, Books only), and only some libraries of each. The other
// side and the other libraries are hidden from the user; a link someone shares may still open. A library added
// later stays hidden from a limited user until it is ticked here. Admins always see everything.
export const SIDE_NAMES = { both: 'Comics and Books', comics: 'Comics only', books: 'Books only' };

// "Books only", "Comics only · 3 Comics libraries", '' for a user who sees everything.
export function accessSummary(access) {
  if (!access) return '';
  const parts = [];
  if (access.side && access.side !== 'both') parts.push(SIDE_NAMES[access.side]);
  const n = (list, name) => `${list.length} ${name} librar${list.length === 1 ? 'y' : 'ies'}`;
  if (access.side !== 'books' && Array.isArray(access.comics)) parts.push(n(access.comics, 'Comics'));
  if (access.side !== 'comics' && Array.isArray(access.books)) parts.push(n(access.books, 'Books'));
  return parts.join(' · ');
}

// The libraries of a side, for the ticks (an admin's list: every library). Comics: /api/libraries; Books: theirs.
const SOURCES = { comics: ['/api/libraries', d => (Array.isArray(d) ? d : [])], books: ['/api/bookshelf/libraries', d => d?.libraries || []] };
const pending = {};
function useLibraries(side) {
  const [libs, setLibs] = useState(null);
  useEffect(() => {
    const [url, pick] = SOURCES[side];
    pending[side] = pending[side] || fetch(url, { headers: authHeader() }).then(r => (r.ok ? r.json() : null)).then(pick).catch(() => []);
    let live = true;
    pending[side].then(d => { if (live) setLibs(d); });
    return () => { live = false; pending[side] = null; };
  }, [side]);
  return libs;
}

// One side's libraries: every library (and new ones), or only the ones ticked.
function LibraryTicks({ side, label, value, onChange, idPrefix }) {
  const libs = useLibraries(side);
  const ticked = new Set((value || []).map(String));
  const toggle = id => {
    const next = new Set(ticked);
    if (next.has(String(id))) next.delete(String(id)); else next.add(String(id));
    onChange([...next]);
  };
  const name = `${idPrefix}-${side}-all`;
  return (
    <div className="a-mt-4" role="group" aria-labelledby={`${idPrefix}-${side}-libs`}>
      <p id={`${idPrefix}-${side}-libs`} className="a-fs-11 a-muted" style={{ margin: '10px 0 4px' }}>{label}</p>
      <label className="a-fs-12 a-text2 a-flex a-ai-c a-gap-6"><input type="radio" name={name} checked={value === null} onChange={() => onChange(null)} /> Every library, and new ones</label>
      <label className="a-fs-12 a-text2 a-flex a-ai-c a-gap-6"><input type="radio" name={name} checked={value !== null} onChange={() => onChange(value || [])} /> Only the ones ticked</label>
      {value !== null && (
        libs === null ? <p className="a-fs-12 a-faint">Loading libraries…</p> : (
          <div className="a-grid a-gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', margin: '6px 0 0 22px' }}>
            {libs.map(l => (
              <label key={l.id} className="a-fs-12 a-text2 a-flex a-ai-c a-gap-6">
                <input type="checkbox" checked={ticked.has(String(l.id))} onChange={() => toggle(l.id)} /> {l.name}
              </label>
            ))}
          </div>
        )
      )}
      {value !== null && ticked.size === 0 && <p className="a-fs-12 a-faint" style={{ margin: '6px 0 0' }}>No library ticked: the {side === 'books' ? 'Books' : 'Comics'} side will be empty for them.</p>}
    </div>
  );
}

// value: { side, comics: [ids] | null, books: [ids] | null }; onChange(next).
export default function UserAccessFields({ value, onChange, idPrefix = 'ua', fieldStyle }) {
  const access = { side: 'both', comics: null, books: null, ...(value || {}) };
  const set = patch => onChange({ ...access, ...patch });
  return (
    <fieldset className="ua-fields" style={{ gridColumn: '1/-1', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 6, padding: '10px 12px', margin: 0 }}>
      <legend className="a-fs-11 a-muted" style={{ padding: '0 4px' }}>What they see</legend>
      <label className="a-fs-11 a-muted a-block a-mb-2" htmlFor={`${idPrefix}-side`}>Sides</label>
      <select id={`${idPrefix}-side`} style={fieldStyle} value={access.side} onChange={e => set({ side: e.target.value })}>
        {Object.entries(SIDE_NAMES).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </select>
      {access.side !== 'books' && <LibraryTicks side="comics" label="Comics libraries" idPrefix={idPrefix} value={access.comics} onChange={comics => set({ comics })} />}
      {access.side !== 'comics' && <LibraryTicks side="books" label="Books libraries" idPrefix={idPrefix} value={access.books} onChange={books => set({ books })} />}
      <p className="a-fs-11 a-faint" style={{ margin: '8px 0 0', lineHeight: 1.5 }}>Hidden, not locked: a link someone shares with them may still open. A library added later stays hidden until it is ticked. Shared lists, boxes and shelves show their other books greyed.</p>
    </fieldset>
  );
}
