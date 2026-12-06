'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAudioBookBay } = require('./audiobookBay');

test('native audiobook search ranks the listing, then resolves only its detail URL', async () => {
  const requests = [];
  const hash = 'ab'.repeat(20);
  const abb = createAudioBookBay(() => 'https://example.org', async url => {
    requests.push(url);
    return url.search ? '<div class="post"><h2><a href="/abss/alice/">Alice in Wonderland - Lewis Carroll</a></h2>Language: English<span>Keywords:</span><p>Format: <span>M4B</span> File Size: <span>81.67</span> MBs</p>' :
      '<td>Info Hash:</td><td>' + hash + '</td>';
  });
  const [release] = await abb.search({title:'Alice in Wonderland', authors:['Lewis Carroll']});
  assert.equal(requests.length, 1);
  assert.equal(release.confident, true);
  assert.equal(release.seeders, null);
  assert.equal(release.reportedLanguages, 'English');
  assert.equal(release.kind, 'audio');
  assert.equal(release.format, 'm4b');
  assert.match(await abb.resolve(release), new RegExp('btih:' + hash));
  await assert.rejects(abb.resolve({...release,url:'https://other.example/abss/alice/'}));
  assert.equal(requests.length, 2);
});
