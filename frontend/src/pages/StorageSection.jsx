import React, { useEffect, useState } from 'react';
import { FolderPicker } from '../components/FolderPicker';
import DownloadFolders from './DownloadFolders';

// ─── Settings › Folders (2026-12-05; backend/storage.js, claude/NO_ENV_PLAN.md) ───
// User: "have all relevant mounts, paths … in the settings menu … for me, i would set d:\. then we can ditch the
// .env". The drive is mounted once (read only) at /host so the folders on it can be browsed here. Each folder chosen is
// mounted where Omnibus expects it by the next .\deploy.ps1, so a change takes effect after that deploy.
export default function StorageSection() {
  const [d, setD] = useState(null), [draft, setDraft] = useState({}), [picking, setPicking] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const load = () => fetch('/api/admin/storage').then(r => r.json()).then(x => { setD(x); setDraft({}); }).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return error ? <p className="a-err">{error}</p> : <p className="a-dim">Loading…</p>;
  const pending = d.savedAt && (!d.applied || d.savedAt > d.applied);
  const changed = Object.keys(draft).length > 0;
  async function save() {
    setBusy(true); setError(''); setSaved(false);
    try {
      const r = await fetch('/api/admin/storage', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folders: draft }) });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(x.error || 'The folders could not be saved.');
      setD(x); setDraft({}); setSaved(true);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }
  const shown = r => (r.id in draft ? (draft[r.id] ? `${d.hostRoot.replace(/[\\/]+$/, '')}${draft[r.id].slice(5) || '\\'}` : '—') : r.host || '—');
  return (
    <section className="settings-section storage-section">
      <div className="settings-section-header"><div>
        <h2 className="settings-section-title">Folders</h2>
        <p className="settings-section-sub">The folders on drive {d.hostRoot.replace(/\/$/, '')} that Omnibus uses. Choose each with Browse; it is mounted where Omnibus expects it
          the next time you run <code>.\deploy.ps1</code>. Read-only folders are only read, never changed.</p>
      </div></div>
      {!d.hostMounted && <p className="storage-note">The drive is not mounted yet: deploy this version first (it adds <code>{d.hostRoot}</code> at <code>/host</code>, read only).</p>}
      {pending && <p className="storage-note">Saved changes take effect at the next <code>.\deploy.ps1</code>.</p>}
      <table className="storage-table"><tbody>{d.roles.map(r => (
        <tr key={r.id}>
          <th scope="row">{r.label}{!r.write && <span className="storage-ro"> read only</span>}<small>{r.note}</small></th>
          <td><code>{shown(r)}</code>{r.mounted && !(r.id in draft) && r.host ? <small className="storage-ok"> in use</small> : null}</td>
          <td className="storage-actions">
            <button type="button" className="adm-btn" disabled={!d.hostMounted || busy} onClick={() => setPicking(r)}>Browse…</button>
            {(r.host || draft[r.id]) && <button type="button" className="adm-btn adm-btn-ghost" disabled={busy} onClick={() => setDraft(x => ({ ...x, [r.id]: '' }))} title="Not used (nothing mounted there)">Clear</button>}
          </td>
        </tr>))}</tbody></table>
      <div className="a-flex a-gap-8 a-ai-c a-mt-12">
        <button type="button" className="adm-btn adm-btn-primary" disabled={!changed || busy} onClick={save}>{busy ? 'Saving…' : 'Save folders'}</button>
        {changed && <button type="button" className="adm-btn" disabled={busy} onClick={() => setDraft({})}>Cancel</button>}
        {saved && <span className="a-dim a-fs-12" role="status">Saved. Run <code>.\deploy.ps1</code> to use them.</span>}
        {error && <span className="a-err a-fs-12" role="alert">{error}</span>}
      </div>
      <DownloadFolders roles={d.roles} />
      {picking && <FolderPicker within="/host" start={draft[picking.id] || picking.picked || '/host'} title={`Choose: ${picking.label}`}
        onClose={() => setPicking(null)} onSelect={p => { setDraft(x => ({ ...x, [picking.id]: p })); setPicking(null); }} />}
      <style>{`
        .storage-section .storage-note { margin: 0 0 12px; padding: 8px 12px; border-left: 3px solid var(--td-yellow, #f5c518); background: color-mix(in srgb, var(--om-base) 92%, white); font-size: 13px; }
        .storage-table { width: 100%; border-collapse: collapse; }
        .storage-table th, .storage-table td { padding: 10px 8px; border-bottom: 1px solid var(--border-subtle); text-align: left; vertical-align: top; }
        .storage-table th { width: 40%; font-weight: 600; }
        .storage-table thead th { width: auto; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-muted); }
        .download-folders .storage-table th[scope=row] { width: 24%; }
        .download-folders .storage-table td { width: 38%; }
        .download-folders small { color: var(--text-muted); font-size: 12px; }
        .storage-table th small { display: block; font-weight: 400; color: var(--text-muted); font-size: 12px; margin-top: 3px; }
        .storage-table code { word-break: break-all; }
        .storage-ro { font-weight: 400; font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: .06em; }
        .storage-ok { color: var(--color-accent); }
        .storage-actions { white-space: nowrap; text-align: right; }
        @media (max-width: 640px) { .storage-table, .storage-table tbody, .storage-table tr, .storage-table th, .storage-table td { display: block; width: auto; } .storage-actions { text-align: left; } }
      `}</style>
    </section>
  );
}
