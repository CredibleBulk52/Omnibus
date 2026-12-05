import React from 'react';

// Line icons for the Books sidebar (2026-11-25). Drawn for the night-room look; the comics side keeps its own art.
const P = {
  // Two readers and a book (2026-12-05, the book club).
  club: <><circle cx="7.5" cy="7" r="2.4" /><circle cx="16.5" cy="7" r="2.4" /><path d="M3.5 15c.4-2.3 2-3.6 4-3.6s3.6 1.3 4 3.6M12.5 15c.4-2.3 2-3.6 4-3.6s3.6 1.3 4 3.6" /><path d="M12 20.5c-1.6-1.2-4.2-1.5-7-1.1v-2.6c2.8-.4 5.4-.1 7 1.1 1.6-1.2 4.2-1.5 7-1.1v2.6c-2.8-.4-5.4-.1-7 1.1z" /></>,
  home: <><path d="M4 11.5 12 5l8 6.5" /><path d="M6.5 10v9h11v-9" /><path d="M10 19v-5h4v5" /></>,
  library: <><path d="M5 4v16M9 4v16" /><path d="m13 5.2 3.8-1 4 15.2-3.8 1z" /><path d="M3 20h18" /></>,
  // An open book (2026-12-01, the Fiction Library).
  fiction: <><path d="M12 6.5c-2-1.6-4.9-2-8-1.5v13c3.1-.5 6 0 8 1.5 2-1.5 4.9-2 8-1.5v-13c-3.1-.5-6-.1-8 1.5z" /><path d="M12 6.5v13" /></>,
  authors: <><circle cx="12" cy="8" r="3.4" /><path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6" /></>,
  series: <><rect x="4" y="5" width="4" height="14" rx=".6" /><rect x="10" y="5" width="4" height="14" rx=".6" /><rect x="16" y="5" width="4" height="14" rx=".6" /><path d="M6 8h0M12 8h0M18 8h0" /></>,
  compass: <><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5z" /><path d="M12 3.5v1.5M12 19v1.5M3.5 12H5M19 12h1.5" /></>,
  top: <><path d="M12 4.5l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 9.8l5-.7z" /></>,
  orders: <><path d="M10 6h10M10 12h10M10 18h10" /><path d="M4.5 5.2 5.6 4.6V8M4.4 11.2c.6-.7 2-.6 2 .4 0 .9-2 1.6-2 2.6h2.1M4.4 16.4c.5-.5 2-.5 2 .4s-1 .7-1 .7 1.1.1 1.1 1-1.6 1-2.2.4" /></>,
  shelves: <><path d="M3 9h18M3 19h18" /><path d="M6 9V4.5h2.5V9M9.5 9V5.5H12V9M15 9l1-4.3 2.4.6L17.5 9" /><path d="M6 19v-5h2.5v5M10 19v-4.2h2.6V19" /></>,
  report: <><path d="M7 3.5h7l4 4v13H7z" /><path d="M14 3.5v4h4M10 12h5M10 15.5h5" /></>,
  device: <><rect x="6" y="3" width="12" height="18" rx="2" /><path d="M12 7.5v6M9.5 11l2.5 2.5 2.5-2.5M10 17.5h4" /></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  search: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.3-4.3" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6" /></>,
  review: <><path d="M5 4.5h10l4 4v11H5z" /><path d="m8.5 13 2.2 2.2 4.3-4.4" /></>,
  edit: <><path d="M4 20h4l10.5-10.5-4-4L4 16z" /><path d="m13 7 4 4" /></>,
  metadata: <><path d="M6 3.5h9l3 3v14H6z" /><path d="M9 9h6M9 12.5h6M9 16h4" /></>,
};

export default function BkIcon({ name, size = 20 }) {
  return (
    <svg className="bks-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{P[name]}</svg>
  );
}
