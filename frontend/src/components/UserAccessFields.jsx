import React, { useEffect, useState } from 'react';
import { authHeader } from '../App';

// ─── Who sees what, in Settings › People (2026-12-05; claude/USER_ACCESS.md) ───
// For guests and friends: one side of the app (Comics only, Books only), and only some Comics libraries. The other
// side and the other libraries are hidden from the user; a link someone shares may still open. A library added
// later stays hidden from a limited user until it is ticked here. Admins always see everything.
export const SIDE_NAMES = { both: 'Comics and Books', comics: 'Comics only', books: 'Books only' };

// "Books only", "Comics only · 3 libraries", '' for a user who sees everything.
export function accessSummary(access) {
  if (!access) return '';
  const parts = [];
  if (access.side && access.side !== 'both') parts.push(SIDE_NAMES[access.side]);
  if (access.side !== 'books' && Array.isArray(access.comics)) parts.push(`${access.comics.length} Comics librar${access.comics.length === 1 ? 'y' : 'ies'}`);
  return parts.join(' · ');
}

let libsOnce = null;
function useComicsLibraries() {
  const [libs, setLibs] = useState(null);
  useEffect(() => {
    libsOnce = libsOnce || fetch('/api/libraries', { headers: authHeader() }).then(r => (r.ok ? r.json() : [])).catch(() => []);
    let live = true;
    libsOnce.then(d => { if (live) setLibs(Array.isArray(d) ? d : []); });
    return () => { live = false; libsOnce = null; };
  }, []);
  return libs;
}

// value: { side, comics: [ids] | null }; onChange(next).
export default function UserAccessFields({ value, onChange, idPrefix = 'ua', fieldStyle }) {
  const libs = useComicsLibraries();
  const access = { side: 'both', comics: null, ...(value || {}) };
  const set = patch => onChange({ ...access, ...patch });
  const ticked = new Set((access.comics || []).map(String));
  const toggle = id => {
    const next = new Set(ticked);
    if (next.has(String(id))) next.delete(String(id)); else next.add(String(id));
    set({ comics: [...next] });
  };
  return (
    <fieldset className="ua-fields" style={{ gridColumn: '1/-1', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 6, padding: '10px 12px', margin: 0 }}>
      <legend className="a-fs-11 a-muted" style={{ padding: '0 4px' }}>What they see</legend>
      <label className="a-fs-11 a-muted a-block a-mb-2" htmlFor={`${idPrefix}-side`}>Sides</label>
      <select id={`${idPrefix}-side`} style={fieldStyle} value={access.side} onChange={e => set({ side: e.target.value })}>
        {Object.entries(SIDE_NAMES).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </select>
      {access.side !== 'books' && (
        <div className="a-mt-4" role="group" aria-labelledby={`${idPrefix}-libs`}>
          <p id={`${idPrefix}-libs`} className="a-fs-11 a-muted" style={{ margin: '10px 0 4px' }}>Comics libraries</p>
          <label className="a-fs-12 a-text2 a-flex a-ai-c a-gap-6"><input type="radio" name={`${idPrefix}-all`} checked={access.comics === null} onChange={() => set({ comics: null })} /> Every library, and new ones</label>
          <label className="a-fs-12 a-text2 a-flex a-ai-c a-gap-6"><input type="radio" name={`${idPrefix}-all`} checked={access.comics !== null} onChange={() => set({ comics: access.comics || [] })} /> Only the ones ticked</label>
          {access.comics !== null && (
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
          {access.comics !== null && ticked.size === 0 && <p className="a-fs-12 a-faint" style={{ margin: '6px 0 0' }}>No library ticked: the Comics side will be empty for them.</p>}
        </div>
      )}
      <p className="a-fs-11 a-faint" style={{ margin: '8px 0 0', lineHeight: 1.5 }}>Hidden, not locked: a link someone shares with them may still open. A library added later stays hidden until it is ticked.</p>
    </fieldset>
  );
}
