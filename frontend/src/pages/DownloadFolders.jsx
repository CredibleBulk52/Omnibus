import React, { useEffect, useState } from 'react';
import { FolderPicker } from '../components/FolderPicker';

// ─── Settings › Folders › Download folders (2026-12-05; claude/NO_ENV_PLAN.md stage 2) ───
// User: the connection cards held folder paths; "either use existing ones in folder menu only or make new ones if
// needed". Each download client's folders are here: where Omnibus reads the finished downloads (a folder inside
// Downloads, chosen with Browse) and, where the client is told one, the same folder as the client sees it. They take
// effect at once (no deploy). The settings keys are unchanged, so the download code reads them as before.
const COMIC = '/api/settings', BOOK = '/api/settings/ebook-downloads';

// read: the folder Omnibus reads; client: the folder as the client sees it (null: the client is not told one).
const ROWS = [
  { id: 'sab', label: 'Comics from SABnzbd', read: 'sabnzbd_completed_path', fallback: '/downloads', client: null,
    clientNote: 'SABnzbd reports each finished job\'s folder.' },
  { id: 'qbt', label: 'Comics from qBittorrent', read: 'qbittorrent_comic_completed_path', fallback: '/downloads/omnibus', client: 'qbittorrent_comic_savepath' },
  { id: 'manga', label: 'Manga from qBittorrent', read: 'torrent_completed_path', fallback: '/downloads/torrents', client: 'qbittorrent_savepath' },
  { id: 'getcomics', label: 'Comics from GetComics', read: 'ddl_download_path', fallback: '/downloads/getcomics', client: null, write: true,
    clientNote: 'Omnibus downloads these itself.' },
  // SABnzbd's ebooks and audiobooks (2026-12-06, user: fewer things to get wrong): the folder SABnzbd reports is used as
  // it is when Omnibus sees it (downloadImport.js completedPath), as for comics; a folder chosen here is only needed when not.
  { id: 'book_sab', label: 'Ebooks from SABnzbd', read: 'books_sab_local_dir', client: null, book: 'sab', reported: true,
    clientNote: 'SABnzbd reports each finished job\'s folder.' },
  { id: 'book_qbt', label: 'Ebooks from qBittorrent', read: 'books_qbt_local_dir', client: 'books_qbt_client_dir', book: 'qbt' },
  // Audiobooks (2026-12-06): their own client categories and folders.
  { id: 'audio_sab', label: 'Audiobooks from SABnzbd', read: 'books_sab_audio_local_dir', client: null, book: 'sab_audio', audio: true, reported: true,
    clientNote: 'SABnzbd reports each finished job\'s folder.' },
  { id: 'audio_qbt', label: 'Audiobooks from qBittorrent', read: 'books_qbt_audio_local_dir', client: 'books_qbt_audio_client_dir', book: 'qbt_audio', audio: true },
];
const BOOK_KEYS = new Set(ROWS.filter(r => r.book).flatMap(r => [r.read, r.client]).filter(Boolean));

// "/downloads/omnibus" → "D:\Downloads\omnibus" from the folders above (roles: [{ target, host }]); null when unknown.
export function onDrive(roles, p) {
  const r = (roles || []).filter(x => x.host && p && (p === x.target || p.startsWith(x.target + '/'))).sort((a, b) => b.target.length - a.target.length)[0];
  if (!r) return null;
  return (r.host.replace(/[\\/]+$/, '') + p.slice(r.target.length)).replace(/\//g, '\\');
}

export default function DownloadFolders({ roles }) {
  const [comic, setComic] = useState(null), [book, setBook] = useState(null), [draft, setDraft] = useState({});
  const [picking, setPicking] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [error, setError] = useState('');
  const load = () => Promise.all([fetch(COMIC).then(r => r.json()), fetch(BOOK).then(r => r.json())])
    .then(([c, b]) => { setComic(c || {}); setBook(b?.fields ? b : null); setDraft({}); }).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);
  if (!comic) return error ? <p className="a-err">{error}</p> : <p className="a-dim">Loading…</p>;
  const saved = key => (BOOK_KEYS.has(key) ? book?.fields?.[key]?.value : comic[key]) || '';
  const value = key => (key in draft ? draft[key] : saved(key));
  const set = (key, v) => setDraft(x => { const n = { ...x }; if (v === saved(key)) delete n[key]; else n[key] = v; return n; });
  const changed = Object.keys(draft).length > 0;
  // Where Omnibus reads a row now: its setting, else the default (for ebooks, the separate ebook folder an older setup
  // shared with Docker from .env: /book-downloads/sab or /qbt).
  const reads = r => value(r.read) || (r.reported ? '' : r.book ? book?.[r.book]?.mount || (r.audio ? '' : `/book-downloads/${r.book}`) : r.fallback);
  async function save() {
    setBusy(true); setError(''); setMsg('');
    try {
      const comicPart = Object.fromEntries(Object.entries(draft).filter(([k]) => !BOOK_KEYS.has(k)));
      const bookPart = Object.fromEntries(Object.entries(draft).filter(([k]) => BOOK_KEYS.has(k)));
      if (Object.keys(comicPart).length) {
        const r = await fetch(COMIC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(comicPart) });
        if (!r.ok) throw new Error('The comic download folders could not be saved.');
      }
      if (Object.keys(bookPart).length) {
        const r = await fetch(BOOK, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bookPart) });
        const x = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(x.error || 'The ebook download folders could not be saved.');
      }
      await load(); setMsg('Saved. Downloads use them from now on.');
    } catch (e) { setError(e.message); }
    setBusy(false);
  }
  return (
    <div className="download-folders">
      <h3 className="settings-card-title a-mt-16">Download folders</h3>
      <p className="form-hint">Where each download client leaves finished downloads, inside the Downloads folder above. <b>Omnibus reads</b> is the folder as
        Omnibus sees it; <b>The client saves to</b> is the same folder as the client sees it (it differs when the client runs elsewhere, such as in its own
        container). These apply at once.</p>
      <table className="storage-table"><thead><tr><th>Download</th><th>Omnibus reads</th><th>The client saves to</th></tr></thead><tbody>{ROWS.map(r => {
        if (r.book && !book) return null;
        const here = reads(r), drive = onDrive(roles, here);
        return (
          <tr key={r.id}>
            <th scope="row">{r.label}</th>
            <td>
              {here ? <code>{here}</code> : <span className="a-dim">{r.reported ? 'The folder SABnzbd reports' : 'Not chosen'}</span>}{r.book && !r.reported && !value(r.read) ? <small className="a-block">{book?.[r.book]?.auto && !(r.client in draft)
                ? 'Worked out from where the client saves.' : 'Not chosen, and not found from where the client saves: choose it with Browse.'}</small> : null}
              {drive && <small className="a-block">On the drive: <code>{drive}</code></small>}
              <span className="a-flex a-gap-6 a-mt-4">
                <button type="button" className="adm-btn" disabled={busy} onClick={() => setPicking(r)}>Browse…</button>
                {r.book && value(r.read) && <button type="button" className="adm-btn adm-btn-ghost" disabled={busy} onClick={() => set(r.read, '')} title={r.reported ? 'Use the folder SABnzbd reports' : 'Omnibus finds the folder from where the client saves'}>{r.reported ? 'Use what SABnzbd reports' : 'Work it out'}</button>}
              </span>
            </td>
            <td>{r.client
              ? <input className="form-input" aria-label={`${r.label}: the client saves to`} value={value(r.client)} disabled={busy} spellCheck={false}
                  placeholder={r.book ? 'the folder the client reports' : 'the client\'s own folder for the category'} onChange={e => set(r.client, e.target.value)} />
              : <small>{r.clientNote}</small>}</td>
          </tr>);
      })}</tbody></table>
      <p className="form-hint">Ebook direct downloads keep their own settings in Connections › Ebook downloads.</p>
      <div className="a-flex a-gap-8 a-ai-c a-mt-12">
        <button type="button" className="adm-btn adm-btn-primary" disabled={!changed || busy} onClick={save}>{busy ? 'Saving…' : 'Save download folders'}</button>
        {changed && <button type="button" className="adm-btn" disabled={busy} onClick={() => setDraft({})}>Cancel</button>}
        {msg && <span className="a-dim a-fs-12" role="status">{msg}</span>}
        {error && <span className="a-err a-fs-12" role="alert">{error}</span>}
      </div>
      {picking && <FolderPicker within="/downloads" needWrite={!!picking.write} start={value(picking.read) || (picking.book ? '/downloads' : picking.fallback)}
        title={`Choose: ${picking.label}`} onClose={() => setPicking(null)} onSelect={p => { set(picking.read, p); setPicking(null); }} />}
    </div>
  );
}
