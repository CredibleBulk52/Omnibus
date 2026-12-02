import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BooksHomePage from './BooksHomePage';

let settings = {};
vi.mock('../../App', () => ({ isAdmin: () => false, useAppSettings: () => settings }));

const author = (id, name) => ({ id, name });
const book = (id, title, extra = {}) => ({ id, title, kind: 'fiction', year: 2000, authors: [author('a-smith', 'Alex Smith')], series: null, hasCover: true, genres: [], ...extra });
const moon = n => book('moon' + n, 'Moon ' + n, { year: 2020 + n, series: { id: 's-moon', name: 'Moon Cycle', position: String(n) } });
const history = n => book('h' + n, 'History ' + n, { kind: 'nonfiction', year: 1990 + n, authors: [author('a-h' + n, 'Historian ' + n)], cls: { home: 'History', shelf: 'Surveys' } });
const books = [moon(3), moon(2), moon(1), book('solo1', 'Solo One'), book('solo2', 'Solo Two'), book('jones', 'By Jones', { year: 2026, authors: [author('a-jones', 'Jo Jones')] }), ...[1, 2, 3, 4, 5].map(history)];
const series = [{ id: 's-moon', name: 'Moon Cycle', books: 3, authors: [author('a-smith', 'Alex Smith')], entries: [moon(1), moon(2), moon(3)] }];
const coming = [{ id: 'w1', title: 'Moon 4', authors: ['Alex Smith'], cover: null, released: '2099-03-01', upcoming: true, follow: { id: 'f1', name: 'Moon Cycle', kind: 'series' }, status: null }];

async function show({ mayDownload = true } = {}) {
  settings = mayDownload ? {} : { download_manager_admin_only: 'true' };
  const asked = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async url => {
    asked.push(url);
    const values = { '/api/bookshelf/summary': { books: books.length, authors: 8, series: 1, scanning: false, rootFound: true }, '/api/bookshelf/books?sort=recent&meta=1': { books },
      '/api/bookshelf/series': { series }, '/api/bookshelf/authors': { authors: [{ id: 'a-smith', name: 'Alex Smith', books: 5 }, { id: 'a-jones', name: 'Jo Jones', books: 1 }] },
      '/api/bookshelf/reading': { books: [] }, '/api/bookshelf/shelves/nightstand/new': { books: [] }, '/api/bookshelf/home': { shelves: [] }, '/api/bookshelf/me/finished': { ids: ['moon1'] },
      '/api/book-downloads/monitor/coming': coming };
    return { ok: true, json: async () => values[url] ?? {} };
  }));
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><BooksHomePage /></MemoryRouter>));
  await act(async () => {});
  return { host, asked, done: () => { act(() => root.unmount()); vi.unstubAllGlobals(); } };
}

test('the home page opens both Libraries, keeps one new book per series or author, and promotes what the library does', async () => {
  const { host, done } = await show();
  try {
    // A door to each Library, with its count.
    expect([...host.querySelectorAll('.bks-doors a')].map(a => [a.getAttribute('href'), a.textContent])).toEqual([['/books/fiction', 'Fiction Library6'], ['/books/nonfiction', 'Non-fiction Library5']]);
    // New on the shelves: the series once (its newest arrival), the author of two stand-alone books once.
    const fresh = [...host.querySelectorAll('section[aria-labelledby="bks-new"] .bks-board-title')].map(e => e.textContent);
    expect(fresh.slice(0, 3)).toEqual(['Moon 3', 'Solo One', 'By Jones']);
    expect(fresh).not.toContain('Moon 2'); expect(fresh).not.toContain('Solo Two');
    // New books: the newest publications first, each with its year; Coming soon from what is followed.
    expect([...host.querySelectorAll('.bks-release')].slice(0, 2).map(e => e.querySelector('strong').textContent + ' ' + e.querySelector('.bks-release-date').textContent)).toEqual(['By Jones 2026', 'Moon 3 2023']);
    await act(async () => [...host.querySelectorAll('.bks-release-tabs button')].find(b => b.textContent.startsWith('Coming soon')).click());
    expect(host.querySelector('#bks-releases').textContent).toBe('Coming soon');
    const next = host.querySelector('.bks-release');
    expect(next.getAttribute('href')).toBe('/books/downloads?tab=series&group=f1');
    expect(next.querySelector('strong').textContent).toBe('Moon 4');
    // Feature panels, Top Shelf marked as coming.
    expect([...host.querySelectorAll('.bks-promo')].map(p => p.getAttribute('href'))).toEqual(['/books/series', '/books/shelves', '/books/downloads?tab=series', '/books/top-shelf']);
    expect(host.querySelector('.bks-promo[href="/books/top-shelf"] .bks-promo-soon').textContent).toBe('Coming soon');
    // Today's subject from the Non-fiction Library; a series begun and not finished; authors as cards.
    expect(host.querySelector('.bks-banner-sub').textContent).toBe('Today from the Non-fiction Library');
    expect(host.querySelector('section[aria-labelledby="bks-series"] .bks-kicker').textContent).toBe('Where you left off, and more');
    expect([...host.querySelectorAll('.bks-index-card')].map(c => c.textContent)).toEqual(['Alex Smith5 books', 'Jo Jones1 book']);
  } finally { done(); }
});

test('a reader who may not download sees no Coming soon and no Following panel', async () => {
  const { host, asked, done } = await show({ mayDownload: false });
  try {
    expect(asked).not.toContain('/api/book-downloads/monitor/coming');
    expect(host.querySelector('.bks-release-tabs')).toBe(null);
    expect([...host.querySelectorAll('.bks-promo')].map(p => p.getAttribute('href'))).toEqual(['/books/series', '/books/shelves', '/books/top-shelf']);
  } finally { done(); }
});
