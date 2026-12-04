import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import DiscoverPage from './DiscoverPage';

// Discover (2026-12-04): shelves of books the library lacks; a book's card; Want it through Downloads, or Request it.
let host, root, posts;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); posts = []; });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const show = node => act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));
const press = el => act(async () => el.click());
const button = text => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent).startsWith(text));
const stub = answers => vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => {
  if (o.method) posts.push([o.method, url, o.body ? JSON.parse(o.body) : null]);
  const hit = Object.entries(answers).find(([k]) => url.startsWith(k));
  return { ok: true, json: async () => (hit ? (typeof hit[1] === 'function' ? hit[1](url, o) : hit[1]) : { ok: true }) };
}));
const page = {
  library: null, pending: 0, requested: [],
  sections: {
    prizes: [{ key: 'sf_fantasy', label: 'Science fiction & fantasy prize winners', items: [
      { key: 'ne', title: 'Network Effect', authors: ['Martha Wells'], year: 2021, cover: 'https://img/ne.jpg', blurb: 'Murderbot is back.',
        link: 'https://hardcover.app/books/network-effect', linkSource: 'hardcover', awards: [{ award: 'hugo', short: 'Hugo', name: 'Hugo Award for Best Novel', year: 2021 }, { award: 'nebula', short: 'Nebula', name: 'Nebula Award for Best Novel', year: 2020 }] }] }],
    screen: [{ key: 'sh', title: 'Shōgun', authors: ['James Clavell'], year: 2024, cover: null, blurb: null, link: null, adaptations: [{ title: 'Shōgun', kind: 'tv', year: 2024 }] }],
    bestsellers: { fiction: [{ key: 'os', title: 'Onyx Storm', authors: ['Rebecca Yarros'], weeks: 5, firstWeek: '2025-02-09', kind: 'fiction', cover: null }], nonfiction: [] },
  },
};

test('shelves under banners; a card says why; Want it finds the same title in Downloads and puts it on Wanted', async () => {
  stub({ '/api/bookshelf/discover': page,
    '/api/book-downloads/find': { books: [{ id: 'hc-9', title: 'Network Effect: A Murderbot Novel', owned: false, wanted: false }, { id: 'hc-1', title: 'Network Effects', owned: false }] } });
  await show(<DiscoverPage canDownload />);
  expect([...host.querySelectorAll('.bks-dc-banner')].map(b => b.textContent)).toEqual(["Prize winners you don't have", 'On screen', 'Best sellers']);
  expect([...host.querySelectorAll('.bks-dc-tag')].map(t => t.textContent)).toEqual(['Hugo 2021 +1', 'TV series 2024', '#1 · 5 weeks']);
  expect(host.querySelector('.bks-dc-img').getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(host.querySelector('.bks-cover-none .bks-cn-title').textContent).toBe('Shōgun');
  await press(button('Network Effect'));
  const card = host.querySelector('[role="dialog"]');
  expect(card.textContent).toContain('Hugo Award for Best Novel, 2021');
  expect(card.textContent).toContain('Murderbot is back.');
  expect(card.querySelector('.bks-dc-hc').textContent).toBe('On Hardcover ↗');
  await press(button('Want it'));
  expect(posts).toEqual([['POST', '/api/book-downloads/hc-9/want', {}]]);
  expect(host.textContent).toContain('On Wanted.');
});

test('a reader who may not download requests the book instead; an earlier request shows', async () => {
  stub({ '/api/bookshelf/discover': { ...page, requested: ['onyx storm'] } });
  await show(<DiscoverPage canDownload={false} />);
  await press(button('Shōgun'));
  await press(button('Request it'));
  expect(posts).toEqual([['POST', '/api/bookshelf/requests', { title: 'Shōgun', author: 'James Clavell', note: 'From Discover' }]]);
  expect(host.textContent).toContain('Requested.');
  await press(host.querySelector('.bks-dc-close'));
  await press(button('Onyx Storm'));
  expect(host.textContent).toContain('Requested.');
  expect(button('Request it')).toBeUndefined();
});
