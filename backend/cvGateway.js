'use strict';
// ─── Comic Vine gateway (moved out of server.js 2026-11-25, shared core, step 0b) ───
// Every Comic Vine request: spacing, the shared hour and caps (cvWindow.js), pauses after a refusal, the
// 10-minute response cache, lanes (clicks, background jobs, arrivals) with caller names, the request log and
// its pruning, and the usage panel route. The book metadata sources will get gateways of their own on the
// same pattern (claude/BOOKS_DESIGN.md). Moved unchanged; the full notes follow.

const NEEDS = ['app', 'axios', 'cron', 'db', 'logger', 'requireAdmin'];
module.exports.NEEDS = NEEDS;

module.exports.createCvGateway = function createCvGateway(deps) {
  const missing = NEEDS.filter(k => deps[k] === undefined);
  if (missing.length) throw new Error(`createCvGateway: missing ${missing.join(', ')}`);
  const { app, axios, cron, db, logger, requireAdmin } = deps;
  // ─── Comic Vine gateway (shared rate-limit pool) ──────────────────
  // Every Comic Vine request goes through cvApiGet, including the Python
  // enricher (scripts/enricher.py reads and writes the same tables). Comic Vine
  // allows 200 requests per resource (issue, issues, volume, search …) per hour
  // and also blocks clients that send too fast. The gateway:
  //   • spaces all requests at least CV_MIN_SPACING_MS apart, and background
  //     requests at least CV_BG_SPACING_MS after the previous request;
  //   • counts requests per resource the way Comic Vine does (cvWindow.js, 2026-11-24): one hour
  //     shared by every resource, started by the first request and restarted at 60 minutes by the
  //     first request on a resource not yet used in it; each resource's count goes back to 0 when it
  //     ends. Background work stops at CV_CAP_BACKGROUND, processing downloads at CV_CAP_ARRIVAL and
  //     clicks at CV_CAP_INTERACTIVE. (A rolling 60-minute count until 2026-10-08; one hour per
  //     resource from its first request until 2026-11-24.)
  //   • pauses one resource until Comic Vine's hour ends when Comic Vine refuses it (cv_backoff;
  //     60 min when no hour is running);
  //   • records who made each request; the log keeps 2 hours, or longer while the current hour
  //     lasts, and is shown on the Comic Vine admin page.
  // "Interactive" = anything started by a web request (a click); scheduled jobs
  // and timers are "background". Callers get err.code = 'CV_RATE_LIMIT'.
  const { AsyncLocalStorage } = require('async_hooks');
  const cvCtx = new AsyncLocalStorage();
  const CV_LIMIT_PER_HOUR   = 200;
  const CV_CAP_INTERACTIVE  = 195;
  // Processing finished downloads ("arrival": single issues and packs) may use
  // nearly the whole hour; backfill (retag sweeps, metadata routine, discovery,
  // refreshes) stops at 120 so at least 75 calls an hour stay free for arrivals.
  const CV_CAP_ARRIVAL      = 195;
  const CV_CAP_BACKGROUND   = 120;
  const CV_CAP_ROUTINE      = 120;
  const CV_MIN_SPACING_MS   = 1000;
  // Background jobs go slower: on 2026-10-09 Comic Vine refused /issue (HTTP 420)
  // 51 requests into the 05:30 backlog run at ~1 s spacing, well under the hourly
  // limit — likely its undocumented speed check. Clicks keep 1 s.
  const CV_BG_SPACING_MS    = 2000;
  const CV_WINDOW_MS        = 60 * 60 * 1000;
  const CV_BACKOFF_MS       = 60 * 60 * 1000;
  const CV_LOG_KEEP_MS      = 2 * 60 * 60 * 1000;
  db.exec(`
  CREATE TABLE IF NOT EXISTS cv_api_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    ts       INTEGER NOT NULL,            -- ms since epoch, when the request was sent
    resource TEXT    NOT NULL,            -- first path segment after /api/
    lane     TEXT    NOT NULL,            -- interactive | background
    caller   TEXT,
    status   TEXT    DEFAULT 'pending',   -- HTTP status, 'refused', 'error'
    ms       INTEGER
  );
  CREATE INDEX IF NOT EXISTS cv_api_log_res_ts ON cv_api_log(resource, ts);
  CREATE TABLE IF NOT EXISTS cv_windows (
    resource TEXT PRIMARY KEY,
    start    INTEGER NOT NULL             -- ms; the window ends at start + 1 hour
  );
  CREATE TABLE IF NOT EXISTS cv_backoff (
    resource TEXT PRIMARY KEY,
    until    INTEGER NOT NULL,
    reason   TEXT
  );
`);
  // Comic Vine's hour (cvWindow.js). Legacy rows from the one-hour-per-resource count are dropped.
  const cvWindows = require('./cvWindow').createCvWindows(db);
  try { db.prepare("DELETE FROM cv_windows WHERE resource != '*'").run(); } catch {}
  const CV_RATE_STATUSES = new Set([420, 429]);
  let cvNextSlot = 0;
  const sleepMs = (ms) => new Promise(r => setTimeout(r, ms));

  function cvResourceOf(url) {
    const m = String(url).match(/comicvine\.gamespot\.com\/api\/([a-z_]+)/i);
    return m ? m[1].toLowerCase() : 'unknown';
  }
  function cvCallerFromStack() {
    const lines = String(new Error().stack || '').split('\n').slice(1);
    for (const l of lines) {
      const m = l.match(/at (?:async )?([A-Za-z0-9_$.]+) \(/);
      if (!m) continue;
      const fn = m[1];
      if (/^(cvApiGet|cvCallerFromStack|Object\.<anonymous>|process\.|new Promise|Promise\.|Layer\.|next|Route\.|Function\.)/.test(fn)) continue;
      if (fn === 'cvGet' || fn === 'cvFetch') continue;   // local wrappers inside callers
      return fn;
    }
    return null;
  }
  function cvRateLimitError(message, retryAt) {
    const err = new Error(message || 'Comic Vine rate limit reached');
    err.code = 'CV_RATE_LIMIT';
    if (retryAt) err.retryAt = retryAt;
    return err;
  }
  // Paused until Comic Vine's hour ends (its counts go back to 0 then), or 60 min when none is running.
  function cvSetBackoff(resource, reason) {
    const now = Date.now();
    const until = cvWindows.current(now)?.ends || now + CV_BACKOFF_MS;
    db.prepare(`INSERT INTO cv_backoff (resource, until, reason) VALUES (?, ?, ?)
              ON CONFLICT(resource) DO UPDATE SET until = excluded.until, reason = excluded.reason`).run(resource, until, reason);
    logger.warn('cv', `Comic Vine refused '${resource}' requests (${reason}) — pausing that resource for ${Math.max(1, Math.ceil((until - now) / 60000))} min, until Comic Vine's hour ends`);
    return until;
  }
  // Current Comic Vine hour for a resource: { start, resetAt, used } (cvWindow.js).
  // Read-only unless open=true (called just before a request is sent): starts the hour when none is
  // running, or restarts it when this resource has not been used in it yet.
  function cvWindow(resource, now = Date.now(), { open = false } = {}) {
    return cvWindows.window(resource, now, { open });
  }

  // Comic Vine's terms suggest caching responses so duplicate requests don't
  // count against the limit. Identical GETs (same URL and parameters) within
  // CV_CACHE_TTL_MS are answered from memory and not sent or counted.
  const CV_CACHE_TTL_MS = 10 * 60 * 1000;
  const CV_CACHE_MAX    = 500;
  const cvCache = new Map();               // key → { at, response }
  const cvCacheStats = { hits: 0, since: Date.now() };
  function cvCacheKey(url, params = {}) {
    const p = Object.keys(params).filter(k => k !== 'api_key').sort().map(k => `${k}=${params[k]}`).join('&');
    return `${url}?${p}`;
  }

  async function cvApiGet(url, config = {}) {
    const resource = cvResourceOf(url);
    const cacheKey = cvCacheKey(url, config.params);
    const cached = cvCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CV_CACHE_TTL_MS) { cvCacheStats.hits++; return structuredClone(cached.response); }   // a copy: callers may modify results
    const ctx = cvCtx.getStore() || {};
    const lane = ctx.lane || 'background';
    const fn = cvCallerFromStack();
    const caller = [ctx.caller || (lane === 'interactive' ? 'request' : lane), fn].filter(Boolean).join(' › ');

    // 1. Resource paused after a refusal?
    const bo = db.prepare('SELECT until, reason FROM cv_backoff WHERE resource = ?').get(resource);
    if (bo && bo.until > Date.now()) {
      const mins = Math.ceil((bo.until - Date.now()) / 60000);
      throw cvRateLimitError(`Comic Vine '${resource}' requests are paused for ${mins} more min after a rate-limit refusal`, bo.until);
    }

    if(ctx.metadataRoutine){
      // All callers spend the same pool. Spread routine requests to each resource
      // over the hour, rather than consuming its allowance in a short burst.
      await require('./metadata/routinePacing').waitForRoutineSlot({readLast:()=>db.prepare('SELECT MAX(ts) AS t FROM cv_api_log WHERE resource=?').get(resource)?.t, sleep:sleepMs});
    }
    // 2. Spacing: take the next 1-second slot (shared with the enricher via the log).
    const lastRow = db.prepare('SELECT MAX(ts) AS t FROM cv_api_log').get();
    const now0 = Date.now();
    const gap = lane === 'interactive' ? CV_MIN_SPACING_MS : CV_BG_SPACING_MS;   // arrivals keep the 2 s background spacing
    const at = Math.max(now0, cvNextSlot, (lastRow?.t || 0) + gap);
    cvNextSlot = at + CV_MIN_SPACING_MS;
    if (at > now0) await sleepMs(at - now0);

    // 3. Hourly budget for this resource (Comic Vine-style window).
    const cap = ctx.metadataRoutine ? CV_CAP_ROUTINE : lane === 'interactive' ? CV_CAP_INTERACTIVE : lane === 'arrival' ? CV_CAP_ARRIVAL : CV_CAP_BACKGROUND;
    const now = Date.now();
    const win = cvWindow(resource, now, { open: true });
    if (win.used >= cap) {
      const mins = Math.max(1, Math.ceil((win.resetAt - now) / 60000));
      throw cvRateLimitError(`Comic Vine hourly limit for '${resource}' reached (${win.used}/${CV_LIMIT_PER_HOUR}, ${lane} cap ${cap}) — resets in ${mins} min`, win.resetAt);
    }

    // 4. Send and record.
    const { lastInsertRowid: logId } = db.prepare(
      'INSERT INTO cv_api_log (ts, resource, lane, caller) VALUES (?, ?, ?, ?)').run(now, resource, lane, caller.slice(0, 200));
    const finish = (status) => {
      try { db.prepare('UPDATE cv_api_log SET status = ?, ms = ? WHERE id = ?').run(String(status), Date.now() - now, logId); } catch {}
    };
    let r;
    try {
      r = await axios.get(url, { headers: { 'User-Agent': 'Omnibus/1.0' }, ...config });
    } catch (e) {
      const st = e.response?.status;
      if (CV_RATE_STATUSES.has(st)) {
        finish('refused');
        const until = cvSetBackoff(resource, `HTTP ${st}`);
        throw cvRateLimitError(`Comic Vine refused '${resource}' requests (HTTP ${st}) — paused for ${Math.max(1, Math.ceil((until - Date.now()) / 60000))} min`, until);
      }
      finish(st || 'error');
      throw e;
    }
    if (r.data?.status_code === 107) {
      finish('refused');
      const until = cvSetBackoff(resource, 'status_code 107');
      throw cvRateLimitError(`Comic Vine refused '${resource}' requests (rate limit) — paused for ${Math.max(1, Math.ceil((until - Date.now()) / 60000))} min`, until);
    }
    finish(r.status);
    if (r.data?.status_code === 1) {
      cvCache.set(cacheKey, { at: Date.now(), response: structuredClone({ status: r.status, data: r.data }) });
      if (cvCache.size > CV_CACHE_MAX) cvCache.delete(cvCache.keys().next().value);   // drop the oldest
    }
    return r;
  }

  // Tag every web request so its Comic Vine calls count as interactive.
  app.use((req, res, next) => {
    const p = req.path.replace(/\/[0-9a-f]{12,}(?=\/|$)/gi, '/:id').replace(/\/(?:ss_|sb_)?[0-9a-z_-]*\d[0-9a-z_-]*(?=\/|$)/gi, '/:id');
    cvCtx.run({ lane: 'interactive', caller: `${req.method} ${p}` }, next);
  });

  // Scheduled jobs are background work; name them for the usage panel.
  const CRON_JOB_NAMES = {
    '0 3 * * 2': 'cv-poller', '45 3 * * 2': 'annual-discovery', '15 4 * * *': 'retag-recent',
    '30 5 * * *': 'retag-backlog', '45 4 * * *': 'series-json-refresh', '30 9 * * *': 'db-backup',
    '0 */6 * * *': 'wanted-scan', '0 */3 * * *': 'locg-resolve', '0 8 * * *': 'week-refresh',
    '0 4 1 * *': 'series-status', '30 3 1 * *': 'blacklist-cleanup', '20 0-3,7-23 * * *': 'untagged-sweep',
    '35 4 * * *': 'crossovers',
  };
  {
    const origSchedule = cron.schedule.bind(cron);
    cron.schedule = (expr, fn, opts) => {
      const name = CRON_JOB_NAMES[expr] || (/^50 5 /.test(expr) ? 'failed-retry' : `cron ${expr}`);
      return origSchedule(expr, (...a) => cvCtx.run({ lane: 'background', caller: name }, () => fn(...a)), opts);
    };
  }

  // Keep 2 hours of log, or back to the start of Comic Vine's current hour if that is earlier (its
  // counts are read from the log); drop expired pauses.
  setInterval(() => {
    try {
      const now = Date.now(), hourStart = cvWindows.keepFrom(now);
      db.prepare('DELETE FROM cv_api_log WHERE ts < ?').run(Math.min(now - CV_LOG_KEEP_MS, hourStart ?? Infinity));
      db.prepare('DELETE FROM cv_backoff WHERE until < ?').run(now);
    } catch (e) { logger.warn('cv', 'cv_api_log prune failed', e.message); }
  }, 10 * 60 * 1000);

  // Usage panel (Comic Vine admin page).
  app.get('/api/admin/cv-usage', requireAdmin, (req, res) => {
    const now = Date.now();
    const hour = cvWindows.current(now);   // Comic Vine's current hour, shared by every resource
    const since = Math.min(now - CV_WINDOW_MS, hour?.start ?? Infinity);
    // Per resource: the count in Comic Vine's current hour and when it resets.
    const resNames = db.prepare(`SELECT DISTINCT resource FROM cv_api_log WHERE ts > ?`).all(since).map(r => r.resource);
    const rows = resNames.map(resource => {
      const w = cvWindow(resource, now);
      if (!w.start) return null;
      const r = db.prepare(`SELECT COUNT(*) AS used, SUM(lane = 'interactive') AS interactive, SUM(lane = 'background') AS background, SUM(lane = 'arrival') AS arrival,
                            SUM(status = 'refused') AS refused, SUM(status NOT IN ('200','refused','pending')) AS errors
                          FROM cv_api_log WHERE resource = ? AND ts >= ?`).get(resource, w.start);
      return { resource, ...r, windowStart: w.start, resetAt: w.resetAt };
    }).filter(Boolean).sort((a, b) => b.used - a.used);
    const backoffs = db.prepare('SELECT resource, until, reason FROM cv_backoff WHERE until > ?').all(now);
    const boMap = Object.fromEntries(backoffs.map(b => [b.resource, b]));
    const resources = rows.map(r => ({
      ...r,
      nextFreeAt: r.resetAt,
      pausedUntil: boMap[r.resource]?.until || null, pauseReason: boMap[r.resource]?.reason || null,
    }));
    for (const b of backoffs) if (!rows.find(r => r.resource === b.resource)) {
      resources.push({ resource: b.resource, used: 0, interactive: 0, background: 0, arrival: 0, refused: 0, errors: 0, nextFreeAt: null, pausedUntil: b.until, pauseReason: b.reason });
    }
    const callers = db.prepare(`SELECT caller, resource, lane, COUNT(*) AS n FROM cv_api_log WHERE ts > ?
                              GROUP BY caller, resource, lane ORDER BY n DESC LIMIT 40`).all(since);
    const recent = db.prepare(`SELECT ts, resource, lane, caller, status, ms FROM cv_api_log ORDER BY id DESC LIMIT 25`).all();
    const refusals = db.prepare(`SELECT ts, resource, caller FROM cv_api_log WHERE status = 'refused' ORDER BY id DESC LIMIT 10`).all();
    res.json({
      limits: { perHour: CV_LIMIT_PER_HOUR, interactive: CV_CAP_INTERACTIVE, background: CV_CAP_BACKGROUND, arrival: CV_CAP_ARRIVAL, spacingMs: CV_MIN_SPACING_MS, bgSpacingMs: CV_BG_SPACING_MS },
      totalLastHour: rows.reduce((a, r) => a + r.used, 0),
      cache: { hits: cvCacheStats.hits, sinceMs: cvCacheStats.since, entries: cvCache.size, ttlMin: CV_CACHE_TTL_MS / 60000 },
      resources, callers, recent, refusals, now, hour: hour ? { start: hour.start, ends: hour.ends } : null,
    });
  });


  // ─── Comic Vine single-issue fetch ───────────────────────────────
  // Shared by download tagging, manual retag and the daily retag rotation.
  // CV allows ~200 requests/hour per endpoint. When it refuses (HTTP 420/429, or
  return { cvApiGet, cvCtx, cvCache, cvCacheKey, cvWindow, sleepMs, CV_CAP_BACKGROUND, CV_CAP_INTERACTIVE };
};
