import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { CoverPicker } from './BookMetadata';

vi.mock('../../../App', () => ({ isAdmin: () => true }));
vi.mock('../../../components/AiInfo', () => ({ AiInfo: () => null, fmtCost: () => '' }));

// User, 2026-12-03: the cover picker finds covers on its own, and a series' covers can be matched by publisher.
test('the picker lists every edition cover with its publisher, filters by publisher, and matches the rest of the series', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const sent = [];
  const found = [
    { url: 'https://a/ace.jpg', source: 'hardcover', publisher: 'Ace Books', year: 1990, format: 'Mass Market Paperback' },
    { url: 'https://a/hodder.jpg', source: 'hardcover', publisher: 'Hodder & Stoughton', year: 2015, format: 'Paperback' },
    { url: 'https://a/es.jpg', source: 'hardcover', publisher: 'Debolsillo', year: 2003, other: true },
    { url: 'https://g/p.jpg', source: 'google', publisher: 'Penguin', year: 2005 }];
  vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => {
    if (o.method) sent.push([o.method, url, JSON.parse(o.body || 'null')]);
    const body = url.endsWith('/covers/search') ? { covers: found, problems: [] } : url.endsWith('/covers') ? { covers: [{ url: 'https://ol/x.jpg', source: 'openlibrary', matched: true }] }
      : url.endsWith('/covers/series') ? { series: { id: 's', name: 'Dune' }, publisher: 'Ace Books', books: [
        { id: 'd2', title: 'Dune Messiah', position: '2', cover: { url: 'https://a/ace2.jpg', publisher: 'Ace', year: 1991 } },
        { id: 'd3', title: 'Children of Dune', position: '3', cover: null }] } : { ok: true };
    return { ok: true, json: async () => body };
  }));
  const host = document.createElement('div'), root = createRoot(host);
  const press = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith(text)).click());
  let chosen = 0;
  try {
    await act(async () => root.render(<MemoryRouter><CoverPicker id="d1" current="file" series="Dune" onChosen={async () => { chosen++; }} /></MemoryRouter>));
    await press('Choose a cover');
    await act(async () => {});
    const caps = () => [...host.querySelectorAll('.bka-cover-option .bka-cover-cap')].map(e => e.textContent);
    expect(caps()).toEqual(['Ace Books · 1990', 'Hodder & Stoughton · 2015', 'Penguin · 2005', 'Open Library ✓']);
    // Other languages behind a tick; one publisher at a time.
    await act(async () => { const box = host.querySelector('.bka-cover-tools input[type=checkbox]'); box.click(); });
    expect(caps()).toContain('Debolsillo · 2003');
    const select = host.querySelector('.bka-cover-tools select');
    await act(async () => { select.value = 'Ace Books'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(caps()).toEqual(['Ace Books · 1990', 'Open Library ✓']);
    // Choose Ace's cover: set at once; then match the rest of the series.
    await act(async () => host.querySelector('.bka-cover-option').click());
    expect(sent[0]).toEqual(['PUT', '/api/admin/bookshelf/books/d1/cover', { url: 'https://a/ace.jpg' }]);
    expect(chosen).toBe(1);
    await press('Match the rest of Dune');
    expect(sent[1]).toEqual(['POST', '/api/admin/bookshelf/books/d1/covers/series', { publisher: 'Ace Books', format: 'Mass Market Paperback', year: 1990 }]);
    expect(host.textContent).toContain('No Ace Books edition with a cover');
    await press('Use these for 1 book');
    expect(sent[2]).toEqual(['PUT', '/api/admin/bookshelf/books/d2/cover', { url: 'https://a/ace2.jpg' }]);
    // Each cover's size once loaded; too small to be a cover: not offered.
    const imgs = [...host.querySelectorAll('.bka-cover-option img')];
    Object.defineProperty(imgs[0], 'naturalWidth', { value: 1000 }); Object.defineProperty(imgs[0], 'naturalHeight', { value: 1500 });
    Object.defineProperty(imgs[1], 'naturalWidth', { value: 1 }); Object.defineProperty(imgs[1], 'naturalHeight', { value: 1 });
    await act(async () => { imgs[0].dispatchEvent(new Event('load')); imgs[1].dispatchEvent(new Event('load')); });
    expect(imgs[0].closest('button').querySelector('.bka-cover-size').textContent).toBe('1000 × 1500');
    expect(imgs[1].closest('button').hidden).toBe(true);
    expect(host.textContent).toContain('1 of 1 cover set from Ace Books.');
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});
