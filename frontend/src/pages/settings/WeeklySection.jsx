import React, { useState, useEffect } from 'react';
// Settings › WeeklySection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Weekly Releases Section ──────────────────────────────────────
export function WeeklySection() {
  const [excluded, setExcluded] = useState([]);
  const [newPub, setNewPub]     = useState('');
  const [saving, setSaving]     = useState(false);
  const [saved, setSaved]       = useState(false);

  useEffect(() => {
    fetch('/api/settings').then(r => r.json()).then(s => {
      try { setExcluded(JSON.parse(s.weekly_excluded_publishers || '[]')); } catch {}
    });
  }, []);

  const save = async (list) => {
    setSaving(true);
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekly_excluded_publishers: JSON.stringify(list) }),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  const add = () => {
    const t = newPub.trim();
    if (!t || excluded.some(e => e.toLowerCase() === t.toLowerCase())) return;
    const next = [...excluded, t];
    setExcluded(next);
    setNewPub('');
    save(next);
  };

  const remove = (pub) => {
    const next = excluded.filter(e => e !== pub);
    setExcluded(next);
    save(next);
  };

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">Weekly Releases</h2>
          <p className="settings-section-sub">
            Publishers excluded here are hidden from the weekly releases tab entirely. Useful for filtering out foreign reprint publishers
            (Panini), digital platforms (Webtoon), or any other noisy source that causes false matches.
          </p>
        </div>
        {saved && (
          <span className="a-fs-12 a-accent" style={{ alignSelf: 'flex-start', paddingTop: 6 }}>
            &#10003; Saved
          </span>
        )}
      </div>
      <div style={{ padding: '0 4px' }}>
        <div className="a-fs-12 a-muted a-mb-10">
          Each entry is a case-insensitive substring match against the publisher name. E.g. "Panini" blocks "Panini Comics", "Panini
          Deutschland", etc.
        </div>
        <div className="a-flex a-wrap a-gap-8 a-mb-12">
          {excluded.map(pub => (
            <span
              key={pub}
              className="a-iflex a-ai-c a-gap-6 a-fs-12 a-text"
              style={{ background: 'var(--adm-g2)', border: '1px solid var(--adm-g4)', borderRadius: 20, padding: '4px 10px 4px 12px' }}
            >
              {pub}
              <button
                onClick={() => remove(pub)}
                className="a-ptr a-faint a-fs-13"
                style={{ background: 'none', border: 'none', lineHeight: 1, padding: 0 }}
                title="Remove"
              >
                ×
              </button>
            </span>
          ))}
          {excluded.length === 0 && <span className="a-fs-12 a-faint a-italic">No publishers excluded</span>}
        </div>
        <div className="a-flex a-gap-8 a-ai-c">
          <input
            value={newPub}
            onChange={e => setNewPub(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && add()}
            placeholder="Publisher name or substring…"
            className="a-text a-fs-13"
            style={{ background: 'var(--adm-g2)', border: '1px solid var(--adm-g4)', borderRadius: 6, padding: '7px 12px', width: 260 }}
          />
          <button
            onClick={add}
            disabled={!newPub.trim() || saving}
            className="a-fs-13 a-ptr a-fw6"
            style={{
              background: 'var(--td-yellow)',
              border: 'none',
              borderRadius: 6,
              color: 'var(--adm-g0)',
              padding: '7px 16px',
              opacity: !newPub.trim() || saving ? 0.5 : 1,
            }}
          >
            Add
          </button>
        </div>
      </div>
    </section>
  );
}
