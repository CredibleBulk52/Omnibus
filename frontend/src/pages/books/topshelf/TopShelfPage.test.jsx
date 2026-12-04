import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import TopShelfPage from './TopShelfPage';
import sample from './topShelf.sample.json';

vi.mock('../../../App', () => ({ isAdmin: () => false }));
let root;
async function render(data, props = {}, description = 'A catalogue synopsis.', respond) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => ({ok:true, json:async () => respond?.(url, opts) ?? (url.includes('/top-shelf') ? data : url.includes('/series/') ? {books:[{id:'member',title:'Series member'}]} : {description})})));
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><TopShelfPage {...props} /></MemoryRouter>));
  return host;
}
afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); });

test('spotlights the selected entry and pages through whole lecterns', async () => {
  const host = await render(sample);
  expect(host.querySelector('.hr-title').getAttribute('href')).toBe('/books/series/4');
  expect(host.querySelector('.hr-synopsis').textContent).toContain('A catalogue synopsis.');
  expect(host.querySelector('.hr-register').open).toBe(false);
  expect(host.querySelector('.hr-register').textContent).toContain('Hugo');
  const names = () => [...host.querySelectorAll('[aria-label="The honours album"] .lectern-plate')].map(el => el.textContent);
  const first = names();
  expect(first).toHaveLength(6);
  await act(async () => host.querySelector('[aria-label="Next books"]').click());
  expect(names()).toHaveLength(6);
  expect(names().some(name => first.includes(name))).toBe(false);
});

test('empty library links to browsing and omits the screening room', async () => {
  const empty = {library:null,stats:{winners:0,shortlisted:0,awards:0},featured:null,groups:[],authors:[],adapted:{entries:[],coming:[]},acclaimed:{entries:[]}};
  const host = await render(empty);
  expect(host.textContent).toContain('Your hall of honours awaits');
  expect(host.querySelector('a[href="/books/library"]')).toBeTruthy();
  expect(host.textContent).not.toContain('Suggest more');
  expect(host.querySelector('.screen-room')).toBeNull();
});
test('opens the shared genre bookcase and returns to the selected chapter', async () => {
  const host = await render(sample);
  await act(async () => [...host.querySelectorAll('.hr-tabs button')].find(b => b.textContent.includes('More Prize Winners')).click());
  expect(host.querySelector('.hr-register a').getAttribute('href')).toBe('https://example.org/sample-awards');
  await act(async () => host.querySelector('.lectern-category').click());
  expect(host.querySelector('.bks-bookcase-titled').getAttribute('aria-label')).toBe('More Prize Winners');
  await act(async () => host.querySelector('.case-back').click());
  expect(host.querySelector('.hr-tabs [aria-pressed=true]').textContent).toContain('More Prize Winners');
});
test('the category bookcase expands series into individual library books and deduplicates them', async () => {
  const host = await render(sample);
  const placard = host.querySelector('.lectern-category');
  await act(async () => placard.click());
  const bookcase = host.querySelector('.bks-bookcase');
  expect(bookcase.querySelectorAll('a[href="/books/book/member"]')).toHaveLength(1);
  expect(bookcase.querySelector('a[href^="/books/series/"]')).toBeNull();
});

test('shows distinct series jackets and expands the complete catalogue synopsis', async () => {
  const description = 'On the desert planet Arrakis, water is precious. '.repeat(16) + 'The final line.';
  const host = await render(sample, {}, description);
  expect(host.querySelectorAll('.hr-gallery .hr-volume')).toHaveLength(3);
  const button = host.querySelector('.hr-read-more');
  expect(button.textContent).toBe('Read full summary');
  expect(host.querySelector('.hr-synopsis').textContent).not.toContain('The final line.');
  await act(async () => button.click());
  expect(host.querySelector('.hr-synopsis').textContent).toContain('The final line.');
  await act(async () => host.querySelector('[aria-label="Show The Handmaid\'s Tale"]').click());
  expect(host.querySelectorAll('.hr-gallery .hr-volume')).toHaveLength(1);
  expect(host.querySelector('.hr-read-more').getAttribute('aria-expanded')).toBe('false');
});

test('the spotlight resumes the displayed volume and adds that book to the Nightstand', async () => {
  let added;
  const host = await render(sample, {}, '', (url, opts) => {
    if (url === '/api/bookshelf/shelves/nightstand/items') {
      added = JSON.parse(opts.body);
      return {added:true};
    }
    if (url.endsWith('/31/shelves')) return {shelves:[{kind:'nightstand',hasBook:!!added}]};
    if (url.endsWith('/31/reading')) return {place:{fraction:0.4}};
    if (url.endsWith('/books/31')) return {copies:[{format:'epub'}]};
  });
  expect(host.querySelector('.hr-book-actions small')).toBeNull();   // no volume line above the Read button (user, 2026-12-03)
  expect(host.querySelector('.bks-read-btn').textContent).toContain('Continue reading · 40%');
  await act(async () => host.querySelector('.bks-nightstand-btn').click());
  expect(added).toEqual({type:'book',id:'31'});
  expect(host.querySelector('.bks-nightstand-btn').getAttribute('aria-pressed')).toBe('true');
});

test('screening room switches programs, links volume credits and closes earlier credits on selection', async () => {
  const series = sample.adapted.entries[0];
  const credit = {title:'Film of volume two', kind:'film', year:null, book:{id:'two',title:'Second volume'}, source:'https://www.wikidata.org/wiki/Q123'};
  const book = {key:'book:test',title:'Another book',book:{id:'test',title:'Another book'},adaptation:{title:'Solo film',kind:'film',year:2015}};
  const host = await render({...sample, adapted:{entries:[{...series,adaptations:[credit,series.adaptation,{...credit,title:'Earlier film',source:null}]},book]}});
  const room = host.querySelector('.screen-room');
  expect(room.querySelector('.screen-paper a[href="/books/book/two"]').textContent).toBe('Second volume');
  expect(room.querySelector('.screen-credit a[target="_blank"]').getAttribute('href')).toBe(credit.source);
  const earlier = room.querySelector('.screen-paper > details');
  earlier.open = true;
  expect(earlier.textContent).toContain('Earlier film');
  await act(async () => room.querySelector('[aria-label="Show Another book"]').click());
  expect(room.querySelector('.screen-paper').textContent).toContain('Solo film');
  expect(room.querySelector('details')).toBeNull();
  expect(room.querySelector('.screen-open').getAttribute('href')).toBe('/books/book/test');
  expect(host.textContent).not.toContain('Critically acclaimed');
});

test('cinema shows the selected series synopsis, prizes and reading actions for its displayed volume', async () => {
  const entry = sample.adapted.entries[0];
  const id = entry.series.coverBook.id;
  const seriesSummary = 'A tale of the outer planets. '.repeat(18) + 'Last sentence.';
  let added;
  const host = await render(sample, {}, '', (url, opts) => {
    if (url === '/api/bookshelf/series/' + entry.series.id) return {description:seriesSummary};
    if (url.endsWith('/books/' + id)) return {copies:[{format:'epub'}]};
    if (url.endsWith('/' + id + '/reading')) return {place:{fraction:.25}};
    if (url.endsWith('/' + id + '/shelves')) return {shelves:[{kind:'nightstand',hasBook:!!added}]};
    if (url.endsWith('/nightstand/items')) {
      added = JSON.parse(opts.body);
      return {added:true};
    }
  });
  const paper = host.querySelector('.screen-paper');
  expect(paper.querySelector('.bks-read-btn').textContent).toContain('Continue reading · 25%');
  expect(paper.querySelector('.hr-synopsis').textContent).not.toContain('Last sentence.');
  await act(async () => paper.querySelector('.hr-read-more').click());
  expect(paper.querySelector('.hr-synopsis').textContent).toContain('Last sentence.');
  await act(async () => paper.querySelector('.bks-nightstand-btn').click());
  expect(added).toEqual({type:'book',id});
  expect(paper.querySelector('.screen-credit')).toBeTruthy();
});
