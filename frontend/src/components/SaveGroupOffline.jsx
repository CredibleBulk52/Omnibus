import React, { useEffect, useRef, useState } from 'react';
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
// issue so the Offline page shows the group in its reading order.
export default function SaveGroupOffline({ issues, what = 'this list', className = 'order-editor-button', group = null }) {
  const confirm = useConfirm();
  const [saved, setSaved] = useState(null);        // ids saved on this device, of these issues
  const [progress, setProgress] = useState(null);  // { done, total }
  const [note, setNote] = useState('');
  const stop = useRef(false);
  const ids = (issues || []).map(i => String(i.id)).filter(Boolean);
  const key = ids.join(',');
  useEffect(() => {
    let live = true;
    if (!isOfflineSupported() || !ids.length) return undefined;
    listOfflineComics().then(list => { if (live) { const have = new Set(list.map(c => String(c.bookId))); setSaved(ids.filter(id => have.has(id))); } }, () => {});
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stop.current = true; }, []);
  if (!isOfflineSupported() || !ids.length) return null;
  const all = saved && saved.length >= ids.length;

  async function save() {
    if (progress) { stop.current = true; return; }
    const left = ids.length - (saved?.length || 0);
    if (!await confirm({ title: `Save ${what} on this device?`, confirmLabel: `Save ${left} issue${left === 1 ? '' : 's'}`,
      message: `${left} issue${left === 1 ? '' : 's'} the library has will be saved for reading with no connection (about 20–60 MB each).`
        + (saved?.length ? ` ${saved.length} already saved stay as they are.` : '') + ' Issues added later are not saved on their own.' })) return;
    stop.current = false; setNote('');
    setProgress({ done: 0, total: left });
    const r = await saveIssues(issues, { onProgress: p => setProgress(p), stopped: () => stop.current });
    if (group) await tagOfflineGroup(group, ids).catch(() => {});
    setProgress(null);
    const list = await listOfflineComics(); const have = new Set(list.map(c => String(c.bookId)));
    setSaved(ids.filter(id => have.has(id)));
    setNote([r.saved && `${r.saved} saved`, r.failed && `${r.failed} could not be saved`, r.left && `${r.left} left (stopped)`].filter(Boolean).join(' · '));
  }
  async function remove() {
    if (!await confirm({ title: `Remove ${what} from this device?`, message: `${saved.length} saved issue${saved.length === 1 ? '' : 's'} will no longer open offline. The library keeps them.`, confirmLabel: 'Remove', danger: true })) return;
    for (const id of saved) await removeOfflineComic(id);
    setSaved([]); setNote('Removed from this device');
  }
  const label = progress ? `Saving ${Math.min(progress.done + 1, progress.total)} of ${progress.total}… (stop)`
    : all ? `✓ On this device (${ids.length})` : saved?.length ? `⤓ Save offline (${saved.length}/${ids.length} saved)` : `⤓ Save offline (${ids.length})`;
  return <>
    <button type="button" className={className} onClick={all && !progress ? remove : save} aria-live="polite"
      title={all ? 'Saved for reading with no connection. Click to remove from this device.' : 'Save every issue the library has, for reading with no connection'}>{label}</button>
    {note && <span className="order-offline-note" role="status">{note}</span>}
  </>;
}
