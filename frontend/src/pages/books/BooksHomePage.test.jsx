import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BooksHomePage from './BooksHomePage';

let settings = {};
vi.mock('../../App', () => ({ isAdmin: () => false, useAppSettings: () => settings }));

const author = (id, name) => ({ id, name });
const book = (id, title, extra = {}) => ({ id, title, kind: 'fiction', year: 2000, authors: [author('a-smith', 'Alex Smith')], series: null, hasCover: true, genres: [], ...extra });
const moon = n => book('moon' + n, 'Moon ' + n, { year: 2020 + n, series: { id: 's-moon', name: 'Moon Cycle', position: String(n) } });
const nonfiction = (id, n, home, shelf) => book(id + n, `${shelf} ${n}`, { kind: 'nonfiction', year: 1990 + n, authors: [author(`a-${id}${n}`, `Writer ${id}${n}`)], cls: { shelves: [{ subject: home, shelf }] } });
const five = [1, 2, 3, 4, 5];
const books = [moon(3), moon(2), moon(1), book('solo1', 'Solo One'), book('solo2', 'Solo Two'), book('jones', 'By Jones', { year: 2026, authors: [author('a-jones', 'Jo Jones')] }), ...five.map(n => nonfiction('h', n, 'History', 'Surveys')), ...five.map(n => nonfiction('c', n, 'History', 'Cold War')),
  ...five.map(n => nonfiction('p', n, 'Politics and Social Sciences', 'Society')), nonfiction('x', 1, 'Essays', 'Essays')];
const authors = [['a-smith', 'Alex Smith', 5], ['a-jones', 'Jo Jones', 1], ...Array.from({ length: 13 }, (_, i) => [`a-z${i}`, `Zed ${String(i).padStart(2, '0')}`, 1])].map(([id, name, n]) => ({ id, name, books: n }));
const series = [{ id: 's-moon', name: 'Moon Cycle', books: 3, authors: [author('a-smith', 'Alex Smith')], entries: [moon(1), moon(2), moon(3)] }];
const coming = [{ id: 'w1', title: 'Moon 4', authors: ['Alex Smith'], cover: null, released: '2099-03-01', upcoming: true, follow: { id: 'f1', name: 'Moon Cycle', kind: 'series' }, status: null }];

async function show({ mayDownload = true, fresh = [] } = {}) {
  settings = mayDownload ? {} : { download_manager_admin_only: 'true' };
  const asked = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async url => {
    asked.push(url);
    const values = { '/api/bookshelf/summary': { books: books.length, authors: 8, series: 1, scanning: false, rootFound: true }, '/api/bookshelf/books?sort=recent&meta=1': { books },
      '/api/bookshelf/series': { series }, '/api/bookshelf/authors': { authors },
      '/api/bookshelf/reading': { books: [] }, '/api/bookshelf/shelves/nightstand/new': { books: fresh }, '/api/bookshelf/home': { shelves: [] }, '/api/bookshelf/me/finished': { ids: ['moon1'] },
      '/api/book-downloads/monitor/coming': coming,
      '/api/bookshelf/discover': { sections: { prizes: [{ items: [{ key: 'ne', title: 'Network Effect', cover: 'https://img/ne.jpg' }, { key: 'x', title: 'No Cover', cover: null }] }], screen: [], reads: [] } },
      '/api/bookshelf/top-shelf': { groups: [{ entries: [{ type: 'book', book: { id: 'solo1', title: 'Solo One', hasCover: true } }, { type: 'series', series: { coverBook: { id: 'moon1', title: 'Moon 1', hasCover: true } } }] }],
        adapted: { entries: [{ type: 'book', book: { id: 'jones', title: 'By Jones', hasCover: false } }] } } };
    return { ok: true, json: async () => values[url] ?? {} };
  }));
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><BooksHomePage /></MemoryRouter>));
  await act(async () => {});
  return { host, asked, done: () => { act(() => root.unmount()); vi.unstubAllGlobals(); } };
}

test('the home page opens both Libraries, lists new books beside the shelves, and promotes what the library does', async () => {
  const { host, done } = await show();
  try {
    // A door to each Library, with its count.
    expect([...host.querySelectorAll('.bks-doors a')].map(a => [a.getAttribute('href'), a.textContent])).toEqual([['/books/fiction', 'Fiction Library6'], ['/books/nonfiction', 'Non-fiction Library16']]);
    // New on the shelves: the series once (its newest arrival), the author of two stand-alone books once.
    const fresh = [...host.querySelectorAll('section[aria-labelledby="bks-new"] .bks-board-title')].map(e => e.textContent);
    expect(fresh.slice(0, 3)).toEqual(['Moon 3', 'Solo One', 'By Jones']);
    expect(fresh).not.toContain('Moon 2'); expect(fresh).not.toContain('Solo Two');
    // New books, one list: what is coming from the series and authors followed, then the newest publications with their year.
    const list = host.querySelector('.bks-home-grid.has-list > .bks-releases');
    expect([...list.querySelectorAll('h3')].map(h => h.textContent)).toEqual(['Coming soon', 'Recently released']);
    const rows = [...list.querySelectorAll('.bks-release')];
    expect(rows.slice(0, 3).map(e => `${e.querySelector('strong').textContent} | ${e.querySelector('.bks-release-date').textContent}`)).toEqual(['Moon 4 | ' + new Date('2099-03-01T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }), 'By Jones | 2026', 'Moon 3 | 2023']);
    expect(rows[0].getAttribute('href')).toBe('/books/downloads?tab=series&group=f1');
    expect(rows[1].getAttribute('href')).toBe('/books/book/jones');
    expect(list.querySelector('.bks-releases-foot').getAttribute('href')).toBe('/books/downloads?tab=series');
    // The shelves and panels stand in the column beside it.
    expect(host.querySelector('.bks-home-main section[aria-labelledby="bks-new"]')).not.toBe(null);
    // Feature panels: Discover in Downloads' place, with covers of books the library does not have; the Top Shelf's
    // covers are the library's books on the Top Shelf (2026-12-04).
    expect([...host.querySelectorAll('.bks-home-main .bks-promos.has-4 .bks-promo')].map(p => p.getAttribute('href'))).toEqual(['/books/series', '/books/shelves', '/books/discover', '/books/top-shelf']);
    expect([...host.querySelectorAll('.bks-promo[href="/books/discover"] img')].map(i => i.getAttribute('src'))).toEqual(['https://img/ne.jpg']);
    expect([...host.querySelectorAll('.bks-promo[href="/books/top-shelf"] img')].map(i => i.getAttribute('src')).sort()).toEqual(['/api/bookshelf/covers/moon1', '/api/bookshelf/covers/solo1']);
    expect(host.querySelector('.bks-promo-soon')).toBe(null);
    // A series begun and not finished; two shelves of five books or more from the Non-fiction Library, from two subjects.
    expect(host.querySelector('section[aria-labelledby="bks-series"] .bks-kicker').textContent).toBe('Where you left off, and more');
    const shelves = [...host.querySelectorAll('section[aria-labelledby="bks-subjects"] .bks-display-shelf')].map(e => [e.querySelector('.bks-banner-plaque').getAttribute('href'), e.querySelector('.bks-banner-sub').textContent]);
    expect(shelves.length).toBe(2);
    expect(shelves.map(x => x[1]).sort()).toEqual(['History', 'Politics and Social Sciences']);
    expect(shelves.find(x => x[1] !== 'History')[0]).toBe('/books/nonfiction?section=Politics%20and%20Social%20Sciences&shelf=Society');
    expect(['/books/nonfiction?section=History&shelf=Surveys', '/books/nonfiction?section=History&shelf=Cold%20War']).toContain(shelves.find(x => x[1] === 'History')[0]);
    // Authors as cards: twelve, the ones with most books first.
    const cards = [...host.querySelectorAll('.bks-index-card')].map(c => c.textContent);
    expect(cards.length).toBe(12);
    expect(cards.slice(0, 2)).toEqual(['Alex Smith5 books', 'Jo Jones1 book']);
  } finally { done(); }
});

test('a reader who may not download sees no Coming soon; Discover is still offered', async () => {
  const { host, asked, done } = await show({ mayDownload: false });
  try {
    expect(asked).not.toContain('/api/book-downloads/monitor/coming');
    expect([...host.querySelectorAll('.bks-release-list h3')].map(h => h.textContent)).toEqual(['Recently released']);
    expect(host.querySelector('.bks-releases-foot')).toBe(null);
    expect([...host.querySelectorAll('.bks-promos.has-4 .bks-promo')].map(p => p.getAttribute('href'))).toEqual(['/books/series', '/books/shelves', '/books/discover', '/books/top-shelf']);
  } finally { done(); }
});

// User, 2026-12-02: new books of the series on the reader's Nightstand go to the top of Recently released.
test('new books of a Nightstand series lead Recently released, stamped, and are not listed twice', async () => {
  const { host, done } = await show({ fresh: [{ ...moon(2), newIn: 'Moon Cycle' }] });
  try {
    const out = [...host.querySelectorAll('section[aria-labelledby="bks-out"] .bks-release')];
    expect(out.slice(0, 3).map(e => `${e.querySelector('strong').textContent} | ${e.querySelector('.bks-release-date').textContent}`))
      .toEqual(['Moon 2 | New in your series', 'By Jones | 2026', 'Moon 3 | 2023']);
    expect(out[0].classList.contains('is-fresh')).toBe(true);
    expect(out[0].getAttribute('title')).toBe('New in Moon Cycle, a series on your Nightstand');
    expect(out.filter(e => e.querySelector('strong').textContent === 'Moon 2').length).toBe(1);
    // The shelf of its own stays too.
    expect(host.querySelector('section[aria-labelledby="bks-fresh"]')).not.toBe(null);
  } finally { done(); }
});
