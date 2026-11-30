'use strict';
const fs = require('node:fs/promises');
const { createClients } = require('./downloadClients');
const { completedPath, candidates } = require('./downloadImport');
const { definitions, resolveSetting, bookMapping, validateSetting } = require('./downloadSettings');

function registerBookConnections({ app, db, getSetting, secrets, requireAdmin, qbtLogin, env = process.env, clients = createClients(getSetting, qbtLogin) }) {
  const api = '/api/settings/ebook-downloads';
  function describe() {
    const fields = {};
    for (const key of Object.keys(definitions)) {
      const { value, source } = resolveSetting(key, getSetting, env);
      fields[key] = { source, configured: !!value };
      if (!secrets.isSecret(key)) fields[key].value = value;
    }
    return { fields, sab: bookMapping('usenet', getSetting, env), qbt: bookMapping('torrent', getSetting, env) };
  }
  app.get(api, requireAdmin, (req, res) => res.set('Cache-Control', 'no-store').json(describe()));
  const write = db.transaction(entries => {
    const put = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)');
    for (const [key, value] of entries) put.run(key, secrets.isSecret(key) ? secrets.seal(value) : value);
  });
  app.put(api, requireAdmin, (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Expected ebook settings.' });
    let entries;
    try { entries = Object.entries(req.body).map(([key, value]) => [key, validateSetting(key, value)]); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    if (entries.some(([key, value]) => secrets.isSecret(key) && value) && !secrets.status().configured) {
      return res.status(409).json({ error: 'Configure OMNIBUS_SECRET before saving a member key.' });
    }
    write(entries);
    res.set('Cache-Control', 'no-store').json(describe());
  });
  app.post(api + '/test/:protocol', requireAdmin, async (req, res) => {
    const protocol = req.params.protocol;
    if (!['usenet', 'torrent'].includes(protocol)) return res.status(404).json({ error: 'Unknown ebook client.' });
    const { mount, category } = bookMapping(protocol, getSetting, env);
    try { await clients.prepare(protocol); }
    catch (error) {
      const message = /^(Create the ebook category|Connect SABnzbd)/.test(error.message) ? error.message : 'Check the shared client URL, credentials and ebook category.';
      return res.json({ ok: false, message });
    }
    try {
      if (!(await fs.stat(mount)).isDirectory()) throw Error();
      await fs.access(mount, fs.constants.R_OK | fs.constants.X_OK);
    } catch { return res.json({ ok: false, message: 'Connected, but Omnibus cannot read the completed folder at ' + mount + '. Check the Docker mount.' }); }
    let reported;
    try {
      reported = await clients.completedSample(protocol);
      if (!reported) return res.json({ ok: true, message: 'Connected · category ' + category + ' and mount found. No completed ebook in recent history to verify the mapping.' });
      const local = await completedPath(protocol, reported, env, getSetting);
      const [file] = await candidates(local);
      if (!file) return res.json({ ok: false, message: 'Folder resolves, but the sample contains no supported ebook.', reported });
      await fs.access(file, fs.constants.R_OK);
      res.json({ ok: true, message: 'Completed ebook is readable at ' + file, reported });
    } catch {
      res.json({ ok: false, message: reported ? 'The reported path does not map to a readable ebook under ' + mount + '. Check the client folder and Docker mount.' : 'Connected, but could not read the client history.', reported });
    }
  });
}
module.exports = { registerBookConnections };
