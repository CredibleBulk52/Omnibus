'use strict';
// ─── Compressed JSON (2026-12-09) ───
// The comic Series list (/api/series) is about 4.4 MB of JSON for 2,600 series, and nothing on the way (the app, the
// reverse proxy) compressed it: the Series grid's covers waited about 1.6 s for it on a home connection. Large JSON
// answers are now sent gzip-compressed when the browser accepts it (every browser does), roughly a tenth of the size.
// Only res.json is touched: files, covers, pages and event streams are sent as before. Express still answers a
// repeat request with 304 when nothing changed (the ETag is taken over the compressed bytes, which are the same for
// the same answer).
const zlib = require('zlib');

const MIN_BYTES = 32 * 1024;   // smaller answers are not worth the work

function jsonGzip({ minBytes = MIN_BYTES } = {}) {
  return (req, res, next) => {
    const plain = res.json.bind(res);
    res.json = function json(obj) {
      if (res.headersSent || res.getHeader('Content-Encoding') || !/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) return plain(obj);
      let body;
      try { body = JSON.stringify(obj); } catch { return plain(obj); }
      if (body === undefined || Buffer.byteLength(body) < minBytes) return plain(obj);
      zlib.gzip(body, { level: 6 }, (err, buf) => {
        if (res.headersSent) return;
        if (err) return plain(obj);
        res.set('Content-Type', 'application/json; charset=utf-8');
        res.set('Content-Encoding', 'gzip');
        res.vary('Accept-Encoding');
        res.send(buf);
      });
      return res;
    };
    next();
  };
}

module.exports = { jsonGzip, MIN_BYTES };
