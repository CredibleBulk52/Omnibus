import React, { useEffect, useRef, useState } from 'react';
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

// An audiobook on this device: whether it is saved, and saving it with its progress. → { supported, saved, progress,
// save, remove, stop } (progress: { part, parts, bytes } while saving).
export function useAudioSave(bookId) {
  const [saved, setSaved] = useState(null), [progress, setProgress] = useState(null), [error, setError] = useState('');
  const ctl = useRef(null);
  const supported = audioOfflineSupported();
  useEffect(() => {
    let live = true;
    if (supported && bookId) savedAudio(bookId).then(m => { if (live) setSaved(m); }, () => {});
    return () => { live = false; };
  }, [bookId, supported]);
  useEffect(() => () => ctl.current?.abort(), []);
  async function save() {
    setError(''); ctl.current = new AbortController();
    setProgress({ part: 0, parts: 0, bytes: 0 });
    try { setSaved(await saveAudioOffline(bookId, { onProgress: setProgress, signal: ctl.current.signal })); }
    catch (e) { await removeAudio(bookId); setError(e.name === 'AbortError' ? 'Stopped.' : e.message); }
    setProgress(null); ctl.current = null;
  }
  async function remove() { await removeAudio(bookId); setSaved(null); }
  return { supported, saved, progress, error, save, remove, stop: () => ctl.current?.abort(), why: whyAudioUnsupported() };
}
export const audioProgressText = p => (p?.parts ? `Saving part ${p.part} of ${p.parts} · ${fileSize(p.bytes)}` : 'Saving…');

// The audiobook's button (the book page's Manage menu, the player). size: the copy's size, for the question.
export function SaveAudioButton({ bookId, title, size = 0, className }) {
  const confirm = useConfirm();
  const a = useAudioSave(bookId);
  if (!a.supported) return null;
  async function click() {
    if (a.progress) { a.stop(); return; }
    if (a.saved) {
      if (await confirm({ title: 'Remove the audiobook from this device?', message: `“${title}” stays in the library; only the copy saved in this browser goes. Your place is kept on the server.`, confirmLabel: 'Remove', danger: true })) await a.remove();
      return;
    }
    if (await confirm({ title: 'Save the audiobook on this device?', confirmLabel: 'Save audiobook',
      message: `“${title}”${size ? ` is ${fileSize(size)}` : ' may be several hundred MB'}. It then plays here with no connection; your place is sent when you are back online. Keep this page open while it saves.` })) a.save();
  }
  return <>
    <button type="button" className={className} onClick={click} aria-live="polite">
      {a.progress ? `${audioProgressText(a.progress)} (stop)` : a.saved ? '✕ Remove audiobook from this device' : '⤓ Save audiobook on this device'}</button>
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

// A group's button: a book series (its ebooks), the book club's current book (its ebook and audiobook).
export function SaveBooksButton({ books, what, ebooks = true, audiobooks = false, className = 'bks-btn', label = null }) {
  const confirm = useConfirm();
  const [progress, setProgress] = useState(null), [note, setNote] = useState('');
  const stop = useRef(false), ctl = useRef(null);
  useEffect(() => () => { stop.current = true; ctl.current?.abort(); }, []);
  const list = (books || []).filter(b => (ebooks && hasEbook(b)) || (audiobooks && hasAudio(b)));
  if (!list.length || (!offlineSupported() && !audioOfflineSupported())) return null;
  async function click() {
    if (progress) { stop.current = true; ctl.current?.abort(); return; }
    const e = ebooks ? list.filter(hasEbook).length : 0, a = audiobooks ? list.filter(hasAudio).length : 0;
    if (!await confirm({ title: `Save ${what} on this device?`, confirmLabel: 'Save',
      message: [e && `${e} ebook${e === 1 ? '' : 's'}`, a && `${a} audiobook${a === 1 ? '' : 's'} (often several hundred MB each)`].filter(Boolean).join(' and ')
        + ' will be saved for use with no connection. Any already saved stay as they are. Keep this page open while it saves.' })) return;
    stop.current = false; ctl.current = new AbortController(); setNote('');
    setProgress({ done: 0, total: 0 });
    const r = await saveBooks(list, { ebooks, audiobooks, onProgress: setProgress, stopped: () => stop.current, signal: ctl.current.signal });
    setProgress(null); setNote(summary(r));
  }
  const text = progress ? (progress.total ? `Saving ${progress.done + 1} of ${progress.total}${progress.part ? ` · ${fileSize(progress.part.bytes)}` : ''}… (stop)` : 'Checking…')
    : label || `⤓ Save ${what} offline`;
  return <>
    <button type="button" className={className} onClick={click} aria-live="polite">{text}</button>
    {note && <span className="bks-muted bks-save-note" role="status">{note}</span>}
  </>;
}
