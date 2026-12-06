'use strict';
// Narrators (2026-12-06, user: "close those gaps"): a file's own narrator tag; the downloader's metadata.json; the
// catalog's narrators for an audiobook whose files name none; the catalog's narrators on a work wanted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { nativeNarrator, audioOf } = require('./audio');
const { importAudiobook } = require('./audioImport');
const { createDownloadCatalog } = require('./downloadCatalog');
const M = require('./match');

test('a narrator tag of the file\'s own is read, whatever the format calls it', () => {
  assert.equal(nativeNarrator({ 'ID3v2.4': [{ id: 'TIT2', value: 'T' }, { id: 'TXXX:NARRATOR', value: 'Ray Porter' }] }), 'Ray Porter');
  assert.equal(nativeNarrator({ iTunes: [{ id: '----:com.apple.iTunes:NARRATOR', value: 'Ray Porter' }] }), 'Ray Porter');
  assert.equal(nativeNarrator({ iTunes: [{ id: '©nrt', value: 'Ray Porter' }] }), 'Ray Porter');
  assert.equal(nativeNarrator({ vorbis: [{ id: 'NARRATOR', value: 'Ray Porter' }] }), 'Ray Porter');
  assert.equal(nativeNarrator({ vorbis: [{ id: 'ARTIST', value: 'Andy Weir' }] }), null);
  assert.equal(nativeNarrator(undefined), null);
});

test('a downloaded audiobook\'s metadata.json names its narrators: the tag, else an artist who is not the author, else the catalog', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nar-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const audioRoot = path.join(root, 'audiobooks'); fs.mkdirSync(audioRoot);
  const book = { id: 'w1~audio', work: 'w1', format: 'audio', title: 'Project Hail Mary', authors: ['Andy Weir'], isbns: [], narrators: ['From Catalog'] };
  async function run(tags) {
    const dir = path.join(root, 'dl-' + Math.random().toString(36).slice(2)); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'Project Hail Mary.m4b'), Buffer.alloc(6 * 1024 * 1024, 1));
    const r = await importAudiobook({ book, completed: dir, getAudioRoot: () => audioRoot, probeFile: async () => ({ album: 'Project Hail Mary', duration: 60, chapters: [], ...tags }) });
    return JSON.parse(fs.readFileSync(path.join(r.folder, 'metadata.json'), 'utf8')).narrators;
  }
  assert.deepEqual(await run({ artist: 'Andy Weir', narrator: 'Ray Porter' }), ['Ray Porter']);
  assert.deepEqual(await run({ artist: 'Ray Porter' }), ['Ray Porter']);
  assert.deepEqual(await run({ artist: 'Andy Weir' }), ['From Catalog']);
});

test('the catalog\'s narrators: kept by the match, shown for an audio copy that names none, carried on a wanted work', () => {
  const { record } = M.merge({ title: 'Project Hail Mary', genres: [] }, [{ source: 'hardcover', title: 'Project Hail Mary',
    authors: [{ name: 'Andy Weir', role: 'author' }, { name: 'Ray Porter', role: 'narrator' }] }]);
  assert.deepEqual(record.authors.map(a => a.name || a), ['Andy Weir']);
  assert.deepEqual(record.narrators, ['Ray Porter']);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, narrators) VALUES ('b1', 'Project Hail Mary', 'phm', '["Ray Porter"]');
    INSERT INTO book_copies (id, book_id, kind, format, path) VALUES ('a1', 'b1', 'audio', 'm4b', '/a/1.m4b'), ('a2', 'b1', 'audio', 'mp3', '/a/2.mp3');
    INSERT INTO book_audio (copy_id, parts, narrators) VALUES ('a1', '[]', '[]'), ('a2', '[]', '["Someone Else"]');`);
  assert.deepEqual(audioOf(db, 'b1').map(a => a.narrators), [['Ray Porter'], ['Someone Else']]);
  db.exec('CREATE TABLE book_download_wanted (id TEXT PRIMARY KEY, book TEXT)');
  const catalog = createDownloadCatalog(db);
  const work = catalog.record('hardcover', { title: 'Project Hail Mary', sourceId: '9', authors: [{ name: 'Andy Weir', role: 'author' }, { name: 'Ray Porter', role: 'narrator' }] });
  assert.deepEqual([work.authors, work.narrators], [['Andy Weir'], ['Ray Porter']]);
  assert.deepEqual(catalog.record('hardcover', { title: 'Project Hail Mary', sourceId: '9', authors: [{ name: 'Andy Weir', role: 'author' }] }).narrators, ['Ray Porter'], 'kept when a later record names none');
});
