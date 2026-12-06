import React, { useEffect, useState } from 'react';

const endpoint = '/api/settings/ebook-downloads';

async function request(url, options) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed (' + response.status + ').');
  return result;
}

export default function EbookDownloadConnections() {
  const [config, setConfig] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const dirty = Object.keys(draft).length > 0;
  const [languages, setLanguages] = useState(null);   // the languages a download may be wanted in

  useEffect(() => {
    const controller = new AbortController();
    request(endpoint, { signal: controller.signal }).then(setConfig).catch(error => {
      if (!controller.signal.aborted) setMessage(error.message);
    });
    request('/api/book-downloads/languages', { signal: controller.signal }).then(d => { if (Array.isArray(d?.options)) setLanguages(d.options); }, () => {});
    return () => controller.abort();
  }, []);

  async function run(action) {
    setBusy(true);
    setMessage('');
    try { await action(); } catch (err) { setMessage(err.message); }
    finally { setBusy(false); }
  }
  function edit(key, value) {
    setMessage('');
    setDraft(prev => {
      const next = { ...prev };
      if (value === undefined || value === config.fields[key].value) delete next[key];
      else next[key] = value;
      return next;
    });
  }
  function field(key, label, hint) {
    const f = config.fields[key];
    return <div className="form-group">
      <label className="form-label" htmlFor={'connection-' + key}>{label}</label>
      <input id={'connection-' + key} className="form-input" type="text"
        disabled={busy} autoComplete="off" spellCheck={false}
        value={draft[key] ?? f.value ?? ''}
        onChange={e => edit(key, e.target.value)} />
      <small className="form-hint">{Object.hasOwn(draft, key) ? (draft[key] ? 'Unsaved' : 'Will use environment or default') : f.source}{hint && ' · ' + hint}</small>
    </div>;
  }
  async function save() {
    const updated = await request(endpoint, {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(draft)});
    setConfig(updated);
    setDraft({});
    setMessage('Book settings saved.');
  }
  return <div className="settings-card">
    <h3 className="settings-card-title">Book downloads</h3>
    {!config?.fields ? <p className="form-hint" role="status">{message || 'Loading book settings…'}</p> : <>
      {/* The categories and the client tests moved to the SABnzbd and qBittorrent cards, the folders to Settings › Folders (2026-12-05). */}
      <p className="form-hint">What happens to a book after it downloads. The Books categories are on the SABnzbd and qBittorrent cards; the folders in <a href="/settings?group=folders">Settings › Folders</a>.</p>
      {config.fields.books_client_cleanup && <div className="form-group">
        <label className="form-label" htmlFor="connection-books_client_cleanup">After a book is imported</label>
        <select id="connection-books_client_cleanup" className="form-input" disabled={busy}
          value={draft.books_client_cleanup ?? config.fields.books_client_cleanup.value ?? 'on'} onChange={e => edit('books_client_cleanup', e.target.value)}>
          <option value="on">Remove the job and its files from the client</option>
          <option value="off">Leave it in the client</option>
        </select>
        <small className="form-hint">Only downloads Omnibus started. SABnzbd's job goes at once; a torrent once qBittorrent stops it at its own seeding limit (Options › BitTorrent › Seeding Limits).</small>
      </div>}
      {config.fields.books_download_language && <div className="form-group">
        <label className="form-label" htmlFor="connection-books_download_language">Language of automatic downloads</label>
        <select id="connection-books_download_language" className="form-input" disabled={busy}
          value={draft.books_download_language ?? config.fields.books_download_language.value ?? 'en'} onChange={e => edit('books_download_language', e.target.value)}>
          {(languages || [{ code: 'en', name: 'English' }]).map(o => <option key={o.code} value={o.code}>{o.name}</option>)}
          <option value="any">Any language</option>
        </select>
        <small className="form-hint">A release that names another language is not downloaded on its own; it waits in Releases for your pick. A followed series or author, or one wanted book, can have its own language (Books › Downloads).</small>
      </div>}
      <details><summary>Book release sources</summary>
        <div className="settings-two-col">
          {config.fields.books_abb_url && field('books_abb_url', 'AudioBookBay HTTPS origin', 'Use https://audiobookbay.lu to search audiobook torrents and send them to your qBittorrent audiobook category.')}
          {field('books_libgen_url', 'LibGen HTTPS origin')}
          {field('books_aa_url', 'Anna’s Archive HTTPS origin')}
          <div className="form-group">
            <label className="form-label" htmlFor="connection-books_aa_key">Anna’s Archive member key</label>
            <input className="form-input" id="connection-books_aa_key" type="password" autoComplete="new-password"
              disabled={busy} value={draft.books_aa_key || ''} onChange={e => edit('books_aa_key', e.target.value || undefined)} />
            <small className="form-hint">{config.fields.books_aa_key?.source} · The member key is sent to the configured Anna’s Archive origin for fast downloads.</small>
            {config.fields.books_aa_key?.configured && <button type="button" className="adm-btn" disabled={busy}
              onClick={() => edit('books_aa_key', '')}>{draft.books_aa_key === '' ? 'Removal pending' : 'Remove saved key'}</button>}
          </div>
        </div>
      </details>
      <div className="a-flex a-ai-c a-gap-10 a-mt-8">
        <button className="adm-btn adm-btn-primary" type="button" disabled={busy || !dirty} onClick={() => run(save)}>Save book settings</button>
        {dirty && <button className="adm-btn" type="button" disabled={busy} onClick={() => {setDraft({});setMessage('');}}>Discard edits</button>}
        <span role="status">{busy ? 'Working…' : message}</span>
      </div>
    </>}
  </div>;
}
