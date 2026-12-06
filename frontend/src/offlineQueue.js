import { useSyncExternalStore } from 'react';

// ─── Saving for offline in the background (2026-12-06; user: "does navigation to another page or closing the manage menu
// stop the save?" … "yes", build it) ───
// One queue for the whole app, both sides: a save started from a Manage menu, the book club or the book page keeps going
// when the menu closes or the page changes; only closing or reloading the tab stops it (the browser is asked to warn
// first). One job runs at a time; the others wait their turn. The corner chip (OfflineSaveChip.jsx) shows it.
// A job: { key, label, run(ctl) } → its run gets ctl = { set(patch), stopped(), signal } and returns { note }.
// Its state: { key, label, status: queued | running | done | stopped | failed, done, total, current, bytes, note, at }.
let jobs = [];
const listeners = new Set();
const runs = new Map();       // key → { run, ctl }
let running = false;

const emit = () => { jobs = [...jobs]; for (const f of listeners) f(); };
const patch = (key, p) => { jobs = jobs.map(j => (j.key === key ? { ...j, ...p } : j)); emit(); };

export function subscribe(f) { listeners.add(f); return () => listeners.delete(f); }
export const getJobs = () => jobs;
export function useOfflineJobs() { return useSyncExternalStore(subscribe, getJobs, getJobs); }
export const jobFor = (list, key) => list.find(j => j.key === key && (j.status === 'queued' || j.status === 'running')) || null;
export const lastJob = (list, key) => [...list].reverse().find(j => j.key === key) || null;

// Queue a save. The same key queued or running already: nothing new. → the job's state
export function enqueue({ key, label, run }) {
  const active = jobFor(jobs, key);
  if (active) return active;
  jobs = [...jobs.filter(j => j.key !== key), { key, label, status: 'queued', done: 0, total: 0, current: '', bytes: 0, note: '', at: Date.now() }];
  const controller = new AbortController();
  runs.set(key, { run, ctl: { set: p => patch(key, p), stopped: () => controller.signal.aborted, signal: controller.signal }, controller });
  emit();
  next();
  return jobs.at(-1);
}
export function stop(key) {
  const r = runs.get(key);
  if (!r) return;
  r.controller.abort();
  const j = jobs.find(x => x.key === key);
  if (j?.status === 'queued') { runs.delete(key); patch(key, { status: 'stopped', note: 'Stopped before it started.' }); }
}
export function dismiss(key) { jobs = jobs.filter(j => j.key !== key || j.status === 'queued' || j.status === 'running'); emit(); }
export const busy = () => jobs.some(j => j.status === 'queued' || j.status === 'running');

async function next() {
  if (running) return;
  const job = jobs.find(j => j.status === 'queued');
  if (!job) return;
  const r = runs.get(job.key);
  if (!r) return;
  running = true;
  patch(job.key, { status: 'running' });
  try {
    const out = await r.run(r.ctl);
    patch(job.key, { status: r.ctl.stopped() ? 'stopped' : 'done', note: out?.note || '', current: '' });
  } catch (e) {
    patch(job.key, { status: r.ctl.stopped() || e?.name === 'AbortError' ? 'stopped' : 'failed', note: e?.name === 'AbortError' ? 'Stopped.' : (e?.message || 'It could not be saved.'), current: '' });
  } finally {
    runs.delete(job.key);
    running = false;
    next();
  }
}

// Closing or reloading the tab while saving: the browser asks first.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', e => { if (busy()) { e.preventDefault(); e.returnValue = ''; } });
}

// For tests.
export function _reset() { for (const r of runs.values()) r.controller.abort(); runs.clear(); jobs = []; running = false; emit(); }
