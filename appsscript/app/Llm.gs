/**
 * Claude client (Apps Script side): sends batches of articles in parallel and sorts the answers.
 * The key lives in Script properties as ANTHROPIC_API_KEY; LLM_MODEL and LLM_EFFORT may override the defaults.
 */

var LLM_DEFAULT_MODEL = 'claude-haiku-5-5';
var LLM_DEFAULT_EFFORT = 'low';
var LLM_MAX_RETRIES = 2;

function llmConfig_() {
  var p = PropertiesService.getScriptProperties();
  return {
    key: p.getProperty('ANTHROPIC_API_KEY') || '',
    model: p.getProperty('LLM_MODEL') || LLM_DEFAULT_MODEL,
    effort: p.getProperty('LLM_EFFORT') || LLM_DEFAULT_EFFORT,
  };
}

function claudeRequest_(batch, system, cfg) {
  return {
    url: 'https://api.anthropic.com/v1/messages', method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify(claudeBody_(batch, system, cfg.model, cfg.effort)),
  };
}

function readClaudeResponse_(resp, batch) {
  var code = resp.getResponseCode();
  var text = resp.getContentText();
  if (code !== 200) {
    var msg = text;
    try { msg = JSON.parse(text).error.message; } catch (e) { /* keep raw text */ }
    return { error: { kind: claudeErrorKind_(code, text), code: code, message: 'HTTP ' + code + ': ' + String(msg).slice(0, 200) } };
  }
  var parsed;
  try { parsed = JSON.parse(text); } catch (e) { return { error: { kind: 'bad_output', message: 'Unreadable API answer' } }; }
  return parseClaude_(parsed, batch.map(function (i) { return i.id; }));
}

/**
 * batches: array of arrays of items (see batchPrompt_). Returns one {results} or {error} per batch, same order.
 * Rate limits and server errors are retried after a short pause; everything else is reported as is.
 */
function analyzeBatches_(batches, system) {
  var cfg = llmConfig_();
  if (!cfg.key) throw new Error('ANTHROPIC_API_KEY is not set (Project Settings > Script properties)');
  var out = batches.map(function () { return null; });
  var todo = batches.map(function (_, i) { return i; });
  for (var attempt = 0; attempt <= LLM_MAX_RETRIES && todo.length; attempt++) {
    if (attempt > 0) Utilities.sleep(2500 * attempt);
    var responses = UrlFetchApp.fetchAll(todo.map(function (i) { return claudeRequest_(batches[i], system, cfg); }));
    var retry = [];
    responses.forEach(function (resp, k) {
      var i = todo[k];
      var r = readClaudeResponse_(resp, batches[i]);
      if (r.error && (r.error.kind === 'rate' || r.error.kind === 'server') && attempt < LLM_MAX_RETRIES) retry.push(i);
      else out[i] = r;
    });
    todo = retry;
  }
  return out;
}

/** batches of {id, media, headline, summary}. One {results} or {error} per batch, same order. Rate limits are retried once. */
function translateBatches_(batches) {
  var cfg = llmConfig_();
  if (!cfg.key) throw new Error('ANTHROPIC_API_KEY is not set (Project Settings > Script properties)');
  var request = function (b) {
    return {
      url: 'https://api.anthropic.com/v1/messages', method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify(translateBody_(b, cfg.model, cfg.effort)),
    };
  };
  var read = function (resp, b) {
    var code = resp.getResponseCode();
    var text = resp.getContentText();
    if (code !== 200) {
      var msg = text;
      try { msg = JSON.parse(text).error.message; } catch (e) { /* raw */ }
      return { error: { kind: claudeErrorKind_(code, text), message: 'HTTP ' + code + ': ' + String(msg).slice(0, 200) } };
    }
    var parsed;
    try { parsed = JSON.parse(text); } catch (e) { return { error: { kind: 'bad_output', message: 'Unreadable API answer' } }; }
    return parseTranslation_(parsed, b.map(function (i) { return i.id; }));
  };
  var out = batches.map(function () { return null; });
  var todo = batches.map(function (_, i) { return i; });
  for (var attempt = 0; attempt <= 1 && todo.length; attempt++) {
    if (attempt > 0) Utilities.sleep(2500);
    var responses = UrlFetchApp.fetchAll(todo.map(function (i) { return request(batches[i]); }));
    var retry = [];
    responses.forEach(function (resp, k) {
      var i = todo[k];
      var r = read(resp, batches[i]);
      if (r.error && (r.error.kind === 'rate' || r.error.kind === 'server') && attempt < 1) retry.push(i); else out[i] = r;
    });
    todo = retry;
  }
  return out;
}

/** One request: items -> {narratives} or {error}. A rate limit or server error is retried once. */
function clusterNarratives_(items) {
  var cfg = llmConfig_();
  if (!cfg.key) throw new Error('ANTHROPIC_API_KEY is not set (Project Settings > Script properties)');
  var req = {
    url: 'https://api.anthropic.com/v1/messages', method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' }, payload: JSON.stringify(narrativeBody_(items, cfg.model, cfg.effort)),
  };
  var ids = items.map(function (i) { return i.id; });
  for (var attempt = 0; attempt < 2; attempt++) {
    if (attempt) Utilities.sleep(3000);
    var resp = UrlFetchApp.fetch(req.url, req);
    var code = resp.getResponseCode();
    var text = resp.getContentText();
    if (code === 200) {
      var parsed;
      try { parsed = JSON.parse(text); } catch (e) { return { error: { kind: 'bad_output', message: 'Unreadable API answer' } }; }
      return parseNarratives_(parsed, ids);
    }
    var kind = claudeErrorKind_(code, text);
    if ((kind === 'rate' || kind === 'server') && attempt === 0) continue;
    var msg = text;
    try { msg = JSON.parse(text).error.message; } catch (e) { /* raw */ }
    return { error: { kind: kind, message: 'HTTP ' + code + ': ' + String(msg).slice(0, 200) } };
  }
}
