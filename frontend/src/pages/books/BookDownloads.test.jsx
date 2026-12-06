import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BookDownloads from './BookDownloads';

vi.mock('../../App',() => ({isAdmin:() => true}));

test('Wanted opens release choices inline and Logs links an imported book to its catalogue page', async () => {
  const book = { id: '10', title: 'The Long Tide', authors: ['T. Reader'] };
  const jobs = [{ id: book.id, book, status: 'review', message: 'Choose a release.', reasons: ['Following T. Reader'], due: 1700000000000 }];
  const events = [{ seq: 1, title: 'A Salt History', message: 'Imported into your library.', at: 1700000000000, book_id: 'bk_salt' }];
  const host = document.createElement('div'), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const routes = {
      '/api/book-downloads?current=1': jobs, '/api/book-downloads/monitor':[], '/api/book-downloads/activity': events,
      '/api/book-downloads/10/releases?details=1': {warnings:[],rows:[
        { id: 'release1', title: 'The Long Tide EPUB', indexer:'Tide Tracker', protocol: 'torrent', size: 20000, seeders:12, leechers:0 },
        { id: 'release2', title: 'The Long Tide AZW3', protocol:'usenet', ageDays:4 },
      ]}
    };
    if (url.endsWith('/grab')) {
      expect(opts.method).toBe('POST');
      expect(JSON.parse(opts.body)).toEqual({ release: 'release1' });
      jobs[0] = { ...jobs[0], status: 'tracking', protocol:'torrent', progress:37, message: 'Downloading' };
      return { ok: true, json: async () => ({ ok: true,status:'tracking' }) };
    }
    return { ok: true, json: async () => routes[url] };
  }));
  const click = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click());
  try {
    await act(async () => root.render(<MemoryRouter><BookDownloads /></MemoryRouter>));
    expect(host.textContent).toContain('No series followed yet');
    await act(async () => [...host.querySelectorAll('nav button')].find(b => b.textContent.startsWith('Wanted')).click());
    expect(host.textContent).toContain('Needs attention');
    expect(host.textContent).toContain('Following T. Reader');
    expect(host.textContent).toContain('Next search');
    await click('Releases');
    expect(host.querySelector('section[aria-label="Releases for The Long Tide"]').textContent).toContain('qBittorrent');
    expect(host.textContent).toContain('Posted 4 days ago');
    await act(async () => [...host.querySelectorAll('.bks-dl-methods button')].find(b => b.textContent.startsWith('Torrent')).click());
    expect(host.textContent).toContain('Tide Tracker');
    expect(host.textContent).toContain('12 seeders');
    expect(host.textContent).toContain('0 leechers');
    expect(host.textContent).not.toContain('Posted 4 days ago');
    await click('Grab release');
    expect(host.textContent).toContain('Downloading');
    expect(host.querySelector('.bks-dl-bar').getAttribute('aria-valuenow')).toBe('37');
    expect(host.textContent).not.toContain('Grab release');
    await click('Logs');
    expect(host.querySelector('a').getAttribute('href')).toBe('/books/book/bk_salt');
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

test('Queue confirms the retained file for the displayed release without another grab', async () => {
  const book = {id:'b1',title:'Moon Library',authors:['Alex Smith']};
  const file = {key:'a'.repeat(64)+'.epub',filename:'retail.epub',title:'Moon Library',authors:[],format:'epub'};
  let job = {id:'b1',book,status:'import-review',release_id:'release',review_files:[file]};
  const posts = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('confirm',vi.fn().mockReturnValue(true));
  vi.stubGlobal('fetch',vi.fn(async (url, options) => {
    if (options?.method === 'POST') {
      posts.push([url,JSON.parse(options.body)]);
      job = {...job,status:'importing'};
    }
    const data = url.endsWith('?current=1') ? [job] : url.endsWith('/monitor') ? [] : {status:'importing'};
    return {ok:true,json:async () => data};
  }));
  const host = document.createElement('div'), root = createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=queue']}><BookDownloads /></MemoryRouter>));
    expect(host.textContent).toContain('retail.epub');
    expect(host.textContent).toContain('No embedded author');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Import as this book').click());
    expect(posts).toEqual([['/api/book-downloads/b1/confirm-file',{file:file.key,release:'release'}]]);
    expect(host.textContent).toContain('Confirmed file queued for import');
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

// User, 2026-12-02: a file that could not be verified, with nothing kept to confirm and no way to turn it down.
test('Queue can reject the release waiting at the import, with or without a file kept; a misnamed file says so', async () => {
  const book = {id:'b1',title:'Atlas',authors:['Chris Watford']};
  const file = {key:'b'.repeat(64)+'.pdf',filename:'book.epub',title:null,authors:[],format:'pdf',misnamed:'epub'};
  let job = {id:'b1',book,status:'import-review',release_id:'release',release_title:'Atlas Chris Watford EPUB',evidence:{selection:'automatic'},
    message:'Could not verify “Atlas” by Chris Watford. book.epub is not an EPUB: it is a web page, not a book. Nothing here can be imported: reject this release to try another, or inspect the completed download.'};
  const posts = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('confirm',vi.fn().mockReturnValue(true));
  vi.stubGlobal('fetch',vi.fn(async (url, options) => {
    if (options?.method === 'POST') { posts.push([url,JSON.parse(options.body)]); job = {...job,status:'wanted',message:'You rejected this release. Looking for another release.'}; }
    const data = url.endsWith('?current=1') ? [job] : url.endsWith('/monitor') ? [] : {status:'wanted'};
    return {ok:true,json:async () => data};
  }));
  const host = document.createElement('div'), root = createRoot(host);
  const find = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=queue']}><BookDownloads /></MemoryRouter>));
    // Nothing kept: no file to confirm, but the release can be rejected.
    expect(find('Import as this book')).toBeUndefined();
    await act(async () => find('Reject release').click());
    expect(posts).toEqual([['/api/book-downloads/b1/reject',{release:'release'}]]);
    expect(host.textContent).toContain('Release rejected');
    expect(find('Reject release')).toBeUndefined();   // no longer waiting at the import
    // A PDF kept under the name book.epub is shown as what it is.
    job = {...job,status:'import-review',review_files:[file]};
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=queue']} key="again"><BookDownloads /></MemoryRouter>));
    expect(host.textContent).toContain('PDF (named .epub)');
    expect(find('Import as this book')).toBeDefined();
    expect(find('Reject release')).toBeDefined();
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
    expect(requests).toEqual([{ids:['work1'],formats:['ebook']}]);   // ebooks unless the follow wants audiobooks (2026-12-06)
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});


test('Queue shows AA retry timing and measured or unknown transfer size', async () => {
  const book = {id:'work1',title:'Winter Sea',authors:['Rae Winter']};
  const job = {id:book.id,book,status:'tracking',protocol:'anna',message:'Downloading'};
  const host = document.createElement('div'), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',vi.fn(async url=>({ok:true,json:async()=>url.endsWith('?current=1') ? [job] : []})));
  async function render(transfer) {
    job.transfer = transfer;
    await act(async()=>root.render(<MemoryRouter key={JSON.stringify(transfer)} initialEntries={['/books/downloads?tab=queue']}><BookDownloads /></MemoryRouter>));
  }
  try {
    await render({phase:'retrying',retry:1,maxRetries:3,until:Date.now()+30000,reason:'Server returned HTTP 503'});
    expect(host.textContent).toContain('Retry 1 of 3');
    expect(host.textContent).toContain('Next check in');
    expect(host.textContent).toContain('HTTP 503');
    await render({phase:'downloading',bytes:2048,total:8192});
    expect(host.querySelector('progress').value).toBe(25);
    expect(host.textContent).toContain('2 KB of 8 KB');
    await render({phase:'downloading',bytes:2048,total:null});
    expect(host.querySelector('progress').hasAttribute('value')).toBe(false);
    expect(host.textContent).toContain('2 KB received');
  } finally {act(()=>root.unmount()); vi.unstubAllGlobals();}
});

test('when archive search needs a browser, a reader can queue the chosen record and attach its file', async () => {
  const book = {id:'work1',title:'Winter Sea',authors:['Rae Winter']};
  const record = 'https://archive.test/md5/'+'a'.repeat(32);
  let job = {id:book.id,book,status:'review'}, attached;
  const rootHost = document.createElement('div'), root = createRoot(rootHost);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',vi.fn(async (url, opts) => {
    let data;
    if (url.endsWith('?current=1')) data = [job];
    else if (url.endsWith('/monitor')) data = [];
    else if (url.endsWith('/releases?details=1')) data = {rows:[],warnings:['Browser verification required'],browserSearch:'https://archive.test/search?q=Winter'};
    else if (url.endsWith('/grab')) {
      expect(JSON.parse(opts.body)).toEqual({archiveRecord:record,format:'epub'});
      job = {...job,status:'transfer-review',protocol:'anna',archiveRecord:record,release_id:'anna-'+'a'.repeat(32)};
      data = {status:job.status};
    } else if (url.endsWith('/archive-file')) {
      expect(opts.headers['X-Omnibus-Release']).toBe(job.release_id);
      attached = opts.body; job = {...job,archiveRecord:null,status:'tracking'}; data = {ok:true};
    }
    return {ok:true,json:async()=>data};
  }));
  try {
    await act(async()=>root.render(<MemoryRouter initialEntries={['/books/downloads?tab=wanted']}><BookDownloads /></MemoryRouter>));
    await act(async()=>[...rootHost.querySelectorAll('button')].find(b=>b.textContent==='Releases').click());
    const form = rootHost.querySelector('details[open] form');
    expect(form).toBeTruthy();
    form.elements.record.value = record;
    await act(async()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    expect(rootHost.querySelector('a[target="_blank"]').href).toBe(record);
    const file = new File(['fixture'],'Winter Sea.epub');
    const upload = rootHost.querySelector('input[type="file"]');
    Object.defineProperty(upload,'files',{value:[file]});
    await act(async()=>upload.dispatchEvent(new Event('change',{bubbles:true})));
    expect(attached).toBe(file);
    expect(rootHost.textContent).toContain('Queued for import');
  } finally { act(()=>root.unmount()); vi.unstubAllGlobals(); }
});

test('a followed author shows a photo; each book shows its cover and opens its description on a click', async () => {
  const group = { id:'follow1',kind:'author',name:'Rae Winter',external:'5',future:1,checked:1700000000000,total:2,image:'https://assets.example/rae.jpg' };
  const works = [{id:'w0',title:'North Tide',authors:[group.name],released:'2021-06-01',cover:'https://assets.example/north.jpg',description:'A lighthouse keeper finds a map.\n\nThen the tide turns.'},
    {id:'w1',title:'South Tide',authors:[group.name],released:'2022-06-01'}];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',vi.fn(async url => {
    const values = {'/api/book-downloads?current=1':[], '/api/book-downloads/monitor':[group], '/api/book-downloads/monitor/follow1/books':works};
    return {ok:true,json:async () => values[url] || {ok:true}};
  }));
  const host=document.createElement('div'), root=createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=authors&group=follow1']}><BookDownloads /></MemoryRouter>));
    expect(host.querySelector('.bks-dl-group .bks-dl-face img').getAttribute('src')).toBe(group.image);
    expect([...host.querySelectorAll('.bks-dl-thumb')].map(t => t.querySelector('img')?.getAttribute('src') || null)).toEqual(['https://assets.example/north.jpg', null]);
    expect(host.textContent).not.toContain('lighthouse keeper');
    const [north,south] = host.querySelectorAll('.bks-dl-title');
    await act(async () => north.click());
    expect(north.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.bks-dl-about').textContent).toContain('A lighthouse keeper finds a map.');
    expect(host.querySelector('input[aria-label="Select North Tide"]').checked).toBe(false);
    await act(async () => south.click());
    expect(host.querySelectorAll('.bks-dl-about').length).toBe(1);
    expect(host.querySelector('.bks-dl-about').textContent).toBe('No description from Hardcover yet.');
    await act(async () => south.click());
    expect(host.querySelector('.bks-dl-about')).toBe(null);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

test('a followed series has a language menu; Releases hides other-language releases and keeps the language chosen for a wanted book', async () => {
  const group = { id:'follow1',kind:'series',name:'Moon Cycle',external:'7',future:1,checked:1700000000000,total:1,language:null };
  const book = { id:'w0',title:'Moon Library',authors:['Alex Smith'] };
  const languages = { default:'en', options:[{code:'en',name:'English'},{code:'es',name:'Spanish'}] };
  const release = (id, title, extra = {}) => ({ id, title, indexer:'Test', protocol:'usenet', size:123456, format:'epub', confident:true, why:['title and author match'], doubts:[], ...extra });
  const posts = [], asked = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',vi.fn(async (url,options={}) => {
    if (options.method === 'POST') { posts.push([url, JSON.parse(options.body)]); return {ok:true,json:async () => ({ok:true})}; }
    if (url.includes('/releases')) {
      asked.push(url);
      const spanish = url.includes('language=es');
      return {ok:true,json:async () => ({ rows:[release('r1','Alex Smith - Moon Library EPUB', spanish ? {otherLanguage:true,confident:false,doubts:['language not named (Spanish wanted)']} : {}),
        release('r2','Alex Smith - Moon Library (Spanish) EPUB', spanish ? {language:'es',languageName:'Spanish'} : {language:'es',languageName:'Spanish',otherLanguage:true,confident:false,doubts:['in Spanish, not English']})],
        warnings:[], language:{ wanted:spanish ? 'es' : 'en', own:null, default:'en', options:languages.options } })};
    }
    const values = {'/api/book-downloads?current=1':[{ id:'w0', book, status:'review', message:'Only Spanish releases so far; English is wanted.', reasons:['Moon Cycle'], due:1700000000000, language:{own:null,wanted:'en'} }],
      '/api/book-downloads/monitor':[group], '/api/book-downloads/monitor/follow1/books':[{...book,released:'2021-06-01',status:'review'}], '/api/book-downloads/languages':languages};
    return {ok:true,json:async () => values[url] || {ok:true}};
  }));
  const host=document.createElement('div'), root=createRoot(host);
  const press = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith(text)).click());
  const choose = (select, value) => act(async () => { select.value = value; select.dispatchEvent(new Event('change',{bubbles:true})); });
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=series&group=follow1']}><BookDownloads /></MemoryRouter>));
    const menu = host.querySelector('select[aria-label="Language wanted for Moon Cycle"]');
    expect([...menu.options].map(o => o.textContent)).toEqual(['Default (English)','English','Spanish','Any language']);
    await choose(menu,'es');
    expect(posts).toEqual([['/api/book-downloads/monitor/follow1/language',{language:'es'}]]);
    // Wanted › Releases: the Spanish release is hidden while English is wanted, and can be shown.
    await press('Wanted'); await press('Releases');
    expect([...host.querySelectorAll('.bks-dl-choices strong')].map(e => e.textContent)).toEqual(['Alex Smith - Moon Library EPUB']);
    expect(host.textContent).toContain('Hidden: 1 release not in English.');
    await press('Show them');
    expect(host.textContent).toContain('Shown too: 1 release not in English.');
    expect(host.querySelectorAll('.bks-dl-choices li').length).toBe(2);
    expect([...host.querySelectorAll('.bks-dl-source')].map(e => e.textContent).some(t => t.startsWith('Test') && t.endsWith('· Spanish'))).toBe(true);
    // Choosing Spanish keeps it for this wanted book and searches under it.
    await choose(host.querySelector('.bks-dl-language select'),'es');
    expect(posts.at(-1)).toEqual(['/api/book-downloads/w0/language',{language:'es'}]);
    expect(asked.at(-1)).toContain('language=es');
    expect([...host.querySelectorAll('.bks-dl-choices strong')].map(e => e.textContent)).toEqual(['Alex Smith - Moon Library (Spanish) EPUB']);
    expect(host.textContent).toContain('Hidden: 1 release not in Spanish.');
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

// User, 2026-12-02: PDFs at the bottom of the list; torrents with too few seeders out of view; other languages too.
test('Releases lists PDFs last and keeps thin torrents and other-language releases out of view until asked', async () => {
  const book = { id:'w0',title:'Moon Library',authors:['Alex Smith'] };
  const languages = { default:'en', options:[{code:'en',name:'English'},{code:'es',name:'Spanish'}] };
  const release = (id, title, extra = {}) => ({ id, title, indexer:'Test', protocol:'usenet', size:123456, format:'epub', confident:true, why:[], doubts:[], ...extra });
  const rows = [release('p1','Moon Library PDF',{format:'pdf'}), release('e1','Moon Library EPUB'), release('t1','Moon Library EPUB thin',{protocol:'torrent',seeders:2,fewSeeders:true,confident:false,doubts:['only 2 seeders']}),
    release('t2','Moon Library EPUB seeded',{protocol:'torrent',seeders:40}), release('t3','Moon Library EPUB uncounted',{protocol:'torrent',seeders:null,confident:false,doubts:['seeders not reported']}),
    release('m1','Moon Library MOBI',{format:'mobi'}), release('s1','Moon Library (Spanish) EPUB',{otherLanguage:true,languageName:'Spanish',confident:false}),
    release('s2','Moon Library (Spanish) thin',{protocol:'torrent',seeders:1,fewSeeders:true,otherLanguage:true,languageName:'Spanish',confident:false}), release('p2','Moon Library PDF thin',{format:'pdf',protocol:'torrent',seeders:0,fewSeeders:true,confident:false})];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',vi.fn(async url => {
    if (url.includes('/releases')) return {ok:true,json:async () => ({ rows, warnings:[], language:{ wanted:'en', own:null, default:'en', options:languages.options } })};
    const values = {'/api/book-downloads?current=1':[{ id:'w0', book, status:'review', message:'Choose a release.', reasons:[], due:1700000000000, language:{own:null,wanted:'en'} }], '/api/book-downloads/monitor':[], '/api/book-downloads/languages':languages};
    return {ok:true,json:async () => values[url] || {ok:true}};
  }));
  const host=document.createElement('div'), root=createRoot(host);
  const press = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent.startsWith(text)).click());
  const titles = () => [...host.querySelectorAll('.bks-dl-choices strong')].map(e => e.textContent);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads']}><BookDownloads /></MemoryRouter>));
    await press('Wanted'); await press('Releases');
    // In view: the other formats in the order given, then the PDF. A torrent with no count reported stays.
    expect(titles()).toEqual(['Moon Library EPUB','Moon Library EPUB seeded','Moon Library EPUB uncounted','Moon Library MOBI','Moon Library PDF']);
    expect(host.textContent).toContain('Hidden: 2 releases not in English, 2 torrents with few seeders.');
    await press('Show them');
    expect(titles()).toEqual(['Moon Library EPUB','Moon Library EPUB thin','Moon Library EPUB seeded','Moon Library EPUB uncounted','Moon Library MOBI','Moon Library (Spanish) EPUB','Moon Library (Spanish) thin','Moon Library PDF','Moon Library PDF thin']);
    expect(host.textContent).toContain('Shown too: 2 releases not in English, 2 torrents with few seeders.');
    await press('Hide them');
    expect(titles().length).toBe(5);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

// User, 2026-12-03: smooth live progress, like comics; once downloaded, "Importing" rather than back to an earlier step.
test('the Queue reads live progress every 2 seconds, with speed and time left, and says Importing once downloaded', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const book = { id:'b1', title:'Dune', authors:['Frank Herbert'] };
  const job = { id:'b1', book, status:'tracking', protocol:'usenet', progress:10, message:'Downloading', reasons:[], release_id:'r', evidence:{selection:'automatic'} };
  const readings = [[{ id:'b1', progress:42, message:'Downloading', speed:2202010, eta:75 }], [{ id:'b1', progress:100, post:true, message:'SABnzbd: Extracting' }]];
  let asked = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async url => ({ ok:true, json: async () => (url.endsWith('/live') ? readings[Math.min(asked++, 1)] : url.endsWith('?current=1') ? [job] : url.endsWith('/monitor') ? [] : []) })));
  const host = document.createElement('div'), root = createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/downloads?tab=queue']}><BookDownloads /></MemoryRouter>));
    await act(async () => {});
    const bar = () => host.querySelector('.bks-dl-bar');
    expect(bar().getAttribute('aria-valuenow')).toBe('42');
    expect(host.textContent).toContain('42%');
    expect(host.textContent).toContain('2.1 MB/s · 1m 15s left');
    await act(async () => { vi.advanceTimersByTime(2100); });
    await act(async () => {});
    expect(host.querySelector('.bks-dl-state').textContent).toBe('Downloaded · Importing');
    expect(host.textContent).toContain('SABnzbd: Extracting');
    expect(bar().getAttribute('aria-valuenow')).toBe('100');
    expect(asked).toBeGreaterThanOrEqual(2);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); }
});
