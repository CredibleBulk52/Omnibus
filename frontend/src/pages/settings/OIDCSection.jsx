import React, { useState, useEffect } from 'react';
// Settings › OIDCSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── OIDC / SSO Status Section ───────────────────────────────────
export function OIDCSection() {
  const [status, setStatus] = useState(null);
  const [savingHide, setSavingHide] = useState(false);

  useEffect(() => {
    fetch('/api/auth/oidc-status').then(r => r.json()).then(setStatus).catch(() => setStatus({ configured: false }));
  }, []);

  const setHideLocal = async on => {
    setSavingHide(true);
    try {
      const token = localStorage.getItem('omnibus_token');
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ oidc_hide_local_login: on ? 'true' : 'false' }) });
      if (r.ok) setStatus(s => ({ ...s, hide_local_login: on }));
    } finally { setSavingHide(false); }
  };

  const pill = (ok, label) => (
    <span className="a-iflex a-ai-c a-gap-4 a-fs-12" style={{ padding: '3px 10px', borderRadius: 20, background: ok ? 'rgba(76,170,96,0.12)' : 'rgba(180,180,180,0.08)', border: `1px solid ${ok ? 'rgba(76,170,96,0.3)' : 'rgba(255,255,255,0.1)'}`, color: ok ? '#5acc72' : 'color-mix(in srgb, var(--om-text) 40%, var(--om-base))' }}>{ok ? '✓' : '○'} {label}</span>
  );

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">Single Sign-On (OIDC)</h2>
          <p className="settings-section-sub">
            The provider, client and Omnibus address are set in <a href="/settings?group=connections">Settings › Connections › Single sign-on</a>
            and are used from the next sign-in. Compatible with any OIDC provider: Authentik, Keycloak, Authelia, Google and others.
          </p>
        </div>
      </div>

      {!status ? (
        <div className="a-muted a-fs-13">Loading…</div>
      ) : (
        <div className="settings-card" style={{ maxWidth: 480 }}>
          <div className="settings-card-title">SSO Status</div>
          <div className="a-flex a-col a-gap-12">
            <div className="a-flex a-ai-c a-jc-b">
              <span className="a-fs-15 a-text2">SSO configured</span>
              {pill(status.configured, status.configured ? 'Active' : 'Not configured')}
            </div>
            {status.configured && (
              <>
                <div className="a-flex a-ai-c a-jc-b">
                  <span className="a-fs-15 a-text2">Provider base URL</span>
                  <code className="a-fs-12 a-accent a-ovh a-ellip a-nowrap" style={{ maxWidth: 240 }}>{status.base_url}</code>
                </div>
                <div className="a-flex a-ai-c a-jc-b">
                  <span className="a-fs-15 a-text2">Client ID</span>
                  <code className="a-fs-12 a-muted">{status.client_id}</code>
                </div>
                <label className="a-flex a-ai-s a-gap-10 a-ptr a-mt-4">
                  <input type="checkbox" checked={!!status.hide_local_login} disabled={savingHide}
                    onChange={e => setHideLocal(e.target.checked)} className="a-mt-2" />
                  <span>
                    <span className="a-fs-15 a-text2">Show only the SSO button on the login page</span>
                    <span className="a-block a-fs-12 a-muted a-mt-2" style={{ lineHeight: 1.5 }}>
                      Hides the username and password fields. If SSO is ever down, the local sign-in is still at <code>/login?local=1</code>.
                    </span>
                  </span>
                </label>
              </>
            )}
            <p className="a-fs-12 a-muted a-m0" style={{ lineHeight: 1.5 }}>
              {status.configured
                ? 'To change the provider, edit Single sign-on in Settings › Connections.'
                : 'Fill in Single sign-on in Settings › Connections to turn it on.'}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
