import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import DiscoverPage from './DiscoverPage';
import DiscoverShelfPage from './DiscoverShelfPage';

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
    prizes: [{ id: 'prize-sf_fantasy', total: 275, key: 'sf_fantasy', label: 'Science fiction & fantasy prize winners', items: [
      { key: 'ne', title: 'Network Effect', authors: ['Martha Wells'], year: 2021, cover: 'https://img/ne.jpg', blurb: 'Murderbot is back.',
        link: 'https://hardcover.app/books/network-effect', linkSource: 'hardcover', awards: [{ award: 'hugo', short: 'Hugo', name: 'Hugo Award for Best Novel', year: 2021 }, { award: 'nebula', short: 'Nebula', name: 'Nebula Award for Best Novel', year: 2020 }] }] }],
    screen: [{ key: 'sh', title: 'Shōgun', authors: ['James Clavell'], year: 2024, cover: null, blurb: null, link: null, adaptations: [{ title: 'Shōgun', kind: 'tv', year: 2024 }] }],
    reads: [{ id: 'best-fiction', label: 'NYT number ones · Fiction', note: 'New York Times number-one fiction, newest first', total: 900,
      items: [{ key: 'os', title: 'Onyx Storm', authors: ['Rebecca Yarros'], weeks: 5, firstWeek: '2025-02-09', kind: 'fiction', cover: null }] },
    { id: 'gutenberg', label: 'Gutenberg Classics', total: 400, items: [{ key: 'md', title: 'Moby-Dick', authors: ['Herman Melville'], free: { url: 'https://www.gutenberg.org/ebooks/2701', search: false } }] }],
  },
};

test('shelves under banners; a card says why; Want it finds the same title in Downloads and puts it on Wanted', async () => {
  stub({ '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': page,
    '/api/book-downloads/find': { books: [{ id: 'hc-9', title: 'Network Effect: A Murderbot Novel', owned: false, wanted: false }, { id: 'hc-1', title: 'Network Effects', owned: false }] } });
  await show(<DiscoverPage canDownload />);
  // All: one shelf per category, named for it (no banners, no shelf labels of their own).
  expect(host.querySelectorAll('.bks-dc-banner')).toHaveLength(0);
  expect([...host.querySelectorAll('.bks-dc-shelf h3')].map(b => b.textContent)).toEqual(['Prize winners', 'On screen', 'Widely read']);
  expect([...host.querySelectorAll('.bks-dc-tag')].map(t => t.textContent)).toEqual(['Hugo 2021 +1', 'TV series 2024', '#1 · 5 weeks', 'Free ebook']);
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
  stub({ '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': { ...page, requested: ['onyx storm'] } });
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

test('Shuffle draws from the shelf\'s full list and Newest puts the shelf back; See all links to the full list', async () => {
  const urls = [];
  stub({ '/api/bookshelf/discover/shelf/': url => { urls.push(url); return { id: 'prize-sf_fantasy', kind: 'prize', total: 275, pending: 0, requested: [],
    items: [{ key: 'ab', title: 'Annie Bot', authors: ['Sierra Greer'], year: 2025, awards: [{ award: 'clarke', short: 'Clarke', name: 'Arthur C. Clarke Award', year: 2025, result: 'won' }] }] }; },
  '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': page });
  await show(<DiscoverPage />);
  // The combined shelf's name opens the category's own shelves.
  await press(host.querySelector('.bks-dc-shelf-title'));
  expect(host.querySelector('.bks-dc-banner').textContent).toBe('Prize winners');
  const shelf = host.querySelector('section.bks-dc-prize');
  expect(shelf.querySelector('a').getAttribute('href')).toBe('/books/discover/prize-sf_fantasy');
  expect(shelf.querySelector('a').textContent).toBe('See all 275 →');
  await press(button('Shuffle Science fiction'));
  expect(urls[0]).toMatch(/^\/api\/bookshelf\/discover\/shelf\/prize-sf_fantasy\?order=shuffle&seed=\d+&limit=24$/);
  expect([...shelf.querySelectorAll('.bks-dc-title')].map(t => t.textContent)).toEqual(['Annie Bot']);
  await press(button('Newest'));
  expect([...shelf.querySelectorAll('.bks-dc-title')].map(t => t.textContent)).toEqual(['Network Effect']);
});

test('See all: the shelf in full with its filters in the address, Load more, and a shortlist said so', async () => {
  const urls = [];
  const item = i => ({ key: `k${i}`, title: `Book ${i}`, authors: ['Ann Writer'], year: 2020, awards: [{ award: 'hugo', short: 'Hugo', name: 'Hugo Award for Best Novel', year: 2020, result: i === 0 ? 'shortlisted' : 'won' }] });
  stub({ '/api/bookshelf/discover/shelf/': url => { urls.push(url); const off = Number(/offset=(\d+)/.exec(url)[1]); return { id: 'prize-sf_fantasy', kind: 'prize', label: 'Science fiction & fantasy prize winners',
    total: 70, offset: off, pending: 0, requested: [], items: Array.from({ length: off ? 10 : 60 }, (_, i) => item(off + i)),
    facets: { awards: [{ value: 'hugo', label: 'Hugo', n: 70 }], decades: [{ value: 2020, n: 70 }] } }; } });
  await act(async () => root.render(<MemoryRouter initialEntries={['/books/discover/prize-sf_fantasy']}><Routes><Route path="/books/discover/:shelf" element={<DiscoverShelfPage />} /></Routes></MemoryRouter>));
  expect(urls[0]).toBe('/api/bookshelf/discover/shelf/prize-sf_fantasy?offset=0&limit=60');
  expect(host.querySelectorAll('.bks-dc-grid li').length).toBe(60);
  expect(host.querySelector('.bks-dc-tag').textContent).toBe('Hugo 2020 · shortlist');
  await press(button('Load more'));
  expect(urls.at(-1)).toBe('/api/bookshelf/discover/shelf/prize-sf_fantasy?offset=60&limit=60');
  expect(host.querySelectorAll('.bks-dc-grid li').length).toBe(70);
  expect(button('Load more')).toBeUndefined();
  await press(button('Both'));
  expect(urls.at(-1)).toBe('/api/bookshelf/discover/shelf/prize-sf_fantasy?result=all&offset=0&limit=60');
  const decade = host.querySelector('select[aria-label="Decade"]');
  await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(decade, '2020'); decade.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(urls.at(-1)).toBe('/api/bookshelf/discover/shelf/prize-sf_fantasy?result=all&decade=2020&offset=0&limit=60');
});

test('Gutenberg\'s card links to the free copy; search by the Mood drop-down shows what matched', async () => {
  const urls = [];
  stub({ '/api/bookshelf/discover/search': url => { urls.push(url); return /q=/.test(url)
    ? { q: 'cozy', total: 1, offset: 0, items: [{ key: 'h', title: 'The Hobbit', authors: ['J. R. R. Tolkien'], readers: 80000, matched: ['Mood: cozy'], moods: ['cozy'], genres: ['Fantasy'], cover: null }] }
    : { suggestions: { moods: [{ value: 'cozy', n: 40 }, { value: 'dark', n: 30 }], genres: [{ value: 'Fantasy', n: 90 }] } }; },
  '/api/bookshelf/discover': page });
  await show(<DiscoverPage />);
  // Widely read's combined shelf: its lists' books in turn; its button opens each list's own shelf.
  expect([...host.querySelectorAll('#dc-reads .bks-dc-title')].map(t => t.textContent)).toEqual(['Onyx Storm', 'Moby-Dick']);
  await press(button('A shelf for each list'));
  expect(host.querySelector('[aria-label="Filter Discover"] [aria-pressed="true"]').textContent).toBe('Widely read');
  expect([...host.querySelectorAll('.bks-dc-shelf h3')].map(h => h.textContent)).toEqual(['NYT number ones · Fiction', 'Gutenberg Classics']);
  expect([...host.querySelectorAll('#dc-reads a.bks-dc-tool')].map(a => a.getAttribute('href'))).toEqual(['/books/discover/best-fiction', '/books/discover/gutenberg']);
  await press(button('Moby-Dick'));
  const free = [...host.querySelectorAll('.bks-dc-hc')].find(a => a.textContent.startsWith('Free at Project Gutenberg'));
  expect(free.getAttribute('href')).toBe('https://www.gutenberg.org/ebooks/2701');
  await press(host.querySelector('.bks-dc-close'));
  const mood = host.querySelector('select[aria-label="Mood"]');
  expect([...mood.options].map(o => o.textContent)).toEqual(['Mood', 'cozy (40)', 'dark (30)']);
  expect([...host.querySelector('select[aria-label="Genre"]').options].map(o => o.textContent)).toEqual(['Genre', 'Fantasy (90)']);
  await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(mood, 'cozy'); mood.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(urls.at(-1)).toBe('/api/bookshelf/discover/search?q=mood%3Acozy');
  expect(host.querySelector('.bks-dc-search .bks-dc-tag').textContent).toBe('cozy');
  expect(host.querySelector('.bks-dc-search .bks-dc-count').textContent).toBe('1 book for “cozy”');
  expect(host.querySelector('.bks-dc-banner')).toBeNull();
  expect(host.querySelector('select[aria-label="Mood"]').value).toBe('cozy');
});

test('the window: a book with a cover and description first, the day\'s draw after it; it opens the displayed book', async () => {
  stub({ '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': page });
  await show(<DiscoverPage />);
  const pick = host.querySelector('.bks-dc-pick');
  expect(pick.querySelector('h2').textContent).toBe('Network Effect');   // the only one dressed
  const seen = ['Network Effect'];
  for (let i = 0; i < 3; i++) { await press(button('Another pick')); seen.push(pick.querySelector('h2').textContent); }
  expect([...seen].sort()).toEqual(['Moby-Dick', 'Network Effect', 'Onyx Storm', 'Shōgun']);
  await press(button('Book details'));
  expect(host.querySelector('[role="dialog"] h2').textContent).toBe(seen[3]);
});

test('category filters limit the shelves and the window, and All restores browsing', async () => {
  stub({ '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': page });
  await show(<DiscoverPage />);
  const filter = label => [...host.querySelectorAll('[aria-label="Filter Discover"] button')].find(b => b.textContent === label);
  for (const [label,id,titles] of [['On screen','screen',['Shōgun']], ['Widely read','reads',['Onyx Storm', 'Moby-Dick']], ['Prize winners','prizes',['Network Effect']]]) {
    await press(filter(label));
    expect(filter(label).getAttribute('aria-pressed')).toBe('true');
    expect([...host.querySelectorAll('.bks-dc-section')].map(section => section.id)).toEqual(['dc-' + id]);
    expect(titles).toContain(host.querySelector('.bks-dc-pick h2').textContent);
  }
  await press(filter('All'));
  expect(host.querySelectorAll('.bks-dc-section')).toHaveLength(3);
});

test('a series entry: Follow the series (the reader picks the record when unclear), or Request the series', async () => {
  const series = { key: 'dk', title: 'Tales of Dunk and Egg', authors: ['George R. R. Martin'], series: { name: 'Tales of Dunk and Egg', book: 'A Knight of the Seven Kingdoms' },
    adaptations: [{ title: 'A Knight of the Seven Kingdoms', kind: 'tv', year: 2026 }] };
  const withSeries = { ...page, sections: { ...page.sections, screen: [series] } };
  let answer = { status: 'choose', name: 'Tales of Dunk and Egg', choices: [{ external: '7', name: 'Tales of Dunk and Egg', author: 'George R.R. Martin', books: 6 }, { external: '8', name: 'Dunk & Egg', author: 'George R.R. Martin', books: 3 }] };
  stub({ '/api/bookshelf/discover/follow': () => answer, '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': withSeries });
  await show(<DiscoverPage canDownload />);
  await press(button('Tales of Dunk and Egg'));
  expect(host.querySelector('[role="dialog"]').textContent).toContain('A series (shown here: A Knight of the Seven Kingdoms)');
  await press(button('Follow the series'));
  expect(posts.at(-1)).toEqual(['POST', '/api/bookshelf/discover/follow', { name: 'Tales of Dunk and Egg', author: 'George R. R. Martin' }]);
  answer = { status: 'followed', name: 'Tales of Dunk and Egg', wanted: 3 };
  await press(button('Tales of Dunk and Egg · George R.R. Martin · 6 books'));
  expect(posts.at(-1)).toEqual(['POST', '/api/bookshelf/discover/follow', { name: 'Tales of Dunk and Egg', author: 'George R. R. Martin', external: '7' }]);
  expect(host.querySelector('[role="dialog"]').textContent).toContain('Following “Tales of Dunk and Egg”. 3 books on Wanted');
  act(() => root.unmount()); root = createRoot(host); posts = [];
  stub({ '/api/bookshelf/discover/search': { suggestions: { moods: [], genres: [] } }, '/api/bookshelf/discover': withSeries });
  await show(<DiscoverPage canDownload={false} />);
  await press(button('Tales of Dunk and Egg'));
  await press(button('Request the series'));
  expect(posts.at(-1)).toEqual(['POST', '/api/bookshelf/requests', { title: 'Tales of Dunk and Egg', author: 'George R. R. Martin', series: 'Tales of Dunk and Egg', note: 'From Discover: the whole series' }]);
  expect(host.textContent).toContain('Requested the series.');
});
