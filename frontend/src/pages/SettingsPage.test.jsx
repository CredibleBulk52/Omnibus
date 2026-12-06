import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MemoryRouter } from 'react-router-dom';
import SettingsPage, { ConnectionsSection, UsersSection } from './SettingsPage';
let appSettings={};
vi.mock('../App', () => ({InfoTip: () => null, isAdmin: () => true, authHeader: () => ({}), useAppSettings: () => appSettings}));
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
test('settings shows all six groups', async()=>{
 await render(<SettingsPage />);
 expect(host.querySelector('.comic-settings')).not.toBeNull();
 expect(host.querySelectorAll('.admin-group')).toHaveLength(6);   // Folders added (2026-12-05)
 expect(host.textContent).not.toContain('Old page statistics');
});
test('compact connections preserves fields, every service test, and excludes AI keys when saving',async()=>{
 await render(<ConnectionsSection />);
 const originalLabels=[...host.querySelectorAll('.form-label')].map(e=>e.textContent);
 await render(<ConnectionsSection compact />);
 expect([...host.querySelectorAll('.form-label')].map(e=>e.textContent)).toEqual(originalLabels);
 const tests=[...host.querySelectorAll('button')].filter(b=>b.textContent==='Test');
 expect(tests).toHaveLength(10);   // Comic Vine, Metron, Hardcover, Google Books, Open Library (books, 2026-11-26), Prowlarr, FlareSolverr, SABnzbd, qBittorrent (one per client, 2026-12-05), single sign-on
 for(const b of tests) await act(async()=>b.click());
 for(const service of ['comicvine','metron','hardcover','googlebooks','openlibrary','prowlarr','sabnzbd','flaresolverr','qbittorrent?which=manga','qbittorrent?which=comic','oidc']) expect(fetch).toHaveBeenCalledWith('/api/settings/test/'+service);
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Save Changes').click());
 const save=fetch.mock.calls.find(([,o])=>o?.method==='POST');
 expect(JSON.parse(save[1].body)).toEqual({cv_api_key:'test-cv',prowlarr_url:'http://example.test'});
});

// One card per download client (2026-12-05): the Books category sits on the SABnzbd and qBittorrent cards (saved through
// the ebook route), the client's Test checks Books too, and the audiobook categories are there (2026-12-06).
test('client cards hold every kind\'s category, save Books through the ebook route and test Books', async () => {
 const api='/api/settings/ebook-downloads';
 const fields=Object.fromEntries(['sab_category','qbt_category','sab_client_dir','qbt_client_dir','libgen_url','abb_url','aa_url','client_cleanup'].map(key => ['books_'+key,{value:'',source:'Default'}]));
 fields.books_qbt_category={value:'books',source:'From environment'};
 fields.books_aa_key={configured:true,source:'Saved in app'};
 const config={fields,sab:{mount:'/book-downloads/sab'},qbt:{mount:'/book-downloads/qbt'}};
 const puts=[];
 fetch.mockImplementation(async (url,opt) => ({ok:true,json:async()=>{
   if(url === api && opt?.method === 'PUT') { puts.push(JSON.parse(opt.body)); fields.books_qbt_category={value:'ebooks',source:'Saved in app'}; }
   if(url === api) return config;
   if(url === api+'/test/torrent') return {ok:true,message:'Sample readable',reported:'D:/Downloads/books'};
   if(url === '/api/settings') return {qbittorrent_comic_category:'comics',qbittorrent_category:'manga',sabnzbd_category:'comics'};
   return {ok:true};
 }}));
 await render(<ConnectionsSection compact />);
 const button = name => [...host.querySelectorAll('button')].filter(b=>b.textContent===name);
 const input = host.querySelector('#cat-books_qbt_category');
 expect(input.value).toBe('books');
 expect(host.querySelector('#cat-qbittorrent_category').value).toBe('manga');
 expect(host.querySelector('#cat-sabnzbd_manga_category').placeholder).toBe('same as comics');
 // Audiobook categories (2026-12-06): saved with the ebook settings, like Books.
 expect(host.querySelector('#cat-books_sab_audio_category')).not.toBeNull();
 expect(host.querySelector('#cat-books_qbt_audio_category').placeholder).toBe('audiobooks');
 expect(host.querySelector('#connection-books_qbt_client_dir')).toBeNull();
 expect(host.querySelector('#connection-books_abb_url')).not.toBeNull();
 expect(host.querySelector('#connection-books_aa_url')).not.toBeNull();
 expect(host.textContent).toContain('Settings › Folders');
 await act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'ebooks');
   input.dispatchEvent(new Event('input',{bubbles:true}));
 });
 await act(async()=>button('Save Changes')[0].click());
 expect(puts).toEqual([{books_qbt_category:'ebooks'}]);
 const qbtTest=[...host.querySelectorAll('.settings-card')].find(c=>c.querySelector('.settings-card-title')?.textContent.startsWith('qBittorrent')).querySelector('.conn-test button');
 await act(async()=>qbtTest.click());
 expect(fetch).toHaveBeenCalledWith(api+'/test/torrent',{method:'POST'});
 expect(host.textContent).toContain('Sample readable');
 await act(async()=>button('Use this path')[0].click());
 expect(puts.at(-1)).toEqual({books_qbt_client_dir:'D:/Downloads/books'});
});

// The kinds of user (2026-12-02): Admin, Downloader (a user who may download while downloads are limited) and Reader,
// stored as the role and the "may download" mark.
test('People names each user Admin, Downloader or Reader and saves the kind as a role and a mark', async () => {
 const users=[{id:'a',username:'admin',role:'admin',can_download:0},{id:'d',username:'dana',role:'user',can_download:1},{id:'r',username:'riley',role:'user',can_download:0}];
 const sent=[];
 global.fetch=vi.fn(async(url,o)=>{ if(o?.method) sent.push([o.method,url,JSON.parse(o.body||'null')]); return {ok:true,json:async()=>url==='/api/users'&&!o?.method?users:{ok:true}}; });
 appSettings={download_manager_admin_only:'true'};
 await render(<UsersSection />);
 expect(host.textContent).toContain('Downloads are limited to Admins and Downloaders.');
 const line=name=>[...host.querySelectorAll('.a-fs-15')].find(e=>e.textContent.startsWith(name)).nextSibling.textContent;
 expect(['admin','dana','riley'].map(line).map(t=>t.split(' · ')[1])).toEqual(['Admin','Downloader','Reader']);
 // riley becomes a Downloader: still a user, now marked.
 await act(async()=>[...host.querySelectorAll('button')].filter(b=>b.textContent==='Edit')[2].click());
 const kind=host.querySelector('#user-kind-r');
 expect([...kind.options].map(o=>o.textContent)).toEqual(['Reader','Downloader','Admin']);
 expect(kind.value).toBe('reader');
 await act(async()=>{kind.value='downloader';kind.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Save').click());
 expect(sent.at(-1)).toEqual(['PATCH','/api/users/r',{username:'riley',email:'',role:'user',canDownload:true}]);
 // A new user starts as a Reader; choosing Admin sends the role, unmarked.
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes('Add User')).click());
 const fresh=host.querySelector('#new-user-kind');
 expect(fresh.value).toBe('reader');
 await act(async()=>{fresh.value='admin';fresh.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(fresh.value).toBe('admin');
 // While everyone may download, the page says the two kinds act the same.
 appSettings={};
 await render(<UsersSection />);
 expect(host.textContent).toContain('Every user may download at present');
});

// Settings › Folders › Download folders (2026-12-05): every download folder in one place; comic keys go to /api/settings,
// ebook keys to the ebook route, each only when changed.
test('download folders show each client\'s folders and save each part to its own route', async () => {
 const { default: DownloadFolders, onDrive } = await import('./DownloadFolders');
 const roles=[{id:'downloads',target:'/downloads',host:'D:/Downloads'}];
 expect(onDrive(roles,'/downloads/omnibus')).toBe('D:\\Downloads\\omnibus');
 expect(onDrive(roles,'/books')).toBeNull();
 const sent=[];
 global.fetch=vi.fn(async(url,o)=>{ if(o?.method) sent.push([o.method,url,JSON.parse(o.body)]); return {ok:true,json:async()=>
   url==='/api/settings'?{sabnzbd_completed_path:'/downloads',qbittorrent_comic_completed_path:'/downloads/omnibus',qbittorrent_comic_savepath:'D:\\Downloads\\omnibus',torrent_completed_path:'/downloads/torrents',ddl_download_path:'/downloads/getcomics'}
   :{fields:{books_sab_local_dir:{value:''},books_qbt_local_dir:{value:''},books_sab_client_dir:{value:'/downloads/books'},books_qbt_client_dir:{value:'/downloads/books'}},sab:{mount:'/book-downloads/sab'},qbt:{mount:'/book-downloads/qbt'}}}; });
 await render(<DownloadFolders roles={roles} />);
 expect(host.textContent).toContain('D:\\Downloads\\getcomics');
 expect(host.textContent).toContain('/book-downloads/qbt');
 const box=host.querySelector('[aria-label="Ebooks from qBittorrent: the client saves to"]');
 await act(async()=>{ Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,'D:\\Downloads\\books'); box.dispatchEvent(new Event('input',{bubbles:true})); });
 const manga=host.querySelector('[aria-label="Manga from qBittorrent: the client saves to"]');
 await act(async()=>{ Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(manga,'D:\\Downloads\\manga'); manga.dispatchEvent(new Event('input',{bubbles:true})); });
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Save download folders').click());
 expect(sent).toEqual([['POST','/api/settings',{qbittorrent_savepath:'D:\\Downloads\\manga'}],['PUT','/api/settings/ebook-downloads',{books_qbt_client_dir:'D:\\Downloads\\books'}]]);
});
