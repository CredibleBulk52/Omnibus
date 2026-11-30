import React, { useEffect, useState } from 'react';
import './setupWizard.css';

const endpoint = '/api/admin/setup';
const foldersStep = { id: 'folders', title: 'Folders' };
const reviewStep = { id: 'review', title: 'Review' };

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ').');
  return data;
}

function Paths({ mapping }) {
  return <dl className="om-setup-paths">
    {[['Windows host', mapping.host || 'See Docker Compose'], ['Download client', mapping.client], ['Omnibus container', mapping.mount]].map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}
  </dl>;
}

export default function SetupWizard() {
  const [data, setData] = useState(null);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState({});
  const [checks, setChecks] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request(endpoint, { signal: controller.signal }).then(setData).catch(err => {
      if (!controller.signal.aborted) setMessage(err.message);
    });
    return () => controller.abort();
  }, []);

  async function run(action) {
    setBusy(true);
    setMessage('');
    try { await action(); }
    catch (err) { setMessage(err.message || 'Could not reach Omnibus.'); }
    finally { setBusy(false); }
  }
  const refresh = () => run(async () => { setData(await request(endpoint)); });
  if (!data) return <div className="om-setup" role="status">{message || 'Checking local folders…'}
    {message && <button className="adm-btn" onClick={refresh} disabled={busy}>Try again</button>}</div>;

  const steps = [foldersStep, ...data.sections, reviewStep];
  const section = steps[step];
  const edits = Object.fromEntries((section.fields || []).filter(f => Object.hasOwn(draft, f.key)).map(f => [f.key, draft[f.key]]));
  const dirty = Object.keys(edits).length > 0;
  function change(field, value) {
    setDraft(prev => {
      const next = { ...prev };
      if (value === undefined || (field.type !== 'secret' && value === field.value)) delete next[field.key];
      else next[field.key] = value;
      return next;
    });
  }
  function go(index) { setStep(index); setMessage(''); }
  async function save() {
    await request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edits) });
    setDraft(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !Object.hasOwn(edits, key))));
    setChecks(prev => ({ ...prev, [section.id]: {} }));
    setData(await request(endpoint));
    setMessage('Changes saved.');
  }
  async function test(label, service) {
    let rows;
    if (section.protocol) {
      rows = (await request(endpoint + '/check/' + section.protocol, { method: 'POST' })).checks;
    } else {
      const result = await request('/api/settings/test/' + service);
      rows = [{ label, ok: result.warning ? null : result.ok, message: result.warning || result.error || result.version ||
        (result.indexers != null ? result.indexers + ' indexers available' : 'Connected') }];
    }
    setChecks(prev => ({ ...prev, [section.id]: { ...prev[section.id], [service]: rows } }));
  }

  return <section className="om-setup" aria-label="Guided setup">
    <nav className="om-setup-nav" aria-label="Setup steps">{steps.map((s, i) =>
      <button type="button" key={s.id} aria-current={step === i ? 'step' : undefined} disabled={busy} onClick={() => go(i)}>{s.title}</button>)}</nav>
    <header><small>Step {step + 1} of {steps.length}</small><h3>{section.title}</h3></header>
    {section.id === 'folders' && <>
      <p>{data.test ? <>Choose Windows folders and the test port with <code>.\setup-test.ps1</code>. Run the test deploy to apply mount changes.</> : 'Host folders and port mappings are set in Docker Compose.'}</p>
      <ul className="om-setup-list">{data.folders.map(f => <li key={f.name}>
        <div><strong>{f.name}</strong><code>{f.host || 'See Docker Compose'} → {f.mount}</code></div>
        <span className="om-setup-status" data-ok={f.ok}>{f.message}</span>
      </li>)}</ul>
      <button type="button" className="adm-btn" disabled={busy} onClick={refresh}>Recheck local folders</button>
    </>}
    {section.fields && <>
      {section.protocol && <><p>These three paths should lead to the same completed ebooks. The check looks for a readable file from recent client history.</p><Paths mapping={data.mappings[section.protocol]} /></>}
      {section.id === 'metadata' && <p>Add the providers you use. Google Books also supports searches without a key.</p>}
      {section.id === 'indexers' && <p>Use the Prowlarr address reachable from the Omnibus container.</p>}
      {section.id === 'ddl' && <p>Enter the HTTPS origins you use for direct ebook searches. Anna’s Archive also requires a member key.</p>}
      <div className="om-setup-fields">{section.fields.map(f => {
        const secret = f.type === 'secret';
        const cleared = secret && draft[f.key] === '';
        return <div key={f.key}><label htmlFor={'setup-' + f.key}>{f.label}</label>
          <input className="form-input" id={'setup-' + f.key} disabled={busy || cleared} type={secret ? 'password' : 'text'}
            autoComplete={secret ? 'new-password' : 'off'} spellCheck={false}
            value={draft[f.key] ?? f.value ?? ''} onChange={e => change(f, secret && !e.target.value ? undefined : e.target.value)}
            placeholder={secret && f.configured ? 'Configured · enter to replace' : undefined} />
          {secret && f.fromEnv && <small>Supplied by the host environment.</small>}
          {secret && f.configured && !f.fromEnv && <button type="button" className="om-setup-link" disabled={busy} onClick={() => change(f, cleared ? undefined : '')}>{cleared ? 'Undo removal' : 'Clear saved credential'}</button>}
        </div>;
      })}</div>
      <div className="om-setup-actions">
        <button type="button" className="adm-btn adm-btn-primary" disabled={!dirty || busy} onClick={() => run(save)}>Save changes</button>
        {(section.protocol ? [['Check client and paths', section.protocol]] : (section.tests || []).map(([label, svc]) => ['Test ' + label, svc])).map(([label, svc]) =>
          <button className="adm-btn" key={svc} disabled={dirty || busy} onClick={() => run(() => test(label, svc))}>{label}</button>)}
      </div>
      {dirty && <p>Unsaved edits. Save this step to use these settings.</p>}
      {Object.values(checks[section.id] || {}).flat().map(row => <div key={row.label} className="om-setup-check" data-ok={row.ok} role="status">
        <strong>{row.label}</strong> · {row.message}
        {row.reported && <code>Client: {row.reported}</code>}{row.local && <code>Omnibus: {row.local}</code>}
      </div>)}
    </>}
    {section.id === 'review' && <>
      <p>{data.folders.filter(f => f.ok).length} of {data.folders.length} local folders passed. External checks run when you select them.</p>
      <ul className="om-setup-list">{data.sections.map((s,i) => {
        const results = Object.values(checks[s.id] || {}).flat();
        const changed = s.fields.some(f => Object.hasOwn(draft, f.key));
        return <li key={s.id}><button className="om-setup-link" onClick={() => go(i + 1)}>{s.title}</button>
          <span>{changed ? 'Unsaved edits' : s.fields.filter(f => f.configured).length + ' of ' + s.fields.length + ' fields set'}
            {results.length ? ' · ' + results.filter(r => r.ok === true).length + '/' + results.length + ' checks passed' : s.id === 'ddl' ? '' : ' · Untested'}</span></li>;
      })}</ul>
    </>}
    <div role="status" aria-live="polite">{busy ? 'Working…' : message}</div>
    <footer><button className="adm-btn" disabled={!step || busy} onClick={() => go(step - 1)}>Back</button>
      {step < steps.length - 1 && <button className="adm-btn" disabled={busy} onClick={() => go(step + 1)}>Next · {steps[step + 1].title}</button>}</footer>
  </section>;
}
