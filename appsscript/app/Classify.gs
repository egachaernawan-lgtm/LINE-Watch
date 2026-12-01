/**
 * Pure rules of the collector (port of the Python backend): keyword classification, URL and title
 * de-duplication, feed parsing, Indonesia-only check. No Apps Script services here, so Node tests them.
 */

// ---------------------------------------------------------------- keyword classification

var LEAD_CHARS = 600;
var CATEGORY_PRIORITY = ['LINE', 'COMPETITOR', 'GOVERNMENT', 'INDUSTRY'];

function escapeRegExp_(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function termPattern_(text, caseSensitive) {
  return new RegExp('(?<![A-Za-z0-9])' + escapeRegExp_(text) + '(?![A-Za-z0-9])', caseSensitive ? '' : 'i');
}

/** keywords: parsed keyword rows (term, aliases, case_sensitive, scope, category, company, topic, is_active) */
function buildRules_(keywords) {
  return keywords.filter(function (k) { return k.is_active !== false; }).map(function (k) {
    var patterns = [termPattern_(k.term, k.case_sensitive)].concat((k.aliases || []).map(function (a) { return termPattern_(a, false); }));
    var anywhere = k.scope ? k.scope === 'anywhere' : (k.category === 'LINE' || k.category === 'COMPETITOR');
    return { term: k.term, category: k.category, company: k.company || null, topic: k.topic || '', patterns: patterns, anywhere: anywhere };
  });
}

/** -> {category, company, trigger, topic, keywords} or null. LINE and competitor mentions count anywhere; broad terms only in the lead. */
function classify_(rules, title, body) {
  body = body || '';
  var lead = title + '\n' + body.slice(0, LEAD_CHARS);
  var full = title + '\n' + body;
  var hits = rules.filter(function (r) {
    var hay = r.anywhere ? full : lead;
    return r.patterns.some(function (p) { return p.test(hay); });
  });
  if (!hits.length) return null;
  var rank = function (r) {
    var inTitle = r.patterns.some(function (p) { return p.test(title); });
    return [CATEGORY_PRIORITY.indexOf(r.category), inTitle ? 0 : 1, -r.term.length];
  };
  var best = hits.slice().sort(function (a, b) {
    var x = rank(a), y = rank(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  })[0];
  return { category: best.category, company: best.company, trigger: best.term, topic: best.topic, keywords: hits.map(function (h) { return h.term; }) };
}

// ---------------------------------------------------------------- de-duplication

var TRACKING_PARAM = /^(utm_.*|fbclid|gclid|igshid|ref|ref_src|source|campaign|cmpid|ito|_ga)$/i;
var TITLE_SUFFIX = /\s+[-|–—]\s+[^-|–—]{2,40}$/;

function canonicalUrl_(url) {
  var u = String(url || '').trim();
  var m = u.match(/^([a-z][a-z0-9+.-]*):\/\/([^\/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i);
  if (!m) return u;
  var host = m[2].toLowerCase().replace(/^www\./, '');
  var path = m[3].replace(/\/+$/, '') || '/';
  var params = (m[4] || '').slice(1).split('&').filter(Boolean).map(function (kv) {
    var i = kv.indexOf('=');
    return i < 0 ? [kv, ''] : [kv.slice(0, i), kv.slice(i + 1)];
  }).filter(function (kv) { return !TRACKING_PARAM.test(kv[0]) && !(kv[0].toLowerCase() === 'page' && kv[1].toLowerCase() === 'all'); });
  params.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; });
  var q = params.map(function (kv) { return kv[0] + (kv[1] === '' ? '' : '=' + kv[1]); }).join('&');
  return m[1].toLowerCase() + '://' + host + path + (q ? '?' + q : '');
}

/** 64-bit FNV-1a style hash as 16 hex chars (collision-safe at this volume; no Apps Script service needed). */
function hash_(s) {
  var h1 = 0x811c9dc5, h2 = 0xc9dc5118;
  s = String(s);
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 0x01000193) + i | 0;
  }
  return ('00000000' + (h1 >>> 0).toString(16)).slice(-8) + ('00000000' + (h2 >>> 0).toString(16)).slice(-8);
}

/** The id an article is known by: the canonical URL, or the Google News link for Google News items. */
function urlKey_(url, isGoogleNews) { return isGoogleNews ? hash_('gn:' + String(url).trim()) : hash_(canonicalUrl_(url)); }

function stripMediaSuffix_(title) { return String(title || '').trim().replace(TITLE_SUFFIX, ''); }

/** The same story syndicated on several sites collapses to one fingerprint. */
function titleFingerprint_(title) {
  var n = stripMediaSuffix_(title).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return hash_(n);
}

// ---------------------------------------------------------------- Indonesian media only

var FOREIGN_TLDS = ('vn it sg my th ph jp kr cn hk tw in au nz uk de fr es pt ru br mx ar tr sa ae za ng ke pk bd lk np kh la mm ' +
  'nl be ch at se no dk fi pl cz gr ie il eg ca').split(' ');

function hostOf_(url) {
  var m = String(url || '').match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#:]*)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

/** Rejects another country's domain (vietnam.vn, *.it) and the hosts listed in the seed's blocked_hosts. */
function isIndonesianUrl_(url, blockedHosts) {
  var host = hostOf_(url);
  if (!host) return false;
  if (FOREIGN_TLDS.indexOf(host.slice(host.lastIndexOf('.') + 1)) >= 0) return false;
  return !(blockedHosts || []).some(function (b) { b = String(b).toLowerCase(); return host === b || host.slice(-(b.length + 1)) === '.' + b; });
}

// ---------------------------------------------------------------- feeds and pages

function xmlUnwrap_(s) {
  s = String(s || '').replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '');
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

function xmlTag_(block, name) {
  var m = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'));
  return m ? xmlUnwrap_(m[1]) : '';
}

function plainText_(html) {
  return xmlUnwrap_(String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function toIso_(s) {
  var t = Date.parse(s);
  return isNaN(t) ? '' : new Date(t).toISOString();
}

/** RSS 2.0 <item> / Atom <entry> -> [{title, link, published, summary, content, author, publisher, publisherUrl}] */
function parseFeed_(xml) {
  var blocks = String(xml || '').match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  return blocks.map(function (b) {
    var link = xmlTag_(b, 'link');
    if (!link) { var h = b.match(/<link[^>]*href="([^"]+)"/i); link = h ? h[1] : ''; }
    var src = b.match(/<source(?:\s+url="([^"]*)")?[^>]*>([\s\S]*?)<\/source>/i);
    return {
      title: plainText_(xmlTag_(b, 'title')),
      link: link.trim(),
      published: toIso_(xmlTag_(b, 'pubDate') || xmlTag_(b, 'published') || xmlTag_(b, 'updated') || xmlTag_(b, 'dc:date')),
      summary: plainText_(xmlTag_(b, 'description') || xmlTag_(b, 'summary')),
      content: plainText_(xmlTag_(b, 'content:encoded') || xmlTag_(b, 'content')),
      author: plainText_(xmlTag_(b, 'dc:creator') || xmlTag_(b, 'author')),
      publisher: src ? xmlUnwrap_(src[2]) : '',
      publisherUrl: src && src[1] ? src[1] : '',
    };
  }).filter(function (it) { return it.title && it.link; });
}

/** Article page HTML -> readable text: the paragraphs when there are enough, else all text. */
function pageText_(html) {
  var h = String(html || '').replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, ' ');
  var paras = (h.match(/<p[\s>][\s\S]*?<\/p>/gi) || []).map(function (p) { return p.replace(/<[^>]+>/g, ' '); }).join(' ');
  var text = paras.length >= 400 ? paras : h.replace(/<[^>]+>/g, ' ');
  return xmlUnwrap_(text).replace(/\s+/g, ' ').trim().slice(0, 6000);
}

function isFresh_(publishedIso, nowMs, maxAgeHours) {
  if (!publishedIso) return true;
  var t = Date.parse(publishedIso);
  return isNaN(t) || t >= nowMs - maxAgeHours * 3600000;
}
