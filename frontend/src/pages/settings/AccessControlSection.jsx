import React, { useState, useEffect } from 'react';
// Settings › AccessControlSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Access Control Section ───────────────────────────────────────
export function AccessControlSection() {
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

  const toggle = (key) => setSettings(s => ({ ...s, [key]: s[key] === 'true' ? 'false' : 'true' }));

  const Toggle = ({ settingKey, label, hint }) => (
    <div className="a-flex a-ai-s a-jc-b a-gap-16" style={{ padding: '12px 0', borderBottom: '1px solid var(--adm-g2)' }}>
      <div>
        <div className="a-fs-13 a-text a-fw5 a-mb-2">{label}</div>
        {hint && (
          <div className="a-fs-12 a-faint" style={{ lineHeight: 1.5 }}>
            {hint}
          </div>
        )}
      </div>
      <button
        onClick={() => toggle(settingKey)}
        className="a-noshrink a-ptr a-rel"
        style={{
          width: 40,
          height: 22,
          borderRadius: 11,
          border: 'none',
          background: settings[settingKey] === 'true' ? 'var(--td-yellow)' : 'color-mix(in srgb, var(--om-base) 90%, white)',
          transition: 'background 0.2s',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: settings[settingKey] === 'true' ? 20 : 3,
            width: 16,
            height: 16,
            borderRadius: '50%',
            background: 'var(--om-text)',
            transition: 'left 0.2s',
          }}
        />
      </button>
    </div>
  );

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">Access Control</h2>
          <p className="settings-section-sub">Control which features are visible, and to whom.</p>
        </div>
        <button className="adm-btn adm-btn-primary a-noshrink" onClick={save} disabled={saving} style={{ opacity: saving ? 0.6 : 1 }}>
          {saved ? <>&#10003; Saved</> : saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
      <div style={{ padding: '0 4px' }}>
        <Toggle
          settingKey="download_manager_admin_only"
          label="Limit downloads to admins and Downloaders"
          hint="When on, only admins and the users marked Downloader in People may use Downloads, for comics and for books. Other users see no Downloads page and send requests instead. When off, every user may download."
        />
      </div>
    </section>
  );
}
