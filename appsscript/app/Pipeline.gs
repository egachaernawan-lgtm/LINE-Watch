/**
 * The Update job: collect feeds -> read pages and match keywords -> analyse with Claude -> finish.
 *
 * One run is too long for a single Apps Script execution (about 6 minutes), so it is a resumable job: the state
 * lives in the "runs" tab, the work list in the "queue" tab, and each chunk stops after CHUNK_BUDGET_MS and
 * returns. The page calls api_runChunk again and again while it is open; a backup time trigger carries on
 * if the tab is closed. One script lock keeps two chunks from running at the same time.
 */

var CHUNK_BUDGET_MS = 240000; // stop starting new work after 4 minutes; the hard limit is 6
var MAX_AGE_HOURS = 48; // only collect recently published items
var MAX_ITEMS_PER_SOURCE = 40;
var FEED_GROUP = 12; // feeds fetched in parallel
var FEED_BODY_MIN_CHARS = 500; // the feed already carries the text: skip the page download
var PAGE_BATCH = 20; // article pages fetched in parallel per step
var LLM_BATCH = 5; // articles per Claude request
var LLM_PARALLEL = 4; // Claude requests in parallel per step
var MAX_ATTEMPTS = 3;
var STALE_RUN_MS = 10 * 60000; // a "running" run without a heartbeat for this long is treated as dead
var BACKUP_TRIGGER_MS = 120000;
var SEEN_KEEP_DAYS = 14;
var BODY_STORE_CHARS = 2500;

var STAGE_LABELS = { collect: 'Collecting from the media feeds', enrich: 'Reading articles and matching keywords', analyze: 'Analysing with Claude', done: 'Done' };

// ---------------------------------------------------------------- HTTP

/** Parallel GET. A failing host (DNS error, timeout) must not fail the others: falls back to one by one. */
function httpFetchAll_(urls) {
  var reqs = urls.map(function (u) { return { url: u, muteHttpExceptions: true, followRedirects: true }; });
  var shape = function (r) { var code = r.getResponseCode(); return { ok: code >= 200 && code < 300, code: code, text: r.getContentText() }; };
  try {
    return UrlFetchApp.fetchAll(reqs).map(shape);
  } catch (e) {
    return reqs.map(function (req) {
      try { return shape(UrlFetchApp.fetch(req.url, req)); } catch (err) { return { ok: false, code: 0, text: '', error: String(err).replace(/^Exception: /, '').slice(0, 120) }; }
    });
  }
}

// ---------------------------------------------------------------- run records

function runFromRow_(row, header, rowNumber) {
  var c = colMap_(header);
  var get = function (k) { return row[c[k]] || ''; };
  var state = {};
  try { state = JSON.parse(get('state') || '{}'); } catch (e) { state = {}; }
  state.counters = state.counters || {};
  return { _row: rowNumber, run_id: get('run_id'), started_at: get('started_at'), finished_at: get('finished_at'), status: get('status'),
    started_by: get('started_by'), message: get('message'), state: state };
}

function runToRow_(run) {
  return toRow_('runs', { run_id: run.run_id, started_at: run.started_at, finished_at: run.finished_at, status: run.status,
    started_by: run.started_by, stats: run.state.counters, state: run.state, message: run.message });
}

function loadRuns_() {
  var tab = readTabRaw_('runs');
  var runs = [];
  tab.rows.forEach(function (row, i) { if (!isBlankRow_(row)) runs.push(runFromRow_(row, tab.header, i + 2)); });
  return runs;
}

function saveRun_(run) {
  run.state.heartbeat = Date.now();
  var row = runToRow_(run);
  if (run._row) writeRows_('runs', (function () { var o = {}; o[run._row] = row; return o; })());
  else { appendRows_('runs', [row]); run._row = sheetOrThrow_('runs').getLastRow(); }
}

function latestRun_() {
  var runs = loadRuns_();
  return runs.length ? runs[runs.length - 1] : null;
}

function activeRun_() {
  var runs = loadRuns_();
  for (var i = runs.length - 1; i >= 0; i--) if (runs[i].status === 'running') return runs[i];
  return null;
}

function runStatus_(run) {
  if (!run) return { status: 'none' };
  var s = run.state, c = s.counters;
  var percent = run.status === 'done' ? 100 : 0;
  if (run.status === 'running') {
    if (s.stage === 'collect') percent = 3;
    else if (s.stage === 'enrich') percent = 10 + Math.round(50 * (s.queue_total ? c.enriched / s.queue_total : 1));
    else if (s.stage === 'analyze') percent = 60 + Math.round(38 * (s.analyze_total ? Math.min(1, (c.analyzed + c.failed) / s.analyze_total) : 1));
  } else if (run.status !== 'done') {
    percent = 0;
  }
  return {
    run_id: run.run_id, status: run.status, stage: s.stage, label: STAGE_LABELS[s.stage] || '', percent: Math.min(100, percent),
    counters: c, queue_total: s.queue_total || 0, analyze_total: s.analyze_total || 0, message: run.message || '',
    started_at: run.started_at, finished_at: run.finished_at, started_by: run.started_by,
    stale: run.status === 'running' && Date.now() - (s.heartbeat || 0) > BACKUP_TRIGGER_MS * 1.5,
  };
}

function currentRunStatus_() { return runStatus_(activeRun_() || latestRun_()); }

function startUpdate_(email) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return currentRunStatus_();
  try {
    var active = activeRun_();
    if (active) {
      if (Date.now() - (active.state.heartbeat || 0) < STALE_RUN_MS) return runStatus_(active); // someone already started it
      active.status = 'failed'; active.finished_at = new Date().toISOString(); active.message = 'The run stopped responding and was replaced by a new one.';
      saveRun_(active);
    }
    var run = { run_id: 'r' + Date.now(), started_at: new Date().toISOString(), finished_at: '', status: 'running', started_by: email, message: '',
      state: { stage: 'collect', counters: { sources: 0, source_errors: 0, found: 0, old: 0, foreign: 0, known: 0, queued: 0, enriched: 0, matched: 0, inserted: 0, duplicates: 0, analyzed: 0, failed: 0 },
        warnings: [] } };
    saveRun_(run);
    scheduleBackup_();
    return runStatus_(run);
  } finally { lock.releaseLock(); }
}

function cancelRun_(runId) {
  var lock = LockService.getScriptLock();
  lock.tryLock(10000);
  try {
    var run = loadRuns_().filter(function (r) { return r.run_id === runId; })[0];
    if (run && run.status === 'running') { run.status = 'cancelled'; run.finished_at = new Date().toISOString(); run.message = 'Cancelled.'; saveRun_(run); }
    clearBackup_();
    return runStatus_(run);
  } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------- backup trigger

function clearBackup_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'continueRun_') ScriptApp.deleteTrigger(t); });
}

function scheduleBackup_() {
  clearBackup_();
  ScriptApp.newTrigger('continueRun_').timeBased().after(BACKUP_TRIGGER_MS).create();
}

/** Time trigger target: carries on a run whose page was closed. Does nothing when there is no active run. */
function continueRun_() {
  clearBackup_();
  var active = activeRun_();
  if (active) runChunk_(active.run_id);
}

// ---------------------------------------------------------------- chunk runner

function runChunk_(runId) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return currentRunStatus_(); // another chunk is running; the page keeps polling
  var run = null;
  try {
    run = loadRuns_().filter(function (r) { return r.run_id === runId; })[0];
    if (!run || run.status !== 'running') return runStatus_(run);
    var deadline = Date.now() + CHUNK_BUDGET_MS;
    var work = { articles: null }; // per-chunk cache of the articles tab
    do {
      var stage = run.state.stage;
      if (stage === 'collect') collectUnit_(run);
      else if (stage === 'enrich') enrichUnit_(run, work);
      else if (stage === 'analyze') analyzeUnit_(run, work);
      else break;
      saveRun_(run);
    } while (run.state.stage !== 'done' && Date.now() < deadline);
    if (run.state.stage === 'done') finishRun_(run);
    else scheduleBackup_();
    saveRun_(run);
    return runStatus_(run);
  } catch (e) {
    if (run) { run.status = 'failed'; run.finished_at = new Date().toISOString(); run.message = 'Stopped by an error: ' + String(e.message || e).slice(0, 300); saveRun_(run); }
    clearBackup_();
    return runStatus_(run);
  } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------- stage 1: collect

function knownKeys_(articlesTab) {
  var c = colMap_(articlesTab.header);
  var set = {};
  articlesTab.rows.forEach(function (r) {
    if (isBlankRow_(r) || !r[c.url]) return;
    set[r[c.url_hash] || urlKey_(r[c.url], r[c.source_kind] === 'google_news')] = true;
  });
  var seen = readTabRaw_('seen');
  seen.rows.forEach(function (r) { if (r[0]) set[r[0]] = true; });
  return set;
}

function collectUnit_(run) {
  var st = run.state, c = st.counters;
  var now = Date.now();
  var nowIso = new Date(now).toISOString();
  clearTab_('queue');

  var srcTab = readTabRaw_('sources');
  var sc = colMap_(srcTab.header);
  var active = [];
  srcTab.rows.forEach(function (row, i) { if (!isBlankRow_(row) && parseBool_(row[sc.is_active], true) && row[sc.feed_url]) active.push(i); });
  c.sources = active.length;

  var known = knownKeys_(readTabRaw_('articles'));
  var blocked = SEED.blocked_hosts || [];
  var queue = [], seenInBatch = {};
  for (var g = 0; g < active.length; g += FEED_GROUP) {
    var group = active.slice(g, g + FEED_GROUP);
    var responses = httpFetchAll_(group.map(function (i) { return srcTab.rows[i][sc.feed_url]; }));
    responses.forEach(function (resp, k) {
      var row = srcTab.rows[group[k]];
      row[sc.last_polled_at] = nowIso;
      if (!resp.ok) { row[sc.last_error] = (resp.error || 'HTTP ' + resp.code).slice(0, 300); c.source_errors++; return; }
      var items = parseFeed_(resp.text);
      row[sc.last_error] = items.length ? '' : 'The feed returned no items';
      var isGn = row[sc.kind] === 'google_news';
      items.slice(0, MAX_ITEMS_PER_SOURCE).forEach(function (it) {
        c.found++;
        if (!isFresh_(it.published, now, MAX_AGE_HOURS)) { c.old++; return; }
        if (!isIndonesianUrl_(isGn ? (it.publisherUrl || 'https://news.google.com') : it.link, blocked)) { c.foreign++; return; }
        var key = urlKey_(it.link, isGn);
        if (known[key] || seenInBatch[key]) { c.known++; return; }
        seenInBatch[key] = true;
        var title = isGn ? stripMediaSuffix_(it.title) : it.title;
        queue.push(toRow_('queue', { key: key, source: isGn ? (it.publisher || 'Google News') : row[sc.media_name], source_kind: isGn ? 'google_news' : 'rss',
          url: it.link, title: title, snippet: it.summary.slice(0, 600), content: it.content.slice(0, BODY_STORE_CHARS), published_at: it.published,
          publisher: it.publisher, publisher_url: it.publisherUrl, status: '' }));
      });
    });
  }
  var writeBack = {};
  active.forEach(function (i) { writeBack[i + 2] = srcTab.rows[i]; });
  writeRows_('sources', writeBack);

  appendRows_('queue', queue);
  c.queued = queue.length;
  st.queue_total = queue.length;
  st.queue_cursor = 0;
  st.stage = queue.length ? 'enrich' : 'analyze';
}

// ---------------------------------------------------------------- stage 2: read pages, match keywords, store

function articleWork_(work) {
  if (work.articles) return work.articles;
  var tab = readTabRaw_('articles');
  var c = colMap_(tab.header);
  var windowStart = Date.now() - MAX_AGE_HOURS * 3600000;
  var recent = {}, maxId = 0, lastRow = tab.rows.length + 1;
  tab.rows.forEach(function (r, i) {
    if (isBlankRow_(r)) return;
    maxId = Math.max(maxId, Number(r[c.id]) || 0);
    var t = Date.parse(r[c.collected_at] || r[c.published_at]);
    if (!isNaN(t) && t >= windowStart) recent[titleFingerprint_(r[c.headline])] = { row: i + 2, count: Number(r[c.duplicate_count]) || 0 };
  });
  work.articles = { tab: tab, c: c, recent: recent, maxId: maxId, lastRow: lastRow };
  return work.articles;
}

function enrichUnit_(run, work) {
  var st = run.state, c = st.counters;
  var qTab = sheetOrThrow_('queue');
  var n = Math.min(PAGE_BATCH, st.queue_total - st.queue_cursor);
  if (n <= 0) { st.stage = 'analyze'; return; }
  var rows = qTab.getRange(2 + st.queue_cursor, 1, n, TAB_COLUMNS.queue.length).getValues().map(function (r) { return r.map(cellText_); });
  var q = colMap_(TAB_COLUMNS.queue);
  var items = rows.map(function (r) {
    return { key: r[q.key], source: r[q.source], gn: r[q.source_kind] === 'google_news', url: r[q.url], title: r[q.title], snippet: r[q.snippet],
      content: r[q.content], published: r[q.published_at] };
  });

  // pages for direct items whose feed text is too short
  var needPage = [];
  items.forEach(function (it, i) { if (!it.gn && (it.content || it.snippet).length < FEED_BODY_MIN_CHARS) needPage.push(i); });
  if (needPage.length) {
    var pages = httpFetchAll_(needPage.map(function (i) { return items[i].url; }));
    pages.forEach(function (p, k) { if (p.ok) items[needPage[k]].page = pageText_(p.text); });
  }

  var rules = work.rules || (work.rules = buildRules_(readTab_('keywords').map(toKeyword_)));
  var aw = articleWork_(work);
  var nowIso = new Date().toISOString();
  var newRows = [], seenRows = [], dupUpdates = {};
  items.forEach(function (it) {
    var text = it.gn ? it.snippet : (it.page && it.page.length > (it.content || it.snippet).length ? it.page : (it.content || it.snippet));
    var m = classify_(rules, it.title, text);
    if (!m) { seenRows.push([it.key, nowIso]); return; }
    c.matched++;
    var fp = titleFingerprint_(it.title);
    var dup = aw.recent[fp];
    if (dup) {
      dup.count++; c.duplicates++;
      dupUpdates[dup.row] = dup.count;
      seenRows.push([it.key, nowIso]);
      return;
    }
    aw.maxId++;
    aw.lastRow++;
    aw.recent[fp] = { row: aw.lastRow, count: 0 };
    c.inserted++;
    newRows.push(toRow_('articles', { id: aw.maxId, url: it.url, headline: it.title, media_name: it.source, published_at: it.published, collected_at: nowIso,
      category: m.category, topic: m.topic, company: m.company || '', keyword_trigger: m.trigger, is_relevant: true, analysis_status: 'PENDING',
      analysis_basis: it.gn ? 'headline' : 'full', sentiment: '', importance: '', business_impact: '', recommended_action: '', summary: [],
      duplicate_count: 0, source_kind: it.gn ? 'google_news' : 'rss', url_hash: it.key, headline_en: '', summary_en: '',
      body: text.slice(0, BODY_STORE_CHARS), analysis_attempts: 0 }));
  });
  appendRows_('articles', newRows);
  appendRows_('seen', seenRows);
  Object.keys(dupUpdates).forEach(function (rowNo) { sheetOrThrow_('articles').getRange(Number(rowNo), aw.c.duplicate_count + 1).setValue(String(dupUpdates[rowNo])); });
  qTab.getRange(2 + st.queue_cursor, q.status + 1, n, 1).setValues(items.map(function () { return ['done']; }));

  st.queue_cursor += n;
  c.enriched = st.queue_cursor;
  if (st.queue_cursor >= st.queue_total) st.stage = 'analyze';
}

// ---------------------------------------------------------------- stage 3: analyse

function pendingArticles_(tab) {
  var c = colMap_(tab.header);
  var pending = [];
  tab.rows.forEach(function (r, i) {
    if (isBlankRow_(r) || r[c.analysis_status] === 'DONE' || r[c.is_relevant] === 'FALSE') return;
    if ((Number(r[c.analysis_attempts]) || 0) >= MAX_ATTEMPTS) return;
    pending.push({ rowNo: i + 2, row: r });
  });
  var time = function (p) { var t = Date.parse(p.row[c.published_at] || p.row[c.collected_at]); return isNaN(t) ? 0 : t; };
  pending.sort(function (a, b) { // LINE coverage first, then newest
    var la = a.row[c.category] === 'LINE' ? 0 : 1, lb = b.row[c.category] === 'LINE' ? 0 : 1;
    return la - lb || time(b) - time(a);
  });
  return pending;
}

function analyzeUnit_(run, work) {
  var st = run.state, c = st.counters;
  var cfg = llmConfig_();
  work.articles = null; // always read the tab fresh: stage 2 appended rows
  var tab = readTabRaw_('articles');
  var col = colMap_(tab.header);
  var pending = pendingArticles_(tab);
  if (st.analyze_total === undefined) st.analyze_total = pending.length;
  if (!pending.length) { st.stage = 'done'; return; }
  if (!cfg.key) { st.warnings.push('ANTHROPIC_API_KEY is not set, so ' + pending.length + ' articles were collected but not analysed.'); st.stage = 'done'; return; }

  var topics = readTab_('topics').map(toTopic_);
  var topicsByKey = {};
  topics.forEach(function (t) { topicsByKey[t.key] = t; });
  var system = analysisSystem_(topics);
  var take = pending.slice(0, LLM_BATCH * LLM_PARALLEL);
  var batches = [];
  for (var i = 0; i < take.length; i += LLM_BATCH) batches.push(take.slice(i, i + LLM_BATCH));
  var answers = analyzeBatches_(batches.map(function (b) {
    return b.map(function (p) {
      return { id: Number(p.row[col.id]), category: p.row[col.category], keyword: p.row[col.keyword_trigger], media: p.row[col.media_name],
        headline: p.row[col.headline], body: p.row[col.body] || p.row[col.headline], basis: p.row[col.analysis_basis] || 'full' };
    });
  }), system);

  var updates = {};
  var halt = '';
  var setAttempt = function (p, delta) { p.row[col.analysis_attempts] = String((Number(p.row[col.analysis_attempts]) || 0) + delta); };
  batches.forEach(function (batch, b) {
    var ans = answers[b];
    if (ans.error) {
      var k = ans.error.kind;
      if (k === 'credit' || k === 'auth' || k === 'rate' || k === 'server') { // not the articles' fault: leave them pending
        halt = halt || (k === 'credit' ? 'The Anthropic credit balance is too low. Add credit, then press Update again.'
          : k === 'auth' ? 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.'
          : 'Claude is rate limiting or unavailable (' + ans.error.message + '). Press Update again in a few minutes.');
        return;
      }
      batch.forEach(function (p) { setAttempt(p, 1); p.row[col.analysis_status] = (Number(p.row[col.analysis_attempts]) >= MAX_ATTEMPTS) ? 'FAILED' : 'PENDING'; c.failed++; updates[p.rowNo] = p.row; });
      return;
    }
    batch.forEach(function (p) {
      var r = ans.results[Number(p.row[col.id])];
      setAttempt(p, 1);
      if (!r) {
        p.row[col.analysis_status] = Number(p.row[col.analysis_attempts]) >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING';
        c.failed++;
      } else {
        p.row[col.is_relevant] = r.is_relevant ? 'TRUE' : 'FALSE';
        p.row[col.sentiment] = r.sentiment; p.row[col.importance] = r.importance; p.row[col.business_impact] = r.business_impact;
        p.row[col.recommended_action] = r.recommended_action; p.row[col.summary] = JSON.stringify(r.summary);
        p.row[col.topic] = refineTopic_({ category: p.row[col.category], topic: p.row[col.topic] }, r.topic, topicsByKey);
        p.row[col.analysis_status] = 'DONE';
        c.analyzed++;
      }
      updates[p.rowNo] = p.row;
    });
  });
  var out = {};
  Object.keys(updates).forEach(function (n) { var row = updates[n].slice(); while (row.length < TAB_COLUMNS.articles.length) row.push(''); out[n] = row.slice(0, TAB_COLUMNS.articles.length); });
  writeRows_('articles', out);
  if (halt) { st.warnings.push(halt); st.stage = 'done'; }
  else if (take.length >= pending.length) st.stage = 'done';
}

// ---------------------------------------------------------------- finish

function finishRun_(run) {
  var st = run.state, c = st.counters;
  var pendingLeft = pendingArticles_(readTabRaw_('articles')).length;
  clearTab_('queue');
  pruneSeen_();
  setSetting_('last_update_at', new Date().toISOString());
  var alertNote = '';
  try {
    var al = runAlerts_();
    if (al.fired) alertNote = ' ' + al.fired + ' alert' + (al.fired === 1 ? '' : 's') + ' fired' + (al.error ? ' (email failed: ' + al.error + ')' : ', emailed to the admins') + '.';
  } catch (e) { alertNote = ' Alerts could not be checked: ' + String(e.message || e).slice(0, 120); }
  run.status = 'done';
  run.finished_at = new Date().toISOString();
  run.message = c.inserted + ' new article' + (c.inserted === 1 ? '' : 's') + ', ' + c.duplicates + ' duplicate' + (c.duplicates === 1 ? '' : 's') + ', ' +
    c.analyzed + ' analysed' + (pendingLeft ? ', ' + pendingLeft + ' still waiting for analysis' : '') + '.' +
    (c.source_errors ? ' ' + c.source_errors + ' feed(s) could not be read (see the sources tab).' : '') + (st.warnings.length ? ' ' + st.warnings.join(' ') : '') + alertNote;
  clearBackup_();
}

function pruneSeen_() {
  var tab = readTabRaw_('seen');
  if (tab.rows.length < 3000) return;
  var cutoff = Date.now() - SEEN_KEEP_DAYS * 86400000;
  var keep = tab.rows.filter(function (r) { var t = Date.parse(r[1]); return r[0] && (isNaN(t) || t >= cutoff); });
  clearTab_('seen');
  appendRows_('seen', keep);
}
