import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useOfflineJobs, stop, dismiss } from '../offlineQueue';
import './offlineSaveChip.css';

// ─── The background save, in the corner (2026-12-06; offlineQueue.js) ───
// What is saving now ("Saving Saga · 4 of 12") with Stop, how many wait their turn, and, for a few seconds after, how it
// went. On both sides, above the mini player. side: 'comics' or 'books' (where its link goes).
const bytes = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n ? `${Math.max(1, Math.round(n / 1e3))} kB` : '');
export default function OfflineSaveChip({ side = 'comics' }) {
  const jobs = useOfflineJobs();
  const now = jobs.find(j => j.status === 'running') || jobs.find(j => j.status === 'queued');
  const waiting = jobs.filter(j => j.status === 'queued' && j !== now).length;
  const ended = !now ? [...jobs].reverse().find(j => ['done', 'stopped', 'failed'].includes(j.status)) : null;
  useEffect(() => {
    if (!ended) return undefined;
    const t = setTimeout(() => dismiss(ended.key), 8000);
    return () => clearTimeout(t);
  }, [ended?.key, ended?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const job = now || ended;
  if (!job) return null;
  const where = side === 'books' ? '/books/offline' : '/offline';
  const count = job.total > 1 ? ` · ${Math.min(job.done + (job.status === 'running' ? 1 : 0), job.total)} of ${job.total}` : '';
  return <div className={`offline-chip offline-chip--${side}${job.status === 'failed' ? ' is-failed' : ''}`} role="status" aria-live="polite">
    <span className="offline-chip-icon" aria-hidden="true">{now ? '⤓' : job.status === 'done' ? '✓' : '!'}</span>
    <span className="offline-chip-text">
      <strong>{now ? (job.status === 'queued' ? 'Waiting to save ' : 'Saving ') : job.status === 'done' ? 'Saved ' : job.status === 'stopped' ? 'Stopped saving ' : 'Could not save '}{job.label}{now ? count : ''}</strong>
      <small>{now ? [job.current, job.bytes ? bytes(job.bytes) : '', waiting ? `${waiting} more waiting` : ''].filter(Boolean).join(' · ') || 'Keep this tab open'
        : job.note || ''}</small>
    </span>
    {now ? <button type="button" className="offline-chip-btn" onClick={() => stop(job.key)}>Stop</button>
      : <><Link className="offline-chip-btn" to={where}>View</Link>
        <button type="button" className="offline-chip-x" aria-label="Dismiss" onClick={() => dismiss(job.key)}>×</button></>}
  </div>;
}

// The queue on the Offline and On this device pages: everything saving or waiting, each with Stop.
export function OfflineQueueList() {
  const jobs = useOfflineJobs().filter(j => j.status === 'running' || j.status === 'queued');
  if (!jobs.length) return null;
  return <section className="offline-queue" aria-label="Saving now">
    <h2>Saving now</h2>
    <ul>{jobs.map(j => <li key={j.key}>
      <span><strong>{j.label}</strong> <small>{j.status === 'queued' ? 'waiting its turn' : [j.total > 1 ? `${Math.min(j.done + 1, j.total)} of ${j.total}` : '', j.current, j.bytes ? bytes(j.bytes) : ''].filter(Boolean).join(' · ') || 'starting'}</small></span>
      <button type="button" className="offline-chip-btn" onClick={() => stop(j.key)}>Stop</button>
    </li>)}</ul>
  </section>;
}
