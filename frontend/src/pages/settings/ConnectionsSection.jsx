import EbookDownloadConnections from '../../components/EbookDownloadConnections';
import { FolderInput } from '../../components/FolderPicker';
import React, { useState, useEffect } from 'react';
import { InfoTip } from '../../App';
import { CheckIcon } from './icons';
// Settings › ConnectionsSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Connections Section ──────────────────────────────────────────
// The download folders moved to Settings › Folders (StorageSection.jsx, 2026-12-05: "either use existing ones in folder menu
// only or make new ones if needed").
const DOWNLOAD_FOLDER_KEYS = ['sabnzbd_completed_path', 'qbittorrent_savepath', 'torrent_completed_path', 'qbittorrent_comic_savepath',
  'qbittorrent_comic_completed_path', 'ddl_download_path', 'downloads_path'];
const FoldersLink = () => <a href="/settings?group=folders">Settings › Folders</a>;
const EBOOK_API = '/api/settings/ebook-downloads';

export function ConnectionsSection({ compact = false } = {}) {
  const [settings, setSettings] = useState({});
  const [saving, setSaving]     = useState(false);
  const [saved, setSaved]       = useState(false);
  const [testing, setTesting]   = useState({});
  const [results, setResults]   = useState({});

  // The Books categories (SABnzbd and qBittorrent cards) are kept by the ebook route (books/connectionRoutes.js).
  const [book, setBook] = useState(null), [bookDraft, setBookDraft] = useState({});
  useEffect(() => {
    fetch('/api/settings').then(r => r.json()).then(setSettings);
    fetch(EBOOK_API).then(r => r.json()).then(d => { if (d?.fields) setBook(d); }).catch(() => {});
  }, []);

  const save = async () => {
    setSaving(true);
    if (Object.keys(bookDraft).length) {
      const r = await fetch(EBOOK_API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bookDraft) });
      if (r.ok) { setBook(await r.json()); setBookDraft({}); }
    }
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // AI key/models are saved by the AI Models tab, and the download folders by Settings › Folders; never send stale copies.
      body: JSON.stringify(Object.fromEntries(Object.entries(settings).filter(([k]) => !/^(ai_|anthropic_|assistant_(list_)?model$)/.test(k) && !DOWNLOAD_FOLDER_KEYS.includes(k)))),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  const test = async (svc, queryString = '') => {
    // queryString: optional querystring (e.g. 'which=comic') so test endpoints
    // can vary their behaviour. Result is keyed by svc + queryString so manga
    // and comic qBit pills don't overwrite each other.
    const resultKey = queryString ? `${svc}?${queryString}` : svc;
    setTesting(t => ({ ...t, [resultKey]: true }));
    const r = await fetch(`/api/settings/test/${svc}${queryString ? '?' + queryString : ''}`);
    const d = await r.json();
    setResults(t => ({ ...t, [resultKey]: d }));
    setTesting(t => ({ ...t, [resultKey]: false }));
  };

  // type 'folder' / 'folder-write': a folder inside the container, with Browse… (FolderPicker; '-write' needs one Omnibus can write to).
  const field = (key, label, type = 'text', hint = '') => (
    <div className="form-group" key={key}>
      <label className="form-label">{label}</label>
      {type.startsWith('folder') ? <FolderInput value={settings[key] || ''} onChange={v => setSettings(s => ({ ...s, [key]: v }))} ariaLabel={label}
        needWrite={type === 'folder-write'} title={label} /> : <input
        className="form-input"
        type={type}
        value={settings[key] || ''}
        onChange={e => setSettings(s => ({ ...s, [key]: e.target.value }))}
      />}
      {hint && <p className="form-hint">{hint}</p>}
    </div>
  );

  const TestPill = ({ svc }) => {
    const r = results[svc];
    if (!r) return null;
    // Three states:
    //   - error  (red)    — r.ok=false, show r.error
    //   - warn   (yellow) — r.ok=true but r.warning is set, show warning
    //   - ok     (green)  — r.ok=true and no warning
    const hasWarning = r.ok && r.warning;
    // qBit comic/manga test: when ok, show "Connected — category ✓, path ✓"
    // so the user sees all three checks passed at a glance.
    let label;
    if (r.ok && (r.expectedCategory || r.expectedCompletedPath)) {
      const parts = [r.version || 'Connected'];
      if (r.categoryExists)        parts.push(`category "${r.expectedCategory}" ✓`);
      if (r.completedPathExists)   parts.push('path ✓');
      label = parts.join(' · ');
    } else if (r.ok) {
      label = r.version || (r.indexers != null ? `${r.indexers} indexers` : 'Connected');
    } else {
      label = r.error || 'Failed';
    }
    const palette = hasWarning
      ? { bg: 'color-mix(in srgb, var(--td-yellow) 12%, transparent)', border: 'color-mix(in srgb, var(--td-yellow) 30%, transparent)', color: 'var(--td-yellow)' }
      : r.ok
      ? { bg: 'rgba(76,170,96,0.12)', border: 'rgba(76,170,96,0.3)', color: '#5acc72' }
      : { bg: 'color-mix(in srgb, color-mix(in srgb, var(--td-red) 75%, white) 12%, transparent)', border: 'color-mix(in srgb, color-mix(in srgb, var(--td-red) 75%, white) 30%, transparent)', color: 'color-mix(in srgb, var(--td-red) 70%, white)' };
    return (
      <div className="a-flex a-col a-gap-4">
        <span
          className="a-iflex a-ai-c a-gap-4 a-fs-12"
          style={{
            padding: '3px 8px',
            borderRadius: 20,
            background: palette.bg,
            border: `1px solid ${palette.border}`,
            color: palette.color,
            width: 'fit-content',
          }}
        >
          {hasWarning ? '⚠' : r.ok ? <CheckIcon /> : '✗'}
          {label}
        </span>
        {hasWarning && (
          <div
            className="a-fs-12 a-accent"
            style={{
              lineHeight: 1.4,
              padding: '4px 8px',
              background: 'color-mix(in srgb, var(--td-yellow) 5%, transparent)',
              border: '1px solid color-mix(in srgb, var(--td-yellow) 20%, transparent)',
              borderRadius: 4,
              maxWidth: 540,
            }}
          >
            {r.warning}
          </div>
        )}
      </div>
    );
  };

  const testRow = svc => (
    <div className="a-flex a-ai-c a-gap-10 a-mt-4">
      <button className="adm-btn a-fs-13" onClick={() => test(svc)} disabled={testing[svc]}>{testing[svc] ? 'Testing…' : 'Test'}</button>
      <TestPill svc={svc} />
    </div>
  );
  // One category per kind of download. key null: not built yet (audiobook downloads come after the player).
  const catRow = (label, key, placeholder = '', isBook = false) => {
    if (!key) return <div className="conn-cat"><span>{label}</span><input className="form-input" disabled aria-label={`${label} category`} placeholder="coming with audiobook downloads" /></div>;
    const value = isBook ? (bookDraft[key] ?? book?.fields?.[key]?.value ?? '') : (settings[key] || '');
    const onChange = e => { const v = e.target.value; if (isBook) setBookDraft(d => ({ ...d, [key]: v })); else setSettings(x => ({ ...x, [key]: v })); };
    return <div className="conn-cat"><label htmlFor={'cat-' + key}>{label}</label>
      <input id={'cat-' + key} className="form-input" value={value} placeholder={placeholder} disabled={isBook && !book} onChange={onChange} /></div>;
  };
  // Books check of a client: the ebook route's test ({ ok, message, reported }: the folder the client reports).
  const testBook = async protocol => {
    const key = 'book-' + protocol;
    setTesting(t => ({ ...t, [key]: true }));
    try { const r = await fetch(`${EBOOK_API}/test/${protocol}`, { method: 'POST' }); const d = await r.json(); setResults(t => ({ ...t, [key]: d })); }
    catch (e) { setResults(t => ({ ...t, [key]: { ok: false, message: e.message } })); }
    setTesting(t => ({ ...t, [key]: false }));
  };
  const keepReported = async (id, folder) => {
    const r = await fetch(EBOOK_API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ['books_' + id + '_client_dir']: folder }) });
    if (r.ok) setBook(await r.json());
  };
  // One Test per client card: the connection and each kind's category, then the Books check.
  const clientTest = id => {
    const sab = id === 'sab', protocol = sab ? 'usenet' : 'torrent';
    const lines = sab ? [['Connection', 'sabnzbd']] : [['Comics', 'qbittorrent?which=comic'], ['Manga', 'qbittorrent?which=manga']];
    const running = lines.some(([, k]) => testing[k]) || testing['book-' + protocol];
    const run = async () => {
      if (sab) await test('sabnzbd'); else { await test('qbittorrent', 'which=comic'); await test('qbittorrent', 'which=manga'); }
      if (book) await testBook(protocol);
    };
    const b = results['book-' + protocol], kept = book?.fields?.['books_' + id + '_client_dir']?.value;
    return (
      <div className="conn-test">
        <button className="adm-btn a-fs-13" onClick={run} disabled={running}>{running ? 'Testing…' : 'Test'}</button>
        {lines.map(([label, k]) => results[k] && <div key={k} className="conn-test-line"><span>{label}</span><TestPill svc={k} /></div>)}
        {b && <div className="conn-test-line"><span>Books</span><span className="a-fs-12">{b.ok ? '✓ ' : '✗ '}{b.message}
          {b.reported && <> · the client reported <code>{b.reported}</code>{b.reported !== kept &&
            <> <button type="button" className="adm-btn adm-btn-ghost" onClick={() => keepReported(id, b.reported)}>Use this path</button></>}</>}</span></div>}
      </div>
    );
  };

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">Connections <InfoTip text="API keys and URLs for external services. Values saved here take priority over environment variables." /></h2>
          <p className="settings-section-sub">Service addresses and credentials for metadata and downloads. Save changes before testing a connection.</p>
        </div>
        <button
          className="adm-btn adm-btn-primary a-noshrink"
          onClick={save}
          disabled={saving}
          style={{ opacity: saving ? 0.6 : 1 }}>
          {saved ? <><CheckIcon /> Saved</> : saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      {/* Grouped by kind (2026-12-05, user: "group them by connection type a little and keep the spacing normal"). Cards
          flow in two columns at their own height, so a short card leaves no gap beside a tall one. */}
      <h3 className="conn-group-title">Comic and book information</h3>
      <div className="conn-group">
        <div className="conn-col">
        {/* ComicVine */}
        <div className="settings-card">
          <div className="settings-card-title">ComicVine <InfoTip text="Comic Vine is the metadata source for series info, issue lists, cover art, and character data. Get a free API key at comicvine.gamespot.com/api." position="right" /></div>
          {field('cv_api_key', 'API Key', 'password', 'comicvine.gamespot.com/api → get key')}
          <div className="a-flex a-ai-c a-gap-10 a-mt-4">
            <button className="adm-btn a-fs-13"
              onClick={() => test('comicvine')} disabled={testing.comicvine}>
              {testing.comicvine ? 'Testing…' : 'Test'}
            </button>
            <TestPill svc="comicvine" />
          </div>
        </div>

        {/* Metron: reading lists for the Timeline event generator */}
        <div className="settings-card">
          <div className="settings-card-title">Metron <InfoTip text="Metron (metron.cloud) keeps event reading lists with exact issues, release dates and Comic Vine IDs. The Timeline event generator starts from them when Metron has the event. Get an API token from your Metron account." position="right" /></div>
          {field('metron_api_token', 'API Token', 'password', 'metron.cloud → your account → API token')}
          <div className="a-flex a-ai-c a-gap-10 a-mt-4">
            <button className="adm-btn a-fs-13"
              onClick={() => test('metron')} disabled={testing.metron}>
              {testing.metron ? 'Testing…' : 'Test'}
            </button>
            <TestPill svc="metron" />
          </div>
        </div>

        </div>
        <div className="conn-col">
        {/* Books metadata sources (2026-11-26; Books design doc, "Metadata standard"). Shared with the Books side's Settings. */}
        <div className="settings-card">
          <div className="settings-card-title">Hardcover (books) <InfoTip text="Hardcover gives the Books side series and positions, descriptions, genres and covers. Your API token is on hardcover.app under Settings, API access; it expires after a year." position="right" /></div>
          {field('hardcover_api_token', 'API Token', 'password', 'hardcover.app → Settings → API access')}
          <div className="a-flex a-ai-c a-gap-10 a-mt-4">
            <button className="adm-btn a-fs-13"
              onClick={() => test('hardcover')} disabled={testing.hardcover}>
              {testing.hardcover ? 'Testing…' : 'Test'}
            </button>
            <TestPill svc="hardcover" />
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-card-title">Google Books (books) <InfoTip text="Google Books adds descriptions and covers for books other sources lack. It works without a key at a low shared quota; a free key from Google Cloud (Books API) raises it." position="right" /></div>
          {field('google_books_api_key', 'API Key', 'password', 'console.cloud.google.com → APIs → Books API → credentials')}
          <div className="a-flex a-ai-c a-gap-10 a-mt-4">
            <button className="adm-btn a-fs-13"
              onClick={() => test('googlebooks')} disabled={testing.googlebooks}>
              {testing.googlebooks ? 'Testing…' : 'Test'}
            </button>
            <TestPill svc="googlebooks" />
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-card-title">Open Library (books) <InfoTip text="Open Library needs no key. With a contact address it allows 3 requests a second instead of 1; the address is sent with each request so they can reach you." position="right" /></div>
          {field('openlibrary_contact', 'Contact (optional)', 'text', 'an email address; sent with each request')}
          <div className="a-flex a-ai-c a-gap-10 a-mt-4">
            <button className="adm-btn a-fs-13"
              onClick={() => test('openlibrary')} disabled={testing.openlibrary}>
              {testing.openlibrary ? 'Testing…' : 'Test'}
            </button>
            <TestPill svc="openlibrary" />
          </div>
        </div>

        </div>
      </div>

      <h3 className="conn-group-title">Searching and downloading</h3>
      <div className="conn-group">
        <div className="conn-col">
        {/* One card per download client (2026-12-05, user: "one sab card for comics, books and audiobooks and a parallel one
            for qbittorrent"). Books categories are saved through the ebook route; the folders are in Settings › Folders. */}
        <div className="settings-card">
          <div className="settings-card-title">SABnzbd <InfoTip text="SABnzbd downloads Usenet releases. Each kind of download goes to its own SABnzbd category; where they finish is set in Settings › Folders." position="right" /></div>
          {field('sabnzbd_url', 'URL', 'text', 'e.g. http://192.168.1.248:18081')}
          {field('sabnzbd_api_key', 'API Key', 'password')}
          <span className="form-label">Categories</span>
          {catRow('Comics', 'sabnzbd_category', 'comics')}
          {catRow('Manga', 'sabnzbd_manga_category', 'same as comics')}
          {catRow('Books', 'books_sab_category', 'books', true)}
          {catRow('Audiobooks', 'books_sab_audio_category', 'audiobooks', true)}
          <p className="form-hint">Each category must exist in SABnzbd (Config › Categories). Folders: <FoldersLink />.</p>
          {clientTest('sab')}
        </div>

        {/* Prowlarr */}
        <div className="settings-card">
          <div className="settings-card-title">Prowlarr <InfoTip text="Prowlarr searches your indexers for Usenet and torrent releases of comics, manga and books." position="right" /></div>
          {field('prowlarr_url', 'URL', 'text', 'e.g. http://192.168.1.248:9696')}
          {field('prowlarr_api_key', 'API Key', 'password')}
          {testRow('prowlarr')}
        </div>

        {/* FlareSolverr (2026-12-05): was .env only (FLARESOLVERR_URL). */}
        <div className="settings-card">
          <div className="settings-card-title">FlareSolverr <InfoTip text="FlareSolverr opens pages that sit behind a browser check: GetComics downloads, the weekly release lists and comic reviews." position="right" /></div>
          {field('flaresolverr_url', 'URL', 'text', 'e.g. http://flaresolverr:8191 (the default)')}
          {testRow('flaresolverr')}
        </div>

        </div>
        <div className="conn-col">
        <div className="settings-card">
          <div className="settings-card-title">qBittorrent <InfoTip text="qBittorrent downloads torrents. Each kind of download goes to its own qBittorrent category; where they finish is set in Settings › Folders." position="right" /></div>
          {field('qbittorrent_url', 'URL', 'text', 'e.g. http://192.168.1.248:8080')}
          {field('qbittorrent_username', 'Username', 'text')}
          {field('qbittorrent_password', 'Password', 'password')}
          <span className="form-label">Categories</span>
          {catRow('Comics', 'qbittorrent_comic_category', 'comics')}
          {catRow('Manga', 'qbittorrent_category', 'manga')}
          {catRow('Books', 'books_qbt_category', 'books', true)}
          {catRow('Audiobooks', 'books_qbt_audio_category', 'audiobooks', true)}
          <p className="form-hint">Each category must exist in qBittorrent (right-click Categories › Add). Folders: <FoldersLink />.</p>
          {clientTest('qbt')}
        </div>
          <EbookDownloadConnections />
        </div>
      </div>

      <h3 className="conn-group-title">Signing in</h3>
      <div className="conn-group">
        <div className="conn-col">
        {/* Single sign-on (2026-12-05; claude/NO_ENV_PLAN.md stage 2): was .env only. Used from the next sign-in, no restart. */}
        <div className="settings-card">
          <div className="settings-card-title">Single sign-on (OIDC) <InfoTip text="Sign in with Authentik, Keycloak, Authelia, Google or another OIDC provider. Hiding the password sign-in is in People." position="right" /></div>
          {field('oidc_base_url', 'Provider address', 'text', 'The base of the provider\'s sign-in endpoints, e.g. https://auth.example.com/application/o (Authentik)')}
          {field('oidc_client_id', 'Client ID')}
          {field('oidc_client_secret', 'Client secret', 'password')}
          {field('omnibus_url', 'Omnibus address', 'text', 'The address people open Omnibus at, e.g. https://omnibus.example.com')}
          <p className="form-hint">Give the provider this redirect (callback) address: <code>{(settings.omnibus_url || 'http://localhost:9810').trim().replace(/\/+$/, '')}/api/auth/callback</code></p>
          {testRow('oidc')}
        </div>
        </div>
        <div className="conn-col">
        {!compact && <div className="settings-card">
          <div className="settings-card-title">AI providers</div>
          <p className="form-hint a-mt-0">Provider keys and AI models are configured in the <a href="/settings?group=ai">AI &amp; Comic Book Guy</a> group.</p>
        </div>}
        </div>
      </div>
    </section>
  );
}
