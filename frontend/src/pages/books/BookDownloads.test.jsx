import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BookDownloads from './BookDownloads';

vi.mock('../../App',() => ({isAdmin:() => true}));

test('Wanted opens release choices inline and Logs links an imported book to its catalogue page', async () => {
  const book = { id: '10', title: 'The Long Tide', authors: ['T. Reader'] };
  const jobs = [{ id: book.id, book, status: 'review', message: 'Choose a release.' }];
  const events = [{ seq: 1, title: 'A Salt History', message: 'Imported into your library.', at: 1700000000000, book_id: 'bk_salt' }];
  const host = document.createElement('div'), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const routes = {
      '/api/book-downloads?current=1': jobs, '/api/book-downloads/monitor':[], '/api/book-downloads/activity': events,
      '/api/book-downloads/10/releases?details=1': {warnings:[],rows:[{ id: 'release1', title: 'The Long Tide EPUB', protocol: 'torrent', size: 20000 }]}
    };
    if (url.endsWith('/grab')) {
      expect(opts.method).toBe('POST');
      expect(JSON.parse(opts.body)).toEqual({ release: 'release1' });
      jobs[0] = { ...jobs[0], status: 'tracking', message: 'Sent to the download client.' };
      return { ok: true, json: async () => ({ ok: true,status:'tracking' }) };
    }
    return { ok: true, json: async () => routes[url] };
  }));
  const click = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click());
  try {
    await act(async () => root.render(<MemoryRouter><BookDownloads /></MemoryRouter>));
    expect(host.textContent).toContain('No series followed yet');
    await act(async () => [...host.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Wanted')).click());
    await click('Releases');
    expect(host.querySelector('section[aria-label="Releases for The Long Tide"]').textContent).toContain('qBittorrent');
    await click('Grab release');
    expect(host.textContent).toContain('Sent to the download client.');
    expect(host.textContent).not.toContain('Grab release');
    await click('Logs');
    expect(host.querySelector('a').getAttribute('href')).toBe('/books/book/bk_salt');
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

test('author monitoring leaves the backlist unselected and sends only the chosen work to Wanted', async () => {
  const group = { id:'follow1',kind:'author',name:'Rae Winter',external:'5',future:1,checked:1700000000000,total:2 };
  const works = ['North Tide','South Tide'].map((title,i) => ({id:'work'+i,title,authors:[group.name],released:'2021-06-01'}));
  const requests = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',vi.fn(async (url,options={}) => {
    if (url.endsWith('/fill')) requests.push(JSON.parse(options.body));
    const values = {'/api/book-downloads?current=1':[], '/api/book-downloads/monitor':[group], '/api/book-downloads/monitor/follow1/books':works};
    return {ok:true,json:async () => values[url] || {ok:true}};
  }));
  const host=document.createElement('div'), root=createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=authors&group=follow1']}><BookDownloads /></MemoryRouter>));
    const [north,south]=host.querySelectorAll('input[aria-label^="Select "]');
    expect(north.checked).toBe(false); expect(south.checked).toBe(false);
    expect(host.textContent).toContain('Want future releases');
    await act(async () => south.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith('Want selected')).click());
    expect(requests).toEqual([{ids:['work1']}]);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

