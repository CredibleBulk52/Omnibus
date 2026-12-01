import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { LibrariesPanel } from './LibraryCare';

// Books libraries like the comics' + Add Library (2026-11-30): a name, a folder chosen inside the books folder, what it takes.
test('+ Add Library: Browse… stays inside the books folder and fills the folder and name', async () => {
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    if (url.startsWith('/api/admin/bookshelf/libraries')) {
      if (opts?.method === 'POST') { posted.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ libraries: [], root: '/books', unplaced: 0, toMove: 0 }) };
    }
    const p = new URL(url, 'http://x').searchParams.get('path');
    const roots = [{ path: '/books', writable: true }, { path: '/comics', writable: false }];
    if (p === '/books') return { ok: true, json: async () => ({ roots, path: '/books', root: '/books', parent: null, writable: true, dirs: [{ name: 'Fiction', path: '/books/Fiction' }] }) };
    if (p === '/books/Fiction') return { ok: true, json: async () => ({ roots, path: '/books/Fiction', root: '/books', parent: '/books', writable: true, dirs: [] }) };
    return { ok: false, json: async () => ({ error: 'Path not found' }) };
  }));
  const button = text => [...document.body.querySelectorAll('button')].find(b => b.textContent.replace('›', '').trim() === text);
  const click = text => act(async () => button(text).click());
  try {
    await act(async () => root.render(<MemoryRouter><LibrariesPanel /></MemoryRouter>));
    expect(host.textContent).toContain('Books folder /books');
    expect(button('Set up Fiction and Nonfiction…')).toBeTruthy();
    await click('+ Add Library');
    expect(host.querySelector('select').value).toBe('fiction');
    await click('Browse…');
    expect(document.body.textContent).not.toContain('Shared folders');
    expect(document.body.querySelector('.fp-use').disabled).toBe(true);
    expect(document.body.textContent).toContain('Open a folder inside /books to use it.');
    expect(button('↑ Up')).toBeUndefined();
    await click('Fiction');
    await click('Use this folder');
    expect(host.querySelector('input[aria-label="Folder"]').value).toBe('Fiction');
    expect(host.querySelector('input[placeholder="e.g. Fiction"]').value).toBe('Fiction');
    await act(async () => host.querySelector('form').requestSubmit());
    expect(posted).toEqual([{ name: 'Fiction', folder: 'Fiction', kind: 'fiction' }]);
  } finally { root.unmount(); host.remove(); vi.unstubAllGlobals(); }
});
