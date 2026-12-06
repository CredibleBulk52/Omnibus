import React, { useEffect, useState } from 'react';

const endpoint = '/api/settings/ebook-downloads';
const clients = [
  { id: 'sab', name: 'SABnzbd', protocol: 'usenet' },
  { id: 'qbt', name: 'qBittorrent', protocol: 'torrent' },
];

async function request(url, options) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed (' + response.status + ').');
  return result;
}

export default function EbookDownloadConnections() {
  const [config, setConfig] = useState(null);
  const [draft, setDraft] = useState({});
  const [results, setResults] = useState({});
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
    setResults({});
    setMessage('Ebook settings saved.');
  }
  async function test(client) {
    setResults(prev => ({ ...prev, [client.id]: null }));
    const result = await request(endpoint + '/test/' + client.protocol, { method: 'POST' });
    setResults(prev => ({ ...prev, [client.id]: result }));
  }
  return <div className="settings-card" style={{gridColumn:'1 / -1'}}>
    <h3 className="settings-card-title">Ebook downloads</h3>
    {!config?.fields ? <p className="form-hint" role="status">{message || 'Loading ebook settings…'}</p> : <>
      <p className="form-hint">Uses the shared Prowlarr, SABnzbd and qBittorrent logins above. Save changed logins with Save Changes before testing.
        The folders (where each client saves ebooks, and where Omnibus reads them) are set in <a href="/settings?group=folders">Settings › Folders</a>.</p>
      <div className="settings-two-col">
        {clients.map(client => <div key={client.id}>
          <h4>{client.name} · Books</h4>
          {field('books_' + client.id + '_category', 'Ebook category')}
          <button type="button" className="adm-btn" disabled={busy || dirty} onClick={() => run(() => test(client))}>Test {client.name} for books</button>
          {results[client.id] && <p role="status" className="form-hint">{results[client.id].ok ? '' : 'Check failed · '}{results[client.id].message}
            {results[client.id].reported && <> · Client reported <code>{results[client.id].reported}</code>
              {results[client.id].reported !== config.fields['books_' + client.id + '_client_dir'].value &&
                <> <button type="button" className="adm-btn adm-btn-ghost" disabled={busy} onClick={() => run(async () => {
                  // The client's folder is shown in Settings › Folders (2026-12-05); saved here at once.
                  setConfig(await request(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ['books_' + client.id + '_client_dir']: results[client.id].reported }) }));
                  setMessage('Saved. It shows in Settings › Folders.');
                })}>Use this path</button></>}</>}</p>}
        </div>)}
      </div>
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
      <details><summary>Ebook direct downloads</summary>
        <div className="settings-two-col">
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
        <button className="adm-btn adm-btn-primary" type="button" disabled={busy || !dirty} onClick={() => run(save)}>Save ebook settings</button>
        {dirty && <button className="adm-btn" type="button" disabled={busy} onClick={() => {setDraft({});setMessage('');}}>Discard edits</button>}
        <span role="status">{busy ? 'Working…' : message}</span>
      </div>
    </>}
  </div>;
}
