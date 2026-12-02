import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MemoryRouter } from 'react-router-dom';
import SettingsPage, { ConnectionsSection } from './SettingsPage';
vi.mock('../App', () => ({InfoTip: () => null, isAdmin: () => true, authHeader: () => ({})}));
vi.mock('../components/PageStats', () => ({ default: () => <span>Old page statistics</span> }));
vi.mock('../components/PageHeader', () => ({ default: ({title,children}) => <header>{title}{children}</header> }));
let host, root;
const render = node => act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));
beforeEach(() => {
 global.IS_REACT_ACT_ENVIRONMENT = true;
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 global.fetch=vi.fn(async()=>({ok:true,json:async()=>({cv_api_key:'test-cv',ai_key:'do-not-save',anthropic_api_key:'do-not-save',prowlarr_url:'http://example.test'})}));
});
afterEach(()=>{act(()=>root.unmount());host.remove();});
test('settings shows all five groups', async()=>{
 await render(<SettingsPage />);
 expect(host.querySelector('.comic-settings')).not.toBeNull();
 expect(host.querySelectorAll('.admin-group')).toHaveLength(5);
 expect(host.textContent).not.toContain('Old page statistics');
});
test('compact connections preserves fields, every service test, and excludes AI keys when saving',async()=>{
 await render(<ConnectionsSection />);
 const originalLabels=[...host.querySelectorAll('.form-label')].map(e=>e.textContent);
 await render(<ConnectionsSection compact />);
 expect([...host.querySelectorAll('.form-label')].map(e=>e.textContent)).toEqual(originalLabels);
 const tests=[...host.querySelectorAll('button')].filter(b=>b.textContent==='Test');
 expect(tests).toHaveLength(9);   // Comic Vine, Metron, Hardcover, Google Books, Open Library (books, 2026-11-26), Prowlarr, SABnzbd, two qBittorrent
 for(const b of tests) await act(async()=>b.click());
 for(const service of ['comicvine','metron','hardcover','googlebooks','openlibrary','prowlarr','sabnzbd','qbittorrent?which=manga','qbittorrent?which=comic']) expect(fetch).toHaveBeenCalledWith('/api/settings/test/'+service);
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Save Changes').click());
 const save=fetch.mock.calls.find(([,o])=>o?.method==='POST');
 expect(JSON.parse(save[1].body)).toEqual({cv_api_key:'test-cv',prowlarr_url:'http://example.test'});
});

test('ebook card shows inherited values, saves just the edit and tests the Books route', async () => {
 const api='/api/settings/ebook-downloads';
 const fields=Object.fromEntries(['sab_category','qbt_category','sab_client_dir','qbt_client_dir','libgen_url','aa_url','client_cleanup'].map(key => ['books_'+key,{value:'',source:'Default'}]));
 fields.books_qbt_category={value:'books',source:'From environment'};
 fields.books_aa_key={configured:true,source:'Saved in app'};
 const config={fields,sab:{mount:'/book-downloads/sab'},qbt:{mount:'/book-downloads/qbt',host:'D:/Downloads/books'}};
 fetch.mockImplementation(async (url,opt) => ({ok:true,json:async()=>{
   if(url === api && opt?.method === 'PUT') {
     expect(JSON.parse(opt.body)).toEqual({books_qbt_category:'ebooks'});
     fields.books_qbt_category={value:'ebooks',source:'Saved in app'};
   }
   if(url === api) return config;
   if(url === api+'/test/torrent') return {ok:true,message:'Sample readable'};
   return {};
 }}));
 await render(<ConnectionsSection compact />);
 const button = name => [...host.querySelectorAll('button')].find(b=>b.textContent===name);
 const input = host.querySelector('#connection-books_qbt_category');
 expect(input.value).toBe('books');
 expect(host.textContent).toContain('From environment');
 expect(host.textContent).toContain('/book-downloads/qbt');
 expect(host.querySelector('#connection-books_aa_key').type).toBe('password');
 expect(host.querySelector('#connection-books_aa_key').value).toBe('');
 expect(host.querySelector('#connection-books_aa_url')).not.toBeNull();
 expect(host.querySelector('#connection-books_libgen_url')).not.toBeNull();
 await act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'ebooks');
   input.dispatchEvent(new Event('input',{bubbles:true}));
 });
 expect(button('Test qBittorrent for books').disabled).toBe(true);
 await act(async()=>button('Save ebook settings').click());
 await act(async()=>button('Test qBittorrent for books').click());
 expect(host.textContent).toContain('Sample readable');
});
