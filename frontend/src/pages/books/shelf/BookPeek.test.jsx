import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ShelfBook } from '../BookCard';
import { duration, forgetCards } from './peekData';

// Hover cards (2026-12-04): the card over a shelf book, its data in one request, and what it says.
let host, root, asked;
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); asked = []; forgetCards(); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.querySelectorAll('.bks-peek').forEach(n => n.remove()); vi.useRealTimers(); vi.unstubAllGlobals(); });
const card = { id: 'd', title: 'Dune', authors: ['Frank Herbert'], series: { id: 's', name: 'Dune', position: '1' },
  synopsis: 'Set on the desert planet Arrakis.', pages: 600, words: 188000, minutes: 752, estimate: 'words', readable: true,
  progress: { fraction: 0.25, finished: false, minutesLeft: 564 },
  awards: { total: 4, won: 2, list: [{ short: 'Hugo', name: 'Hugo Award for Best Novel', year: 1966, result: 'won' }, { short: 'Nebula', name: 'Nebula Award', year: 1965, result: 'won' }, { short: 'Locus', name: 'Locus', year: 1966, result: 'shortlisted' }] },
  adaptations: { total: 1, list: [{ title: 'Dune', kind: 'film', year: 2021 }] } };
function stub() {
  vi.stubGlobal('fetch', vi.fn(async url => { asked.push(url); return { ok: true, json: async () => (url.startsWith('/api/bookshelf/cards') ? { cards: { d: card } } : { shelves: [] }) }; }));
}

test('resting on a book opens its card: synopsis, series, awards, screen, length, progress, actions; leaving closes it', async () => {
  stub();
  await act(async () => root.render(<MemoryRouter><ShelfBook book={{ id: 'd', title: 'Dune', author: 'Frank Herbert', hasCover: false }} /></MemoryRouter>));
  const slot = host.querySelector('.bks-shelf-slot');
  await act(async () => { slot.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  expect(document.querySelector('.bks-peek')).toBeNull();
  await act(async () => { vi.advanceTimersByTime(500); });
  await act(async () => { await Promise.resolve(); vi.advanceTimersByTime(50); });
  await act(async () => { await Promise.resolve(); });
  const peek = document.querySelector('.bks-peek');
  expect(peek).not.toBeNull();
  expect(asked.filter(u => u.startsWith('/api/bookshelf/cards'))).toEqual(['/api/bookshelf/cards?ids=d']);
  const text = peek.textContent;
  for (const s of ['Book 1 of Dune', 'Hugo 1966', 'Winner', '+1 more', 'Film · Dune (2021)', 'Set on the desert planet Arrakis.', '600 pages', '12 h 32 min to read', '25% read · 9 h 24 min left', 'Continue · 25%'])
    expect(text).toContain(s);
  // Only Read (and Listen, for audiobooks) on the card; the rest is in the ⋮ menu.
  expect(text).not.toContain('Shelf…');
  expect(peek.querySelector('.bks-book-menu.is-inline')).not.toBeNull();
  await act(async () => { slot.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); vi.advanceTimersByTime(300); });
  expect(document.querySelector('.bks-peek')).toBeNull();
});

test('durations read as hours and minutes', () => {
  expect([duration(752), duration(45), duration(120), duration(null)]).toEqual(['12 h 32 min', '45 min', '2 h', '']);
});
