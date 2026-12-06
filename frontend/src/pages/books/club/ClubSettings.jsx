import React, { useState } from 'react';
import { clubSend } from './clubCore';

// ─── Club settings and adding a member (hosts; 2026-12-05: shared by the Books and Comics club pages) ───
export default function ClubSettings({ club, onSaved, onClose }) {
  const [form, setForm] = useState(club);
  const [error, setError] = useState('');
  async function save(e) {
    e.preventDefault(); setError('');
    try { await clubSend('/api/bookshelf/club/settings', { name: form.name, place: form.place, poolLimit: form.poolLimit == null ? null : Number(form.poolLimit), method: form.method, plan: !!form.plan, weighting: form.weighting || 'equal', voteSettle: form.voteSettle || 'top' }, 'PUT'); onSaved(); }
    catch (e2) { setError(e2.message); }
  }
  return <div className="bkc-settings-wrap">
    <form className="bkc-panel bkc-settings bkc-form" onSubmit={save} aria-label="Club settings">
      <p className="bkr-kicker">Club settings</p>
      <label className="bkc-field"><span>Club name</span><input value={form.name} maxLength={80} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></label>
      <label className="bkc-field"><span>Where you meet <small>(your Discord link)</small></span><input value={form.place} maxLength={500} placeholder="https://discord.gg/…" onChange={e => setForm(f => ({ ...f, place: e.target.value }))} /></label>
      <div className="bkc-field"><span>Books each member may have in the pool</span>
        <span className="bkc-limit">{form.poolLimit != null && <input type="number" min={1} max={20} value={form.poolLimit} aria-label="Books each member may have in the pool" onChange={e => setForm(f => ({ ...f, poolLimit: e.target.value }))} />}
          <label className="bkc-check-inline"><input type="checkbox" checked={form.poolLimit == null} onChange={e => setForm(f => ({ ...f, poolLimit: e.target.checked ? null : 3 }))} /> No limit</label></span></div>
      <label className="bkc-field"><span>Choose books with</span><select value={form.method} onChange={e => setForm(f => ({ ...f, method: e.target.value }))}><option value="wheel">The wheel</option><option value="vote">A vote</option></select></label>
      <label className="bkc-field"><span>The wheel’s slices <small>(the host can change it for each spin)</small></span><select value={form.weighting || 'equal'} onChange={e => setForm(f => ({ ...f, weighting: e.target.value }))}>
        <option value="equal">Equal</option><option value="fair">A fair share per member</option><option value="seconds">Bigger with each second (members can second books)</option></select></label>
      <label className="bkc-field"><span>When a vote closes</span><select value={form.voteSettle || 'top'} onChange={e => setForm(f => ({ ...f, voteSettle: e.target.value }))}>
        <option value="top">The most votes wins</option><option value="wheel">A wheel sized by the votes chooses</option></select></label>
      <label className="bkc-check"><input type="checkbox" checked={!!form.plan} onChange={e => setForm(f => ({ ...f, plan: e.target.checked }))} />
        <span>Reading plan <small>Each member sees how many minutes a day finish the book by the meeting.</small></span></label>
      <p className="bks-note">Hosts: admins, and members marked Club host in Settings › People.</p>
      {error && <p className="bks-dialog-error" role="alert">{error}</p>}
      <p className="bkc-dialog-actions"><button type="submit" className="bks-btn bks-btn-primary">Save</button><button type="button" className="bks-btn" onClick={onClose}>Cancel</button></p>
    </form>
  </div>;
}

export function AddMember({ others, onAdd }) {
  const [pick, setPick] = useState('');
  if (!others.length) return <p className="bks-note">Everyone who uses the Books side is in the club.</p>;
  return <form className="bkc-add" onSubmit={e => { e.preventDefault(); if (pick) { onAdd(pick); setPick(''); } }}>
    <label className="bkc-field"><span>Add a member</span><select value={pick} onChange={e => setPick(e.target.value)}>
      <option value="">Choose someone…</option>{others.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
    <button type="submit" className="bks-btn" disabled={!pick}>Add</button>
  </form>;
}

