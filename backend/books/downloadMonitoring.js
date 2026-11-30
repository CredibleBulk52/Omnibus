'use strict';
const { randomUUID } = require('crypto');
const day = 86400000;
const api = '/api/book-downloads/monitor';
const today = () => new Date().toISOString().slice(0,10);

function registerMonitoring({ app, access, db, handle, fault, source, catalog, owned, add, startWorker }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_download_follows (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, external TEXT NOT NULL, name TEXT NOT NULL,
      future INTEGER NOT NULL DEFAULT 1, since TEXT NOT NULL, checked INTEGER, due INTEGER NOT NULL DEFAULT 0,
      error TEXT, UNIQUE(kind,external)
    );
    CREATE TABLE IF NOT EXISTS book_download_members (
      follow TEXT, work TEXT, position REAL, released TEXT, handled INTEGER DEFAULT 0, PRIMARY KEY(follow,work)
    );
    CREATE TABLE IF NOT EXISTS book_download_reasons (
      work TEXT, origin TEXT, name TEXT NOT NULL, PRIMARY KEY(work,origin)
    );
  `);
  const log = db.prepare('INSERT INTO book_download_events(wanted,title,status,message,at) VALUES (?,?,?,?,?)');
  const follows = db.prepare('SELECT * FROM book_download_follows WHERE id=?');
  const memberList = db.prepare(`SELECT m.*,w.book,j.status FROM book_download_members m
    JOIN book_download_works w ON w.id=m.work LEFT JOIN book_download_wanted j ON j.id=m.work
    WHERE follow=? ORDER BY position IS NULL,position,released IS NULL,released,json_extract(w.book,'$.title')`);
  const pending = new Set(), searchHits = new Map();
  const kindOf = kind => {
    if (!['series','author'].includes(kind)) throw fault('Choose series or author.',400);
    return kind;
  };
  const requireFollow = id => {
    const group = follows.get(id);
    if (!group) throw fault('This follow no longer exists.',404);
    return group;
  };
  function enqueue(group, book, released) {
    if (!owned(book)) add(book, group.id, group.name, released);
    db.prepare('UPDATE book_download_members SET handled=1 WHERE follow=? AND work=?').run(group.id, book.id);
  }
  async function refresh(id) {
    if (pending.has(id)) return;
    const group = requireFollow(id);
    pending.add(id);
    try {
      const hits = await source.groupBooks(group.kind, group.external);
      db.transaction(() => {
        const current = follows.get(id);
        if (!current) return;
        const previous = new Set(db.prepare('SELECT work FROM book_download_members WHERE follow=?').all(id).map(m => m.work));
        const seen = new Set();
        const upsert = db.prepare(`INSERT INTO book_download_members(follow,work,position,released) VALUES (?,?,?,?)
          ON CONFLICT(follow,work) DO UPDATE SET position=excluded.position,released=excluded.released`);
        const handled = db.prepare('SELECT handled FROM book_download_members WHERE follow=? AND work=?');
        for (const hit of hits) {
          const book = catalog.record('hardcover',hit);
          if (!book) continue;
          seen.add(book.id);
          const date = /^\d{4}-\d\d-\d\d$/.test(hit.releaseDate) ? hit.releaseDate : null;
          upsert.run(id,book.id,hit.position ?? null,date);
          if (current.future && date && date >= current.since && date <= today() && !handled.get(id,book.id).handled) enqueue(current,book,date);
        }
        db.prepare('DELETE FROM book_download_members WHERE follow=? AND work NOT IN (SELECT value FROM json_each(?))').run(id,JSON.stringify([...seen]));
        const discovered = [...seen].filter(work => !previous.has(work)).length;
        if (!current.checked || discovered || current.error) log.run(id,current.name,group.kind,'Checked bibliography. '+discovered+' new of '+seen.size+' listed.',Date.now());
        db.prepare('UPDATE book_download_follows SET checked=?,due=?,error=NULL WHERE id=?').run(Date.now(),Date.now()+day/4,id);
      })();
    } catch (error) {
      if (follows.get(id) && group.error !== error.message) log.run(id,group.name,'monitor-error',error.message,Date.now());
      db.prepare('UPDATE book_download_follows SET error=?,due=? WHERE id=?').run(error.message || 'Hardcover refresh failed.',Date.now()+day/24,id);
      throw error;
    } finally { pending.delete(id); }
  }
  async function tick() {
    if (pending.size) return;
    const row = db.prepare('SELECT id FROM book_download_follows WHERE due<=? ORDER BY due LIMIT 1').get(Date.now());
    if (row) await refresh(row.id);
  }
  if (startWorker) setInterval(() => tick().catch(() => {}),30000).unref();
  app.get(api, access, handle(() => db.prepare(`SELECT f.*,(SELECT COUNT(*) FROM book_download_members m WHERE m.follow=f.id) AS total
    FROM book_download_follows f ORDER BY name COLLATE NOCASE`).all()));
  app.get(api + '/search', access, handle(async req => {
    const kind = kindOf(req.query.kind), q = String(req.query.q || '').trim();
    if (q.length < 2 || q.length > 200) throw fault('Enter 2 to 200 characters.',400);
    const hits = await source.findGroups(kind,q);
    for (const g of hits) {
      searchHits.set(kind+'/'+g.id,{ ...g, until:Date.now()+900000 });
      if (searchHits.size > 1000) searchHits.delete(searchHits.keys().next().value);
    }
    return hits;
  }));
  app.post(api, access, handle(req => {
    const kind = kindOf(req.body?.kind), external = String(req.body?.external);
    const hit = searchHits.get(kind+'/'+external);
    if (!hit || hit.until < Date.now()) throw fault('Search for the name again.');
    const inserted = db.prepare('INSERT OR IGNORE INTO book_download_follows(id,kind,external,name,since) VALUES (?,?,?,?,?)').run(randomUUID(),kind,external,hit.name,today());
    const group = db.prepare('SELECT * FROM book_download_follows WHERE kind=? AND external=?').get(kind,external);
    if (inserted.changes) log.run(group.id,group.name,kind,'Started following '+kind+'.',Date.now());
    if (!group.checked && startWorker) refresh(group.id).catch(() => {});
    return group;
  }));
  app.get(api+'/:id/books', access, handle(req => {
    requireFollow(req.params.id);
    return memberList.all(req.params.id).map(row => {
      const book = JSON.parse(row.book);
      return { ...book, position:row.position, released:row.released, owned:owned(book), status:row.status, upcoming:row.released > today() };
    });
  }));
  app.post(api+'/:id/refresh', access, handle(async req => { await refresh(req.params.id); return { ok:true }; }));
  app.post(api+'/:id/future', access, handle(req => {
    requireFollow(req.params.id);
    if (typeof req.body?.enabled !== 'boolean') throw fault('Choose whether to follow future books.',400);
    db.prepare('UPDATE book_download_follows SET future=?,due=0 WHERE id=?').run(Number(req.body.enabled),req.params.id);
    return { ok:true };
  }));
  app.post(api+'/:id/fill', access, handle(req => {
    const group = requireFollow(req.params.id);
    const ids = req.body?.ids;
    if (ids !== 'all' && !Array.isArray(ids)) throw fault('Choose books to add.',400);
    const selected = new Set(Array.isArray(ids) ? ids : []);
    db.transaction(() => {
      for (const row of memberList.all(group.id)) {
        if (ids === 'all' ? row.released > today() : !selected.has(row.work)) continue;
        enqueue(group,JSON.parse(row.book),row.released);
      }
    })();
    return { ok:true };
  }));
  app.delete(api+'/:id', access, handle(req => {
    db.transaction(() => {
      const group = follows.get(req.params.id);
      if (group) log.run(group.id,group.name,'unfollowed','Stopped following '+group.kind+'.',Date.now());
      db.prepare('DELETE FROM book_download_members WHERE follow=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_follows WHERE id=?').run(req.params.id);
    })();
    return { ok:true };
  }));
  return { tick };
}
module.exports = { registerMonitoring };
