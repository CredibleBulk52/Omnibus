'use strict';

// Public partner pages advertise either a file or a countdown before the next visit.
function anchors(html) {
  return [...html.matchAll(/<a\b([^>]*?)>([\s\S]*?)<\/a\s*>/gi)].flatMap(match => {
    const [, attributes, body] = match;
    const href = attributes.match(/\shref\s*=\s*(["'])(.*?)\1/i)?.[2];
    // Some mirrors put the waitlist label immediately after the partner link.
    const after = html.slice(match.index+match[0].length,match.index+match[0].length+180).split(/<a\b|<\/li>|<\/p>/i)[0];
    return href ? [{ href:href.replace(/&amp;/gi,'&'), text:body.replace(/<[^>]+>/g,' ').trim(), after, attributes }] : [];
  });
}

const verification = /<title>[^<]*(just a moment|access denied|captcha|ddos.guard)|id=["']challenge-form["']|<title>[^<]*security checkpoint/i;
function checkPage(html, status) {
  if (verification.test(html) || /(?:cf-chl-|\/cdn-cgi\/challenge-platform\/|check\.ddos-guard\.net)/i.test(String(html).slice(0,16000))) {
    throw Error('Anna’s Archive requires browser verification. Open the archive in your browser to continue.');
  }
  if (status === 403) throw Error('Anna’s Archive denied this request (HTTP 403). The mirror may require browser verification.');
  if (status !== 200 || typeof html !== 'string') throw Object.assign(Error('Anna’s Archive returned an unreadable page (HTTP '+status+').'),{statusCode:status});
}

function partnerLinks(html, base, hash) {
  const links = [];
  for (const link of anchors(html)) {
    let url;
    try { url = new URL(link.href,base); } catch { continue; }
    if (url.origin !== base || url.username || url.password || !url.pathname.startsWith('/slow_download/'+hash+'/')) continue;
    links.push({ url:url.href, immediate:/no waitlist/i.test(link.text+' '+link.after.replace(/<[^>]+>/g,' ')) });
  }
  return [...new Set(links.sort((a,b) => Number(b.immediate)-Number(a.immediate)).map(link => link.url))];
}

function countdown(html) {
  const match = html.match(/\bdata-countdown\s*=\s*["'](\d+)["']/i)
    || html.match(/class\s*=\s*["'][^"']*\bjs-partner-countdown\b[^"']*["'][^>]*>\s*(\d+)/i)
    || html.match(/\b(?:countdownSeconds|countdown)\s*[:=]\s*(\d+)/i)
    || html.match(/["']countdown[_-]?seconds["']\s*:\s*(\d+)/i)
    || html.match(/<(?:span|div)\b[^>]*class=["'][^"']*\b(?:timer|countdown)\b[^"']*["'][^>]*>\s*(\d+)\s*</i)
    || html.match(/\bwait\s+(\d+)\s+seconds/i);
  return match ? Number(match[1]) : null;
}

async function freeLink({ base, hash, getPage, previous, tried = new Set() }) {
  async function read(url) {
    const { data, status } = await getPage(url);
    checkPage(data,status);
    return data;
  }
  const links = previous && !tried.has(previous.url) ? [previous.url] : partnerLinks(await read(base+'/md5/'+hash),base,hash);
  let unavailable;
  for (const link of links) {
    if (tried.has(link)) continue;
    const url = new URL(link);
    if (url.origin !== base || url.username || url.password || !url.pathname.startsWith('/slow_download/'+hash+'/')) throw Error('Anna’s Archive mirror changed. Retry the transfer.');
    const response = await getPage(link);
    if (verification.test(response.data)) checkPage(response.data,response.status);
    if ([502,503,504].includes(response.status)) { unavailable = response.status; continue; }
    if ([404,410].includes(response.status)) continue;
    checkPage(response.data,response.status);
    const seconds = countdown(response.data);
    if (seconds !== null && seconds > 0) {
      const attempts = previous?.url === link ? previous.attempts : 0;
      if (seconds > 86400 || attempts >= 5) throw Error('Anna’s Archive is still asking this transfer to wait. Retry later.');
      return { wait:seconds, url:link, attempts:(attempts || 0)+1 };
    }
    const files = anchors(response.data).filter(a => /\bdownload now\b/i.test(a.text) || /(?:^|\s)download(?=\s|=|$)/i.test(a.attributes))
      .map(a => new URL(a.href,response.pageUrl || link).href);
    // Some public partner pages print the file URL in a copy field instead of a link.
    for (const field of response.data.matchAll(/<span\b[^>]*class=["'][^"']*\b(?:whitespace-normal|bg-gray-200)\b[^"']*["'][^>]*>\s*(https:\/\/[^<\s]+)\s*<\/span>/gi)) {
      const href = field[1].replace(/&amp;/gi,'&');
      if (URL.canParse(href) && !new URL(href).pathname.startsWith('/slow_download/')) files.push(href);
    }
    if (files.length) return { file:files[0], files, partner:link };
  }
  if (previous && !tried.has(previous.url)) {
    tried.add(previous.url);
    return freeLink({base,hash,getPage,previous:null,tried});
  }
  if (unavailable) throw Object.assign(Error('The archive partner is temporarily unavailable.'),{statusCode:unavailable});
  throw Error('Anna’s Archive has no available free partner link for this release. Retry later or choose another release.');
}

module.exports = { freeLink, checkPage };
