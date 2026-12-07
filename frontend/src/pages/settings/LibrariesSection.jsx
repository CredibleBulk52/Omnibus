import MissingCatalogStatus from '../../components/MissingCatalogStatus';
import { useConfirm } from '../../components/Confirm';
import { FolderInput } from '../../components/FolderPicker';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { InfoTip } from '../../App';
import { ScanIcon, TrashIcon } from './icons';
// Settings › LibrariesSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Libraries Section ────────────────────────────────────────────
export function LibrariesSection({ compact = false, scanRefresh = 0, onCount } = {}) {
  const confirm = useConfirm();
  const [showAll, setShowAll] = useState(false);
  const [libraries, setLibraries]   = useState([]);
  const [scanStatus, setScanStatus] = useState(null);
  const [showAdd, setShowAdd]       = useState(false);
  const [addName, setAddName]       = useState('');
  const [addPath, setAddPath]       = useState('');
  const [saving, setSaving]         = useState(false);
  const [scanningId, setScanningId] = useState(null);
  const [cbrStatus, setCbrStatus]   = useState(null); // { running, total, cached, remaining }
  const [cbrRunning, setCbrRunning] = useState(false);
  const pollRef = useRef(null);

  const load = useCallback(() => {
    fetch('/api/libraries').then(r => r.json())
      .then(d => setLibraries(Array.isArray(d) ? d : []))
      .catch(console.error);
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => () => clearInterval(pollRef.current), []);

  const startPoll = useCallback(() => {
    if (pollRef.current) return;
    pollRef.current = setInterval(async () => {
      try {
        const r = await fetch('/api/scan/status');
        const d = await r.json();
        setScanStatus(d);
        if (!d.running) {
          clearInterval(pollRef.current);
          pollRef.current = null;
          setScanningId(null);
          load();
        }
      } catch {}
    }, 800);
  }, [load]);

  useEffect(() => { onCount?.(libraries.length); }, [libraries, onCount]);
  useEffect(() => {
    if (!compact) return;
    let live = true;
    fetch('/api/scan/status').then(r => r.ok ? r.json() : null).then(d => {
      if (!live || !d) return;
      setScanStatus(d);
      if (d.running) startPoll();
    }).catch(() => {});
    return () => { live = false; };
  }, [compact, scanRefresh, startPoll]);

  const fetchCbrStatus = async () => {
    try {
      const d = await fetch('/api/admin/cbr-queue/status').then(r => r.json());
      setCbrStatus(d);
      setCbrRunning(d.running);
    } catch {}
  };

  useEffect(() => { fetchCbrStatus(); }, []);

  const triggerCbrQueue = async () => {
    setCbrRunning(true);
    const d = await fetch('/api/admin/cbr-queue', { method: 'POST' }).then(r => r.json());
    setCbrStatus(s => ({ ...s, running: true }));
    // Poll until done
    const iv = setInterval(async () => {
      const s = await fetch('/api/admin/cbr-queue/status').then(r => r.json());
      setCbrStatus(s);
      setCbrRunning(s.running);
      if (!s.running) clearInterval(iv);
    }, 5000);
  };

  const scanOne = async (lib) => {
    setScanningId(lib.id);
    await fetch(`/api/libraries/${lib.id}/scan`, { method: 'POST' });
    setScanStatus({ running: true, libraryId: lib.id, progress: 0, total: 0, currentPath: '' });
    startPoll();
  };

  const updateInterval = async (lib, hours) => {
    await fetch(`/api/libraries/${lib.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scan_interval_hours: parseInt(hours) }),
    });
    load();
  };

  const scanAll = async () => {
    setScanningId('all');
    await fetch('/api/libraries/scan-all', { method: 'POST' });
    setScanStatus({ running: true, libraryId: null, progress: 0, total: 0, currentPath: '' });
    startPoll();
  };

  const deleteLib = async (id) => {
    if (!(await confirm({ message: 'Remove this library from Omnibus?\n\nScanned series will be removed from the database. Files on disk are not touched.', title: 'Remove library?', confirmLabel: 'Remove library', danger: true }))) return;
    await fetch(`/api/libraries/${id}`, { method: 'DELETE' });
    load();
  };

  const addLibrary = async () => {
    if (!addName.trim() || !addPath.trim()) return;
    setSaving(true);
    const r = await fetch('/api/libraries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: addName.trim(), path: addPath.trim() }),
    });
    const d = await r.json();
    setSaving(false);
    if (d.error) { alert(d.error); return; }
    setAddName(''); setAddPath(''); setShowAdd(false);
    load();
    // Kick off initial scan automatically
    setScanningId(d.id);
    await fetch(`/api/libraries/${d.id}/scan`, { method: 'POST' });
    setScanStatus({ running: true, libraryId: d.id, progress: 0, total: 0, currentPath: '' });
    startPoll();
  };

  const isScanning = !!scanStatus?.running;
  const scanPct = scanStatus?.total > 0
    ? Math.round((scanStatus.progress / scanStatus.total) * 100)
    : null;

  // Assign a deterministic color to each library from a palette
  const palette = ['#f5c518', '#6b9ec7', '#a06bb8', '#5aaa7a', '#c96b6b', '#c98c4c'];
  const libColor = (idx) => palette[idx % palette.length];

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">
            Libraries{' '}
            <InfoTip text="Libraries are root folders Omnibus scans for comics. Each subfolder inside a library is treated as a separate series. Add one library per publisher folder (e.g. /comics/DC Comics) or one root library for everything." />
          </h2>
          <p className="settings-section-sub">
            Each library is a root folder on disk. The library dropdown in the top bar filters the whole app by library.
          </p>
        </div>
        <div className="a-flex a-gap-8 a-noshrink">
          {!compact && libraries.length > 0 && (
            <button className="adm-btn" onClick={scanAll} disabled={isScanning}>
              <ScanIcon /> {isScanning && scanningId === 'all' ? 'Scanning…' : 'Scan All'}
            </button>
          )}
          <button className="adm-btn adm-btn-primary" onClick={() => setShowAdd(v => !v)}>
            {showAdd ? 'Cancel' : '+ Add Library'}
          </button>
          {!compact && (
            <button
              className="adm-btn"
              onClick={triggerCbrQueue}
              disabled={cbrRunning}
              title={
                cbrStatus ? `${cbrStatus.cached}/${cbrStatus.total} series have CBR ratings` : 'Fetch critic scores from Comic Book Roundup'
              }
            >
              {cbrRunning ? '⏳ Fetching Scores…' : '★ Fetch CBR Scores'}
            </button>
          )}
        </div>
      </div>

      {/* Scan progress */}
      <MissingCatalogStatus />
      {isScanning && (
        <div className="scan-progress">
          <div className="scan-progress-meta">
            <span className="scan-progress-label">
              {scanStatus.currentPath ? scanStatus.currentPath.split('/').slice(-2).join('/') : 'Starting…'}
            </span>
            <span className="scan-progress-pct">{scanPct !== null ? `${scanStatus.progress} / ${scanStatus.total}` : ''}</span>
          </div>
          <div className="scan-track">
            <div
              className="scan-fill"
              style={{
                width: scanPct !== null ? `${scanPct}%` : '20%',
                animation: scanPct === null ? 'pulse 1.4s ease-in-out infinite' : 'none',
              }}
            />
          </div>
          {scanStatus.errors?.length > 0 && (
            <div className="a-mt-6 a-fs-12 a-err">
              ⚠ {scanStatus.errors.length} folder{scanStatus.errors.length > 1 ? 's' : ''} had errors during scan
            </div>
          )}
        </div>
      )}

      {/* Add library form */}
      {showAdd && (
        <div className="add-library-form">
          <div className="form-group">
            <label className="form-label">Library Name</label>
            <input
              className="form-input"
              placeholder="e.g. DC Comics"
              value={addName}
              onChange={e => setAddName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="form-group">
            <label className="form-label">Root Path</label>
            <FolderInput
              value={addPath}
              onChange={setAddPath}
              placeholder="/comics"
              ariaLabel="Root Path"
              title="Choose the library folder"
              inputClassName="form-input a-grow a-mono a-fs-13"
            />
            <p className="form-hint">A folder inside the container. A scan starts automatically after adding.</p>
          </div>
          <div className="a-flex a-gap-8 a-mt-4">
            <button
              className="adm-btn adm-btn-primary"
              onClick={addLibrary}
              disabled={saving || !addName.trim() || !addPath.trim()}
              style={{ opacity: saving ? 0.6 : 1 }}
            >
              {saving ? 'Adding…' : 'Add & Scan'}
            </button>
            <button className="adm-btn adm-btn-ghost" onClick={() => setShowAdd(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Library list */}
      {libraries.length === 0 && !showAdd ? (
        <div className="empty-state" style={{ minHeight: 120 }}>
          <div className="empty-icon">📚</div>
          <div className="empty-title">No libraries yet</div>
          <p className="a-fs-13 a-muted">Add a library to start scanning your comics.</p>
        </div>
      ) : (
        <div className="library-list">
          {compact && (
            <div className="library-column-head">
              <span>Library</span>
              <span>Series</span>
              <span>Auto-scan</span>
              <span>Actions</span>
            </div>
          )}
          {(compact && !showAll && !isScanning ? libraries.slice(0, 3) : libraries).map((lib, idx) => {
            const color = libColor(idx);
            const thisScanning = isScanning && (scanStatus.libraryId === lib.id || scanningId === lib.id || scanningId === 'all');
            return (
              <div key={lib.id} className={`library-row ${thisScanning ? 'library-row--scanning' : ''}`}>
                <div className="library-color-dot" style={{ background: color }} />
                <div className="library-info">
                  <div className="library-name">{lib.name}</div>
                  <code className="library-path">{lib.path}</code>
                </div>
                <div className="library-meta">
                  <span className="library-count">{lib.seriesCount != null ? `${lib.seriesCount} series` : '—'}</span>
                  {/* Scan interval selector */}
                  <select
                    value={lib.scan_interval_hours || 0}
                    onChange={e => updateInterval(lib, e.target.value)}
                    disabled={isScanning}
                    title="Auto-scan frequency"
                    className="a-muted a-fs-12 a-ptr"
                    style={{
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 5,
                      padding: '3px 6px',
                      fontFamily: 'inherit',
                    }}
                  >
                    <option value={0}>Manual</option>
                    <option value={3}>Every 3 h</option>
                    <option value={6}>Every 6 h</option>
                    <option value={12}>Every 12 h</option>
                    <option value={24}>Every 24 h</option>
                    <option value={48}>Every 2 d</option>
                    <option value={168}>Every week</option>
                  </select>
                  <button
                    className="adm-btn a-fs-12 a-gap-4"
                    style={{ padding: '4px 10px' }}
                    onClick={() => scanOne(lib)}
                    disabled={isScanning}
                    title="Rescan this library"
                  >
                    <ScanIcon /> {thisScanning ? 'Scanning…' : 'Scan'}
                  </button>
                  {compact ? (
                    <details className="library-row-menu">
                      <summary aria-label={`Actions for ${lib.name}`}>⋯</summary>
                      <button className="adm-btn adm-btn-ghost" onClick={() => deleteLib(lib.id)} disabled={isScanning}>
                        Remove library
                      </button>
                    </details>
                  ) : (
                    <button
                      className="adm-btn adm-btn-ghost a-err"
                      style={{ padding: '4px 8px' }}
                      onClick={() => deleteLib(lib.id)}
                      disabled={isScanning}
                      title="Remove library"
                    >
                      <TrashIcon />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {compact && libraries.length > 3 && !isScanning && (
        <button className="adm-btn adm-btn-ghost library-show-all" onClick={() => setShowAll(v => !v)}>
          {showAll ? 'Show fewer libraries ▴' : `Show all ${libraries.length} libraries ▾`}
        </button>
      )}
      {compact && (
        <div className="library-scores">
          <div>
            <strong>Comic Book Roundup</strong>
            {cbrStatus && (
              <small>
                {cbrStatus.cached} of {cbrStatus.total} series have ratings
              </small>
            )}
          </div>
          <button className="adm-btn" onClick={triggerCbrQueue} disabled={cbrRunning}>
            {cbrRunning ? 'Fetching scores…' : 'Fetch scores'}
          </button>
        </div>
      )}
    </section>
  );
}
