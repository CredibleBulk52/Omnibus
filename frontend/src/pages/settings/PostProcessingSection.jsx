import { FolderInput } from '../../components/FolderPicker';
import React, { useState, useEffect } from 'react';
import { InfoTip } from '../../App';
import { InventoryDownloadBtn } from './SystemSections';
import { CheckIcon } from './icons';
// Settings › PostProcessingSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Post-Processing Section ──────────────────────────────────────
export const namingExample = template =>
  String(template || '').replace(
    /\$(Series|Issue|Year|Title)/g,
    (_, key) => ({ Series: 'Secret Wars', Issue: '001', Year: '1984', Title: 'The War Begins!' })[key]
  );

export function PostProcessingSection({ compact = false } = {}) {
  const [settings, setSettings] = useState({});
  const [saving, setSaving]     = useState(false);
  const [saved, setSaved]       = useState(false);

  useEffect(() => {
    fetch('/api/settings').then(r => r.json()).then(setSettings);
  }, []);

  const save = async () => {
    setSaving(true);
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  // type 'folder' / 'folder-write': a folder inside the container, with Browse… (FolderPicker; '-write' needs one Omnibus can write to).
  const field = (key, label, type = 'text', hint = '') => (
    <div className="form-group" key={key}>
      <label className="form-label">{label}</label>
      {type.startsWith('folder') ? <FolderInput value={settings[key] || ''} onChange={v => setSettings(s => ({ ...s, [key]: v }))} ariaLabel={label}
        needWrite={type === 'folder-write'} title={label} /> : <input
        className="form-input"
        type={type}
        value={settings[key] || ''}
        onChange={e => setSettings(s => ({ ...s, [key]: e.target.value }))}
        style={type === 'text' && key.includes('format') ? { fontFamily: 'Courier Prime, monospace', fontSize: '0.85rem' } : {}}
      />}
      {hint && <p className="form-hint">{hint}</p>}
    </div>
  );

  return (
    <section className="settings-section" style={{ borderBottom: 'none' }}>
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">
            Post-Processing{' '}
            <InfoTip text="Controls how downloaded files are renamed and organised after download completes. Variables like $Series and $Year are replaced with actual metadata." />
          </h2>
          <p className="settings-section-sub">File naming, folder structure, and automation settings.</p>
        </div>
        <button className="adm-btn adm-btn-primary a-noshrink" onClick={save} disabled={saving} style={{ opacity: saving ? 0.6 : 1 }}>
          {saved ? (
            <>
              <CheckIcon /> Saved
            </>
          ) : saving ? (
            'Saving…'
          ) : (
            'Save Changes'
          )}
        </button>
      </div>

      <div className="settings-two-col">
        <div className="settings-card">
          <div className="settings-card-title">
            File Naming{' '}
            <InfoTip text="Templates for how files and folders are named after download. Variables: $Series (series name), $Issue (zero-padded number), $Year (start year), $Title (issue title)." />
          </div>
          {field('file_format', 'File Format', 'text', 'Variables: $Series $Issue $Year $Title')}
          {field('folder_format', 'Folder Format', 'text', 'Variables: $Series $Year')}
          {compact && (
            <div className="library-name-example">
              <small>Example · Secret Wars #1</small>
              <code>
                {namingExample(settings.folder_format)} / {namingExample(settings.file_format)}.cbz
              </code>
            </div>
          )}
        </div>
        <div className="settings-card">
          <div className="settings-card-title">
            Automation{' '}
            <InfoTip text="Controls how often Omnibus checks Comic Vine for new issues on monitored series. Lower values mean more frequent checks but more API usage." />
          </div>
          {field('cv_poll_interval_days', 'CV Poll Interval', 'number', 'Days between Comic Vine checks for new issues')}
        </div>

        {!compact && (
          <div className="settings-card">
            <div className="settings-card-title">
              Inventory Report{' '}
              <InfoTip
                text="Exports a flat list of monitored series, events, and Top Shelf canon runs grouped by publisher. Useful for feeding to an AI to identify gaps — 'what major X-Men runs am I missing?' etc."
                position="right"
              />
            </div>
            <p className="form-hint a-mt-0 a-mb-12">
              Download a flat list of everything tracked in Omnibus, grouped by publisher. Designed to paste into an AI chat for gap
              analysis.
            </p>
            <div className="a-flex a-gap-10">
              <InventoryDownloadBtn format="md" label="↓ Download Markdown" />
              <InventoryDownloadBtn format="json" label="↓ Download JSON" />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
