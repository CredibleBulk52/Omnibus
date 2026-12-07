'use strict';
// ─── Settings and AI routes (moved out of server.js, step 10, 2026-12 clean-up) ───
// The Settings API (what non-admins may read), the publisher config and its enricher config, the folder suggestion
// for a new monitored series, the connection tests, the model menus, Settings › AI Models and AI usage, the qBittorrent
// login, the filesystem browser, branding, folders and storage. Moved unchanged.
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const express = require('express');

const NEEDS = ['ai', 'aiInfo', 'aiModels', 'aiRouting', 'aiTaskLabel', 'app', 'auth', 'COMICS_PATH', 'cvApiGet', 'db', 'DB_BACKUP_DIR', 'DB_PATH', 'flareSolverrUrl', 'GENRE_DEFS', 'GENRE_VERSION', 'getAnthropicKey', 'getCVKey', 'getGeminiKey', 'getOpenAIKey', 'getSetting', 'hasAiProvider', 'logger', 'metron', 'oidc', 'requireAdmin', 'requireAuth', 'requireDownloadAccess', 'secrets'];
module.exports.NEEDS = NEEDS;

module.exports.registerSettingsRoutes = function registerSettingsRoutes(deps) {
  const missing = NEEDS.filter(k => deps[k] === undefined);
  if (missing.length) throw new Error(`registerSettingsRoutes: missing ${missing.join(', ')}`);
  const { ai, aiInfo, aiModels, aiRouting, aiTaskLabel, app, auth, COMICS_PATH, cvApiGet, db, DB_BACKUP_DIR, DB_PATH, flareSolverrUrl, GENRE_DEFS, GENRE_VERSION, getAnthropicKey, getCVKey, getGeminiKey, getOpenAIKey, getSetting, hasAiProvider, logger, metron, oidc, requireAdmin, requireAuth, requireDownloadAccess, secrets } = deps;

  // ─── Settings API ────────────────────────────────────────────────
  const { definitions: ebookConnectionFields } = require('./books/downloadSettings');
  require('./books/connectionRoutes').registerBookConnections({ app, db, getSetting, secrets, requireAdmin, qbtLogin });

  // Settings hold API keys and service passwords, so only the admin sees them.
  // Other users get just the flags the app's menus need.
  const USER_VISIBLE_SETTINGS = ['download_manager_admin_only', 'catalog_publisher_notes', 'shelves_enabled'];   // catalog_publisher_notes: admin text on the Essentials publisher bars (2026-10-28); shelves_enabled: the series page's views (2026-11-14)
  //   // legacy_edit_order and legacy_admin_pages retired 2026-10-26 (old Edit Order mode, Events Admin / Canon Admin).
  app.get('/api/settings', (req, res) => {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const isAdminUser = req.user?.role === 'admin';
    const obj = {};
    rows.forEach(r => {
      if (!Object.hasOwn(ebookConnectionFields, r.key) && (isAdminUser || USER_VISIBLE_SETTINGS.includes(r.key))) {
        obj[r.key] = secrets.isSecret(r.key) ? secrets.mask(r.value, r.key) : r.value;
      }
    });
    // A user gets their own answer under this name (downloadAccess.js, 2026-12-02): 'false' when they may download
    // (downloads are open to all, or an admin marked them in People), so every page's one check stays right.
    if (!isAdminUser) obj.download_manager_admin_only = auth.mayDownload(req.user) ? 'false' : 'true';
    res.json(obj);
  });

  app.post('/api/settings', requireAdmin, (req, res) => {
    const updates = req.body;
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    Object.entries(updates).forEach(([k, v]) => {
      if (Object.hasOwn(ebookConnectionFields, k)) return;
      if (!secrets.isSecret(k)) return stmt.run(k, v);
      if (secrets.isMask(v)) return;                          // the masked value came back unchanged
      stmt.run(k, secrets.seal(typeof v === 'string' ? v.trim() : v));
    });
    res.json({ success: true });
  });

  // ─── Publisher config helper ──────────────────────────────────────
  function getPublisherConfig() {
    const publishers = db.prepare('SELECT * FROM publisher_config ORDER BY publisher ASC').all();
    return publishers.map(pub => ({
      ...pub,
      use_folder_detection: !!pub.use_folder_detection,
      eras: db.prepare('SELECT * FROM publisher_eras WHERE publisher_id = ? ORDER BY sort_order ASC, start_year ASC').all(pub.id),
      imprints: db.prepare('SELECT * FROM publisher_imprints WHERE publisher_id = ?').all(pub.id),
      skip_patterns: db.prepare('SELECT id, pattern FROM publisher_skip_patterns WHERE publisher_id = ?').all(pub.id),
    }));
  }

  // Build enricher config from DB — used by all script spawn calls
  function buildEnricherConfig(force = false, run = null) {
    const publishers = getPublisherConfig();
    const pubConfig = {};
    for (const pub of publishers) {
      pubConfig[pub.publisher.toLowerCase().replace(/\s+/g, '_')] = {
        display_name: pub.publisher,
        use_folder_detection: pub.use_folder_detection,
        eras: pub.eras.map(e => ({ name: e.name, start_year: e.start_year, end_year: e.end_year, folder: e.folder || null })),
        imprints: pub.imprints.map(i => ({ pattern: i.pattern, name: i.name })),
        skip_patterns: pub.skip_patterns.map(p => p.pattern),
      };
    }
    return {
      api_keys: {
        comicvine: getCVKey(),
        anthropic: getAnthropicKey(),
        openai: getOpenAIKey(),
        // Metron first for series facts and issue dates (enricher.py MetronClient, 2026-11-13).
        metron: getSetting('metron_api_token') || process.env.METRON_API_TOKEN || '',
      },
      anthropic: {
        model: aiRouting.pick('enricher'),   // trial split applies per enricher run
      },
      publishers: pubConfig,
      enrichment: {
        enrich_description: true,
        enrich_characters: true,
        enrich_genre: true,
        enrich_era: true,
        skip_if_enriched_within_days: force ? 0 : 30,
        force_description: force,
      },
      // The genre list and its definitions (genres.js) and the AI run for this process.
      genres: { version: GENRE_VERSION, list: GENRE_DEFS.map(g => ({ name: g.name, definition: g.definition })) },
      ...(run ? { ai_run: { id: run.id } } : {}),
    };
  }

  require('./branding').registerBranding(app, { db, requireAuth, requireAdmin, express, sharp: require('sharp') });

  // ─── Publisher config API ─────────────────────────────────────────
  // GET all publishers
  app.get('/api/publishers', requireAdmin, (req, res) => {
    res.json(getPublisherConfig());
  });

  // POST create publisher
  app.post('/api/publishers', requireAdmin, (req, res) => {
    const { publisher, use_folder_detection = false } = req.body;
    if (!publisher) return res.status(400).json({ error: 'publisher name required' });
    try {
      const info = db.prepare('INSERT INTO publisher_config (publisher, use_folder_detection) VALUES (?, ?)')
        .run(publisher.trim(), use_folder_detection ? 1 : 0);
      res.json({ id: info.lastInsertRowid });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // PATCH update publisher
  app.patch('/api/publishers/:id', requireAdmin, (req, res) => {
    const { publisher, use_folder_detection } = req.body;
    try {
      if (publisher !== undefined)
        db.prepare('UPDATE publisher_config SET publisher = ?, updated_at = datetime(\'now\') WHERE id = ?').run(publisher, req.params.id);
      if (use_folder_detection !== undefined)
        db.prepare('UPDATE publisher_config SET use_folder_detection = ?, updated_at = datetime(\'now\') WHERE id = ?').run(use_folder_detection ? 1 : 0, req.params.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE publisher (cascades to eras/imprints/skip_patterns)
  app.delete('/api/publishers/:id', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM publisher_config WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  // POST add era to publisher
  app.post('/api/publishers/:id/eras', requireAdmin, (req, res) => {
    const { name, start_year, end_year, sort_order = 0, folder = null } = req.body;
    if (!name) return res.status(400).json({ error: 'era name required' });
    try {
      const info = db.prepare('INSERT INTO publisher_eras (publisher_id, name, start_year, end_year, sort_order, folder) VALUES (?, ?, ?, ?, ?, ?)')
        .run(req.params.id, name, start_year || null, end_year || null, sort_order, folder || null);
      res.json({ id: info.lastInsertRowid });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // PATCH update era
  app.patch('/api/publishers/:id/eras/:eraId', requireAdmin, (req, res) => {
    const { name, start_year, end_year, sort_order, folder = null } = req.body;
    try {
      db.prepare('UPDATE publisher_eras SET name = ?, start_year = ?, end_year = ?, sort_order = ?, folder = ? WHERE id = ? AND publisher_id = ?')
        .run(name, start_year || null, end_year || null, sort_order ?? 0, folder || null, req.params.eraId, req.params.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE era
  app.delete('/api/publishers/:id/eras/:eraId', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM publisher_eras WHERE id = ? AND publisher_id = ?').run(req.params.eraId, req.params.id);
    res.json({ ok: true });
  });

  // POST add imprint to publisher
  app.post('/api/publishers/:id/imprints', requireAdmin, (req, res) => {
    const { pattern, name } = req.body;
    if (!pattern || !name) return res.status(400).json({ error: 'pattern and name required' });
    try {
      const info = db.prepare('INSERT INTO publisher_imprints (publisher_id, pattern, name) VALUES (?, ?, ?)')
        .run(req.params.id, pattern, name);
      res.json({ id: info.lastInsertRowid });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE imprint
  app.delete('/api/publishers/:id/imprints/:imprintId', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM publisher_imprints WHERE id = ? AND publisher_id = ?').run(req.params.imprintId, req.params.id);
    res.json({ ok: true });
  });

  // POST add skip pattern
  app.post('/api/publishers/:id/skip-patterns', requireAdmin, (req, res) => {
    const { pattern } = req.body;
    if (!pattern) return res.status(400).json({ error: 'pattern required' });
    try {
      const info = db.prepare('INSERT INTO publisher_skip_patterns (publisher_id, pattern) VALUES (?, ?)').run(req.params.id, pattern);
      res.json({ id: info.lastInsertRowid });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE skip pattern
  app.delete('/api/publishers/:id/skip-patterns/:patternId', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM publisher_skip_patterns WHERE id = ? AND publisher_id = ?').run(req.params.patternId, req.params.id);
    res.json({ ok: true });
  });

  // ─── Directory suggestion for new monitored series ─────────────────
  // Takes publisher name + year, returns a suggested path based on publisher
  // config eras (year-range primary, folder field for path construction).
  app.get('/api/publishers/suggest-directory', requireAuth, (req, res) => {
    try {
      // A publisher is a folder name, never a path: no "..", slashes or other separators (CodeQL, 2026-11-12).
      const publisher = typeof req.query.publisher === 'string' ? req.query.publisher.replace(/[/\\:*?"<>|\0]/g, '').replace(/^\.+$/, '').trim().slice(0, 120) : '';
      const { year } = req.query;
      const yearNum = year ? parseInt(year) : null;
      const publishers = getPublisherConfig();

      // Match publisher config by name (case-insensitive substring)
      const pubLower = (publisher || '').toLowerCase();
      const pub = publishers.find(p => pubLower.includes(p.publisher.toLowerCase()) || p.publisher.toLowerCase().includes(pubLower));

      if (!pub) {
        // No publisher config — suggest /comics/<publisher name>
        const pubFolder = publisher ? `${COMICS_PATH}/${publisher}` : COMICS_PATH;
        const exists = fs.existsSync(pubFolder);
        return res.json({ suggested: pubFolder, era: null, confidence: 'low', exists, reason: 'No publisher config found' });
      }

      // Find matching era
      let matchedEra = null;
      if (yearNum) {
        for (const era of pub.eras) {
          const start = era.start_year;
          const end = era.end_year;
          if ((start === null || yearNum >= start) && (end === null || yearNum <= end)) {
            matchedEra = era;
            break;
          }
        }
      }

      // Build path
      // Publisher root: COMICS_PATH/<publisher.publisher>
      const pubRoot = `${COMICS_PATH}/${pub.publisher}`;

      let suggestedPath, confidence, reason;
      if (matchedEra && matchedEra.folder) {
        // Best case: era matched and has a folder defined
        suggestedPath = `${pubRoot}/${matchedEra.folder}`;
        confidence = 'high';
        reason = `${pub.publisher} · ${matchedEra.name} era`;
      } else if (matchedEra && !matchedEra.folder) {
        // Era matched but no folder — suggest publisher root
        suggestedPath = pubRoot;
        confidence = 'medium';
        reason = `${pub.publisher} · ${matchedEra.name} era (no folder configured for this era)`;
      } else if (yearNum) {
        // No era matched — suggest publisher root
        suggestedPath = pubRoot;
        confidence = 'low';
        reason = `${pub.publisher} · no era matched for ${yearNum}`;
      } else {
        suggestedPath = pubRoot;
        confidence = 'low';
        reason = `${pub.publisher} · no year provided`;
      }

      const exists = fs.existsSync(suggestedPath);

      // Also return all eras with folders so the UI can offer manual era selection
      const erasWithFolders = pub.eras.filter(e => e.folder).map(e => ({
        id: e.id, name: e.name, folder: e.folder,
        path: `${pubRoot}/${e.folder}`,
        exists: fs.existsSync(`${pubRoot}/${e.folder}`),
      }));

      // Also return imprint folders so the UI can offer them as picker options.
      // Imprints aren't auto-suggested (no reliable signal at series-add time —
      // CV doesn't reliably expose imprint membership) but they should appear
      // alongside era folders so the user can pick "Ultimate Comics" or
      // "Black Label" instead of the year-based era folder when relevant.
      // Once the file is placed under an imprint folder, enricher.py picks it
      // up via path-based detection and writes the imprint into series.json.
      // Pattern field IS the folder name on disk — see PublisherSettings UI
      // which surfaces this as "Folder pattern".
      const imprintsWithFolders = pub.imprints.map(i => ({
        id: i.id, name: i.name, folder: i.pattern,
        path: `${pubRoot}/${i.pattern}`,
        exists: fs.existsSync(`${pubRoot}/${i.pattern}`),
      }));

      res.json({
        suggested: suggestedPath,
        era: matchedEra ? { name: matchedEra.name, folder: matchedEra.folder } : null,
        publisher: pub.publisher,
        pubRoot,
        confidence,
        reason,
        exists,
        erasWithFolders,
        imprintsWithFolders,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Test Prowlarr connection
  app.get('/api/settings/test/prowlarr', requireAdmin, async (req, res) => {
    try {
      const url = getSetting('prowlarr_url') || process.env.PROWLARR_URL;
      const key = getSetting('prowlarr_api_key') || process.env.PROWLARR_API_KEY;
      const r = await axios.get(`${url}/api/v1/indexer`, {
        headers: { 'X-Api-Key': key },
        timeout: 5000,
      });
      res.json({ ok: true, indexers: r.data.length });
    } catch (e) {
      res.json({ ok: false, error: e.message });
    }
  });

  // Test SABnzbd connection
  app.get('/api/settings/test/sabnzbd', requireAdmin, async (req, res) => {
    try {
      const url = getSetting('sabnzbd_url') || process.env.SABNZBD_URL;
      const key = getSetting('sabnzbd_api_key') || process.env.SABNZBD_API_KEY;
      const r = await axios.get(`${url}/api`, {
        params: { apikey: key, mode: 'version', output: 'json' },
        timeout: 5000,
      });
      res.json({ ok: true, version: r.data.version });
    } catch (e) {
      res.json({ ok: false, error: e.message });
    }
  });

  // Single sign-on (2026-12-05): ask the provider's token endpoint to trade a made-up code. A provider that knows the
  // client answers that the code is wrong (invalid_grant); a wrong client ID or secret is invalid_client.
  app.get('/api/settings/test/oidc', requireAdmin, async (req, res) => {
    const o = oidc();
    if (!o.OIDC_BASE_URL || !o.OIDC_CLIENT_ID || !o.OIDC_CLIENT_SECRET) return res.json({ ok: false, error: 'Fill in the provider address, client ID and client secret, then save' });
    if (!/^https?:\/\//i.test(o.OIDC_BASE_URL)) return res.json({ ok: false, error: 'The provider address must start with https:// (or http://)' });
    try {
      const r = await axios.post(`${o.OIDC_BASE_URL}/token/`, new URLSearchParams({ grant_type: 'authorization_code', code: 'omnibus-connection-test',
        redirect_uri: o.OIDC_REDIRECT_URI, client_id: o.OIDC_CLIENT_ID, client_secret: o.OIDC_CLIENT_SECRET }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000, maxRedirects: 0, validateStatus: () => true });
      const err = String(r.data?.error || '');
      const local = /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(o.OMNIBUS_URL);
      const warning = local ? `People are sent back to ${o.OIDC_REDIRECT_URI}: set the Omnibus address to the one people open, and add that callback to the provider.` : null;
      if (err === 'invalid_client' || err === 'unauthorized_client') return res.json({ ok: false, error: 'The provider does not accept this client ID and secret' });
      if (r.status === 404 || (!err && r.status >= 300)) return res.json({ ok: false, error: `No sign-in service at ${o.OIDC_BASE_URL}/token/ (HTTP ${r.status}): check the provider address` });
      if (err) return res.json({ ok: true, version: 'Provider and client accepted', warning });
      res.json({ ok: false, error: `Unexpected answer from the provider (HTTP ${r.status})` });
    } catch (e) {
      res.json({ ok: false, error: `Could not reach the provider: ${e.message}` });
    }
  });

  // FlareSolverr answers its address with { msg: 'FlareSolverr is ready!', version }.
  app.get('/api/settings/test/flaresolverr', requireAdmin, async (req, res) => {
    const url = flareSolverrUrl();
    try {
      const r = await axios.get(`${url}/`, { timeout: 8000, validateStatus: () => true });
      if (r.status === 200 && /flaresolverr/i.test(JSON.stringify(r.data || ''))) return res.json({ ok: true, version: r.data?.version ? `FlareSolverr ${r.data.version}` : 'FlareSolverr is ready' });
      res.json({ ok: false, error: `${url} answered, but not as FlareSolverr (HTTP ${r.status})` });
    } catch (e) { res.json({ ok: false, error: `Could not reach FlareSolverr at ${url}: ${e.message}` }); }
  });

  app.get('/api/settings/test/metron', requireAdmin, async (req, res) => {
    try {
      if (!(getSetting('metron_api_token') || process.env.METRON_API_TOKEN)) return res.json({ ok: false, error: 'No API token set' });
      const r = await metron.test();
      res.json({ ok: true, version: 'Metron API' + (r.lists != null ? ` (reading lists reachable)` : '') });
    } catch (e) { res.json({ ok: false, error: e.message }); }
  });

  app.get('/api/settings/test/comicvine', requireAdmin, async (req, res) => {
    try {
      const key = getCVKey();
      if (!key) return res.json({ ok: false, error: 'No API key set' });
      const r = await cvApiGet('https://comicvine.gamespot.com/api/types/', {
        params: { api_key: key, format: 'json' },
        timeout: 8000,
      });
      if (r.data.status_code === 1) res.json({ ok: true, version: 'ComicVine API' });
      else res.json({ ok: false, error: r.data.error || 'Unknown error' });
    } catch (e) {
      res.json({ ok: false, error: e.message });
    }
  });

  // ─── Anthropic models for the Settings menus ─────────────────────
  // Lists the models this API key can use (Anthropic Models API), with list
  // prices and notes from modelCatalog.js, cheapest first. Falls back to the
  // ids already in use when the API can't be reached.
  const modelCatalog = require('./modelCatalog');
  // Model menus: each connected provider's current models (backend/modelCatalog.js).
  const _modelLists = {};
  async function providerModels(provider, refresh) {
    const hit = _modelLists[provider];
    if (hit && Date.now() - hit.at < 10 * 60 * 1000 && !refresh) return hit.data;
    let raw = [], source = 'api', error = null;
    const key = provider === 'openai' ? getOpenAIKey() : provider === 'gemini' ? getGeminiKey() : getAnthropicKey();
    if (key) {
      try {
        const r = provider === 'openai'
          ? await axios.get('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` }, timeout: 10000 })
          : provider === 'gemini'
            ? await axios.get('https://generativelanguage.googleapis.com/v1beta/models', { params: { pageSize: 200 }, headers: { 'x-goog-api-key': key }, timeout: 10000 })
            : await axios.get('https://api.anthropic.com/v1/models', { params: { limit: 100 }, headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, timeout: 10000 });
        raw = provider === 'gemini' ? (r.data?.models || []) : (r.data?.data || []);
        if (provider === 'gemini') logger.info('ai', 'Gemini models listed', { ids: raw.map(m => String(m.name || '').replace(/^models\//, '')).join(', ').slice(0, 2000) });
      } catch (e) { error = e.response?.data?.error?.message || e.message; }
    } else error = 'No API key set';
    if (!key && provider !== 'anthropic') return { provider, source: 'none', error, models: [] };
    if (!raw.length) { raw = provider === 'openai' ? modelCatalog.OPENAI_FALLBACK : provider === 'gemini' ? modelCatalog.GEMINI_FALLBACK : modelCatalog.FALLBACK; source = 'fallback'; }
    const models = provider === 'openai'
      ? modelCatalog.currentOpenAIModels(raw)
      : provider === 'gemini'
        ? modelCatalog.currentGeminiModels(raw)
        : modelCatalog.currentModels(raw.map(modelCatalog.describe)).map(m => ({ ...m, provider: 'anthropic' }));
    const data = { provider, source, error, models };
    if (source === 'api') _modelLists[provider] = { at: Date.now(), data };
    return data;
  }
  app.get('/api/settings/anthropic-models', requireAdmin, async (req, res) => {
    try { res.json(await providerModels('anthropic', req.query.refresh === '1')); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/ai/models', requireAdmin, async (req, res) => {
    try {
      const lists = await Promise.all(['anthropic', 'openai', 'gemini'].map(p => providerModels(p, req.query.refresh === '1')));
      res.json({ models: lists.flatMap(l => l.models), sources: Object.fromEntries(lists.map(l => [l.provider, { source: l.source, error: l.error }])),
        source: lists[0].source, error: lists[0].error });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── Settings → AI Models ─────────────────────────────────────────
  // Two top-level models and the tasks that follow them, plus provider keys.
  app.get('/api/ai/settings', requireAdmin, (req, res) => {
    try {
      res.json({
        ...aiRouting.snapshot(),
        tiers: aiModels.TIERS,
        providers: [
          {
            id: 'anthropic',
            label: 'Anthropic (Claude)',
            keySet: !!getAnthropicKey(),
            fromEnv: !getSetting('anthropic_api_key') && !!process.env.ANTHROPIC_API_KEY,
            features: aiModels.PROVIDER_FEATURES.anthropic,
          },
          {
            id: 'openai',
            label: 'OpenAI (GPT)',
            keySet: !!getOpenAIKey(),
            fromEnv: !getSetting('openai_api_key') && !!process.env.OPENAI_API_KEY,
            features: aiModels.PROVIDER_FEATURES.openai,
          },
          {
            id: 'gemini',
            label: 'Google (Gemini)',
            keySet: !!getGeminiKey(),
            fromEnv: !getSetting('gemini_api_key') && !!process.env.GEMINI_API_KEY,
            features: aiModels.PROVIDER_FEATURES.gemini,
            lookupOnly: true,
          },
        ],
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/ai/settings', requireAdmin, (req, res) => {
    try {
      const rows = aiModels.settingsRows(req.body || {});
      for (const k of ['anthropic_api_key', 'openai_api_key', 'gemini_api_key']) if (typeof req.body?.[k] === 'string' && !secrets.isMask(req.body[k])) rows.push([k, req.body[k].trim()]);
      // Refuse a combination that would send a web-search/tool task to a provider that cannot do it.
      const proposed = new Map(rows);
      // Keys saved in this same request count as connected.
      const keyFor = { anthropic: 'anthropic_api_key', openai: 'openai_api_key', gemini: 'gemini_api_key' };
      const problems = aiModels.routingProblems(k => proposed.has(k) ? proposed.get(k) : getSetting(k),
        { hasProvider: p => (proposed.has(keyFor[p]) ? !!proposed.get(keyFor[p]) : false) || hasAiProvider(p) });
      if (problems.length) {
        const needs = problems.filter(p => p.reason !== 'lookup_only'), lookup = problems.filter(p => p.reason === 'lookup_only');
        const parts = [];
        if (needs.length) parts.push(`These tasks need Claude (web search or Comic Book Guy tools): ${needs.map(p => p.label).join(', ')}. Choose a Claude model for them.`);
        if (lookup.length) parts.push(`Gemini runs only lookups and page reading (Web Search, Recap – Summary Writer, Recap – Page Reader, Top Shelf – Category Check), not: ${lookup.map(p => p.label).join(', ')}.`);
        return res.status(400).json({ error: parts.join(' '), problems });
      }
      const put = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      db.transaction(() => { for (const [k, v] of rows) put.run(k, secrets.isSecret(k) ? secrets.seal(v) : v); })();
      res.json({ ok: true, ...aiRouting.snapshot() });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // ─── AI usage (Settings → AI Models → Usage) ─────────────────────
  // Period: since the last reset, or the last N days. Source: "live" = real use (questions, generators
  // and recap lookups), "test" = test runs, "all".
  function aiUsageWindow(q) {
    const since = Number(getSetting('ai_usage_since')) || 0;
    const days = parseInt(q.days, 10);
    const from = Math.max(since, days > 0 ? Date.now() - days * 86400000 : 0);
    const source = ['live', 'test'].includes(q.source) ? q.source : null;
    const where = `at >= ?${source === 'live' ? " AND source IN ('live', 'recap')" : source === 'test' ? " AND source = 'test'" : ''}`;
    return { since, from, source, where, args: [from] };
  }
  const callCost = c => (c.cost != null ? c.cost : modelCatalog.estimateCost(c.model, c));
  // ⓘ details and the top-bar AI activity feed (aiInfo.js, 2026-11-09).
  aiInfo.registerAiInfo({ app, db, requireAdmin, displayName: m => modelCatalog.displayName(m), taskLabel: aiTaskLabel, callCost });
  app.get('/api/ai/usage', requireAdmin, (req, res) => {
    try {
      const { since, from, source, where, args } = aiUsageWindow(req.query);
      const calls = db.prepare(`SELECT id, job_id, task, tier, provider, model, ok, ms, day, input_tokens, output_tokens, cache_read, cache_write, web_searches, thinking_tokens, cost FROM ai_calls WHERE ${where} ORDER BY at, id`).all(...args);
      const jobOutcome = new Map(db.prepare(`SELECT id, task, outcome FROM ai_jobs WHERE ${where}`).all(...args).map(j => [j.id, j]));
      // Each task's own share of a job (2026-10-23): a Comic Book Guy question that used Web Search counts
      // under Quick Answers and under Web Search, each with its own calls and cost, so task totals add up.
      // A job's outcome applies to the task that produced its result; other tasks count a call that
      // worked as good. Calls logged before jobs existed count as one job each.
      const parts = new Map();
      for (const c of calls) {
        const key = `${c.job_id || `call-${c.id}`}|${c.task || ''}`;
        if (!parts.has(key))
          parts.set(key, {
            job_id: c.job_id,
            task: c.task,
            tier: c.tier || aiModels.TASKS.find(t => t.id === c.task)?.tier || null,
            day: c.day,
            calls: 0,
            failed_calls: 0,
            ms: 0,
            cost: 0,
            input_tokens: 0,
            output_tokens: 0,
            cache_read: 0,
            web_searches: 0,
          });
        const j = parts.get(key);
        j.provider = c.provider; j.model = c.model;   // the last call's model (the one that produced the result)
        j.calls++; if (!c.ok) j.failed_calls++; j.ms += c.ms || 0;
        j.cost += callCost(c); j.input_tokens += c.input_tokens; j.output_tokens += c.output_tokens; j.cache_read += c.cache_read; j.web_searches += c.web_searches;
        if (c.thinking_tokens != null) { j.thinking_tokens = (j.thinking_tokens || 0) + c.thinking_tokens; j.output_measured = (j.output_measured || 0) + c.output_tokens; }
      }
      const GOOD = new Set(['ok', 'matched', 'written']);
      const outcomeOf = j => { const job = j.job_id && jobOutcome.get(j.job_id); return (job && job.outcome && job.task === j.task) ? job.outcome : (j.failed_calls >= j.calls ? 'error' : 'ok'); };
      const all = [...parts.values()].map(j => ({ ...j, provider: ['openai', 'gemini'].includes(j.provider) ? j.provider : 'anthropic', outcome: outcomeOf(j) }));
      const tests = all.filter(j => j.task === 'connection_test'), work = all.filter(j => j.task !== 'connection_test');
      const pct = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))] : 0;
      const stats = list => {
        const times = list.map(j => j.ms || 0).sort((a, b) => a - b), cost = list.reduce((a, j) => a + j.cost, 0);
        const problems = {};
        for (const j of list) if (!GOOD.has(j.outcome)) problems[j.outcome] = (problems[j.outcome] || 0) + 1;
        const good = list.filter(j => GOOD.has(j.outcome)).length;
        return { jobs: list.length, calls: list.reduce((a, j) => a + (j.calls || 1), 0), cost: Math.round(cost * 1e6) / 1e6,
          cost_per_job: list.length ? Math.round((cost / list.length) * 1e6) / 1e6 : 0, cost_per_1000: list.length ? Math.round((cost / list.length) * 1000 * 100) / 100 : 0,
          good, good_rate: list.length ? Math.round((good / list.length) * 1000) / 10 : null, problems,
          median_ms: pct(times, 0.5), p90_ms: pct(times, 0.9),
          input_tokens: list.reduce((a, j) => a + j.input_tokens, 0), output_tokens: list.reduce((a, j) => a + j.output_tokens, 0),
          cache_read: list.reduce((a, j) => a + j.cache_read, 0), web_searches: list.reduce((a, j) => a + j.web_searches, 0),
          ...(() => {   // share of output spent thinking, over calls where it was measured (from 2026-10-22)
            const t = list.reduce((a, j) => a + (j.thinking_tokens || 0), 0), o = list.reduce((a, j) => a + (j.output_measured || 0), 0);
            return { thinking_tokens: t, thinking_share: o ? Math.round((t / o) * 1000) / 10 : null };
          })() };
      };
      const split = (keyOf, meta) => {
        const groups = new Map();
        for (const j of work) { const k = keyOf(j) || 'other'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(j); }
        return [...groups].map(([k, list]) => ({
          key: k,
          ...meta(k, list),
          anthropic: stats(list.filter(j => j.provider === 'anthropic')),
          openai: stats(list.filter(j => j.provider === 'openai')),
          gemini: stats(list.filter(j => j.provider === 'gemini')),
          all: stats(list),
        }));
      };
      const taskOrder = aiModels.TASKS.map(t => t.id);
      const byTask = split(j => j.task, k => { const t = aiModels.TASKS.find(x => x.id === k); return { label: t?.label || `Other (${k})`, tier: t?.tier || null }; })
        .sort((a, b) => (taskOrder.indexOf(a.key) + 1 || 99) - (taskOrder.indexOf(b.key) + 1 || 99));
      const byTier = split(j => j.tier, k => ({ label: k === 'quick' ? 'Quick model tasks' : k === 'generation' ? 'Generation model tasks' : 'Other' }))
        .sort((a, b) => (a.key === 'quick' ? 0 : a.key === 'generation' ? 1 : 2) - (b.key === 'quick' ? 0 : b.key === 'generation' ? 1 : 2));
      // Short rows for expansions (2026-10-23): a model's tasks, a provider's models.
      const brief = (key, label, list) => { const st = stats(list); return { key, label, jobs: st.jobs, cost: st.cost, good_rate: st.good_rate }; };
      const groupBy = (list, keyOf) => { const m = new Map(); for (const j of list) { const k = keyOf(j) || 'other'; if (!m.has(k)) m.set(k, []); m.get(k).push(j); } return [...m]; };
      const taskName = k => aiModels.TASKS.find(x => x.id === k)?.label || `Other (${k})`;
      const byModel = split(j => j.model, (k, list) => ({ label: modelCatalog.displayName(k), provider: /^(openai|gemini):/.exec(k)?.[1] || 'anthropic', class: modelCatalog.modelClass(k),
        tasks: groupBy(list, j => j.task).map(([t, l]) => brief(t, taskName(t), l)).sort((a, b) => b.cost - a.cost) }))
        .sort((a, b) => b.all.cost - a.all.cost);
      const providerModels = Object.fromEntries(['anthropic', 'openai', 'gemini'].map(p => [p,
        groupBy(work.filter(j => j.provider === p), j => j.model).map(([m, l]) => brief(m, modelCatalog.displayName(m), l)).sort((a, b) => b.cost - a.cost)]));
      // Daily cost per provider (oldest first).
      const daysMap = new Map();
      for (const j of work) { const d = j.day || 'unknown'; if (!daysMap.has(d)) daysMap.set(d, { day: d, anthropic: 0, openai: 0, gemini: 0 }); daysMap.get(d)[j.provider] += j.cost; }
      const daily = [...daysMap.values()]
        .sort((a, b) => a.day.localeCompare(b.day))
        .map(d => ({
          ...d,
          anthropic: Math.round(d.anthropic * 1e4) / 1e4,
          openai: Math.round(d.openai * 1e4) / 1e4,
          gemini: Math.round(d.gemini * 1e4) / 1e4,
        }));
      const trials = aiModels.TASKS.map(t => ({ id: t.id, label: t.label, trial: aiRouting.trialFor(t.id) })).filter(t => t.trial);
      res.json({
        since,
        from,
        source: source || 'all',
        total: stats(work),
        anthropic: stats(work.filter(j => j.provider === 'anthropic')),
        openai: stats(work.filter(j => j.provider === 'openai')),
        gemini: stats(work.filter(j => j.provider === 'gemini')),
        providerModels,
        byTask,
        byTier,
        byModel,
        daily,
        trials,
        connectionTests: { count: tests.length, failed: tests.filter(j => j.outcome === 'error').length },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // A task's runs, newest first (2026-10-23, opened from a row of "By task"). A run is one piece of work
  // someone started (see ai.run); calls outside a run are grouped by job. Each run shows this task's
  // share and, when it used other tasks too, the whole run's cost. ?task=&days=&source=&offset=&limit=
  app.get('/api/ai/usage/runs', requireAdmin, (req, res) => {
    try {
      const task = String(req.query.task || '');
      if (!task) return res.status(400).json({ error: 'task required' });
      const offset = Math.max(0, parseInt(req.query.offset, 10) || 0), limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
      const { where, args } = aiUsageWindow(req.query);
      const calls = db.prepare(`SELECT id, at, ms, task, provider, model, ok, error, job_id, run_id, input_tokens, output_tokens, cache_read, cache_write, web_searches, cost FROM ai_calls WHERE ${where} ORDER BY at, id`).all(...args);
      const runs = new Map();
      for (const c of calls) {
        const key = c.run_id || c.job_id || `call-${c.id}`;
        if (!runs.has(key))
          runs.set(key, {
            key,
            run_id: c.run_id,
            start: Infinity,
            end: 0,
            calls: 0,
            cost: 0,
            tasks: new Set(),
            jobs: new Set(),
            mine: { calls: 0, failed: 0, cost: 0, models: new Set(), errors: [] },
          });
        const r = runs.get(key);
        r.start = Math.min(r.start, c.at - (c.ms || 0)); r.end = Math.max(r.end, c.at);
        r.calls++; r.cost += callCost(c); r.tasks.add(c.task); if (c.job_id) r.jobs.add(c.job_id);
        if (c.task === task) { r.mine.calls++; r.mine.cost += callCost(c); r.mine.models.add(c.model); if (!c.ok) { r.mine.failed++; if (c.error) r.mine.errors.push(c.error); } }
      }
      const list = [...runs.values()].filter(r => r.mine.calls).sort((a, b) => b.start - a.start);
      const page = list.slice(offset, offset + limit);
      const runInfo = db.prepare('SELECT label, user_id FROM ai_runs WHERE id = ?');
      const jobInfo = db.prepare('SELECT task, outcome, detail FROM ai_jobs WHERE id = ?');
      const userName = db.prepare('SELECT username FROM users WHERE id = ?');
      const GOOD = new Set(['ok', 'matched', 'written']);
      const order = aiModels.TASKS.map(t => t.id);
      res.json({ task, total: list.length, offset, runs: page.map(r => {
        const info = r.run_id ? runInfo.get(r.run_id) : null;
        const jobs = [...r.jobs].map(id => jobInfo.get(id)).filter(Boolean);
        const problem = jobs.find(j => j.outcome && !GOOD.has(j.outcome));
        const outcome = problem ? problem.outcome : r.mine.failed >= r.mine.calls ? 'error' : 'ok';
        const detail = (jobs.find(j => j.task === task && j.detail) || jobs.find(j => j.detail) || {}).detail || null;
        const others = [...r.tasks].filter(t => t !== task && t !== 'connection_test').sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
        return { at: r.start, ms: Math.max(0, r.end - r.start), label: info?.label || null, user: info?.user_id ? (userName.get(info.user_id)?.username || null) : null,
          models: [...r.mine.models].map(m => modelCatalog.displayName(m)), calls: r.mine.calls, failed: r.mine.failed, cost: Math.round(r.mine.cost * 1e6) / 1e6,
          run_calls: r.calls, run_cost: Math.round(r.cost * 1e6) / 1e6, other_tasks: others.map(aiTaskLabel), outcome, detail: problem?.detail || detail,
          error: r.mine.errors[0] ? String(r.mine.errors[0]).slice(0, 200) : null };
      }) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Every AI call in a recent window, oldest first, with estimated cost (2026-10-21: per-phase cost
  // breakdowns of a recap). ?minutes=120 (max 1440). Also written to the backups folder as
  // ai-calls-<time>.json so the analysis can be read on the host.
  app.get('/api/admin/ai/calls', requireAdmin, (req, res) => {
    try {
      const minutes = Math.min(Math.max(parseInt(req.query.minutes, 10) || 120, 1), 1440);
      const rows = db.prepare('SELECT at, task, provider, model, ok, error, ms, input_tokens, output_tokens, cache_read, cache_write, web_searches, job_id, run_id, source, cost FROM ai_calls WHERE at >= ? ORDER BY at')
        .all(Date.now() - minutes * 60000)
        .map(r => ({ ...r, time: new Date(r.at).toISOString(), cost_cents: Math.round(callCost(r) * 100 * 1000) / 1000 }));
      let file = null;
      try {
        file = path.join(DB_BACKUP_DIR, `ai-calls-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)}.json`);
        fs.writeFileSync(file, JSON.stringify(rows, null, 1));
      } catch (e) {
        file = null;
      }
      res.json({ minutes, calls: rows.length, total_cents: Math.round(rows.reduce((a, r) => a + r.cost_cents, 0) * 100) / 100, file });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/ai/usage/reset', requireAdmin, (req, res) => {
    const now = Date.now();
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('ai_usage_since', String(now));
    res.json({ ok: true, since: now });
  });

  app.get('/api/settings/test/anthropic', requireAdmin, async (req, res) => {
    try {
      const model = await ai.ping(req.query.model || undefined);   // any provider's model id (each checks its own key)
      res.json({ ok: true, version: model || 'Connected' });
    } catch (e) {
      const msg = e.response?.data?.error?.message || e.message;
      res.json({ ok: false, error: msg });
    }
  });


  // ─── qBittorrent helper — login and return session cookie ────────
  async function qbtLogin() {
    const url      = getSetting('qbittorrent_url');
    const username = getSetting('qbittorrent_username');
    const password = getSetting('qbittorrent_password');
    // qBittorrent 4.6+ requires Referer and Origin headers to pass Host validation.
    // Without these, requests from non-browser clients get 403.
    const qbtHeaders = {
      'Content-Type':  'application/x-www-form-urlencoded',
      'Referer':       url,
      'Origin':        url,
      'Host':          new URL(url).host,
    };
    const loginRes = await axios.post(
      `${url}/api/v2/auth/login`,
      `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
      { headers: qbtHeaders, timeout: 10000, maxRedirects: 0, validateStatus: s => s < 500 }
    );
    if (loginRes.status === 403) throw new Error('403 Forbidden — add the Omnibus server IP to qBittorrent\'s trusted IP list, or disable "Enable Host header validation" in qBittorrent Web UI settings');
    if (loginRes.data !== 'Ok.') throw new Error(`Login failed (${loginRes.status}): ${loginRes.data}`);
    const cookie = loginRes.headers['set-cookie']?.[0]?.split(';')[0] || '';
    if (!cookie) throw new Error('No session cookie returned — login may have succeeded but cookie was not set');
    return { url, cookie, qbtHeaders: { Cookie: cookie, Referer: url, Origin: url } };
  }

  /**
   * Resolve the actual btih hash for a torrent we just submitted to qBit.
   *
   * Magnet URIs include the hash inline (urn:btih:...), so for those we just
   * extract it. For HTTP/HTTPS .torrent file URLs (typical of Prowlarr proxy
   * results), qBit only computes the hash after fetching and parsing the file,
   * which takes a few hundred milliseconds. We poll qBit's torrents/info API
   * filtered by category, comparing against a snapshot taken before the add,
   * and return the new hash. Caps at 5s; returns 'qbt' as a placeholder if
   * resolution fails (the watcher will warn on the placeholder so the user
   * knows to re-snatch).
   *
   * Why this matters: download_id is what the watcher uses to match a row in
   * series_packs to a torrent in qBit. If we recorded 'qbt_qbt' for every grab
   * via Prowlarr proxy URL, multiple snatches would collide on the same key
   * and only one would ever progress to 'downloaded'.
   *
   * @param {object} ctx — { url, qbtHeaders } from qbtLogin
   * @param {string} sourceUrl — the URL we just sent to qBit (magnet or HTTPS)
   * @param {string} category — qBit category filter to scope the comparison
   * @param {Set<string>} beforeHashes — hashes present BEFORE the add
   * @returns {Promise<string>} hash (lowercase) or 'qbt' on timeout
   */
  async function resolveQbtHash(ctx, sourceUrl, category, beforeHashes) {
    const magnetMatch = sourceUrl.match(/urn:btih:([a-fA-F0-9]+)/i);
    if (magnetMatch) return magnetMatch[1].toLowerCase();
    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise(r => setTimeout(r, 200));
      try {
        const res = await axios.get(`${ctx.url}/api/v2/torrents/info`, {
          headers: ctx.qbtHeaders, timeout: 5000,
          params: { category },
        });
        const newOne = (res.data || []).find(t => !beforeHashes.has(t.hash?.toLowerCase()));
        if (newOne?.hash) return newOne.hash.toLowerCase();
      } catch {}
    }
    logger.warn('qbittorrent', `Could not resolve hash within 5s — watcher matching may fail`, { sourceUrl });
    return 'qbt';
  }

  app.get('/api/settings/test/qbittorrent', requireAdmin, async (req, res) => {
    // ?which=manga|comic — when specified, additionally verify that:
    //   1. the configured category actually exists in qBittorrent (otherwise
    //      torrents added with that category fall through to qBit's default
    //      save path — silent misroute that's hard to debug later)
    //   2. the configured completed_path is readable from inside our container
    //      (the container path may not match what qBit writes — easy mistake
    //      with Docker volume mounts on Windows hosts)
    // Without ?which, just runs the basic connection check (legacy behaviour).
    const which = (req.query.which || '').toLowerCase();
    try {
      const { url, qbtHeaders } = await qbtLogin();
      const verRes = await axios.get(`${url}/api/v2/app/version`, {
        headers: qbtHeaders, timeout: 5000,
      });
      const result = { ok: true, version: verRes.data };

      if (which === 'manga' || which === 'comic') {
        const expectedCat = which === 'comic'
          ? (getSetting('qbittorrent_comic_category') || 'comics')
          : (getSetting('qbittorrent_category') || 'manga');
        const expectedPath = which === 'comic'
          ? (getSetting('qbittorrent_comic_completed_path') || '')
          : (getSetting('torrent_completed_path') || '');

        // Verify category exists. qBit returns an object keyed by category name.
        try {
          const catRes = await axios.get(`${url}/api/v2/torrents/categories`, {
            headers: qbtHeaders, timeout: 5000,
          });
          const cats = catRes.data || {};
          result.categoryExists = Object.prototype.hasOwnProperty.call(cats, expectedCat);
          result.expectedCategory = expectedCat;
          if (!result.categoryExists) {
            result.ok = false;
            result.error = `Category "${expectedCat}" does not exist in qBittorrent. Add it via qBit's web UI (right-click Categories → Add).`;
          }
        } catch (e) {
          result.categoryCheckError = e.message;
        }

        // Verify completed_path is reachable from the container.
        if (expectedPath) {
          try {
            const stat = fs.statSync(expectedPath);
            result.completedPathExists = stat.isDirectory();
            result.expectedCompletedPath = expectedPath;
            if (!result.completedPathExists) {
              result.ok = false;
              result.error = result.error || `Completed path "${expectedPath}" exists but is not a directory.`;
            }
          } catch (e) {
            result.ok = false;
            result.completedPathExists = false;
            result.expectedCompletedPath = expectedPath;
            result.error = result.error || `Completed path "${expectedPath}" not accessible from container: ${e.message}. Check docker-compose volume mounts.`;
          }
        }

        // Heuristic warning: host save path and container completed path should
        // describe different sides of the same volume mount, so they should
        // virtually never be string-equal. When they are, it's almost always a
        // misconfiguration where the user pasted the container path into both
        // fields — qBit then tries to write to a path that doesn't exist on the
        // host filesystem and torrents fail at start. We don't fail the test
        // outright (some niche all-in-one-container setups could legitimately
        // have equal paths), but we surface a soft warning so the user can
        // double-check. The TestPill renders this as a yellow "ok with caveats"
        // pill rather than a green checkmark.
        const expectedHostPath = which === 'comic'
          ? (getSetting('qbittorrent_comic_savepath') || '')
          : (getSetting('qbittorrent_savepath') || '');
        if (expectedHostPath && expectedPath && expectedHostPath === expectedPath) {
          result.warning = `Host save path and container completed path are identical ("${expectedHostPath}"). These should normally describe different sides of the same volume mount — for example, "D:\\Downloads\\omnibus" on the host and "/downloads/omnibus" inside the container. Identical values usually mean the container path was pasted into both fields, which would cause qBittorrent to fail when starting the torrent.`;
        }
      }

      res.json(result);
    } catch (e) {
      res.json({ ok: false, error: e.message });
    }
  });

  // ─── Filesystem Browser ──────────────────────────────────────────
  // Browse directories under /comics for series directory selection
  app.get('/api/filesystem/browse', requireDownloadAccess, (req, res) => {
    try {
      const requestedPath = req.query.path || '/comics';
      // Check directory boundaries and resolve symlinks before listing.
      const safePath = require('./pathSecurity').resolveExistingWithinRoot('/comics', requestedPath);
      const entries = fs.readdirSync(safePath, { withFileTypes: true });
      const dirs = entries
        .filter(e => e.isDirectory() && !e.name.startsWith('.'))
        .map(e => ({
          name: e.name,
          path: path.join(safePath, e.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      res.json({ path: safePath, dirs });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.status ? e.message : 'Unable to browse directory' });
    }
  });

  // Folder picker for settings (folderBrowser.js, 2026-11-30): admins browse the folders mounted into the container.
  require('./folderBrowser').registerFolderBrowser({ app, requireAdmin, fallback: [COMICS_PATH, '/books', '/downloads', '/backup-copy', '/media', '/data'] });
  // Settings › Folders (storage.js, 2026-12-05; claude/NO_ENV_PLAN.md): the folders on the drive mounted at /host; deploy.ps1
  // mounts each one where Omnibus expects it, so .env no longer names them.
  require('./storage').registerStorage({ app, requireAdmin, dataDir: path.dirname(DB_PATH), logger });


  return { buildEnricherConfig, getPublisherConfig, qbtLogin, resolveQbtHash };
};
