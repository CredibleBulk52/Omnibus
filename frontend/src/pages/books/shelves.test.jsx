import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SignShelf, SeriesShelf, WoodShelf } from './shelves';

vi.mock('../../App', () => ({ isAdmin: () => false }));

const books = [{ id: 'b1', title: 'Dragonflight', authors: [{ name: 'Anne McCaffrey' }], series: { id: 's1', name: 'Pern', position: '1' } },
  { id: 'b2', title: 'Dragonquest', authors: [{ name: 'Anne McCaffrey' }], series: { id: 's1', name: 'Pern', position: '2' } }];

async function show(node) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));
  return { host, done: () => { act(() => root.unmount()); vi.unstubAllGlobals(); } };
}

test('every shelf carries the sign and name plates: the name links to the shelf\'s page, the page\'s own links stand beside it', async () => {
  const { host, done } = await show(<>
    <SignShelf name="New on the shelves" as="h2" id="new" aside={<a href="/books/library">All 2 books</a>} books={books} />
    <SeriesShelf series={{ id: 's1', name: 'Pern', books: 2, authors: [{ name: 'Anne McCaffrey' }], entries: books }} compact />
    <SignShelf name="Continue reading"><div className="bks-shelf-frame">cards</div></SignShelf>
  </>);
  try {
    const [plain, series, custom] = host.querySelectorAll('section.bks-enamel-case');
    expect(plain.querySelector('h2#new .bks-banner-plaque').textContent).toBe('New on the shelves');
    expect(plain.getAttribute('aria-labelledby')).toBe('new');
    expect(plain.querySelector('.bks-banner-aside a').textContent).toBe('All 2 books');
    expect(plain.querySelectorAll('.bks-woodcase-titled .bks-board-title').length).toBe(2);
    expect(series.className).toContain('is-small');
    expect(series.querySelector('a.bks-banner-plaque').getAttribute('href')).toBe('/books/series/s1');
    expect(series.querySelector('.bks-banner-sub').textContent).toBe('Anne McCaffrey');
    expect(series.querySelector('.bks-banner-aside').textContent).toBe('2 books');
    expect(series.querySelector('a.bks-shelf-book').getAttribute('aria-label')).toContain('book 1');
    expect(custom.getAttribute('aria-label')).toBe('Continue reading');
    expect(custom.querySelector('.bks-woodcase')).toBe(null);
    expect(custom.textContent).toContain('cards');
  } finally { done(); }
});

test('a plain shelf shows name plates unless told not to', async () => {
  const { host, done } = await show(<><WoodShelf books={books} label="a" /><WoodShelf books={books} label="b" showTitles={false} /></>);
  try { expect(host.querySelectorAll('.bks-woodcase-titled').length).toBe(1); expect(host.querySelectorAll('.bks-board-title').length).toBe(2); } finally { done(); }
});
