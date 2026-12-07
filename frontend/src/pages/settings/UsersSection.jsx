import { useConfirm } from '../../components/Confirm';
import React, { useState, useEffect } from 'react';
import { useAppSettings } from '../../App';
import UserAccessFields, { accessSummary } from '../../components/UserAccessFields';
// Settings › UsersSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Users Section ────────────────────────────────────────────────
export function UsersSection() {
  const confirm = useConfirm();
  const [users, setUsers]       = useState([]);
  const [loading, setLoading]   = useState(true);
  const [showAdd, setShowAdd]   = useState(false);
  // The kind of user (2026-12-02): Admin; Downloader, a user who may download while downloads are limited (Access
  // Control), on the Comics side and the Books side alike; Reader, a user who may not, and sends requests instead.
  // Stored as the role (admin | user) and the user's "may download" mark, so the roles stay two.
  const settings = useAppSettings();
  const limited = settings.download_manager_admin_only === 'true';
  const kindOf = u => (u.role === 'admin' ? 'admin' : (u.canDownload ?? !!u.can_download) ? 'downloader' : 'reader');
  const asKind = kind => ({ role: kind === 'admin' ? 'admin' : 'user', canDownload: kind === 'downloader' });
  const KINDS = [['reader', 'Reader'], ['downloader', 'Downloader'], ['admin', 'Admin']];
  const kindName = u => KINDS.find(k => k[0] === kindOf(u))[1];
  const [form, setForm]         = useState({ username:'', email:'', password:'', role:'user', canDownload:false });
  const [editId, setEditId]     = useState(null);
  const [editForm, setEditForm] = useState({});
  const [msg, setMsg]           = useState('');

  const load = () => {
    setLoading(true);
    fetch('/api/users').then(r => r.json()).then(d => { setUsers(d); setLoading(false); }).catch(() => setLoading(false));
  };
  useEffect(load, []);

  const createUser = async e => {
    e.preventDefault();
    const res = await fetch('/api/users', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(form) });
    const d   = await res.json();
    if (!res.ok) { setMsg(`Error: ${d.error}`); return; }
    setMsg('User created'); setShowAdd(false); setForm({ username:'', email:'', password:'', role:'user', canDownload:false }); load();
  };

  const saveEdit = async e => {
    e.preventDefault();
    const res = await fetch(`/api/users/${editId}`, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify(editForm) });
    const d   = await res.json();
    if (!res.ok) { setMsg(`Error: ${d.error}`); return; }
    setMsg('Saved'); setEditId(null); setEditForm({}); load();
  };

  const deleteUser = async (id, username) => {
    if (!(await confirm({ message: `Delete user "${username}"? Their read progress will be lost.`, title: 'Delete user?', confirmLabel: 'Delete user', danger: true }))) return;
    await fetch(`/api/users/${id}`, { method: 'DELETE' });
    load();
  };

  const fs = {
    padding: '7px 10px',
    background: 'rgba(255,255,255,0.05)',
    border: '1px solid rgba(255,255,255,0.1)',
    borderRadius: 5,
    color: 'var(--om-text)',
    fontSize: 12,
    width: '100%',
    boxSizing: 'border-box',
  };

  return (
    <section style={{ padding: '32px 40px', maxWidth: 760 }}>
      <div className="a-flex a-ai-c a-jc-b a-mb-20">
        <div>
          <h2 className="a-m0 a-fs-15 a-text">Users</h2>
          <p className="a-fs-13 a-faint" style={{ margin: '4px 0 0' }}>
            Local accounts and Authentik SSO users. Authentik users are created automatically on first login.
          </p>
          <p className="a-fs-13 a-faint" style={{ margin: '6px 0 0', lineHeight: 1.5 }}>
            <strong className="a-text2">Admin</strong>: everything. <strong className="a-text2">Downloader</strong>: reads, and may use
            Downloads for comics and books. <strong className="a-text2">Reader</strong>: reads, and sends requests.{' '}
            {limited
              ? 'Downloads are limited to Admins and Downloaders.'
              : 'Every user may download at present, so Reader and Downloader act the same. To limit downloads, turn on “Limit downloads to admins and Downloaders” under Access Control.'}
          </p>
        </div>
        <button
          onClick={() => setShowAdd(s => !s)}
          className="a-ptr a-fw6 a-fs-12 a-noshrink"
          style={{
            padding: '7px 14px',
            marginLeft: 16,
            background: 'var(--td-yellow)',
            color: 'var(--adm-g1)',
            border: 'none',
            borderRadius: 6,
            whiteSpace: 'nowrap',
          }}
        >
          + Add User
        </button>
      </div>

      {msg && (
        <div className="a-mb-12 a-ok a-fs-12" style={{ padding: '8px 12px', background: 'rgba(100,180,100,0.15)', borderRadius: 5 }}>
          {msg}
        </div>
      )}

      {showAdd && (
        <form
          onSubmit={createUser}
          className="a-mb-20 a-grid a-gap-10"
          style={{
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 8,
            padding: 18,
            gridTemplateColumns: '1fr 1fr',
          }}
        >
          <div>
            <label className="a-fs-11 a-muted a-block a-mb-2">Username *</label>
            <input style={fs} value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))} required />
          </div>
          <div>
            <label className="a-fs-11 a-muted a-block a-mb-2">Email</label>
            <input style={fs} type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
          </div>
          <div>
            <label className="a-fs-11 a-muted a-block a-mb-2">Password *</label>
            <input
              style={fs}
              type="password"
              value={form.password}
              onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
              required
            />
          </div>
          <div>
            <label className="a-fs-11 a-muted a-block a-mb-2" htmlFor="new-user-kind">
              Kind of user
            </label>
            <select id="new-user-kind" style={fs} value={kindOf(form)} onChange={e => setForm(f => ({ ...f, ...asKind(e.target.value) }))}>
              {KINDS.map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="a-flex a-gap-8 a-jc-e a-mt-4" style={{ gridColumn: '1/-1' }}>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="a-text2 a-ptr a-fs-12"
              style={{ padding: '6px 14px', background: 'transparent', border: '1px solid var(--adm-g5)', borderRadius: 5 }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="a-ptr a-fw6 a-fs-12"
              style={{ padding: '6px 14px', background: 'var(--td-yellow)', color: 'var(--adm-g1)', border: 'none', borderRadius: 5 }}
            >
              Create
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="a-faint a-fs-13">Loading…</div>
      ) : (
        <div className="a-flex a-col a-gap-8">
          {users.map(u => (
            <div
              key={u.id}
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.07)',
                borderRadius: 8,
                padding: '12px 16px',
              }}
            >
              {editId === u.id ? (
                <form onSubmit={saveEdit} className="a-grid a-gap-8" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <div>
                    <label className="a-fs-11 a-muted a-block a-mb-2">Username</label>
                    <input
                      style={fs}
                      value={editForm.username || ''}
                      onChange={e => setEditForm(f => ({ ...f, username: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="a-fs-11 a-muted a-block a-mb-2">Email</label>
                    <input
                      style={fs}
                      type="email"
                      value={editForm.email || ''}
                      onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="a-fs-11 a-muted a-block a-mb-2">New Password</label>
                    <input
                      style={fs}
                      type="password"
                      placeholder="leave blank to keep"
                      value={editForm.password || ''}
                      onChange={e => setEditForm(f => ({ ...f, password: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="a-fs-11 a-muted a-block a-mb-2" htmlFor={`user-kind-${u.id}`}>
                      Kind of user
                    </label>
                    <select
                      id={`user-kind-${u.id}`}
                      style={fs}
                      value={kindOf(editForm)}
                      onChange={e => setEditForm(f => ({ ...f, ...asKind(e.target.value) }))}
                    >
                      {KINDS.map(([value, name]) => (
                        <option key={value} value={value}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {/* A side of the app and some Comics libraries, for guests and friends (2026-12-05); admins see everything. */}
                  {/* The Books club's host (2026-12-05; claude/BOOKS_CLUB_PLAN.md): runs the wheel, votes and meetings. Admins always can. */}
                  {kindOf(editForm) !== 'admin' && editForm.clubHost !== undefined && (
                    <label className="a-fs-12 a-text2 a-flex a-ai-c a-gap-6" style={{ gridColumn: '1/-1' }}>
                      <input
                        type="checkbox"
                        checked={!!editForm.clubHost}
                        onChange={e => setEditForm(f => ({ ...f, clubHost: e.target.checked }))}
                      />{' '}
                      Book club host <span className="a-faint">(spins the wheel, holds votes, sets meetings)</span>
                    </label>
                  )}
                  {kindOf(editForm) !== 'admin' && (
                    <UserAccessFields
                      idPrefix={`ua-${u.id}`}
                      fieldStyle={fs}
                      value={editForm.access}
                      onChange={access => setEditForm(f => ({ ...f, access }))}
                    />
                  )}
                  <div className="a-flex a-gap-8 a-jc-e" style={{ gridColumn: '1/-1' }}>
                    <button
                      type="button"
                      onClick={() => setEditId(null)}
                      className="a-text2 a-ptr a-fs-11"
                      style={{ padding: '5px 12px', background: 'transparent', border: '1px solid var(--adm-g5)', borderRadius: 5 }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="a-ptr a-fw6 a-fs-11"
                      style={{
                        padding: '5px 12px',
                        background: 'var(--td-yellow)',
                        color: 'var(--adm-g1)',
                        border: 'none',
                        borderRadius: 5,
                      }}
                    >
                      Save
                    </button>
                  </div>
                </form>
              ) : (
                <div className="a-flex a-ai-c a-gap-12">
                  <div
                    className="a-flex a-ai-c a-jc-c a-fs-13 a-fw7 a-noshrink"
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: '50%',
                      background: u.role === 'admin' ? 'var(--td-yellow)' : kindOf(u) === 'downloader' ? '#2f6f5e' : '#3a5a8a',
                      color: u.role === 'admin' ? 'var(--om-base)' : 'var(--om-text)',
                    }}
                  >
                    {u.username[0].toUpperCase()}
                  </div>
                  <div className="a-grow a-min0">
                    <div className="a-fs-15 a-text a-fw6">
                      {u.username}
                      {u.authentik_id && (
                        <span
                          className="a-ml-8 a-fs-10 a-muted"
                          style={{ background: 'rgba(255,255,255,0.07)', padding: '1px 6px', borderRadius: 3 }}
                        >
                          SSO
                        </span>
                      )}
                    </div>
                    <div className="a-fs-12 a-faint a-mt-0">
                      {u.email || '—'} · {kindName(u)}
                      {u.role !== 'admin' && u.club_host ? ' · Club host' : ''}
                      {u.role !== 'admin' && accessSummary(u.access) ? ` · ${accessSummary(u.access)}` : ''} · last login:{' '}
                      {u.last_login ? new Date(u.last_login).toLocaleDateString() : 'never'}
                    </div>
                  </div>
                  <div className="a-flex a-gap-6">
                    <button
                      onClick={() => {
                        setEditId(u.id);
                        setEditForm({
                          username: u.username,
                          email: u.email || '',
                          role: u.role,
                          canDownload: !!u.can_download,
                          ...(u.club_host !== undefined ? { clubHost: !!u.club_host } : {}),
                          ...(u.access ? { access: { side: u.access.side, comics: u.access.comics, books: u.access.books } } : {}),
                        });
                      }}
                      className="a-text2 a-ptr a-fs-11"
                      style={{ padding: '4px 10px', background: 'transparent', border: '1px solid var(--adm-g5)', borderRadius: 5 }}
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => deleteUser(u.id, u.username)}
                      className="a-err a-ptr a-fs-11"
                      style={{ padding: '4px 10px', background: 'transparent', border: '1px solid rgba(200,60,60,0.4)', borderRadius: 5 }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="a-mt-20 a-fs-12 a-faint" style={{ lineHeight: 1.5 }}>
        Default admin credentials: <code className="a-muted">admin / admin</code> — change immediately after first login. Authentik SSO
        users are created automatically on first login and can be promoted to admin here.
      </p>
    </section>
  );
}
