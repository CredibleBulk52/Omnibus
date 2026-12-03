import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import NightstandButton from './NightstandButton';
import WantNext, { pickNext } from './WantNext';

// User, 2026-12-02: Put on Nightstand on a book's page, more prominent than Manage book; the whole series offered once
// the book is on; the next book of a series wanted from the book page or the end card.
let host, root, posts;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); root = createRoot(host); posts = []; });
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });
const show = node => act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));
const press = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith(text)).click());
const stub = answers => vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => {
  if (o.method) posts.push([o.method, url, o.body ? JSON.parse(o.body) : null]);
  const hit = Object.entries(answers).find(([k]) => url.startsWith(k));
  return { ok: true, json: async () => (hit ? (typeof hit[1] === 'function' ? hit[1](url, o) : hit[1]) : { ok: true }) };
}));
const info = (stand = {}) => ({ series: [{ id: 's-pern', name: 'Pern', position: '2' }], shelves: [{ id: 'ns1', name: 'My Nightstand', kind: 'nightstand', hasBook: false, series: [], ...stand }] });

test('Put on Nightstand puts the book there; then the whole series is offered, and the downloader\'s answer is said', async () => {
  stub({ '/api/bookshelf/shelves/nightstand/items': (url, o) => (JSON.parse(o.body).type === 'series' ? { added: true, follow: { status: 'followed', name: 'Pern' } } : { added: true }) });
  let current = info(), reloads = 0;
  const render = () => show(<NightstandButton bookId="p2" info={current} onChanged={() => { reloads++; }} />);
  await render();
  expect(host.querySelector('.bks-nightstand-btn').textContent).toBe('＋ Put on Nightstand');
  expect(host.textContent).not.toContain('Add the whole series');
  await press('＋ Put on Nightstand');
  expect(posts).toEqual([['POST', '/api/bookshelf/shelves/nightstand/items', { type: 'book', id: 'p2' }]]);
  expect(reloads).toBe(1);
  current = info({ hasBook: true }); await render();
  expect(host.querySelector('.bks-nightstand-btn').getAttribute('aria-pressed')).toBe('true');
  await press('Add the whole series');
  expect(posts.at(-1)).toEqual(['POST', '/api/bookshelf/shelves/nightstand/items', { type: 'series', id: 's-pern' }]);
  expect(host.textContent).toContain('The downloader now follows Pern for its new books.');
  // On by itself: pressing takes it off. On only with its series: a link to the Nightstand.
  await press('✓ On your Nightstand');
  expect(posts.at(-1)).toEqual(['DELETE', '/api/bookshelf/shelves/nightstand/items/book/p2', null]);
  current = info({ series: ['s-pern'] }); await render();
  expect(host.querySelector('a.bks-nightstand-btn').getAttribute('href')).toBe('/books/shelves/nightstand');
  // Several Hardcover series could be it: a link to choose in Downloads.
  stub({ '/api/bookshelf/shelves/nightstand/items': { added: true, follow: { status: 'choose', name: 'Pern', choices: [] } } });
  current = info({ hasBook: true }); await render();
  await press('Add the whole series');
  expect(host.querySelector('.bks-nightstand-note a').getAttribute('href')).toBe('/books/downloads?tab=series&follow=Pern');
});

test('the next book: wanted from the downloader\'s list when it follows the series, else looked for and wanted', async () => {
  const base = { series: { id: 's-pern', name: 'Pern', author: 'Anne McCaffrey' }, number: 4, inLibrary: null, canDownload: true, nightstand: { book: false, series: false } };
  // Followed: the downloader's book 4, wanted in one press.
  stub({ '/api/bookshelf/books/p3/next': { ...base, followed: true, member: { title: 'Dragonsong', work: 'w4', followId: 'f1', wanted: null, owned: null, released: '1976-03-01', upcoming: false } } });
  await show(<WantNext bookId="p3" />);
  expect(host.textContent).toContain('Book 4 of Pern, “Dragonsong”, is not in the library.');
  await press('Want it');
  expect(posts).toEqual([['POST', '/api/bookshelf/missing/get', { followId: 'f1', work: 'w4' }]]);
  expect(host.textContent).toContain('is on Wanted.');
  // Not followed: Look for it asks Find by series and author, then Want it.
  posts = [];
  stub({ '/api/bookshelf/books/p3/next': { ...base, followed: false, member: null },
    '/api/book-downloads/find': url => { expect(url).toBe('/api/book-downloads/find?series=Pern&author=Anne+McCaffrey'); return [{ id: 'hc-1', title: 'The White Dragon', position: 3 }, { id: 'hc-2', title: 'Dragonsong', position: 4 }]; } });
  await act(async () => root.unmount()); root = createRoot(host);
  await show(<WantNext bookId="p3" />);
  expect(host.textContent).toContain('Book 4 of Pern is not in the library.');
  await press('Look for it');
  expect(host.textContent).toContain('Book 4 of Pern: “Dragonsong”.');
  await press('Want it');
  expect(posts.at(-1)).toEqual(['POST', '/api/book-downloads/hc-2/want', {}]);
  // Nothing to say: the library has it, the reader may not download, or the followed series lists no book 4.
  for (const d of [{ ...base, inLibrary: { id: 'x', title: 'X' } }, { ...base, canDownload: false }, { ...base, followed: true, member: null }, { series: null }]) {
    await act(async () => root.unmount()); root = createRoot(host);
    await show(<WantNext bookId="p3" info={d} />);
    expect(host.textContent).toBe('');
  }
  expect(pickNext([{ position: '4', title: 'Owned', owned: 'b1' }, { position: 4, title: 'B' }], 4).title).toBe('B');
  expect(pickNext([], 4)).toBe(null);
});
