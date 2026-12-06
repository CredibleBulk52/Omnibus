import React, { useEffect, useState } from 'react';
import { enqueue, stop, useOfflineJobs, jobFor, lastJob } from '../../../offlineQueue';
import { useConfirm } from '../../../components/Confirm';
import { fileSize } from '../booksApi';
import { saveForOffline } from './offlineSave';
import { savedMeta, offlineSupported } from './offlineBooks';
import { audioOfflineSupported, saveAudioOffline, savedAudio, removeAudio, whyAudioUnsupported } from '../../../audio/offlineAudio';
import { AUDIO } from './ListenButton';

// ─── Saving books and audiobooks on this device, in groups (2026-12-06; user: book series, audiobooks, the book club's
// current book; "Everything, one time") ───
export const READABLE = ['epub', 'azw3', 'mobi', 'pdf'];
const fmts = b => (b?.formats || []).map(f => String(f).toLowerCase());
export const hasEbook = b => fmts(b).some(f => READABLE.includes(f));
export const hasAudio = b => fmts(b).some(f => AUDIO.includes(f));

// An audiobook on this device: whether it is saved, and saving it in the app's queue (offlineQueue.js: it keeps going
// when the menu closes or the page changes). → { supported, saved, job, save, remove, stop }
export function useAudioSave(bookId, title = '') {
  const jobs = useOfflineJobs();
  const key = 'audio:' + bookId, job = jobFor(jobs, key), last = lastJob(jobs, key);
  const finished = last && !job ? last.at + ':' + last.status : '';
  const [saved, setSaved] = useState(null);
  const supported = audioOfflineSupported();
  useEffect(() => {
    let live = true;
    if (supported && bookId) savedAudio(bookId).then(m => { if (live) setSaved(m); }, () => {});
    return () => { live = false; };
  }, [bookId, supported, finished]);
  function save() {
    enqueue({ key, label: title || 'Audiobook', run: async ctl => {
      ctl.set({ total: 1 });
      try { const m = await saveAudioOffline(bookId, { signal: ctl.signal, onProgress: p => ctl.set({ current: `part ${p.part} of ${p.parts}`, bytes: p.bytes }) }); ctl.set({ done: 1 }); return { note: `Saved · ${fileSize(m.size)}` }; }
      catch (e) { await removeAudio(bookId); throw e; }
    } });
  }
  async function remove() { await removeAudio(bookId); setSaved(null); }
  return { supported, saved, job, error: last?.status === 'failed' ? last.note : '', save, remove, stop: () => stop(key), why: whyAudioUnsupported() };
}
export const audioProgressText = j => (j?.status === 'queued' ? 'Waiting to save…' : j?.current ? `Saving ${j.current} · ${fileSize(j.bytes || 0)}` : 'Saving…');

// The audiobook's button (the book page's Manage menu). size: the copy's size, for the question.
export function SaveAudioButton({ bookId, title, size = 0, className }) {
  const confirm = useConfirm();
  const a = useAudioSave(bookId, title);
  if (!a.supported) return null;
  async function click() {
    if (a.job) { a.stop(); return; }
    if (a.saved) {
      if (await confirm({ title: 'Remove the audiobook from this device?', message: `“${title}” stays in the library; only the copy saved in this browser goes. Your place is kept on the server.`, confirmLabel: 'Remove', danger: true })) await a.remove();
      return;
    }
    if (await confirm({ title: 'Save the audiobook on this device?', confirmLabel: 'Save audiobook',
      message: `“${title}”${size ? ` is ${fileSize(size)}` : ' may be several hundred MB'}. It then plays here with no connection; your place is sent when you are back online. It saves in the background while you use the app; keep this tab open until it finishes.` })) a.save();
  }
  return <>
    <button type="button" className={className} onClick={click} aria-live="polite">
      {a.job ? `${audioProgressText(a.job)} (stop)` : a.saved ? '✕ Remove audiobook from this device' : '⤓ Save audiobook on this device'}</button>
    {a.error && <span className="bks-muted" role="status">{a.error}</span>}
  </>;
}

// Several books on this device, one after another: their ebooks (and audiobooks when asked). Books already saved are
// left as they are. → { ebooks, audiobooks, failed, stopped }
export async function saveBooks(books, { ebooks = true, audiobooks = false, onProgress, stopped = () => false, signal } = {}) {
  const out = { ebooks: 0, audiobooks: 0, failed: 0, stopped: false, error: '' };
  const jobs = [];
  for (const b of books) {
    if (ebooks && hasEbook(b) && offlineSupported() && !await savedMeta(b.id).catch(() => null)) jobs.push(['ebook', b]);
    if (audiobooks && hasAudio(b) && audioOfflineSupported() && !await savedAudio(b.id).catch(() => null)) jobs.push(['audio', b]);
  }
  for (const [k, [kind, b]] of jobs.entries()) {
    if (stopped()) { out.stopped = true; break; }
    onProgress?.({ done: k, total: jobs.length, title: b.title, kind });
    try {
      if (kind === 'ebook') { await saveForOffline(b.id); out.ebooks++; }
      else { await saveAudioOffline(b.id, { signal, onProgress: p => onProgress?.({ done: k, total: jobs.length, title: b.title, kind, part: p }) }); out.audiobooks++; }
    } catch (e) { if (e.name === 'AbortError') { await removeAudio(b.id); out.stopped = true; break; } out.failed++; out.error ||= e.message; }
  }
  return { ...out, total: jobs.length };
}
const summary = r => [r.ebooks && `${r.ebooks} ebook${r.ebooks === 1 ? '' : 's'} saved`, r.audiobooks && `${r.audiobooks} audiobook${r.audiobooks === 1 ? '' : 's'} saved`,
  r.failed && `${r.failed} could not be saved${r.error ? ` (${r.error})` : ''}`, r.stopped && 'stopped', !r.total && 'Already on this device'].filter(Boolean).join(' · ');

// A group's button: a book series (its ebooks), the book club's current book (its ebook and audiobook). It saves in the
// app's queue (offlineQueue.js).
export function SaveBooksButton({ books, what, ebooks = true, audiobooks = false, className = 'bks-btn', label = null }) {
  const confirm = useConfirm();
  const jobs = useOfflineJobs();
  const list = (books || []).filter(b => (ebooks && hasEbook(b)) || (audiobooks && hasAudio(b)));
  const key = 'books:' + (ebooks ? 'e' : '') + (audiobooks ? 'a' : '') + ':' + list.map(b => b.id).join(',');
  const job = jobFor(jobs, key), last = lastJob(jobs, key);
  if (!list.length || (!offlineSupported() && !audioOfflineSupported())) return null;
  async function click() {
    if (job) { stop(key); return; }
    const e = ebooks ? list.filter(hasEbook).length : 0, a = audiobooks ? list.filter(hasAudio).length : 0;
    if (!await confirm({ title: `Save ${what} on this device?`, confirmLabel: 'Save',
      message: [e && `${e} ebook${e === 1 ? '' : 's'}`, a && `${a} audiobook${a === 1 ? '' : 's'} (often several hundred MB each)`].filter(Boolean).join(' and ')
        + ' will be saved for use with no connection. Any already saved stay as they are. It saves in the background while you use the app; keep this tab open until it finishes.' })) return;
    const copy = [...list];
    enqueue({ key, label: what === 'this series' && copy[0]?.series?.name ? copy[0].series.name : what.replace(/^this /, '').replace(/^the club's/, "The club's"), run: async ctl => {
      const r = await saveBooks(copy, { ebooks, audiobooks, stopped: ctl.stopped, signal: ctl.signal,
        onProgress: p => ctl.set({ done: p.done, total: p.total, current: p.title + (p.part ? ` · part ${p.part.part} of ${p.part.parts}` : ''), bytes: p.part?.bytes || 0 }) });
      ctl.set({ done: r.ebooks + r.audiobooks + r.failed, total: r.total });
      return { note: summary(r) };
    } });
  }
  const text = job ? (job.status === 'queued' ? 'Waiting to save… (stop)' : job.total ? `Saving ${Math.min(job.done + 1, job.total)} of ${job.total}… (stop)` : 'Checking…')
    : label || `⤓ Save ${what} offline`;
  return <>
    <button type="button" className={className} onClick={click} aria-live="polite">{text}</button>
    {!job && last?.note && <span className="bks-muted bks-save-note" role="status">{last.note}</span>}
  </>;
}
