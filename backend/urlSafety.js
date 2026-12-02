'use strict';
// Outgoing-request guard (security review 2026-11-12). A download address that a
// user supplies must be a plain http(s) URL on the public internet: never this
// server, the home network, or a cloud metadata address.
const dns = require('node:dns');
const net = require('node:net');

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['192.0.2.0', 24], ['192.88.99.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(address, prefix, 'ipv6');

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (!family) return false;
  if (family === 6) {
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);   // IPv4-mapped
    if (mapped) return isPublicAddress(mapped[1]);
    if (!/^[23][0-9a-f]{3}:/i.test(address)) return false;
  }
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

const refuse = message => Object.assign(new Error(message), { status: 400, code: 'UNSAFE_URL' });

// Resolves to the parsed URL, or throws an error with status 400.
async function assertPublicHttpUrl(value, { lookup = dns.promises.lookup } = {}) {
  let url;
  try { url = new URL(String(value || '')); } catch { throw refuse('Download address is not a valid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw refuse('Download address must start with http:// or https://');
  if (url.username || url.password) throw refuse('Download address must not contain a user name or password');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || /^localhost$/i.test(host) || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(host)) throw refuse('Download address must be on the public internet');
  let addresses;
  if (net.isIP(host)) addresses = [host];
  else {
    try { addresses = (await lookup(host, { all: true, verbatim: true })).map(a => a.address); }
    catch (cause) {
      const dnsCode = ['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT'].includes(cause?.code) ? cause.code : 'DNS_ERROR';
      throw Object.assign(refuse('Download address could not be resolved: ' + host + ' (' + dnsCode + ').'), {dnsCode});
    }
  }
  if (!addresses.length || !addresses.every(isPublicAddress)) throw refuse('Download address must be on the public internet');
  return url;
}

// Use the same DNS answers for validation and the HTTPS socket, including on redirect hops.
async function publicRequestOptions(url, lookup = dns.promises.lookup) {
  let records;
  await assertPublicHttpUrl(url, {lookup:async (host, options) => {
    records = await lookup(host,options);
    return records;
  }});
  if (!records) return {proxy:false}; // Validated IP literal.
  return {proxy:false, lookup(hostname, options, callback) {
    const addresses = options.family ? records.filter(r => r.family === options.family) : records;
    if (hostname !== url.hostname || !addresses.length) return callback(Error('File host lookup changed.'));
    if (options.all) return callback(null,addresses);
    callback(null,addresses[0].address,addresses[0].family);
  }};
}

module.exports = { assertPublicHttpUrl, isPublicAddress, publicRequestOptions };
