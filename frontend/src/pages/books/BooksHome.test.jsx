import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import BooksLibrary from './BooksHome';
import { Bookcase, BOOKENDS_FROM } from './shelves';

// The Library page's behaviours that were checked only by screenshots (claude/BOOKS_CLEANUP.md item 3; 2026-12 clean-up).
vi.mock('../../App', () => ({ isAdmin: () => false }));

const GENRES = ['Fantasy', 'Science Fiction', 'Horror', 'Mystery', 'Romance', 'Thriller', 'Western', 'Historical Fiction'];
const AUTHORS = ['Abercrombie', 'Banks', 'Cherryh', 'Delany', 'Eddings', 'Feist'];
// n fiction books by six authors (letters A–F, in author order as the server sends them), the first genre for all.
function library(n, genres = ['Fantasy']) {
  return Array.from({ length: n }, (_, i) => {
    const author = AUTHORS[Math.floor((i * AUTHORS.length) / n)];
    return { id: `b${i}`, title: `Book ${i}`, kind: 'fiction', authors: [{ name: author }], letter: author[0], genres: [genres[i % genres.length], 'Fantasy'] };
  });
}

let where = '';
function Where() { where = useLocation().search; return null; }

async function show(url, books, dept = 'fiction') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async u => ({ ok: true, json: async () => (String(u).includes('/api/bookshelf/books')
    ? { books, taxonomy: { genres: GENRES.map(name => ({ name, kind: 'fiction' })) } } : {}) })));
  const host = document.createElement('div'), root = createRoot(host);
  document.body.append(host);
  await act(async () => root.render(<MemoryRouter initialEntries={[url]}><BooksLibrary tab="books" dept={dept} /><Where /></MemoryRouter>));
  await act(async () => {});
  return { host, done: () => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); } };
}
const button = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith(text));

test('in the Fiction Library a genre is a tab, not a filter: no Genre field under Filters and no filter count for it', async () => {
  const v = await show('/books/fiction?genre=Fantasy', library(30));
  const bar = v.host.querySelector('[aria-label="Fiction Library sections"]');
  expect(button(bar, 'Fantasy').getAttribute('aria-pressed')).toBe('true');
  const fields = [...v.host.querySelectorAll('#book-filter-fields .bks-filter-field span')].map(s => s.textContent);
  expect(fields.length).toBeGreaterThan(0);
  expect(fields).not.toContain('Genre');
  expect(button(v.host, 'Filters').querySelector('.bks-tab-count')).toBeNull();
  expect(button(v.host, 'Clear filters')).toBeUndefined();   // the genre alone is not a filter
  v.done();
});

test('Clear filters keeps the genre tab and clears the search', async () => {
  const v = await show('/books/fiction?genre=Fantasy&q=Book', library(30));
  await act(async () => button(v.host, 'Clear filters').click());
  const p = new URLSearchParams(where);
  expect(p.get('genre')).toBe('Fantasy');
  expect(p.get('q')).toBeNull();
  v.done();
});

test(`the A–Z jump shows on a bookcase of ${BOOKENDS_FROM} books or more`, async () => {
  let v = await show('/books/fiction?genre=Fantasy', library(BOOKENDS_FROM));
  expect(v.host.querySelector('summary[aria-label="Jump to an author letter"]')).not.toBeNull();
  v.done();
  v = await show('/books/fiction?genre=Fantasy', library(BOOKENDS_FROM - 1));
  expect(v.host.querySelector('summary[aria-label="Jump to an author letter"]')).toBeNull();
  v.done();
});

test('the genre row shows six genres; the rest go under More genres', async () => {
  const v = await show('/books/fiction', library(40, GENRES));
  const bar = v.host.querySelector('[aria-label="Fiction Library sections"]');
  const tabs = [...bar.querySelectorAll(':scope > button:not(.bks-audience-chip)')].map(b => b.firstChild.textContent);
  expect(tabs[0]).toBe('All fiction');
  expect(tabs).toHaveLength(1 + 6);
  expect(tabs[1]).toBe('Fantasy');   // the largest first
  const more = [...bar.querySelectorAll('.bks-more-genres [role="menuitem"]')].map(b => b.firstChild.textContent);
  expect(more).toHaveLength(GENRES.length - 6);
  expect(more.every(g => !tabs.includes(g))).toBe(true);
  v.done();
});

test('a bookend takes a book\'s place on the shelf and never ends one', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // Six books to a shelf: 130 px books with 20 px gaps in 880 px.
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '', paddingLeft: '0px', paddingRight: '0px' }));
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(880);
  // Uneven authors (4, 7, 3, 6, 5, 5 books), so letters start at every place on a shelf, the last place included.
  const books = [4, 7, 3, 6, 5, 5].flatMap((n, a) => Array.from({ length: n }, (_, i) => ({ id: `${a}-${i}`, title: `Book ${a}-${i}`, kind: 'fiction', authors: [{ name: AUTHORS[a] }], letter: AUTHORS[a][0] })));
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><Bookcase books={books} markers label="Test" /></MemoryRouter>));
  const shelves = [...host.querySelectorAll('.bks-case-row')].map(row => [...row.children].map(c => (c.classList.contains('bks-bookend') ? c.id.slice(-1) : 'book')));
  expect(shelves.length).toBeGreaterThan(1);
  for (const shelf of shelves) {
    expect(shelf.length).toBeLessThanOrEqual(6);
    expect(shelf.at(-1)).toBe('book');
  }
  const flat = shelves.flat();
  expect(flat.filter(x => x !== 'book')).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  expect(flat.filter(x => x === 'book')).toHaveLength(30);
  act(() => root.unmount()); width.mockRestore(); vi.unstubAllGlobals();
});
