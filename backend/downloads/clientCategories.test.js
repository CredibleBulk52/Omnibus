'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sabCategory } = require('./clientCategories');

test('manga NZBs go to the manga category when one is set, else the comics one', () => {
  const s = o => k => o[k];
  assert.equal(sabCategory(s({}), 'comic'), 'comics');
  assert.equal(sabCategory(s({ sabnzbd_category: 'cx' }), 'manga'), 'cx');
  assert.equal(sabCategory(s({ sabnzbd_category: 'cx', sabnzbd_manga_category: 'mg' }), 'manga'), 'mg');
  assert.equal(sabCategory(s({ sabnzbd_category: 'cx', sabnzbd_manga_category: 'mg' }), null), 'cx');
});
