'use strict';

const definitions = {
  books_sab_category: ['books', 'category'],
  books_sab_client_dir: ['/downloads/books', 'path'],
  books_qbt_category: ['books', 'category'],
  books_qbt_client_dir: ['/downloads/books', 'path'],
  books_libgen_url: ['', 'origin'],
  books_ddl_file_hosts: ['', 'hosts'],
  // After an import (2026-12-01, user: remove the job and its files): 'on' or 'off'.
  books_client_cleanup: ['on', 'switch'],
};

function resolveSetting(key, getSetting, env = process.env) {
  const saved = getSetting?.(key);
  if (saved) return { value: saved, source: 'Saved in app' };
  const supplied = env[key.toUpperCase()];
  if (supplied) return { value: supplied, source: 'From environment' };
  return { value: definitions[key][0], source: 'Default' };
}

function bookMapping(protocol, getSetting, env = process.env) {
  const type = protocol === 'usenet' ? 'sab' : 'qbt';
  const prefix = 'books_' + type;
  return {
    category: resolveSetting(prefix + '_category', getSetting, env).value,
    client: resolveSetting(prefix + '_client_dir', getSetting, env).value,
    mount: env[prefix.toUpperCase() + '_MOUNT'] || '/book-downloads/' + type,
    host: env[prefix.toUpperCase() + '_HOST_DIR'] || '',
  };
}

function validateSetting(key, raw) {
  if (!Object.hasOwn(definitions, key) || typeof raw !== 'string' || raw.length > 4096 || /[\0\r\n]/.test(raw)) throw Error('Invalid ebook setting.');
  const value = raw.trim();
  if (!value) return '';
  const type = definitions[key][1];
  if (type === 'origin') {
    let url;
    try { url = new URL(value); } catch {}
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Enter an HTTPS source address without a path or credentials.');
    return url.origin;
  }
  if (type === 'path' && !/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value)) throw Error('Enter an absolute folder path as reported by the download client.');
  if (type === 'switch' && !['on', 'off'].includes(value)) throw Error('Choose on or off.');
  if (type === 'hosts' && !value.split(',').every(host => /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host.trim()))) throw Error('Enter comma-separated file host names.');
  return value;
}

module.exports = { definitions, resolveSetting, bookMapping, validateSetting };
