import { BrandingEditor } from '../../components/BrandingSettings';
import { useConfirm } from '../../components/Confirm';
import React, { useState, useEffect } from 'react';
import { InfoTip } from '../../App';
// Settings › PublisherSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Publisher Section ────────────────────────────────────────────
export function PublisherSection() {
  const confirm = useConfirm();
  const [publishers, setPublishers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState({});
  const [newPubName, setNewPubName] = useState('');
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState('');

  // Only the first load shows "Loading…"; reloads after an edit keep the list mounted so the page doesn't jump to the top.
  const load = () => {
    fetch('/api/publishers').then(r => r.json()).then(d => { setPublishers(d); setLoading(false); }).catch(() => setLoading(false));
  };
  useEffect(load, []);

  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 3000); };

  const addPublisher = async () => {
    if (!newPubName.trim()) return;
    await fetch('/api/publishers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publisher: newPubName }) });
    setNewPubName(''); setAdding(false); load();
  };

  const deletePublisher = async (id, name) => {
    if (!(await confirm({ message: `Delete publisher "${name}" and all its eras/imprints?`, title: 'Delete publisher?', confirmLabel: 'Delete publisher', danger: true }))) return;
    await fetch(`/api/publishers/${id}`, { method: 'DELETE' });
    load();
  };

  const toggleFolder = async (pub) => {
    await fetch(`/api/publishers/${pub.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ use_folder_detection: !pub.use_folder_detection }) });
    load();
  };

  const addEra = async (pubId, name, startYear, endYear, folder = null) => {
    if (!name.trim()) return;
    await fetch(`/api/publishers/${pubId}/eras`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, start_year: startYear || null, end_year: endYear || null, folder }),
    });
    load(); flash('Era added');
  };

  const deleteEra = async (pubId, eraId) => {
    await fetch(`/api/publishers/${pubId}/eras/${eraId}`, { method: 'DELETE' });
    load();
  };

  const updateEra = async (pubId, era, changes) => {
    const body = { name: era.name, start_year: era.start_year, end_year: era.end_year, sort_order: era.sort_order ?? 0, folder: era.folder, ...changes };
    if (!body.name || !String(body.name).trim()) return false;
    const r = await fetch(`/api/publishers/${pubId}/eras/${era.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) { flash('Era update failed'); return false; }
    load(); flash('Era updated');
    return true;
  };

  const addImprint = async (pubId, pattern, name) => {
    if (!pattern.trim() || !name.trim()) return;
    await fetch(`/api/publishers/${pubId}/imprints`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pattern, name }) });
    load(); flash('Imprint added');
  };

  const deleteImprint = async (pubId, impId) => {
    await fetch(`/api/publishers/${pubId}/imprints/${impId}`, { method: 'DELETE' });
    load();
  };

  const addSkipPattern = async (pubId, pattern) => {
    if (!pattern.trim()) return;
    await fetch(`/api/publishers/${pubId}/skip-patterns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pattern }) });
    load(); flash('Skip pattern added');
  };

  const deleteSkipPattern = async (pubId, patId) => {
    await fetch(`/api/publishers/${pubId}/skip-patterns/${patId}`, { method: 'DELETE' });
    load();
  };

  const is = { padding: '5px 8px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 4, color: 'var(--om-text)', fontSize: 12, flex: 1 };
  const btn = (color='#f5c518') => ({ padding: '4px 10px', background: 'transparent', border: `1px solid ${color}44`, color, borderRadius: 4, cursor: 'pointer', fontSize: 11 });

  return (
    <section className="settings-section" style={{ borderBottom: 'none' }}>
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">
            Publishers & Eras{' '}
            <InfoTip text="Configure publisher era definitions used by the metadata enricher and the directory suggestion system when adding monitored series. Each publisher can have era year ranges, imprint folder mappings, and folders to skip." />
          </h2>
          <p className="settings-section-sub">
            Configure publisher era definitions for metadata enrichment. Eras are detected by year range (primary). Enable folder detection
            per publisher if your folder structure encodes era names.
          </p>
        </div>
        <button
          onClick={() => setAdding(a => !a)}
          className="a-ptr a-fw6 a-fs-12"
          style={{ padding: '7px 14px', background: 'var(--td-yellow)', color: 'var(--adm-g1)', border: 'none', borderRadius: 6 }}
        >
          + Add Publisher
        </button>
      </div>

      {msg && (
        <div className="a-mb-12 a-ok a-fs-12" style={{ padding: '7px 12px', background: 'rgba(100,180,100,0.12)', borderRadius: 5 }}>
          {msg}
        </div>
      )}

      {adding && (
        <div className="a-flex a-gap-8 a-mb-16 a-ai-c">
          <input
            style={{ ...is, flex: 1 }}
            placeholder="Publisher name (e.g. DC Comics)"
            value={newPubName}
            onChange={e => setNewPubName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addPublisher()}
          />
          <button style={btn()} onClick={addPublisher}>
            Add
          </button>
          <button style={btn('color-mix(in srgb, var(--om-text) 55%, var(--om-base))')} onClick={() => setAdding(false)}>
            Cancel
          </button>
        </div>
      )}

      {loading ? (
        <div className="a-faint a-fs-13">Loading…</div>
      ) : (
        <div className="a-flex a-col a-gap-12">
          {publishers.length === 0 && <div className="a-faint a-fs-13">No publishers configured. Add one to enable era detection.</div>}
          {publishers.map(pub => {
            const open = expanded[pub.id];
            return (
              <div key={pub.id} style={{ background: 'var(--bg-card)', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
                {/* Publisher header */}
                <div
                  className="a-flex a-ai-c a-gap-12 a-ptr"
                  style={{ padding: '12px 16px' }}
                  onClick={() => setExpanded(e => ({ ...e, [pub.id]: !open }))}
                >
                  <span className="a-fs-15 a-fw6 a-text a-grow">{pub.publisher}</span>
                  <span className="a-fs-11 a-faint">
                    {pub.eras.length} eras · {pub.imprints.length} imprints
                  </span>
                  <label className="a-flex a-ai-c a-gap-6 a-fs-11 a-muted a-ptr" onClick={e => e.stopPropagation()}>
                    <input type="checkbox" checked={pub.use_folder_detection} onChange={() => toggleFolder(pub)} />
                    Folder detection{' '}
                    <InfoTip
                      text="When enabled, era is matched by looking for the era's folder name in the series path. When disabled, era is determined by the series start year matching a year range. Folder detection fires first; year ranges are used as fallback."
                      position="left"
                      width={260}
                    />
                  </label>
                  <button
                    style={btn('#c06060')}
                    onClick={e => {
                      e.stopPropagation();
                      deletePublisher(pub.id, pub.publisher);
                    }}
                  >
                    Delete
                  </button>
                  <span className="a-faint a-fs-12">{open ? '▲' : '▼'}</span>
                </div>

                {open && (
                  <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '16px' }}>
                    <BrandingEditor kind="publisher" name={pub.publisher} />
                    {/* Eras */}
                    <EraEditor pub={pub} onAddEra={addEra} onDeleteEra={deleteEra} onUpdateEra={updateEra} />
                    {/* Imprints */}
                    <ImprintEditor pub={pub} onAddImprint={addImprint} onDeleteImprint={deleteImprint} />
                    {/* Skip patterns */}
                    <SkipPatternEditor pub={pub} onAdd={addSkipPattern} onDelete={deleteSkipPattern} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function EraRow({ pub, era, is, onDeleteEra, onUpdateEra }) {
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({});
  const start = () => { setF({ name: era.name || '', start_year: era.start_year ?? '', end_year: era.end_year ?? '', folder: era.folder || '' }); setEditing(true); };
  const save = async () => {
    const ok = await onUpdateEra(pub.id, era, {
      name: f.name.trim(),
      start_year: f.start_year === '' ? null : parseInt(f.start_year),
      end_year: f.end_year === '' ? null : parseInt(f.end_year),
      folder: f.folder.trim() || null,
    });
    if (ok) setEditing(false);
  };
  const btn = (color) => ({ padding: '2px 8px', background: 'transparent', border: `1px solid ${color}44`, color, borderRadius: 3, cursor: 'pointer', fontSize: 10 });
  if (editing) return (
    <div className="a-flex a-ai-c a-gap-6 a-mb-6 a-wrap"
      onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false); }}>
      <input style={{ ...is, flex: 2, minWidth: 100 }} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} autoFocus />
      <input style={{ ...is, width: 64 }} type="number" placeholder="From" value={f.start_year} onChange={e => setF({ ...f, start_year: e.target.value })} />
      <input style={{ ...is, width: 64 }} type="number" placeholder="To" value={f.end_year} onChange={e => setF({ ...f, end_year: e.target.value })} />
      <input style={{ ...is, flex: 3, minWidth: 140 }} placeholder="Folder name" value={f.folder} onChange={e => setF({ ...f, folder: e.target.value })} />
      <button style={btn('var(--td-yellow)')} onClick={save}>Save</button>
      <button style={btn('color-mix(in srgb, var(--om-text) 55%, var(--om-base))')} onClick={() => setEditing(false)}>Cancel</button>
    </div>
  );
  return (
    <div className="a-flex a-ai-c a-gap-8 a-mb-6">
      <span className="a-fs-13 a-text2" style={{ flex: 2 }}>{era.name}</span>
      <span className="a-fs-11 a-faint" style={{ minWidth: 80 }}>{era.start_year || '—'} → {era.end_year || '—'}</span>
      {era.folder && <span className="a-fs-11 a-faint a-mono a-ovh a-ellip a-nowrap" style={{ maxWidth: 180 }} title={era.folder}>📁 {era.folder}</span>}
      <button style={{ ...btn('var(--td-yellow)'), marginLeft: 'auto' }} title="Edit era" onClick={start}>✎</button>
      <button style={btn('#c06060')} title="Delete era" onClick={() => onDeleteEra(pub.id, era.id)}>✕</button>
    </div>
  );
}

function EraEditor({ pub, onAddEra, onDeleteEra, onUpdateEra }) {
  const [name, setName] = useState('');
  const [startYear, setStartYear] = useState('');
  const [endYear, setEndYear] = useState('');
  const [folder, setFolder] = useState('');
  const is = { padding: '4px 7px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 4, color: 'var(--om-text)', fontSize: 12 };
  return (
    <div className="a-mb-16">
      <div className="a-fs-11 a-upper a-accent a-mb-4" style={{ letterSpacing: '0.1em' }}>Eras (year-range based)</div>
      <p className="a-fs-11 a-faint a-mb-8" style={{ lineHeight: 1.5 }}>
        Year ranges are inclusive. To avoid overlap between adjacent eras, end one year before the next starts (e.g. Post-Crisis ends 2010, New 52 starts 2011). Leave year fields blank when using folder detection. The <strong className="a-muted">Folder</strong> field is the actual folder name on disk — used for directory suggestions when adding monitored series and for folder detection.
      </p>
      {pub.eras.length === 0 && <div className="a-fs-12 a-faint a-mb-8">No eras defined.</div>}
      {pub.eras.map(era => <EraRow key={era.id} pub={pub} era={era} is={is} onDeleteEra={onDeleteEra} onUpdateEra={onUpdateEra} />)}
      <div className="a-flex a-gap-6 a-mt-8 a-wrap">
        <input style={{ ...is, flex: 2, minWidth: 100 }} placeholder="Era name" value={name} onChange={e => setName(e.target.value)} />
        <input style={{ ...is, width: 64 }} placeholder="From" type="number" value={startYear} onChange={e => setStartYear(e.target.value)} />
        <input style={{ ...is, width: 64 }} placeholder="To" type="number" value={endYear} onChange={e => setEndYear(e.target.value)} />
        <input style={{ ...is, flex: 3, minWidth: 140 }} placeholder="Folder name (e.g. 4. DC Rebirth)" value={folder} onChange={e => setFolder(e.target.value)} />
        <button className="a-accent a-ptr a-fs-11" style={{ padding: '4px 10px', background: 'transparent', border: '1px solid color-mix(in srgb, var(--td-yellow) 27%, transparent)', borderRadius: 4 }}
          onClick={() => {
            onAddEra(pub.id, name, startYear ? parseInt(startYear) : null, endYear ? parseInt(endYear) : null, folder.trim() || null);
            setName(''); setStartYear(''); setEndYear(''); setFolder('');
          }}>
          Add
        </button>
      </div>
    </div>
  );
}

function ImprintEditor({ pub, onAddImprint, onDeleteImprint }) {
  const [pattern, setPattern] = useState('');
  const [name, setName] = useState('');
  const is = { padding: '4px 7px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 4, color: 'var(--om-text)', fontSize: 12 };
  return (
    <div className="a-mb-16">
      <div className="a-fs-11 a-upper a-accent a-mb-8" style={{ letterSpacing: '0.1em' }}>
        Imprints (folder pattern → imprint name)
      </div>
      {pub.imprints.length === 0 && <div className="a-fs-12 a-faint a-mb-8">No imprints defined.</div>}
      {pub.imprints.map(imp => (
        <div key={imp.id} className="a-flex a-ai-c a-gap-8 a-mb-6">
          <span className="a-fs-12 a-muted a-mono">{imp.pattern}</span>
          <span className="a-fs-12 a-text2">→ {imp.name}</span>
          <button
            className="a-err a-ptr a-fs-10 a-ml-auto"
            style={{ padding: '2px 8px', background: 'transparent', border: '1px solid #c0606044', borderRadius: 3 }}
            onClick={() => onDeleteImprint(pub.id, imp.id)}
          >
            ✕
          </button>
        </div>
      ))}
      <div className="a-flex a-gap-6 a-mt-8">
        <input
          style={{ ...is, flex: 1 }}
          placeholder="Folder pattern (e.g. Black Label)"
          value={pattern}
          onChange={e => setPattern(e.target.value)}
        />
        <input style={{ ...is, flex: 1 }} placeholder="Imprint name" value={name} onChange={e => setName(e.target.value)} />
        <button
          className="a-accent a-ptr a-fs-11"
          style={{
            padding: '4px 10px',
            background: 'transparent',
            border: '1px solid color-mix(in srgb, var(--td-yellow) 27%, transparent)',
            borderRadius: 4,
          }}
          onClick={() => {
            onAddImprint(pub.id, pattern, name);
            setPattern('');
            setName('');
          }}
        >
          Add
        </button>
      </div>
    </div>
  );
}

function SkipPatternEditor({ pub, onAdd, onDelete }) {
  const [pattern, setPattern] = useState('');
  const is = { padding: '4px 7px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 4, color: 'var(--om-text)', fontSize: 12 };
  return (
    <div>
      <div className="a-fs-11 a-upper a-accent a-mb-8" style={{ letterSpacing: '0.1em' }}>
        Skip Patterns (folders to exclude from enrichment)
      </div>
      {pub.skip_patterns.length === 0 && <div className="a-fs-12 a-faint a-mb-8">No skip patterns defined.</div>}
      {pub.skip_patterns.map(p => (
        <div key={p.id} className="a-flex a-ai-c a-gap-8 a-mb-6">
          <span className="a-fs-12 a-muted a-mono a-grow">{p.pattern}</span>
          <button
            className="a-err a-ptr a-fs-10"
            style={{ padding: '2px 8px', background: 'transparent', border: '1px solid #c0606044', borderRadius: 3 }}
            onClick={() => onDelete(pub.id, p.id)}
          >
            ✕
          </button>
        </div>
      ))}
      <div className="a-flex a-gap-6 a-mt-8">
        <input
          style={{ ...is, flex: 1 }}
          placeholder="Pattern to skip (e.g. Events and Crossovers)"
          value={pattern}
          onChange={e => setPattern(e.target.value)}
        />
        <button
          className="a-accent a-ptr a-fs-11"
          style={{
            padding: '4px 10px',
            background: 'transparent',
            border: '1px solid color-mix(in srgb, var(--td-yellow) 27%, transparent)',
            borderRadius: 4,
          }}
          onClick={() => {
            onAdd(pub.id, pattern);
            setPattern('');
          }}
        >
          Add
        </button>
      </div>
    </div>
  );
}
