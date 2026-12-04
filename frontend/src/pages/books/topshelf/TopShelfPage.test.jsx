import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import TopShelfPage from './TopShelfPage';
import sample from './topShelf.sample.json';

vi.mock('../../../App', () => ({ isAdmin: () => false }));
let root;
async function render(data, props = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => data })));
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><TopShelfPage {...props} /></MemoryRouter>));
  return host;
}
afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); });

test('renders a series as a single award entry with book-specific and series honours', async () => {
  const host = await render(sample);
  const entries = host.querySelector('.bks-ts-group').querySelectorAll('.bks-ts-entry');
  expect(entries.length).toBe(21);
  expect(entries[0].textContent).toContain('Series · 6 books');
  expect(entries[0].textContent).toContain('2 of 6 read');
  expect(entries[0].getAttribute('aria-label')).toContain('Hugo Award for Best Novel');
  expect(entries[1].textContent).toContain('Series honour');
  expect(host.querySelector('.bks-ts-feature').getAttribute('href')).toBe('/books/series/4');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'shortlisted').click());
  await act(async () => host.querySelector('input').click());
  expect(host.querySelector('.bks-ts-feature')).toBeNull();
  expect(host.querySelector('.bks-ts-group a[href="/books/series/9"]')).toBeNull();
  expect(host.querySelector('.bks-ts-group a[href="/books/book/55"]')).toBeTruthy();
});
test('empty library links to browsing and shows suggestion actions only for admins', async () => {
  const empty = {library:null,stats:{winners:0,shortlisted:0,awards:0},featured:null,groups:[],authors:[],adapted:{entries:[],coming:[]},acclaimed:{entries:[]}};
  const host = await render(empty);
  expect(host.textContent).toContain('Your hall of honours awaits');
  expect(host.querySelector('a[href="/books/library"]')).toBeTruthy();
  expect(host.textContent).not.toContain('Suggest more');
  const onSuggest = vi.fn();
  await act(async () => root.render(<MemoryRouter><TopShelfPage isAdmin onSuggest={onSuggest} /></MemoryRouter>));
  const buttons = [...host.querySelectorAll('button')].filter(b => b.textContent === 'Suggest more with AI');
  expect(buttons).toHaveLength(2);
  await act(async () => buttons[0].click());
  expect(onSuggest).toHaveBeenCalledWith('adapted');
});
test('mixed prizes retain their original categories, sources and filtered entries', async () => {
  const host = await render(sample);
  const section = [...host.querySelectorAll('section')].find(s => s.querySelector('h2')?.textContent === 'More Prize Winners');
  expect(section.querySelectorAll('.bks-ts-entry')).toHaveLength(2);
  expect(section.querySelector('.bks-ts-entry').getAttribute('aria-label')).toContain('Sample Silver Medal');
  expect(section.querySelector('details a').getAttribute('href')).toBe('https://example.org/sample-awards');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'shortlisted').click());
  expect(section.querySelectorAll('.bks-ts-entry')).toHaveLength(1);
  expect(section.querySelector('.bks-ts-honours').textContent).toContain('shortlisted');
});
