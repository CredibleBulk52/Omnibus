import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BookDownloads from './BookDownloads';

test('Wanted opens release choices inline and Activity links an imported book to its catalogue page', async () => {
  const book = { id: '10', title: 'The Long Tide', authors: ['T. Reader'] };
  const jobs = [{ id: book.id, book, status: 'review', message: 'Choose a release.' }];
  const events = [{ seq: 1, title: 'A Salt History', message: 'Imported into your library.', at: 1700000000000, book_id: 'bk_salt' }];
  const host = document.createElement('div'), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const routes = {
      '/api/book-downloads': jobs, '/api/book-downloads/activity': events,
      '/api/book-downloads/10/releases': [{ id: 'release1', title: 'The Long Tide EPUB', protocol: 'torrent', size: 20000 }]
    };
    if (url.endsWith('/grab')) {
      expect(opts.method).toBe('POST');
      expect(JSON.parse(opts.body)).toEqual({ release: 'release1' });
      jobs[0] = { ...jobs[0], status: 'tracking', message: 'Sent to the download client.' };
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: true, json: async () => routes[url] };
  }));
  const click = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click());
  try {
    await act(async () => root.render(<MemoryRouter><BookDownloads /></MemoryRouter>));
    await click('Releases');
    expect(host.querySelector('section[aria-label="Releases for The Long Tide"]').textContent).toContain('qBittorrent');
    await click('Grab release');
    expect(host.textContent).toContain('Sent to the download client.');
    expect(host.textContent).not.toContain('Grab release');
    await click('Activity');
    expect(host.querySelector('a').getAttribute('href')).toBe('/books/book/bk_salt');
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

