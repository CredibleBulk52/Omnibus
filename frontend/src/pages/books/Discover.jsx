import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { BkTitle } from './ui';
import BkIcon from './icons';

// Top Shelf (2026-11-25 visual pass; to be built like the comics' Top Shelf: award winners, adapted to screen,
// critically acclaimed — claude/BOOKS_SHELVES_PLAN.md). Reading Orders was retired and My Shelves moved to
// shelf/MyShelves.jsx (2026-12-01).

function Plan({ icon, title, children, link }) {
  return (
    <section className="bks-plan-slip">
      <span className="bks-slip-icon"><BkIcon name={icon} size={23} /></span>
      <div>
        <h2 className="bks-h2">{title}</h2>
        <p>{children}</p>
        {link}
      </div>
    </section>
  );
}

export function TopShelfPage() {
  useEffect(() => { document.title = 'Top Shelf · Books · Omnibus'; }, []);
  return (
    <div className="bks-wrap bks-top-shelf">
      <BkTitle icon="top" eyebrow="Discover" title="Top Shelf" note="Award winners, essentials and picks for your library. These collections are coming soon." />
      <div className="bks-slips">
        <Plan icon="top" title="Award winners">
          Hugo, Nebula, Locus, Arthur C. Clarke, World Fantasy, Booker, Pulitzer and more, year by year.
        </Plan>
        <Plan icon="library" title="Essentials">
          The series and standalones to start with in each genre, kept as hand-picked lists.
        </Plan>
        <Plan icon="authors" title="Picks for this library">
          Recommendations based on the books you own, prepared when an admin requests them.
        </Plan>
        <Plan icon="orders" title="Shared worlds, in order" link={<Link className="bks-plan-link" to="/books/shelves">Library shelves →</Link>}>
          Star Trek, Star Wars and other big shared worlds can be kept in order as library shelves.
        </Plan>
      </div>
    </div>
  );
}
