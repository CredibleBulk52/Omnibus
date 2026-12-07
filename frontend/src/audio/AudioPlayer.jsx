import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { savedAudio, partURL, keepPlace, queuePlace, flushPlaces } from './offlineAudio';

// ─── The audiobook player (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 2, backend books/listenRoutes.js) ───
// User: chapters, speed 0.5×–3×, back 15 / forward 30, a sleep timer (also end of chapter), lock-screen and headphone
// controls, and a mini player that keeps playing on both sides ("keep playing everywhere"). One <audio> element for the
// whole app, kept here above the router, so a page change or a switch of side never stops the book.
// An audiobook can be several files (parts); the player plays them as one timeline: `position` is seconds into the whole
// book, and each part starts where the one before ends (copy.parts[i].start).
// The place is saved every 15 s while playing, on pause, on a seek and when the page is hidden.
// Saved on this device (offlineAudio.js, 2026-12-06): the parts play from the device, online or not; with no connection
// the book opens from its saved view, and the place waits on the device until it can be sent.
export const SPEEDS = [0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export const SLEEP_MINUTES = [15, 20, 30, 45, 60];
const FADE_MS = 60000;   // the sleep timer's fade: the volume falls to nothing over a minute, then playback stops
const VOLUME = 'omnibus.listen.volume';   // this device's volume
const BACK = 15, FORWARD = 30, SAVE_EVERY = 15000;
const CURRENT = 'omnibus.listen.current';   // the book in the player, so a reload brings the mini player back (paused)
const Ctx = createContext(null);
export const useAudioPlayer = () => useContext(Ctx);
export const SLEEP_CHOICES = ['', '15', '20', '30', '45', '60', 'chapter'];

const partUrl = (copyId, i) => `/api/bookshelf/audio/${encodeURIComponent(copyId)}/${i}`;
const coverUrl = id => `/api/bookshelf/covers/${encodeURIComponent(id)}`;
// "1:02:03" / "4:05"
export function clock(s) {
  s = Math.max(0, Math.floor(Number(s) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
}
// "9 h 28 m" / "18 min" (time left: a part of a minute counts as a minute)
export function span(s) {
  const m = Math.max(0, Math.ceil((Number(s) || 0) / 60 - 0.01));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${m} min`;
}
// The chapter at a place: { index, chapter } (chapters: [{ title, start, end }] on the whole timeline).
export function chapterAt(chapters, pos) {
  if (!chapters?.length) return { index: -1, chapter: null };
  let i = chapters.findIndex((c, k) => pos >= c.start && pos < (c.end ?? chapters[k + 1]?.start ?? Infinity));
  if (i < 0) i = pos < chapters[0].start ? 0 : chapters.length - 1;
  return { index: i, chapter: chapters[i] };
}
// The part holding a place, and the offset into it.
export function partAt(parts, pos) {
  if (!parts?.length) return { index: 0, offset: pos };
  let i = parts.length - 1;
  // A place within a tenth of a second of a part's end is the next part's start (lengths are rounded).
  for (let k = 0; k < parts.length; k++) { const p = parts[k]; if (pos < p.start + (p.duration || Infinity) - 0.1) { i = k; break; } }
  return { index: i, offset: Math.max(0, pos - parts[i].start) };
}

export function AudioPlayerProvider({ children }) {
  const audioRef = useRef(null);
  const [session, setSession] = useState(null);        // { book, copy, readable, reading, place }
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [speed, setSpeedState] = useState(1);
  // The sleep timer (2026-12-06, user: 20 minutes too; kept for every book, none by default; it only runs while the book
  // plays; when it runs out the volume fades over 60 s, then playback stops; anything done during the fade starts it again).
  // choice: '' | '15' | '20' | '30' | '45' | '60' | 'chapter' (the listener's setting). The running timer:
  // { choice, leftMs } or { choice, chapterEnd } (seconds), and fadeStart while fading. UI: { choice, leftMs, fading }.
  const [sleep, setSleepState] = useState(null);
  const [sleepChoice, setSleepChoice] = useState('');
  const savedVolume = (() => { try { const v = Number(localStorage.getItem(VOLUME)); return v >= 0 && v <= 1 && localStorage.getItem(VOLUME) !== null ? v : 1; } catch { return 1; } })();
  const [volume, setVolumeState] = useState(savedVolume);
  const live = useRef({ session: null, part: 0, position: 0, saved: 0, sleep: null, choice: '', volume: savedVolume, speed: 1, wantPlay: false, opening: null, tickAt: 0, url: null });

  const audio = () => {
    if (!audioRef.current && typeof Audio !== 'undefined') {
      const a = new Audio();
      a.preload = 'auto';
      audioRef.current = a;
    }
    return audioRef.current;
  };
  const duration = session?.copy?.duration || 0;

  // Save the place. keepalive: also while the page is closing.
  const save = useCallback((extra = {}, keepalive = false) => {
    const s = live.current.session;
    if (!s) return Promise.resolve();
    const pos = live.current.position;
    // Nothing to keep at the very start of a book with no place yet (a new book, or just after Start over).
    if (!s.place && pos < 1 && !extra.finished) return Promise.resolve();
    live.current.saved = Date.now();
    const { chapter } = chapterAt(s.copy.chapters, pos);
    const body = { copyId: s.copy.id, position: Math.round(pos * 10) / 10, duration: s.copy.duration || null, chapter: chapter?.title || null, ...extra };
    if (s.local) keepPlace(s.book.id, body).catch(() => {});
    // No connection (or the service worker's offline answer): kept on the device until it can be sent.
    return fetch(`/api/bookshelf/books/${encodeURIComponent(s.book.id)}/listening`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, keepalive, body: JSON.stringify(body),
    }).then(r => { if (r.status === 503) queuePlace(s.book.id, body); }, () => queuePlace(s.book.id, body));
  }, []);

  // Load a part and go to an offset in it; play when asked.
  const loadPart = useCallback((index, offset, play) => {
    const s = live.current.session, a = audio();
    if (!s || !a) return;
    live.current.part = index;
    live.current.wantPlay = play;
    live.current.loadOffset = offset;
    setLoading(true); setError('');
    const go = () => {
      a.removeEventListener('loadedmetadata', go);
      // The offset asked for last: a seek while the part loads (Listen from here, 2026-12-07) wins over the opening place.
      try { a.currentTime = live.current.loadOffset ?? offset; } catch { /* not seekable yet */ }
      a.playbackRate = live.current.speed;
      if (live.current.wantPlay) a.play().catch(e => { setPlaying(false); if (e?.name !== 'AbortError') setError('Press play to start.'); });
      setLoading(false);
    };
    a.addEventListener('loadedmetadata', go);
    const set = url => {
      if (live.current.session?.book.id !== s.book.id || live.current.part !== index) { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); return; }
      if (live.current.url) URL.revokeObjectURL(live.current.url);
      live.current.url = url?.startsWith('blob:') ? url : null;
      a.src = url; a.load();
    };
    // A part saved on this device plays from it.
    if (s.local) partURL(s.book.id, index).then(url => set(url || partUrl(s.copy.id, index)), () => set(partUrl(s.copy.id, index)));
    else set(partUrl(s.copy.id, index));
  }, []);

  const seek = useCallback((pos, play) => {
    const s = live.current.session, a = audio();
    if (!s || !a) return;
    const total = s.copy.duration || Infinity;
    pos = Math.max(0, Math.min(total - 0.5, pos));
    const want = play ?? !a.paused;
    const { index, offset } = partAt(s.copy.parts, pos);
    live.current.position = pos; setPosition(pos);
    if (index !== live.current.part || !a.src) loadPart(index, offset, want);
    else if (a.readyState < 1) { live.current.loadOffset = offset; live.current.wantPlay = want; }   // still loading: where to start
    else { try { a.currentTime = offset; } catch { /* ignore */ } if (want && a.paused) a.play().catch(() => {}); }
    save();
  }, [loadPart, save]);

  // Open a book: its parts, chapters and the listener's place. autoplay: start playing at once.
  const open = useCallback(async (bookId, { autoplay = false } = {}) => {
    if (live.current.session?.book.id === bookId) { if (autoplay) play(); return live.current.session; }
    // Opened twice at once (Listen, then the player page): one load, playing if either asked.
    if (live.current.opening?.id === bookId) { live.current.opening.autoplay ||= autoplay; return live.current.opening.promise; }
    if (live.current.session) { audio()?.pause(); save(); }
    setLoading(true); setError('');
    const opening = { id: bookId, autoplay };
    live.current.opening = opening;
    opening.promise = (async () => {
    try {
      const saved = await savedAudio(bookId).catch(() => null);
      let d = null;
      try {
        const r = await fetch(`/api/bookshelf/books/${encodeURIComponent(bookId)}/listening`);
        const got = await r.json().catch(() => ({}));
        if (r.ok && !got.offline) d = got;
        else if (!saved || (r.status !== 503 && !got.offline)) throw new Error(got.error || 'The audiobook could not be opened.');
      } catch (e) { if (!saved) throw e.message === 'Failed to fetch' ? new Error('No connection, and this audiobook is not saved on this device.') : e; }
      // No connection: the view saved with it, at the place it was left on this device.
      const local = !!saved && (!d || saved.copyId === d.copy?.id);
      if (!d) d = saved.view;
      else flushPlaces().catch(() => {});
      const s = { book: d.book, copy: d.copy, readable: d.readable, reading: d.reading, place: d.place, notes: d.notes || { text: '' }, local, offline: !!saved && d === saved.view };
      live.current.session = s; setSession(s);
      live.current.speed = d.speed || 1; setSpeedState(live.current.speed);
      live.current.choice = SLEEP_CHOICES.includes(d.sleep) ? d.sleep : ''; setSleepChoice(live.current.choice);
      live.current.sleep = null; showSleep();
      const el = audio(); if (el) el.volume = live.current.volume;
      const start = d.place && !d.place.finished ? Number(d.place.position) || 0 : 0;
      live.current.position = start; setPosition(start);
      const { index, offset } = partAt(d.copy.parts, start);
      loadPart(index, offset, opening.autoplay);
      try { localStorage.setItem(CURRENT, bookId); } catch { /* private window */ }
      return s;
    } catch (e) { setError(e.message); setLoading(false); return null; }
    finally { if (live.current.opening === opening) live.current.opening = null; }
    })();
    return opening.promise;
  }, [loadPart, save]); // eslint-disable-line react-hooks/exhaustive-deps

  const play = useCallback(() => { const a = audio(); if (!a || !live.current.session) return; if (!a.src) { seek(live.current.position, true); return; } a.play().catch(() => {}); }, [seek]);
  const pause = useCallback(() => { audio()?.pause(); }, []);
  const toggle = useCallback(() => { const a = audio(); if (a && !a.paused) pause(); else play(); }, [play, pause]);
  const skip = useCallback(delta => seek(live.current.position + delta), [seek]);
  // Previous chapter: the start of this one when more than 3 s in, else the one before.
  const chapter = useCallback(step => {
    const s = live.current.session; if (!s) return;
    const list = s.copy.chapters || [], pos = live.current.position;
    const { index, chapter: c } = chapterAt(list, pos);
    if (index < 0) return skip(step * 300);
    if (step < 0 && c && pos - c.start > 3) return seek(c.start + 0.05);
    const next = list[Math.max(0, Math.min(list.length - 1, index + step))];
    if (next) seek(next.start + 0.05);
  }, [seek, skip]);
  const setSpeed = useCallback(v => {
    const n = Math.min(3, Math.max(0.5, Number(v) || 1));
    live.current.speed = n; setSpeedState(n);
    const a = audio(); if (a) a.playbackRate = n;
    fetch('/api/bookshelf/reader/prefs', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ listenSpeed: n }) }).catch(() => {});
  }, []);
  // The sleep timer. arm: start it from the listener's choice (minutes of playing, or the end of the chapter playing now).
  const showSleep = () => { const t = live.current.sleep; setSleepState(t ? { choice: t.choice, leftMs: t.leftMs ?? null, chapterEnd: t.chapterEnd ?? null, fading: !!t.fadeStart } : null); };
  const arm = useCallback(choice => {
    const a = audio(); if (a) a.volume = live.current.volume;
    if (!choice) { live.current.sleep = null; showSleep(); return; }
    const s = live.current.session;
    const at = chapterAt(s?.copy.chapters, live.current.position), c = at.chapter, next = s?.copy.chapters?.[at.index + 1];
    live.current.sleep = choice === 'chapter' ? { choice, index: at.index, chapterEnd: c ? (c.end ?? next?.start ?? s?.copy.duration) : s?.copy.duration } : { choice, leftMs: Number(choice) * 60000 };
    live.current.tickAt = Date.now();
    showSleep();
  }, []);
  // Anything the listener does while it fades starts it again (and puts the volume back).
  const touch = useCallback(() => { if (live.current.sleep?.fadeStart) arm(live.current.sleep.choice); }, [arm]);
  // Called while playing (timeupdate, and once a second): only playing time counts.
  const tickSleep = useCallback(() => {
    const t = live.current.sleep, a = audio(); if (!t || !a) return;
    const nowMs = Date.now(), dt = a.paused ? 0 : Math.min(5000, nowMs - (live.current.tickAt || nowMs));
    live.current.tickAt = nowMs;
    if (t.fadeStart) {
      if (a.paused) return;
      const f = Math.min(1, (nowMs - t.fadeStart) / FADE_MS);
      a.volume = Math.max(0, live.current.volume * (1 - f));
      if (f >= 1) { a.pause(); a.volume = live.current.volume; live.current.sleep = null; showSleep(); }
      return;
    }
    if (t.leftMs != null) t.leftMs = Math.max(0, t.leftMs - dt);
    // End of chapter: due as the chapter ends (or just after); a jump to another chapter moves the timer to that one.
    const pos = live.current.position, end = t.chapterEnd ?? Infinity;
    if (t.leftMs == null && t.index >= 0) {
      const i = chapterAt(live.current.session?.copy.chapters, pos).index;
      if (i !== t.index && !(i === t.index + 1 && pos - end < 3)) { arm(t.choice); return; }
    }
    const due = t.leftMs != null ? t.leftMs <= 0 : pos >= end - 0.3;
    if (due) { t.fadeStart = nowMs; showSleep(); }
    else if (t.leftMs != null && Math.floor(t.leftMs / 1000) % 5 === 0) showSleep();
  }, [arm]);
  // The listener's choice, kept for every book; '' is no timer.
  const setSleep = useCallback(v => {
    const choice = SLEEP_CHOICES.includes(String(v ?? '')) ? String(v ?? '') : '';
    live.current.choice = choice; setSleepChoice(choice);
    arm(choice);
    fetch('/api/bookshelf/reader/prefs', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ listenSleep: choice }) }).catch(() => {});
  }, [arm]);
  const setVolume = useCallback(v => {
    const n = Math.min(1, Math.max(0, Number(v)));
    live.current.volume = n; setVolumeState(n);
    const a = audio(); if (a && !live.current.sleep?.fadeStart) a.volume = n;
    touch();
    try { localStorage.setItem(VOLUME, String(n)); } catch { /* private window */ }
  }, [touch]);
  // Start again from the beginning: the place is forgotten (the notes stay).
  const startOver = useCallback(async () => {
    const s = live.current.session; if (!s) return;
    await fetch(`/api/bookshelf/books/${encodeURIComponent(s.book.id)}/listening`, { method: 'DELETE' }).catch(() => {});
    live.current.session = { ...s, place: null }; setSession(live.current.session);
    seek(0, false); audio()?.pause();
  }, [seek]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveNotes = useCallback(async text => {
    const s = live.current.session; if (!s) return;
    const r = await fetch(`/api/bookshelf/books/${encodeURIComponent(s.book.id)}/notes`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!r.ok) throw new Error('The notes could not be saved.');
    if (live.current.session?.book.id === s.book.id) { live.current.session = { ...live.current.session, notes: { text } }; setSession(live.current.session); }
  }, []);
  const finish = useCallback(async () => {
    audio()?.pause();
    const s = live.current.session; if (!s) return;
    live.current.position = s.copy.duration || live.current.position; setPosition(live.current.position);
    await save({ finished: true });
    const place = { ...(s.place || {}), finished: true }; live.current.session = { ...s, place }; setSession(live.current.session);
  }, [save]);
  const close = useCallback(() => {
    const a = audio();
    if (a) { a.pause(); a.removeAttribute('src'); a.load(); a.volume = live.current.volume; }
    if (live.current.url) { URL.revokeObjectURL(live.current.url); live.current.url = null; }
    save();
    live.current.session = null; live.current.sleep = null;
    try { localStorage.removeItem(CURRENT); } catch { /* private window */ }
    setSession(null); setPlaying(false); setSleepState(null); setError('');
  }, [save]);

  // The element's events.
  useEffect(() => {
    const a = audio(); if (!a) return undefined;
    const onTime = () => {
      const s = live.current.session; if (!s) return;
      const part = s.copy.parts[live.current.part];
      const pos = (part?.start || 0) + a.currentTime;
      live.current.position = pos; setPosition(pos);
      tickSleep();
      if (!a.paused && Date.now() - live.current.saved > SAVE_EVERY) save();
    };
    // Playing again: the timer the listener keeps starts (when none is running); it counts only while playing.
    const onPlay = () => { setPlaying(true); setError(''); live.current.tickAt = Date.now(); if (live.current.choice && !live.current.sleep) arm(live.current.choice); };
    const onPause = () => { setPlaying(false); save(); };
    const onEnded = () => {
      const s = live.current.session; if (!s) return;
      const next = live.current.part + 1;
      if (next < s.copy.parts.length) loadPart(next, 0, true);
      else finish();
    };
    const onMeta = () => {
      // A part whose length the scan could not read: the browser knows it now.
      const s = live.current.session, i = live.current.part;
      if (s && Number.isFinite(a.duration) && !(s.copy.parts[i]?.duration > 0)) {
        const parts = s.copy.parts.map((p, k) => (k === i ? { ...p, duration: a.duration } : p));
        for (let k = 1; k < parts.length; k++) parts[k] = { ...parts[k], start: parts[k - 1].start + (parts[k - 1].duration || 0) };
        const total = parts.reduce((n, p) => n + (p.duration || 0), 0);
        live.current.session = { ...s, copy: { ...s.copy, parts, duration: Math.max(s.copy.duration || 0, total) } }; setSession(live.current.session);
      }
    };
    const onError = () => { setLoading(false); setPlaying(false); if (live.current.session) setError('This part could not be played. The file may be missing or in a format this browser cannot play.'); };
    const onWaiting = () => setLoading(true), onCanPlay = () => setLoading(false);
    a.addEventListener('timeupdate', onTime); a.addEventListener('play', onPlay); a.addEventListener('pause', onPause);
    a.addEventListener('ended', onEnded); a.addEventListener('loadedmetadata', onMeta); a.addEventListener('error', onError);
    a.addEventListener('waiting', onWaiting); a.addEventListener('canplay', onCanPlay);
    const onHide = () => { if (document.visibilityState === 'hidden') save({}, true); };
    const onOnline = () => { flushPlaces().catch(() => {}); };
    window.addEventListener('online', onOnline);
    const onLeave = () => save({}, true);
    document.addEventListener('visibilitychange', onHide); window.addEventListener('pagehide', onLeave);
    return () => {
      a.removeEventListener('timeupdate', onTime); a.removeEventListener('play', onPlay); a.removeEventListener('pause', onPause);
      a.removeEventListener('ended', onEnded); a.removeEventListener('loadedmetadata', onMeta); a.removeEventListener('error', onError);
      a.removeEventListener('waiting', onWaiting); a.removeEventListener('canplay', onCanPlay);
      document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('online', onOnline);
    };
  }, [save, loadPart, finish, tickSleep, arm]);

  // Once a second while playing, so the timer and its fade move even between the element's time updates.
  useEffect(() => {
    if (!playing) return undefined;
    const t = setInterval(tickSleep, 1000);
    return () => clearInterval(t);
  }, [playing, tickSleep]);
  // While it fades, anything the listener does on the page starts the timer again.
  useEffect(() => {
    if (!sleep?.fading) return undefined;
    const on = () => touch();
    document.addEventListener('pointerdown', on, true); document.addEventListener('keydown', on, true);
    return () => { document.removeEventListener('pointerdown', on, true); document.removeEventListener('keydown', on, true); };
  }, [sleep?.fading, touch]);

  // After a reload: the book that was in the player comes back, paused, in the mini player.
  useEffect(() => {
    let id = null; try { id = localStorage.getItem('omnibus_token') ? localStorage.getItem(CURRENT) : null; } catch { /* private window */ }
    if (id) open(id).then(s => { if (!s) try { localStorage.removeItem(CURRENT); } catch { /* ignore */ } });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Lock screen, headphones and car controls (Media Session).
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
    if (!ms) return;
    if (!session) { ms.metadata = null; return; }
    try {
      const art = session.book.hasCover ? [{ src: coverUrl(session.book.id), sizes: '512x512' }] : [];
      ms.metadata = new window.MediaMetadata({ title: session.book.title, artist: (session.book.authors || []).join(', '), album: 'Omnibus Books', artwork: art });
    } catch { /* no MediaMetadata */ }
    // Lock-screen controls count as the listener doing something too (the sleep timer's fade starts again).
    const set = (k, fn) => { try { ms.setActionHandler(k, (...a) => { touch(); fn(...a); }); } catch { /* not supported */ } };
    set('play', play); set('pause', pause);
    set('seekbackward', d => skip(-(d?.seekOffset || BACK))); set('seekforward', d => skip(d?.seekOffset || FORWARD));
    set('previoustrack', () => chapter(-1)); set('nexttrack', () => chapter(1));
    set('seekto', d => { if (Number.isFinite(d?.seekTime)) seek(d.seekTime); });
  }, [session, play, pause, skip, chapter, seek, touch]);
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : null;
    if (!ms || !session || !duration) return;
    try { ms.setPositionState({ duration, playbackRate: speed, position: Math.min(duration, position) }); } catch { /* ignore */ }
    try { ms.playbackState = playing ? 'playing' : 'paused'; } catch { /* ignore */ }
  }, [session, duration, speed, playing, Math.floor(position / 5)]); // eslint-disable-line react-hooks/exhaustive-deps

  const now = session ? chapterAt(session.copy.chapters, position) : { index: -1, chapter: null };
  // Every control counts as the listener doing something (the sleep timer's fade starts again).
  const value = useMemo(() => {
    const t = fn => (...args) => { touch(); return fn(...args); };
    return {
      session, position, duration, playing, loading, error, speed, sleep, sleepChoice, volume, chapterIndex: now.index, chapter: now.chapter,
      open, play: t(play), pause: t(pause), toggle: t(toggle), seek: t(seek), skip: t(skip), prevChapter: t(() => chapter(-1)), nextChapter: t(() => chapter(1)),
      setSpeed: t(setSpeed), setSleep, setVolume, startOver: t(startOver), saveNotes, finish, close, back: t(() => skip(-BACK)), forward: t(() => skip(FORWARD)),
    };
  }, [session, position, duration, playing, loading, error, speed, sleep, sleepChoice, volume, now.index, now.chapter, open, play, pause, toggle, seek, skip, chapter, setSpeed, setSleep, setVolume, startOver, saveNotes, finish, close, touch]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
