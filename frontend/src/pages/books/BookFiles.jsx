import React, { useState } from 'react';
import { fileSize } from './booksApi';

function CopyPath({ copy }) {
  const [status, setStatus] = useState('');
  if (!copy.folder || !copy.file) return null;
  const relative = copy.folder === '.' ? copy.file : copy.folder.replace(/\\/g, '/') + '/' + copy.file;
  async function copyPath() {
    try {
      await navigator.clipboard.writeText(relative);
      setStatus('Copied');
    } catch {
      setStatus('Select the path to copy it manually.');
    }
  }
  return <div className="bks-copy-path">
    <button type="button" onClick={copyPath} aria-label={`Copy relative path for ${copy.file}`}>Copy path</button>
    <span role="status">{status}</span>
    {status && status !== 'Copied' && <input readOnly aria-label="Relative file path" value={relative} onFocus={e => e.target.select()} />}
  </div>;
}

export default function BookFiles({ copies, admin }) {
  if (!copies.length) return <p className="bks-muted">No files in this library for this book.</p>;
  if (copies.length === 1) {
    const [copy] = copies;
    return <div className="bks-single-copy">
      <div><strong>{copy.file}</strong><div className="bks-muted">{copy.format.toUpperCase()} · {fileSize(copy.size)}</div></div>
      {admin && <CopyPath copy={copy} />}
    </div>;
  }
  return <table className="bks-table bks-copies"><thead><tr><th>File</th><th>Format</th><th>Size</th>{admin && <th>Library path</th>}</tr></thead>
    <tbody>{copies.map(copy => <tr key={copy.id}><td>{copy.file}</td><td>{copy.format.toUpperCase()}</td><td>{fileSize(copy.size)}</td>
      {admin && <td><CopyPath copy={copy} /></td>}</tr>)}</tbody>
  </table>;
}
