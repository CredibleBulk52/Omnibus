import React, { useCallback, useEffect, useState } from 'react';
import Modal from './Modal';
import './folderPicker.css';

// ─── Folder picker (2026-11-30; backend/folderBrowser.js) ───
// Every setting that takes a folder inside the container (a comics library, the books folder, download and backup
// folders) can be browsed instead of typed. The picker starts at the folder already set, lists the folders mounted
// into Omnibus (docker-compose volumes) with read-only ones marked, and moves only inside them. Admins only.
//   <FolderInput value={v} onChange={setV} needWrite />   a text field with a Browse… button
//   <FolderPicker start="/books" onSelect={p => …} onClose={…} />
//   <FolderPicker viewOnly start="/book-downloads/sab" …/>  just to look (is the mount there, what does it hold)
//   <FolderPicker within="/books" insideOnly …/>       only inside one folder (a books library inside the books folder)

const PAGE = '/api/admin/folders';

export function FolderPicker({ start = '', title = 'Choose a folder', needWrite = false, within = '', insideOnly = false, viewOnly = false, onSelect, onClose }) {
  const [data, setData] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const open = useCallback(async (p, fromStart = false) => {
    setLoading(true); setError('');
    try {
      const r = await fetch(PAGE + (p ? '?path=' + encodeURIComponent(p) : ''));
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Error(d.error || 'Unable to open that folder.');
      setData(d);
    } catch (e) {
      if (fromStart && p && p !== within) {
        // The folder set now is not shared or does not exist yet: show the shared folders (or the one folder) instead.
        setNote(within ? `${p} does not exist yet. Pick a folder below, or type a new name and it is made for you.` : `${p} is not a shared folder, or does not exist yet. Pick one below.`);
        setLoading(false);
        return open(within);
      }
      setError(e.message);
    }
    setLoading(false);
  }, [within]);
  useEffect(() => { open(String(start || within || '').trim(), true); }, [open, start, within]);
  const go = p => { setNote(''); open(p); };

  const roots = within ? [] : data?.roots || [];
  const here = data?.path || null;
  // Breadcrumbs from the shared folder (or the one folder) down: /books › Fiction › Neal Asher
  const base = within || data?.root || '';
  const crumbs = here ? [{ name: base, path: base },
    ...here.slice(base.length).split('/').filter(Boolean).map((name, i, all) => ({ name, path: base.replace(/\/$/, '') + '/' + all.slice(0, i + 1).join('/') }))] : [];
  const unwritable = needWrite && here && !data.writable;
  const atBase = insideOnly && here === within;
  const blocked = unwritable || atBase;

  return (
    <Modal title={title} onClose={onClose} width={560} className="fp-modal"
      footer={<>
        <span className="fp-status" role="status">{here ? (data.writable ? 'Omnibus can write here.' : 'Read-only for Omnibus.') : ''}</span>
        {viewOnly ? <button type="button" className="btn btn-primary" onClick={onClose}>Close</button> : <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary fp-use" disabled={!here || blocked || loading} onClick={() => onSelect(here)}>Use this folder</button></>}
      </>}>
      <div className="rl-modal-body fp-body">
        {note && <p className="fp-note">{note}</p>}
        {roots.length > 0 && <div className="fp-roots" aria-label="Shared folders">
          <span className="fp-label">Shared folders</span>
          {roots.map(r => <button key={r.path} type="button" className={`fp-root${data?.root === r.path ? ' is-on' : ''}`} onClick={() => go(r.path)}>
            {r.path}{!r.writable && <small> read-only</small>}</button>)}
        </div>}
        {!within && !loading && !error && !roots.length && <div className="fp-empty">
          <strong>No folders are shared with Omnibus yet.</strong>
          <p>Add one under <code>volumes:</code> in <code>docker-compose.yml</code>, for example <code>- "D:\Media:/media"</code>, then restart Omnibus.</p>
        </div>}
        {here && <nav className="fp-crumbs" aria-label="Folder">
          {crumbs.map((c, i) => <React.Fragment key={c.path}>{i > 0 && <span aria-hidden="true">›</span>}
            {i === crumbs.length - 1 ? <strong>{c.name}</strong> : <button type="button" onClick={() => go(c.path)}>{c.name}</button>}</React.Fragment>)}
        </nav>}
        {error && <p className="fp-error" role="alert">{error}</p>}
        {loading ? <p className="fp-muted">Loading…</p> : here && <ul className="fp-list">
          {data.parent && here !== within && <li><button type="button" className="fp-row fp-up" onClick={() => go(data.parent)}>↑ Up</button></li>}
          {data.dirs.map(d => <li key={d.path}><button type="button" className="fp-row" onClick={() => go(d.path)}>
            <span className="fp-icon" aria-hidden="true" />{d.name}<span className="fp-chev" aria-hidden="true">›</span></button></li>)}
          {!data.dirs.length && <li className="fp-muted">No folders inside. Use this one, or go up.</li>}
          {data.truncated && <li className="fp-muted">Only the first {data.dirs.length} folders are listed.</li>}
        </ul>}
        {unwritable && <p className="fp-error">This setting needs a folder Omnibus can write to. Mount it without <code>:ro</code>, or pick another.</p>}
        {atBase && !unwritable && <p className="fp-muted">Open a folder inside {within} to use it.</p>}
      </div>
    </Modal>
  );
}

// A folder field: type a path or Browse… for one.
export function FolderInput({ value, onChange, placeholder = '', needWrite = false, title, ariaLabel, inputClassName = 'form-input', buttonClassName = 'adm-btn', disabled = false }) {
  const [picking, setPicking] = useState(false);
  return (
    <div className="fp-field">
      <input className={inputClassName} value={value || ''} placeholder={placeholder} aria-label={ariaLabel} disabled={disabled}
        onChange={e => onChange(e.target.value)} />
      <button type="button" className={buttonClassName} disabled={disabled} onClick={() => setPicking(true)}>Browse…</button>
      {picking && <FolderPicker start={value || placeholder} title={title} needWrite={needWrite}
        onClose={() => setPicking(false)} onSelect={p => { onChange(p); setPicking(false); }} />}
    </div>
  );
}

export default FolderPicker;
