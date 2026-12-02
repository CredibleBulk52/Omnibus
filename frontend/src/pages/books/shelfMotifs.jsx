import React from 'react';

// Brass inlays for the Fiction Library's shelf signs (2026-12-02; user: "decorations on the top of the shelf around
// them reflective of the genre"). Two small line drawings for each genre, set either side of the name plate; a genre
// without its own pair takes the books. Drawn on a 24 × 24 grid, stroked in brass by the stylesheet.
const dot = (cx, cy, r = 1) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;
const DRAW = {
  planet: <><circle cx="12" cy="12" r="5" /><ellipse cx="12" cy="12" rx="10.2" ry="3.1" transform="rotate(-20 12 12)" />{dot(4, 5, 0.8)}{dot(20, 19, 0.8)}</>,
  rocket: <><path d="M12 2.5c3 2.6 4 6 4 9.2V16H8v-4.3c0-3.2 1-6.6 4-9.2z" /><circle cx="12" cy="9.6" r="1.6" /><path d="M8 12.5l-3 3V19l3-2M16 12.5l3 3V19l-3-2M10.4 19c0 1.6 1.6 2 1.6 3 0-1 1.6-1.4 1.6-3" /></>,
  sword: <><path d="M12 2.5l1.7 2.6V15h-3.4V5.1z" /><path d="M7.5 15h9M12 15v4.6" /><circle cx="12" cy="20.8" r="1.1" /></>,
  tower: <><path d="M7 21V10.5H5V5h2.6v2H10V5h4v2h2.4V5H19v5.5h-2V21z" /><path d="M10.4 21v-3.6a1.6 1.6 0 013.2 0V21M11 11.5h2" /></>,
  bat: <path d="M2 8.8c3-.9 5 .1 6.6 2.1.7-1.5 1.1-2.6 1.4-4.1l1 1.6h2l1-1.6c.3 1.5.7 2.6 1.4 4.1 1.6-2 3.6-3 6.6-2.1-1.5 1.6-2 3.6-2 5.6-1.5-1-3-1-4 0-1-1-2-.9-2.5 1.5L12 18.5l-1.5-2.6C10 13.5 9 13.4 8 14.4c-1-1-2.5-1-4 0 0-2-.5-4-2-5.6z" />,
  moon: <><path d="M15.5 3.5a9 9 0 105 14.5 7 7 0 01-5-14.5z" />{dot(19, 5.5, 0.8)}{dot(21, 9.5, 0.6)}</>,
  magnifier: <><circle cx="10" cy="10" r="6" /><path d="M14.5 14.5L21 21M7.5 9a3 3 0 012.5-2" /></>,
  key: <><circle cx="6.8" cy="12" r="3.6" /><path d="M10.4 12H21M17 12v3M20 12v2.4" /></>,
  crosshair: <><circle cx="12" cy="12" r="7" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" />{dot(12, 12, 1.1)}</>,
  stopwatch: <><circle cx="12" cy="13.5" r="7" /><path d="M12 13.5V9.3M10 3h4M12 3v3.5M17.8 7.2l1.5-1.5" /></>,
  heart: <path d="M12 20.2s-7.2-4.4-7.2-10.1A4 4 0 0112 7.6a4 4 0 017.2 2.5c0 5.7-7.2 10.1-7.2 10.1z" />,
  rose: <><circle cx="12" cy="7.5" r="3.7" /><path d="M12 5.6a1.9 1.9 0 101.9 1.9M12 11.2V21M12 16.2c-2.6 0-4.2-1.5-4.2-3.6 2.6 0 4.2 1.5 4.2 3.6zM12 18.8c2.1 0 3.7-1.2 3.7-3.1-2.1 0-3.7 1.2-3.7 3.1z" /></>,
  temple: <path d="M3 9l9-5.5L21 9zM6 9v9M10 9v9M14 9v9M18 9v9M3.5 18h17M2.5 21h19" />,
  hourglass: <path d="M6.5 3h11M6.5 21h11M8 3v2.6c0 3 4 4.4 4 6.4s-4 3.4-4 6.4V21M16 3v2.6c0 3-4 4.4-4 6.4s4 3.4 4 6.4V21" />,
  quill: <path d="M20.5 3C13 4 8 9 6.5 16.5L5 21M20.5 3c0 6.2-3.6 11.2-10.5 12.8M15.5 6.5L9 13.5" />,
  book: <path d="M12 6.5c-2-1.5-4.5-2-8-2v13c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2v-13c-3.5 0-6 .5-8 2zM12 6.5v13" />,
  comedy: <path d="M5 4h14v7a7 7 0 01-14 0zM8 8.6c.7-.9 1.7-.9 2.4 0M13.6 8.6c.7-.9 1.7-.9 2.4 0M8.5 12.3c1.1 2.3 5.9 2.3 7 0z" />,
  tragedy: <path d="M5 4h14v7a7 7 0 01-14 0zM8 8.2c.7.9 1.7.9 2.4 0M13.6 8.2c.7.9 1.7.9 2.4 0M8.5 14.2c1.1-2.2 5.9-2.2 7 0" />,
  jester: <><path d="M5 19l-2-9.5 5 4 4-8.5 4 8.5 5-4L19 19z" />{dot(3, 8.3, 1.1)}{dot(12, 3.8, 1.1)}{dot(21, 8.3, 1.1)}</>,
  lyre: <path d="M8 4c-3.2 3-3.2 9 0 12h8c3.2-3 3.2-9 0-12M7 9h10M10 9v7M12 9v7M14 9v7M9 16l-1 4.5h8L15 16" />,
  shelf: <path d="M4.5 4h4v16h-4zM8.5 6.5h3.5V20H8.5zM13.2 7.2l3.4-.9 3.4 12.8-3.4.9zM3 20h18" />,
};
const MOTIFS = {
  'science fiction': ['planet', 'rocket'], fantasy: ['sword', 'tower'], horror: ['bat', 'moon'], 'mystery & crime': ['magnifier', 'key'],
  thriller: ['crosshair', 'stopwatch'], romance: ['heart', 'rose'], 'historical fiction': ['temple', 'hourglass'], 'literary fiction': ['quill', 'book'],
  humor: ['comedy', 'jester'], poetry: ['lyre', 'quill'], drama: ['comedy', 'tragedy'], 'all fiction': ['book', 'shelf'],
};
// The pair for a genre: [nearest the plate, further out].
export const motifsFor = name => MOTIFS[String(name || '').toLowerCase()] || ['book', 'shelf'];
export function Motif({ name }) {
  return <svg className="bks-banner-motif" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{DRAW[name] || DRAW.book}</svg>;
}
