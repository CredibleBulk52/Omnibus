'use strict';
const { randomUUID } = require('crypto');
const { createClients } = require('./downloadClients');
const { completedPath, importBook } = require('./downloadImport');
const { bookIdFor } = require('./scanner');
const { isbn13 } = require('./standard');

const minute = 60000;
const api = '/api/book-downloads';
const editable = new Set(['wanted', 'review', 'setup', 'import-review']);
function cache() {
  const rows = new Map();
  return {
    set(key, value) {
      rows.delete(key);
      rows.set(key, { value, until: Date.now() + 15 * minute });
      if (rows.size > 1000) rows.delete(rows.keys().next().value);
    },
    get(key) { const row = rows.get(key); return row && row.until > Date.now() ? row.value : null; }
  };
}

function registerBookDownloads({ app, db, access, metadata, getSetting, qbtLogin, scanner, getRoot,
  clients = createClients(getSetting, qbtLogin), resolvePath = completedPath, startWorker = true }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_download_wanted (
      id TEXT PRIMARY KEY, book TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
      release_id TEXT, release_title TEXT, protocol TEXT, token TEXT, client_id TEXT, completed TEXT,
      book_id TEXT, progress INTEGER DEFAULT 0, due INTEGER NOT NULL, updated INTEGER NOT NULL, submitted INTEGER
    );
    CREATE TABLE IF NOT EXISTS book_download_bad (
      wanted TEXT, release_id TEXT, PRIMARY KEY(wanted, release_id)
    );
    CREATE TABLE IF NOT EXISTS book_download_events (
      seq INTEGER PRIMARY KEY, wanted TEXT, title TEXT, status TEXT, message TEXT,
      at INTEGER, release_title TEXT, book_id TEXT
    );
    CREATE INDEX IF NOT EXISTS book_download_due ON book_download_wanted(status, due);
  `);
  const catalogue = cache(), releases = cache(), busy = new Set();
  const read = id => db.prepare('SELECT * FROM book_download_wanted WHERE id=?').get(id);
  const ownedById = db.prepare("SELECT c.book_id FROM book_copies c JOIN book_identifiers i ON i.book_id=c.book_id WHERE (i.scheme='hardcover' AND i.value=?) OR (i.scheme='isbn' AND i.value IN (SELECT value FROM json_each(?))) LIMIT 1");
  function owned(book) {
    const byId = ownedById.get(book.id, JSON.stringify(book.isbns));
    if (byId) return byId.book_id;
    return book.authors.length && db.prepare('SELECT book_id FROM book_copies WHERE book_id=? LIMIT 1').get(bookIdFor(book.title, book.authors[0]))?.book_id || null;
  }
  const event = db.prepare('INSERT INTO book_download_events (wanted,title,status,message,at,release_title,book_id) VALUES (?,?,?,?,?,?,?)');
  const add = db.transaction(book => {
    const inserted = db.prepare("INSERT OR IGNORE INTO book_download_wanted (id,book,status,due,updated) VALUES (?,?,'wanted',?,?)").run(book.id, JSON.stringify(book), Date.now(), Date.now());
    if (inserted.changes) event.run(book.id, book.title, 'wanted', 'Added to Wanted.', Date.now(), null, null);
  });
  const update = db.transaction((id, status, message, delay, fields = {}) => {
    const old = read(id);
    const values = { status, message, due: Date.now() + delay, updated: Date.now(), ...fields };
    db.prepare('UPDATE book_download_wanted SET ' + Object.keys(values).map(k => k + '=@' + k).join(',') + ' WHERE id=@id').run({ ...values, id });
    if (old && (status !== old.status || message !== old.message)) {
      event.run(id, JSON.parse(old.book).title, status, message, values.updated, fields.release_title ?? old.release_title, fields.book_id ?? old.book_id);
    }
  });
  const fault = (message, status = 409) => Object.assign(Error(message), { status });
  function bookOf(id) {
    const row = read(id);
    const book = row ? JSON.parse(row.book) : catalogue.get(id);
    if (!book) throw fault('Search Hardcover again to refresh this title.', 404);
    return book;
  }
  function note(error, fallback) {
    if (error?.isAxiosError || error?.config || error?.code) return fallback;
    return error?.message || fallback;
  }
  async function choices(book) {
    const bad = new Set(db.prepare('SELECT release_id FROM book_download_bad WHERE wanted=?').all(book.id).map(r => r.release_id));
    const rows = await clients.search(book);
    for (const row of rows) releases.set(book.id + '/' + row.id, row);
    return rows.filter(r => !bad.has(r.id));
  }
  async function grab(book, release, ready = false) {
    const inLibrary = owned(book);
    if (inLibrary) return update(book.id, 'imported', 'Already in your library.', 0, { book_id: inLibrary });
    try { if (!ready) await clients.prepare(release.protocol); }
    catch (e) { return update(book.id, 'setup', note(e, 'Check the download client connection and books category.'), 15 * minute); }
    const token = 'omnibus-book-' + randomUUID();
    // Save the unique client marker before the external request. A timeout or restart reconciles this attempt.
    update(book.id, 'tracking', 'Waiting for the download client.', 15000, { token, submitted: Date.now(), release_id: release.id,
      release_title: release.title, protocol: release.protocol, client_id: null, completed: null, progress: 0 });
    try {
      const clientId = await clients.submit(release, token);
      update(book.id, 'tracking', 'Sent to the download client.', 15000, { client_id: clientId || null });
    } catch { update(book.id, 'tracking', 'Checking whether the client received this release.', 15000); }
  }
  async function run(row) {
    const book = JSON.parse(row.book);
    if (row.status === 'wanted') {
      const present = owned(book);
      if (present) return update(row.id, 'imported', 'Already in your library.', 0, { book_id: present });
      let list;
      try { list = await choices(book); }
      catch (e) { return update(row.id, 'wanted', note(e, 'Prowlarr search failed. Will retry in 15 minutes.'), 15 * minute); }
      const unavailable = new Set();
      let setupMessage;
      for (const release of list) {
        if (!release.confident || unavailable.has(release.protocol)) continue;
        try { await clients.prepare(release.protocol); }
        catch (e) {
          unavailable.add(release.protocol);
          setupMessage = note(e, 'Check the ebook client connection and category.');
          continue;
        }
        return grab(book, release, true);
      }
      if (setupMessage) return update(row.id, 'setup', setupMessage, 0);
      return update(row.id, list.length ? 'review' : 'wanted', list.length ? 'Choose a release to confirm the match.' : 'No matching release yet. Checking again in six hours.', 360 * minute);
    }
    if (row.status === 'tracking' || row.status === 'unconfirmed') {
      let transfer;
      try { transfer = await clients.poll(row); }
      catch { return update(row.id, 'tracking', 'Cannot reach the download client. Will retry.', minute); }
      if (!transfer) {
        const late = Date.now() - row.submitted > 10 * minute;
        return update(row.id, late ? 'unconfirmed' : 'tracking', late ? 'No matching client job. Check the client before choosing a new release.' : 'Waiting for the client to report this job.', minute);
      }
      if (transfer.failed) {
        db.transaction(() => {
          db.prepare('INSERT OR IGNORE INTO book_download_bad VALUES (?,?)').run(row.id, row.release_id);
          update(row.id, 'wanted', 'Download failed. Looking for another release.', 0);
        })();
        return;
      }
      if (!transfer.file) return update(row.id, 'tracking', 'Downloading', 15000, { progress: transfer.progress || 0, client_id: transfer.id || row.client_id });
      update(row.id, 'importing', 'Verifying the downloaded ebook.', 0, { completed: transfer.file, progress: 100 });
      row = read(row.id);
    }
    if (row.status === 'importing') {
      try {
        const file = await resolvePath(row.protocol, row.completed);
        const id = await importBook({ book, completed: file, scanner, getRoot, db });
        db.transaction(() => {
          db.prepare("INSERT OR IGNORE INTO book_identifiers (book_id,scheme,value) VALUES (?,'hardcover',?)").run(id, row.id);
          update(row.id, 'imported', 'Imported into your library.', 0, { book_id: id });
        })();
      } catch (e) { return update(row.id, 'import-review', note(e, 'Check the completed books mount and file permissions, then retry the import.'), 0); }
      metadata.afterScan();
    }
  }
  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const rows = db.prepare("SELECT id FROM book_download_wanted WHERE status IN ('wanted','tracking','unconfirmed','importing') AND due<=? ORDER BY due LIMIT 20").all(Date.now());
      for (const { id } of rows) {
        if (busy.has(id)) continue;
        busy.add(id);
        try {
          const row = read(id);
          if (row && row.due <= Date.now()) await run(row);
        } catch {
          const row = read(id);
          if (row && row.status !== 'imported') update(id, row.token && row.status === 'tracking' ? 'unconfirmed' : 'review', 'An unexpected error interrupted this request. Check the job and try again.', 0);
        }
        finally { busy.delete(id); }
      }
    } finally { ticking = false; }
  }
  if (startWorker) setInterval(() => tick().catch(() => {}), 15000).unref();
  const handle = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(e.status >= 400 && e.status < 600 ? e.status : 502).json({ error: note(e, 'The provider could not complete this request. Check Connections in Settings.') }); }
  };
  app.get(api + '/find', access, handle(async req => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2 || q.length > 200) throw fault('Enter 2 to 200 characters.', 400);
    const source = metadata.lookup.sources.hardcover;
    const isbn = /^[\dXx\s-]+$/.test(q) && isbn13(q);
    const hits = isbn ? [await source.byIsbn(isbn)] : await source.search({ title: q, limit: 20 });
    if (hits[0]?.error) throw fault(hits[0].error, 502);
    return hits.filter(h => h?.title && /^\d+$/.test(h.sourceId)).map(h => {
      const book = { id: String(h.sourceId), title: h.title, authors: h.authors.filter(a => a.role === 'author' || a.role === 'editor').map(a => a.name),
        isbns: [...new Set([h.isbn13, h.isbn10, ...(h.isbns || [])].map(isbn13).filter(Boolean))], year: h.firstPublished, cover: h.coverUrl };
      catalogue.set(book.id, book);
      return { ...book, owned: owned(book), wanted: !!read(book.id) };
    });
  }));
  app.get(api, access, handle(() => db.prepare('SELECT id,book,status,message,release_title,protocol,progress,book_id,updated FROM book_download_wanted ORDER BY updated DESC').all()
    .map(row => ({ ...row, book: JSON.parse(row.book) }))));
  app.get(api + '/activity', access, handle(() => db.prepare('SELECT * FROM book_download_events ORDER BY seq DESC LIMIT 200').all()));
  app.get(api + '/:id/releases', access, handle(async req => (await choices(bookOf(req.params.id))).map(({ url, ...release }) => release)));
  app.post(api + '/:id/want', access, handle(req => { add(bookOf(req.params.id)); return { ok: true }; }));
  app.post(api + '/:id/grab', access, handle(async req => {
    const id = req.params.id, book = bookOf(id), row = read(id);
    if (busy.has(id) || (row && !editable.has(row.status))) throw fault('This request is already active. Refresh Wanted.');
    const release = releases.get(id + '/' + String(req.body?.release));
    if (!release) throw fault('Refresh Releases before choosing a download.');
    add(book); busy.add(id);
    try { await grab(book, release); } finally { busy.delete(id); }
    return { ok: true };
  }));
  app.post(api + '/:id/retry', access, handle(req => {
    const row = read(req.params.id);
    if (!row || busy.has(row.id)) throw fault('This job is unavailable or busy.');
    if (row.status === 'unconfirmed') update(row.id, 'tracking', 'Checking the client again.', 0, { submitted: Date.now() });
    else if (row.status === 'import-review') update(row.id, 'importing', 'Retrying import.', 0);
    else if (editable.has(row.status)) update(row.id, 'wanted', 'Checking for releases.', 0);
    else throw fault('This request is already active.');
    return { ok: true };
  }));
  app.delete(api + '/:id', access, handle(req => {
    const row = read(req.params.id);
    if (row && (busy.has(row.id) || (!editable.has(row.status) && row.status !== 'unconfirmed'))) throw fault('This job cannot be removed while active.');
    db.transaction(() => {
      if (row) event.run(row.id, JSON.parse(row.book).title, 'removed', 'Removed from Wanted.', Date.now(), row.release_title, null);
      db.prepare('DELETE FROM book_download_bad WHERE wanted=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_wanted WHERE id=?').run(req.params.id);
    })();
    return { ok: true };
  }));
  return { tick };
}
module.exports = { registerBookDownloads };

