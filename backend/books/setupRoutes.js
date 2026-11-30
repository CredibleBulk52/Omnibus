'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { ebookSetting, options, mapping } = require('./setupConfig');
const { createClients } = require('./downloadClients');
const { completedPath } = require('./downloadImport');

// The same saved keys feed the existing Connections page and the running clients.
const fields = {
  cv_api_key:['Comic Vine API key','secret'], metron_api_token:['Metron token','secret'],
  hardcover_api_token:['Hardcover token','secret'], google_books_api_key:['Google Books API key','secret'], openlibrary_contact:['Open Library contact email','text'],
  prowlarr_url:['Prowlarr URL','url'], prowlarr_api_key:['Prowlarr API key','secret'],
  sabnzbd_url:['SABnzbd URL','url'], sabnzbd_api_key:['SABnzbd API key','secret'], books_sab_category:['Ebook category','category'], books_sab_client_dir:['Completed folder reported by SABnzbd','path'],
  qbittorrent_url:['qBittorrent URL','url'], qbittorrent_username:['Username','text'], qbittorrent_password:['Password','secret'],
  books_qbt_category:['Ebook category','category'], books_qbt_client_dir:['Completed folder reported by qBittorrent','path'],
  books_aa_url:['Anna’s Archive HTTPS origin','origin'], books_aa_key:['Anna’s Archive member key','secret'],
  books_libgen_url:['LibGen HTTPS origin','origin'], books_ddl_file_hosts:['Additional file hosts, separated by commas','hosts']
};
const sections = [
  {id:'metadata',title:'Metadata',keys:['cv_api_key','metron_api_token','hardcover_api_token','google_books_api_key','openlibrary_contact'],tests:[['Comic Vine','comicvine'],['Metron','metron'],['Hardcover','hardcover'],['Google Books','googlebooks'],['Open Library','openlibrary']]},
  {id:'indexers',title:'Indexers',keys:['prowlarr_url','prowlarr_api_key'],tests:[['Prowlarr','prowlarr']]},
  {id:'sab',title:'SABnzbd',keys:['sabnzbd_url','sabnzbd_api_key','books_sab_category','books_sab_client_dir'],protocol:'usenet'},
  {id:'qbt',title:'qBittorrent',keys:['qbittorrent_url','qbittorrent_username','qbittorrent_password','books_qbt_category','books_qbt_client_dir'],protocol:'torrent'},
  {id:'ddl',title:'Direct sources',keys:['books_libgen_url','books_aa_url','books_aa_key','books_ddl_file_hosts']}
];
const fallbackEnv = {cv_api_key:'CV_API_KEY',metron_api_token:'METRON_API_TOKEN',prowlarr_url:'PROWLARR_URL',prowlarr_api_key:'PROWLARR_API_KEY',sabnzbd_url:'SABNZBD_URL',sabnzbd_api_key:'SABNZBD_API_KEY'};

async function checkFolder(name, host, mount, writable=false) {
  let directory;
  try {
    directory = await fs.opendir(mount);
    await directory.read();
    await fs.access(mount, fs.constants.R_OK | fs.constants.X_OK | (writable ? fs.constants.W_OK : 0));
    return {name,host,mount,ok:true,message:writable ? 'Readable · write permission available' : 'Readable'};
  } catch (e) {
    return {name,host,mount,ok:false,message:e.code === 'ENOENT' ? 'Folder missing' : 'Check folder type and permissions'};
  } finally { if (directory) await directory.close(); }
}
async function sampleFile(file) {
  const stat = await fs.stat(file);
  if (stat.isFile()) { await fs.access(file,fs.constants.R_OK); return file; }
  const pending = [file];
  let inspected = 0;
  while (pending.length && inspected < 250) {
    const dir = pending.shift();
    const handle = await fs.opendir(dir);
    for await (const entry of handle) {
      if (++inspected > 250) break;
      const child = path.join(dir,entry.name);
      if (entry.isFile()) { await fs.access(child,fs.constants.R_OK); return child; }
      if (entry.isDirectory()) pending.push(child);
    }
  }
  return null;
}
function validate(key,raw) {
  if (typeof raw !== 'string' || raw.length>4096 || /[\0\r\n]/.test(raw)) throw Error('Invalid value for '+fields[key][0]+'.');
  const value = key==='qbittorrent_password' ? raw : raw.trim();
  const [label,type] = fields[key];
  if (!value) return '';
  if (type==='url' || type==='origin') {
    let u; try { u=new URL(value); } catch {}
    if (!u || !['http:','https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash ||
      (type==='origin' && (u.protocol!=='https:' || u.pathname!=='/'))) throw Error('Enter a valid '+label+' without credentials or query parameters.');
    return value.replace(/\/+$/,'');
  }
  if (type==='path' && !/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(value)) throw Error('Use an absolute download-client folder.');
  if (type==='hosts' && !value.split(',').every(h=>/^[a-z0-9.-]+(:\d{1,5})?$/i.test(h.trim()))) throw Error('Enter file host names, separated by commas.');
  return value;
}
function registerSetup({app,db,getSetting,secrets,requireAdmin,qbtLogin,env=process.env,clients=createClients(getSetting,qbtLogin)}) {
  const api='/api/admin/setup';
  const effective = k => options[k] ? ebookSetting(k,getSetting,env) : getSetting(k) || env[fallbackEnv[k]] || '';
  const describe = k => {
    const [label,type] = fields[k], v=effective(k);
    const fromEnv = type==='secret' && !!v && !getSetting(k);
    return {key:k,label,type,configured:!!v,...(type==='secret' ? {fromEnv} : {value:v})};
  };
  const save = db.transaction(changes => {
    const put=db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)');
    for (const [k,value] of changes) put.run(k,secrets.isSecret(k) ? secrets.seal(value) : value);
  });
  async function folders() {
    const test=env.OMNIBUS_TEST_INSTANCE==='1';
    const books=getSetting('books_path') || env.BOOKS_PATH || '/books';
    const dirs=[
      ['Books',test ? './_test-data/books-library (mounted at /books)' : env.BOOKS_HOST_PATH || '',books,true],
      ['Comics',env.COMICS_HOST_PATH || '', '/comics'],
      ['Audiobooks',env.AUDIOBOOKS_HOST_PATH || '', '/audiobooks']
    ];
    const mappings={};
    for (const protocol of ['usenet','torrent']) {
      const m=mapping(protocol,getSetting,env);
      mappings[protocol]=m;
      dirs.push([protocol==='usenet'?'SABnzbd completed books':'qBittorrent completed books',m.host,m.mount]);
    }
    return {folders:await Promise.all(dirs.map(args=>checkFolder(...args))),mappings};
  }
  app.get(api,requireAdmin,async (req,res) => {
    try {res.set('Cache-Control','no-store').json({test:env.OMNIBUS_TEST_INSTANCE==='1',...await folders(),
      sections:sections.map(({keys,...s})=>({...s,fields:keys.map(describe)}))});}
    catch {res.status(500).json({error:'Could not inspect setup.'});}
  });
  app.post(api,requireAdmin,(req,res)=>{
    const input=req.body;
    if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(k=>!Object.hasOwn(fields,k))) return res.status(400).json({error:'Unknown setup field.'});
    let changes;
    try { changes=Object.entries(input).map(([k,v])=>[k,validate(k,v)]); }
    catch(e){return res.status(400).json({error:e.message});}
    if (changes.some(([k,v])=>v && secrets.isSecret(k)) && !secrets.status().configured) return res.status(409).json({error:'Set the instance encryption key on the host before saving credentials.'});
    try {save(changes);res.json({ok:true});} catch {res.status(500).json({error:'Settings could not be saved.'});}
  });
  app.post(api+'/check/:protocol',requireAdmin,async(req,res)=>{
    const protocol=req.params.protocol;
    if (!['usenet','torrent'].includes(protocol)) return res.status(404).json({error:'Unknown client.'});
    const m=mapping(protocol,getSetting,env);
    const folder=await checkFolder('Completed folder',m.host,m.mount);
    const checks=[{label:'Completed folder',ok:folder.ok,message:folder.message}];
    try {
      await clients.prepare(protocol);
      checks.push({label:'Connection and category',ok:true,message:'Connected · '+m.category+' exists'});
    } catch(e) {
      checks.push({label:'Connection and category',ok:false,message:/^(Create the ebook category|Connect (SABnzbd|qBittorrent))/.test(e.message) ? e.message : 'Check the URL, credentials and ebook category.'});
      return res.json({checks});
    }
    let reported;
    try {
      reported=await clients.completedSample(protocol);
      if (!reported) checks.push({label:'Completed file',ok:null,message:'No completed ebook job in the recent client history.'});
      else {
        const local=await completedPath(protocol,reported,env,getSetting);
        const sample=await sampleFile(local);
        checks.push({label:'Completed file',ok:sample?true:null,message:sample ? 'Readable file found' : 'Folder resolves · no regular file found in the sample',reported,local:sample || local});
      }
    } catch {checks.push({label:'Completed file',ok:false,message:'Check the client history and the mapping to '+m.mount+'.',reported});}
    res.json({checks});
  });
}
module.exports={registerSetup};
