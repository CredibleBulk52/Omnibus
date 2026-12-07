import { useConfirm } from '../../components/Confirm';
import React, { useState } from 'react';
// Settings › SystemSections (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

export function InventoryDownloadBtn({ format, label }) {
  const [loading, setLoading] = React.useState(false);
  const download = async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/reports/inventory?format=${format}`);
      if (!r.ok) throw new Error(`Server error: ${r.status}`);
      const blob = await r.blob();
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      const today = new Date().toISOString().slice(0, 10);
      a.href     = url;
      a.download = `omnibus-inventory-${today}.${format === 'json' ? 'json' : 'md'}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      alert(`Download failed: ${e.message}`);
    }
    setLoading(false);
  };
  return (
    <button
      className="adm-btn a-fs-13"
      onClick={download}
      disabled={loading}
    >
      {loading ? '⏳ Generating…' : label}
    </button>
  );
}

// ─── Restart (System group) ───────────────────────────────────────
// Backend cancels active downloads, responds 202, then exits; Docker's restart
// policy brings it back. The connection drop is expected.
export function RestartSection() {
  const confirm = useConfirm();
  const [restarting, setRestarting] = useState(false);
  const restart = async () => {
    if (!(await confirm({ message: 'Restart Omnibus? Any in-progress downloads will be cancelled. The page will be unreachable for a few seconds.', title: 'Restart Omnibus?', confirmLabel: 'Restart', danger: true }))) return;
    setRestarting(true);
    try { await fetch('/api/admin/restart', { method: 'POST' }); } catch {}
  };
  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">Restart</h2>
          <p className="settings-section-sub">Restart the Omnibus container. Active downloads are cancelled; the page is unreachable for a few seconds.</p>
        </div>
        <button className="adm-btn a-noshrink a-err" onClick={restart} disabled={restarting}
          style={{ opacity: restarting ? 0.6 : 1, borderColor: 'color-mix(in srgb, color-mix(in srgb, var(--td-red) 75%, white) 30%, transparent)' }}>
          {restarting ? '⏳ Restarting… reload in a few seconds' : '↻ Restart App'}
        </button>
      </div>
    </section>
  );
}
