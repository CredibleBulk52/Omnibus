import React, { useEffect, useState } from 'react';
import { enqueue, stop, useOfflineJobs, jobFor, lastJob } from '../offlineQueue';
import { useConfirm } from './Confirm';
import { isOfflineSupported, listOfflineComics, saveComicOffline, removeOfflineComic, tagOfflineGroup } from '../offlineStorage';

// ─── Save a whole group on this device (2026-12-06; user: "for comics, can we set up a function to save series, reading
// lists, essential events, and runs"; "Everything, one time") ───
// The issues the library has of a series, a reading list (essentials too), an event or a run, saved for offline reading
// as they are now, one after another (the issue-by-issue save, offlineStorage.js). Issues already saved are left as
// they are. A snapshot: issues added to the group later are not saved on their own.
// issues: [{ id (the library book id), title, seriesTitle, issueNumber, pageCount? }] in reading order.
export async function saveIssues(issues, { onProgress, stopped = () => false } = {}) {
  const have = new Set((await listOfflineComics()).map(c => String(c.bookId)));
  const todo = issues.filter(i => i?.id && !have.has(String(i.id)));
  let done = 0, failed = 0;
  try { await navigator.storage?.persist?.(); } catch { /* the browser decides */ }
  for (const issue of todo) {
    if (stopped()) break;
    onProgress?.({ done, total: todo.length, title: issue.title });
    try {
      let pageCount = issue.pageCount || null;
      if (!pageCount) { const r = await fetch(`/api/books/${issue.id}/pages`); pageCount = (await r.json()).count; }
      if (!pageCount) throw new Error('No pages');
      await saveComicOffline(issue.id, { title: issue.title, seriesTitle: issue.seriesTitle || '', issueNumber: issue.issueNumber ?? null, pageCount });
      done++;
    } catch { failed++; }
  }
  return { saved: done, failed, already: issues.length - todo.length, left: todo.length - done - failed };
}

// A reading order's issues (events, runs, lists: scanned_book_id when the library has it) as issues to save: the owned
// ones, once each, in order.
export function offlineIssues(items) {
  const seen = new Set(), out = [];
  for (const i of items || []) {
    const id = i?.scanned_book_id;
    if (!id || seen.has(String(id))) continue;
    seen.add(String(id));
    const series = i.series_name || i.seriesName || '';
    out.push({ id, title: i.title || (series ? `${series} #${i.issue_number ?? ''}`.trim() : `#${i.issue_number ?? ''}`), seriesTitle: series, issueNumber: i.issue_number ?? null });
  }
  return out;
}

// what: "this series", "this list", "this event", "this run". group: { key, title, kind, link }, kept with each saved
// issue so the Offline page shows the group in its reading order. The save runs in the app's queue (offlineQueue.js): it
// keeps going when the menu closes or the page changes.
export default function SaveGroupOffline({ issues, what = 'this list', className = 'order-editor-button', group = null }) {
  const confirm = useConfirm();
  const jobs = useOfflineJobs();
  const [saved, setSaved] = useState(null);        // ids saved on this device, of these issues
  const ids = (issues || []).map(i => String(i.id)).filter(Boolean);
  const idKey = ids.join(',');
  const key = 'comics:' + (group?.key || idKey);
  const job = jobFor(jobs, key), last = lastJob(jobs, key);
  const finished = last && !job ? last.at + ':' + last.status : '';
  useEffect(() => {
    let live = true;
    if (!isOfflineSupported() || !ids.length) return undefined;
    listOfflineComics().then(list => { if (live) { const have = new Set(list.map(c => String(c.bookId))); setSaved(ids.filter(id => have.has(id))); } }, () => {});
    return () => { live = false; };
  }, [idKey, finished]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!isOfflineSupported() || !ids.length) return null;
  const all = saved && saved.length >= ids.length;

  async function save() {
    if (job) { stop(key); return; }
    const left = ids.length - (saved?.length || 0);
    if (!await confirm({ title: `Save ${what} on this device?`, confirmLabel: `Save ${left} issue${left === 1 ? '' : 's'}`,
      message: `${left} issue${left === 1 ? '' : 's'} the library has will be saved for reading with no connection (about 20–60 MB each).`
        + (saved?.length ? ` ${saved.length} already saved stay as they are.` : '') + ' Issues added later are not saved on their own.'
        + ' It carries on in the background while you use the app; keep this tab open until it finishes.' })) return;
    const list = [...issues];
    enqueue({ key, label: group?.title || what, run: async ctl => {
      ctl.set({ total: left });
      const r = await saveIssues(list, { onProgress: p => ctl.set({ done: p.done, total: p.total, current: p.title || '' }), stopped: ctl.stopped });
      ctl.set({ done: r.saved + r.failed });
      if (group) await tagOfflineGroup(group, list.map(i => String(i.id))).catch(() => {});
      return { note: [r.saved && `${r.saved} saved`, r.failed && `${r.failed} could not be saved`, r.left && `${r.left} left`, !r.saved && !r.failed && !r.left && 'Already on this device'].filter(Boolean).join(' · ') };
    } });
  }
  async function remove() {
    if (!await confirm({ title: `Remove ${what} from this device?`, message: `${saved.length} saved issue${saved.length === 1 ? '' : 's'} will no longer open offline. The library keeps them.`, confirmLabel: 'Remove', danger: true })) return;
    for (const id of saved) await removeOfflineComic(id);
    setSaved([]);
  }
  const label = job ? (job.status === 'queued' ? 'Waiting to save… (stop)' : `Saving ${Math.min(job.done + 1, job.total || 1)} of ${job.total || '…'}… (stop)`)
    : all ? `✓ On this device (${ids.length})` : saved?.length ? `⤓ Save offline (${saved.length}/${ids.length} saved)` : `⤓ Save offline (${ids.length})`;
  return <button type="button" className={className} onClick={all && !job ? remove : save} aria-live="polite"
    title={all ? 'Saved for reading with no connection. Click to remove from this device.' : 'Save every issue the library has, for reading with no connection'}>{label}</button>;
}
