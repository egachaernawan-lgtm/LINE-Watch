/**
 * LINE WATCH feasibility spike (throwaway). Run runSpike() once from the editor.
 *
 * It measures, inside Apps Script, what a morning update needs: collect feeds, decode Google News
 * links, fetch article pages, one Gemini batch call and a Sheet write. Results go to the tabs
 * "SpikeLog" (timings, counts, projection) and "Spike" (the articles and Gemini's analysis).
 *
 * Setup: Project Settings > Script properties > add ANTHROPIC_API_KEY (Claude Haiku) or GEMINI_API_KEY.
 * With both set, LLM_PROVIDER ('anthropic' | 'gemini') picks; the default is anthropic.
 * Pure helpers (parse*, build*, strip*) take text and return data, so local-check.mjs can run them in Node.
 */

var SPIKE = {
  models: { anthropic: 'claude-haiku-5-5', gemini: 'gemini-3.1-flash-lite' },
  maxDecode: 12, // Google News links to decode
  maxPages: 15, // article pages to fetch
  batchSize: 5, // articles per LLM request (same as the Python backend)
  // The morning run in the Python backend looks at roughly this much; used for the projection only.
  fullRun: { sources: 35, gnLinks: 400, pages: 650, llmArticles: 250 },
  feeds: [
    { name: 'Antara Tekno', url: 'https://www.antaranews.com/rss/tekno.xml' },
    { name: 'CNBC Indonesia Tech', url: 'https://www.cnbcindonesia.com/tech/rss' },
    { name: 'CNN Indonesia Teknologi', url: 'https://www.cnnindonesia.com/teknologi/rss' },
    { name: 'Liputan6 Tekno', url: 'https://feed.liputan6.com/rss/tekno' },
    { name: 'DailySocial', url: 'https://dailysocial.id/feed' },
    { name: 'Selular.id', url: 'https://selular.id/feed/' },
    { name: 'GN detik', url: gnSearchUrl_('site:detik.com ("LINE Indonesia" OR WhatsApp OR Telegram OR "media sosial") when:7d'), gn: true },
    { name: 'GN kompas', url: gnSearchUrl_('site:kompas.com ("LINE Indonesia" OR WhatsApp OR Telegram OR "media sosial") when:7d'), gn: true },
    { name: 'GN brands', url: gnSearchUrl_('"LINE Indonesia" OR "LINE Pay" OR "LINE Webtoon" OR "LINE Bank" when:7d'), gn: true },
  ],
};

var GARTURLREQ_CTX = [
  ['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1],
  'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0,
];

var ANALYSIS_SYSTEM =
  'You are a media analyst on the communications team of LINE Indonesia. You read several news articles at once ' +
  'and return one structured assessment per article. Echo each article id. Write each summary in the language of the ' +
  'article (usually Bahasa Indonesia), at most 3 short factual bullets. sentiment = tone of the coverage towards the main ' +
  'company or topic. importance = how much the LINE Indonesia team should care. recommended_action: PREPARE_RESPONSE only ' +
  'for negative or risky coverage; SHARE_INTERNALLY for important items; MONITOR for developing stories; ' +
  'NO_ACTION_REQUIRED otherwise. is_relevant is false when the keyword is only a passing mention of a competitor, or the ' +
  'word is used in another sense. A passing mention of a LINE brand or service is still relevant (importance LOW).';

// ---------------------------------------------------------------- entry point

function runSpike() {
  var log = [];
  var calls = { n: 0 };
  var t0 = Date.now();

  // 1. feeds
  var feeds = timed_(log, 'feeds', function () {
    var res = fetchAll_(calls, SPIKE.feeds.map(function (f) { return { url: f.url }; }));
    var items = [];
    var failed = 0;
    res.forEach(function (r, i) {
      if (!r.ok) { failed++; return; }
      parseRss_(r.text).forEach(function (it) { it.feed = SPIKE.feeds[i].name; it.gn = !!SPIKE.feeds[i].gn; items.push(it); });
    });
    return { value: items, ok: SPIKE.feeds.length - failed, failed: failed, note: items.length + ' items' };
  });

  // 2. choose candidates
  var gnItems = pickGn_(feeds, SPIKE.maxDecode);
  var direct = feeds.filter(function (it) { return !it.gn && matchesKeywords_(it.title + ' ' + it.summary); });

  // 3. decode Google News links
  var decoded = timed_(log, 'decode google news', function () {
    var out = decodeGn_(calls, gnItems.map(function (it) { return it.link; }));
    var ok = out.filter(function (u) { return !!u.url; }).length;
    var firstError = (out.filter(function (u) { return u.error; })[0] || {}).error || '';
    return { value: out, ok: ok, failed: out.length - ok, note: firstError };
  });
  gnItems.forEach(function (it, i) { it.url = decoded[i].url || null; });

  // 4. fetch article pages (decoded GN links + direct feed links)
  var pageTargets = gnItems.filter(function (it) { return it.url; }).concat(direct).slice(0, SPIKE.maxPages);
  var pages = timed_(log, 'article pages', function () {
    var res = fetchAll_(calls, pageTargets.map(function (it) { return { url: it.url || it.link }; }));
    var ok = 0;
    res.forEach(function (r, i) {
      pageTargets[i].text = r.ok ? stripHtml_(r.text) : '';
      if (pageTargets[i].text.length >= 200) ok++;
    });
    var avg = Math.round(pageTargets.reduce(function (s, it) { return s + it.text.length; }, 0) / Math.max(1, pageTargets.length));
    return { value: pageTargets, ok: ok, failed: pageTargets.length - ok, note: 'avg ' + avg + ' chars' };
  });

  // 5. one LLM batch
  var batch = pages.filter(function (it) { return it.text.length >= 200; }).slice(0, SPIKE.batchSize);
  var analysis = timed_(log, 'llm batch', function () {
    if (!batch.length) return { value: {}, ok: 0, failed: 1, note: 'no article text to send' };
    try {
      calls.n++;
      var out = callLlm_(batch);
      return { value: out, ok: Object.keys(out).length, failed: batch.length - Object.keys(out).length, note: provider_() + ' ' + SPIKE.models[provider_()] };
    } catch (e) {
      return { value: {}, ok: 0, failed: batch.length, note: String(e).slice(0, 300) };
    }
  });

  // 6. write to the Sheet
  var wrote = timed_(log, 'sheet write', function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = tab_(ss, 'Spike');
    sh.clear();
    var rows = [['feed', 'title', 'url', 'text chars', 'relevant', 'sentiment', 'importance', 'action', 'summary']];
    pageTargets.forEach(function (it, i) {
      var a = analysis[i + 1] || {};
      rows.push([it.feed, it.title, it.url || it.link, it.text.length, a.is_relevant === undefined ? '' : a.is_relevant,
        a.sentiment || '', a.importance || '', a.recommended_action || '', (a.summary || []).join(' | ')]);
    });
    sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    return { value: rows.length, ok: rows.length - 1, failed: 0, note: '' };
  });

  var total = Date.now() - t0;
  writeLog_(log, calls.n, total);
  Logger.log(summary_(log, calls.n, total));
  SpreadsheetApp.getActiveSpreadsheet().toast('Spike done in ' + Math.round(total / 1000) + 's. See the SpikeLog tab.');
}

/** Quick check of the Google News decoder only (about 10 seconds). */
function testDecodeOnly() {
  var res = fetchAll_({ n: 0 }, [{ url: SPIKE.feeds[SPIKE.feeds.length - 1].url }]);
  var items = parseRss_(res[0].text).slice(0, 5);
  var out = decodeGn_({ n: 0 }, items.map(function (it) { return it.link; }));
  out.forEach(function (o, i) { Logger.log((o.url || ('FAILED: ' + o.error)) + '  <-  ' + items[i].title.slice(0, 60)); });
}

/**
 * Decode ONE link at a time with a pause between them. If testDecodeOnly (a batch of 5) gets HTTP 429
 * but this works, Google is throttling batches or bursts, and a paced decoder is the fix.
 */
function testDecodeSingles() {
  var res = fetchAll_({ n: 0 }, [{ url: SPIKE.feeds[SPIKE.feeds.length - 1].url }]);
  var items = parseRss_(res[0].text).slice(0, 4);
  Logger.log('feed HTTP ' + res[0].code + ', ' + items.length + ' items');
  items.forEach(function (it, i) {
    var t = Date.now();
    var o = decodeGn_({ n: 0 }, [it.link])[0];
    Logger.log((i + 1) + '. ' + (o.url || ('FAILED: ' + o.error)) + '  (' + (Date.now() - t) + ' ms)');
    if (i < items.length - 1) Utilities.sleep(4000);
  });
}

/**
 * Do the Indonesian publishers that only exist on Google News in our sources have a feed of their own?
 * If Apps Script can read these directly, no Google News decoding is needed for them.
 * Logs HTTP status, item count and the newest title per candidate URL.
 */
function testPublisherFeeds() {
  var candidates = [
    ['Detik News', 'https://news.detik.com/rss'],
    ['Detik Inet', 'https://inet.detik.com/rss'],
    ['Detik Finance', 'https://finance.detik.com/rss'],
    ['Detik Health', 'https://health.detik.com/rss'],
    ['Detik Sport', 'https://sport.detik.com/rss'],
    ['Tribunnews', 'https://www.tribunnews.com/rss'],
    ['Tribun Tekno', 'https://www.tribunnews.com/tekno/rss'],
    ['Kumparan', 'https://lapi.kumparan.com/v2.0/rss/'],
    ['Kontan', 'https://www.kontan.co.id/rss'],
    ['Bisnis', 'https://www.bisnis.com/rss'],
    ['Viva', 'https://www.viva.co.id/get/all'],
    ['Merdeka', 'https://www.merdeka.com/feed/'],
  ];
  var res = fetchAll_({ n: 0 }, candidates.map(function (c) { return { url: c[1] }; }));
  res.forEach(function (r, i) {
    var items = r.ok ? parseRss_(r.text) : [];
    Logger.log(candidates[i][0] + ': HTTP ' + r.code + (r.error ? ' (' + r.error + ')' : '') + ', ' + items.length + ' items' + (items[0] ? ', newest: ' + items[0].title.slice(0, 60) : ''));
  });
}

// ---------------------------------------------------------------- pure helpers (no Apps Script services)

function gnSearchUrl_(q) {
  return 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=id&gl=ID&ceid=ID:id';
}

function unwrap_(s) {
  s = (s || '').replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '');
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

function tag_(block, name) {
  var m = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'));
  return m ? unwrap_(m[1]) : '';
}

/** RSS 2.0 <item> and Atom <entry> -> [{title, link, published, summary}] */
function parseRss_(xml) {
  var blocks = (xml || '').match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  return blocks.map(function (b) {
    var link = tag_(b, 'link');
    if (!link) { var h = b.match(/<link[^>]*href="([^"]+)"/i); link = h ? h[1] : ''; }
    return {
      title: tag_(b, 'title'),
      link: link,
      published: tag_(b, 'pubDate') || tag_(b, 'published') || tag_(b, 'updated'),
      summary: (tag_(b, 'description') || tag_(b, 'summary')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    };
  }).filter(function (it) { return it.title && it.link; });
}

function matchesKeywords_(text) {
  return /\bLINE\b/.test(text) ||
    /whatsapp|telegram|instagram|facebook|webtoon|komdigi|\bOJK\b|media sosial|aplikasi pesan|kecerdasan buatan|keamanan siber/i.test(text);
}

function pickGn_(items, max) {
  var byFeed = {};
  items.filter(function (it) { return it.gn; }).forEach(function (it) { (byFeed[it.feed] = byFeed[it.feed] || []).push(it); });
  var out = [];
  var names = Object.keys(byFeed);
  for (var i = 0; out.length < max && i < 50; i++) {
    names.forEach(function (n) { if (out.length < max && byFeed[n][i]) out.push(byFeed[n][i]); });
  }
  return out;
}

function stripHtml_(html) {
  var h = (html || '').replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, ' ');
  var paras = (h.match(/<p[\s>][\s\S]*?<\/p>/gi) || []).map(function (p) { return p.replace(/<[^>]+>/g, ' '); }).join(' ');
  var text = paras.length >= 400 ? paras : h.replace(/<[^>]+>/g, ' ');
  return unwrap_(text).replace(/\s+/g, ' ').slice(0, 6000);
}

function gnArticleId_(link) {
  var m = (link || '').match(/news\.google\.com\/(?:rss\/)?(?:articles|read)\/([^?\/]+)/);
  return m ? m[1] : null;
}

function gnParamsUrl_(id) {
  return 'https://news.google.com/rss/articles/' + id + '?hl=id&gl=ID&ceid=ID%3Aid';
}

function parseGnParams_(html) {
  var sg = (html || '').match(/data-n-a-sg="([^"]+)"/);
  var ts = (html || '').match(/data-n-a-ts="([^"]+)"/);
  return sg && ts ? { sg: sg[1], ts: ts[1] } : null;
}

function buildBatchBody_(items) {
  var envelopes = items.map(function (it) {
    var inner = ['garturlreq', GARTURLREQ_CTX, it.id, /^\d+$/.test(it.ts) ? Number(it.ts) : it.ts, it.sg];
    return ['Fbv4je', JSON.stringify(inner), null, String(it.i)];
  });
  return 'f.req=' + encodeURIComponent(JSON.stringify([envelopes]));
}

/** -> {requestId: url} */
function parseBatchResponse_(text) {
  var body = text;
  if (body.indexOf('\n\n') >= 0) body = body.split('\n\n').slice(1).join('\n\n');
  body = body.replace(/^\s+/, '');
  if (body.indexOf(")]}'") === 0) body = body.indexOf('\n') >= 0 ? body.slice(body.indexOf('\n') + 1) : body.slice(4);
  var rows = JSON.parse(body.replace(/^\s+/, ''));
  var out = {};
  rows.forEach(function (row) {
    if (!Array.isArray(row) || row.length < 3) return;
    if (row[0] !== 'wrb.fr' && row[1] !== 'Fbv4je') return;
    var payload = typeof row[2] === 'string' ? JSON.parse(row[2]) : row[2];
    if (Array.isArray(payload) && payload[0] === 'garturlres') {
      var id = null;
      for (var k = row.length - 1; k >= 3; k--) { if (row[k] !== null) { id = String(row[k]); break; } }
      if (id !== null) out[id] = payload[1];
    }
  });
  return out;
}

// ---------------------------------------------------------------- Apps Script services (timed, counted)

function fetchAll_(calls, requests) {
  calls.n += requests.length;
  var reqs = requests.map(function (r) {
    return { url: r.url, method: r.method || 'get', headers: r.headers, payload: r.payload, contentType: r.contentType,
      muteHttpExceptions: true, followRedirects: r.followRedirects !== false };
  });
  var shape = function (r) {
    var code = r.getResponseCode();
    return { ok: code >= 200 && code < 300, code: code, text: r.getContentText(), headers: r.getHeaders() };
  };
  try {
    return UrlFetchApp.fetchAll(reqs).map(shape);
  } catch (e) {
    // fetchAll throws for the whole batch when one host fails (e.g. DNS error). Retry one by one so a single
    // bad feed cannot stop a run; the failed request comes back as code 0 with the error message.
    return reqs.map(function (req) {
      try {
        return shape(UrlFetchApp.fetch(req.url, req));
      } catch (err) {
        return { ok: false, code: 0, text: '', headers: {}, error: String(err).replace(/^Exception: /, '').slice(0, 120) };
      }
    });
  }
}

function headerOf_(headers, name) {
  var found = null;
  Object.keys(headers || {}).forEach(function (k) { if (k.toLowerCase() === name.toLowerCase()) found = headers[k]; });
  return found;
}

/** Resolve Google News links to the publisher URL -> [{url} | {error}] (same order). */
function decodeGn_(calls, links) {
  var out = links.map(function () { return { error: 'pending' }; });
  var ids = links.map(gnArticleId_);
  var todo = [];
  ids.forEach(function (id, i) { if (!id) out[i] = { error: 'not a Google News link' }; else todo.push(i); });

  var pages = fetchAll_(calls, todo.map(function (i) { return { url: gnParamsUrl_(ids[i]), followRedirects: false }; }));
  var ready = [];
  pages.forEach(function (p, k) {
    var i = todo[k];
    var params = p.ok ? parseGnParams_(p.text) : null;
    if (params) ready.push({ i: i, id: ids[i], ts: params.ts, sg: params.sg });
    else out[i] = { error: p.ok ? 'no signature on page' : 'HTTP ' + p.code + (p.code >= 300 && p.code < 400 ? ' redirect (blocked?)' : '') };
  });
  if (!ready.length) return out;

  var resp;
  for (var attempt = 0; attempt < 3; attempt++) {
    resp = fetchAll_(calls, [{ url: 'https://news.google.com/_/DotsSplashUi/data/batchexecute', method: 'post',
      contentType: 'application/x-www-form-urlencoded;charset=UTF-8', payload: buildBatchBody_(ready) }])[0];
    if (resp.ok || (resp.code !== 429 && resp.code < 500)) break;
    Utilities.sleep(3000 * (attempt + 1)); // throttled: wait 3 s, then 6 s
  }
  if (!resp.ok) {
    var detail = 'batchexecute HTTP ' + resp.code + ' after ' + attempt + ' retries; retry-after=' + (headerOf_(resp.headers, 'Retry-After') || 'none') +
      '; body: ' + (resp.text || '').replace(/\s+/g, ' ').slice(0, 160);
    ready.forEach(function (r) { out[r.i] = { error: detail }; });
    return out;
  }
  var map;
  try { map = parseBatchResponse_(resp.text); } catch (e) { ready.forEach(function (r) { out[r.i] = { error: 'parse error: ' + e }; }); return out; }
  ready.forEach(function (r) {
    var u = map[String(r.i)];
    out[r.i] = u && !/news\.google\.com/.test(u) ? { url: u } : { error: 'no URL in response' };
  });
  return out;
}

function provider_() {
  var props = PropertiesService.getScriptProperties();
  var chosen = props.getProperty('LLM_PROVIDER');
  if (chosen === 'anthropic' || chosen === 'gemini') return chosen;
  return props.getProperty('ANTHROPIC_API_KEY') ? 'anthropic' : 'gemini';
}

function articlesPrompt_(articles) {
  return articles.map(function (a, i) {
    return '=== ARTICLE id=' + (i + 1) + ' ===\nMedia: ' + a.feed + '\nHeadline: ' + a.title + '\n\nArticle:\n' + a.text.slice(0, 2500);
  }).join('\n\n') + '\n\nReturn exactly one result for every article above, using its id.';
}

var SENTIMENTS = ['POSITIVE', 'NEUTRAL', 'NEGATIVE'];
var LEVELS = ['HIGH', 'MEDIUM', 'LOW'];
var ACTIONS = ['MONITOR', 'SHARE_INTERNALLY', 'PREPARE_RESPONSE', 'NO_ACTION_REQUIRED'];
var RESULT_FIELDS = ['id', 'is_relevant', 'summary', 'sentiment', 'importance', 'business_impact', 'recommended_action'];

/** Standard JSON Schema (Anthropic structured output). */
function jsonSchema_() {
  var en = function (v) { return { type: 'string', enum: v }; };
  return { type: 'object', additionalProperties: false, required: ['results'], properties: { results: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: RESULT_FIELDS, properties: {
      id: { type: 'integer' }, is_relevant: { type: 'boolean' }, summary: { type: 'array', items: { type: 'string' } },
      sentiment: en(SENTIMENTS), importance: en(LEVELS), business_impact: en(LEVELS), recommended_action: en(ACTIONS) } } } } };
}

/** Same schema in Gemini's dialect (upper-case type names). */
function geminiSchema_() {
  var up = function (n) {
    if (Array.isArray(n)) return n.map(up);
    if (n && typeof n === 'object') {
      var o = {};
      Object.keys(n).forEach(function (k) {
        if (k === 'additionalProperties') return;
        o[k] = k === 'type' ? String(n[k]).toUpperCase() : up(n[k]);
      });
      return o;
    }
    return n;
  };
  return up(jsonSchema_());
}

/** Request body for Claude Haiku 5.5. No temperature/top_p/top_k: non-default values return a 400. */
function buildAnthropicBody_(articles, model) {
  return {
    model: model,
    max_tokens: 4096,
    system: ANALYSIS_SYSTEM,
    messages: [{ role: 'user', content: articlesPrompt_(articles) }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: jsonSchema_() } },
  };
}

function resultsById_(parsed) {
  var out = {};
  parsed.results.forEach(function (r) { out[r.id] = r; });
  return out;
}

function callLlm_(articles) {
  return provider_() === 'anthropic' ? callAnthropic_(articles) : callGemini_(articles);
}

function callAnthropic_(articles) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('Set ANTHROPIC_API_KEY in Project Settings > Script properties');
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify(buildAnthropicBody_(articles, SPIKE.models.anthropic)),
  });
  if (res.getResponseCode() !== 200) throw new Error('Anthropic HTTP ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  var msg = JSON.parse(res.getContentText());
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined the request (stop_reason refusal)');
  if (msg.stop_reason === 'max_tokens') throw new Error('Claude hit max_tokens before finishing');
  var text = msg.content.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  return resultsById_(JSON.parse(text));
}

function callGemini_(articles) {
  var key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('Set GEMINI_API_KEY in Project Settings > Script properties');
  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + SPIKE.models.gemini + ':generateContent', {
    method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
    payload: JSON.stringify({ systemInstruction: { parts: [{ text: ANALYSIS_SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: articlesPrompt_(articles) }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: geminiSchema_(), temperature: 0.2 } }),
  });
  if (res.getResponseCode() !== 200) throw new Error('Gemini HTTP ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  return resultsById_(JSON.parse(JSON.parse(res.getContentText()).candidates[0].content.parts[0].text));
}

// ---------------------------------------------------------------- reporting

function timed_(log, name, fn) {
  var s = Date.now();
  var r = fn();
  log.push({ step: name, ms: Date.now() - s, ok: r.ok, failed: r.failed, note: r.note || '' });
  return r.value;
}

function tab_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function projection_(log) {
  var by = {};
  log.forEach(function (l) { by[l.step] = l; });
  var f = SPIKE.fullRun;
  var feedsMs = by['feeds'].ms * (f.sources / Math.max(1, by['feeds'].ok + by['feeds'].failed));
  var perDecode = by['decode google news'].ms / Math.max(1, by['decode google news'].ok + by['decode google news'].failed);
  var perPage = by['article pages'].ms / Math.max(1, by['article pages'].ok + by['article pages'].failed);
  var perBatch = by['llm batch'].ms;
  var s = feedsMs + perDecode * f.gnLinks + perPage * f.pages + perBatch * Math.ceil(f.llmArticles / SPIKE.batchSize);
  return { seconds: Math.round(s / 1000), chunks: Math.ceil(s / 1000 / 300), parts: {
    feeds: Math.round(feedsMs / 1000), decode: Math.round(perDecode * f.gnLinks / 1000), pages: Math.round(perPage * f.pages / 1000),
    llm: Math.round(perBatch * Math.ceil(f.llmArticles / SPIKE.batchSize) / 1000) } };
}

function summary_(log, calls, total) {
  var p = projection_(log);
  return 'Spike finished in ' + Math.round(total / 1000) + 's using ' + calls + ' URL fetches. ' +
    'Projected full morning run (if run strictly one after another): ' + p.seconds + 's = about ' + p.chunks + ' chunk(s) of 5 minutes ' +
    '(feeds ' + p.parts.feeds + 's, decode ' + p.parts.decode + 's, pages ' + p.parts.pages + 's, llm ' + p.parts.llm + 's).';
}

function writeLog_(log, calls, total) {
  var sh = tab_(SpreadsheetApp.getActiveSpreadsheet(), 'SpikeLog');
  sh.clear();
  var rows = [['step', 'seconds', 'ok', 'failed', 'note']];
  log.forEach(function (l) { rows.push([l.step, Math.round(l.ms / 100) / 10, l.ok, l.failed, l.note]); });
  rows.push(['TOTAL', Math.round(total / 100) / 10, '', '', calls + ' URL fetches']);
  rows.push(['', '', '', '', '']);
  rows.push(['PROJECTION', '', '', '', summary_(log, calls, total)]);
  sh.getRange(1, 1, rows.length, 5).setValues(rows);
}
