/**
 * Alerts (PRD F12, D8): admins define rules in the `alert_rules` tab (or on the Alerts page); at the end of every
 * Update run each enabled rule is checked and a fired alert is emailed to the admins and logged in the `alerts` tab.
 *
 * A rule fires when at least `min_count` analysed articles that match its filters were collected within the last
 * `window_hours`, and at least one of them has not been announced for this rule before (no repeat emails).
 * Matching, summaries and validation are pure functions (tested in Node); runAlerts_ and the mail are at the bottom.
 */

var ALERT_MAX_RULES = 30;
var ALERT_LEVELS = ['HIGH', 'MEDIUM', 'LOW'];
var ALERT_SENTIMENTS = ['POSITIVE', 'NEUTRAL', 'NEGATIVE'];
var ALERT_CATEGORIES = ['LINE', 'COMPETITOR', 'INDUSTRY', 'GOVERNMENT'];
var ALERT_ACTIONS = ['PREPARE_RESPONSE', 'SHARE_INTERNALLY', 'MONITOR', 'NO_ACTION_REQUIRED'];

/** Starting rules, written by setup() when the tab is empty. The admins confirm or change them (PRD open item). */
var ALERT_DEFAULT_RULES = [
  { name: 'Negative coverage of LINE', category: 'LINE', sentiment: 'NEGATIVE', min_count: 1, window_hours: 24 },
  { name: 'High-importance LINE coverage', category: 'LINE', importance: 'HIGH', min_count: 1, window_hours: 24 },
  { name: 'Coverage that needs a response', action: 'PREPARE_RESPONSE', min_count: 1, window_hours: 24 },
];

function toRule_(o) {
  return {
    id: o.id, name: o.name, enabled: parseBool_(o.enabled, true), category: o.category || '', company: o.company || '', topic: o.topic || '',
    sentiment: o.sentiment || '', importance: o.importance || '', action: o.action || '', keyword: o.keyword || '',
    min_count: parseNumber_(o.min_count, 1), window_hours: parseNumber_(o.window_hours, 24), created_by: o.created_by || '', created_at: o.created_at || '',
  };
}

/** Pure: checks and cleans a rule typed on the page. Throws a readable message. */
function validateRule_(input) {
  input = input || {};
  var pick = function (v, allowed, label) {
    v = String(v || '');
    if (v && allowed.indexOf(v) < 0) throw new Error('Unknown ' + label);
    return v;
  };
  var rule = {
    name: String(input.name || '').trim().slice(0, 80),
    category: pick(input.category, ALERT_CATEGORIES, 'category'),
    sentiment: pick(input.sentiment, ALERT_SENTIMENTS, 'sentiment'),
    importance: pick(input.importance, ALERT_LEVELS, 'importance'),
    action: pick(input.action, ALERT_ACTIONS, 'action'),
    company: String(input.company || '').trim().slice(0, 60),
    topic: String(input.topic || '').trim().slice(0, 80),
    keyword: String(input.keyword || '').trim().slice(0, 60),
    min_count: Math.round(Number(input.min_count)),
    window_hours: Math.round(Number(input.window_hours)),
  };
  if (!(rule.min_count >= 1 && rule.min_count <= 50)) throw new Error('"At least" must be between 1 and 50 articles');
  if (!(rule.window_hours >= 1 && rule.window_hours <= 168)) throw new Error('"Within" must be between 1 hour and 7 days');
  if (!(rule.category || rule.sentiment || rule.importance || rule.action || rule.company || rule.topic || rule.keyword)) throw new Error('Choose at least one filter, otherwise every article would count');
  if (!rule.name) rule.name = ruleSummary_(rule);
  return rule;
}

function ruleMatches_(rule, a) {
  if (rule.category && a.category !== rule.category) return false;
  if (rule.sentiment && a.sentiment !== rule.sentiment) return false;
  if (rule.importance && a.importance !== rule.importance) return false;
  if (rule.action && a.recommended_action !== rule.action) return false;
  if (rule.company && a.company !== rule.company) return false;
  if (rule.topic && a.topic !== rule.topic) return false;
  if (rule.keyword && normalizeText_([a.headline, a.keyword_trigger].join(' ')).indexOf(normalizeText_(rule.keyword)) < 0) return false;
  return true;
}

function ruleSummary_(r) {
  var bits = [];
  if (r.sentiment) bits.push(r.sentiment.toLowerCase());
  if (r.importance) bits.push(r.importance.toLowerCase() + '-importance');
  bits.push(r.category ? ({ LINE: 'LINE', COMPETITOR: 'competitor', INDUSTRY: 'industry', GOVERNMENT: 'government' })[r.category] + ' coverage' : 'coverage');
  var out = bits.join(' ');
  out = out.charAt(0).toUpperCase() + out.slice(1);
  if (r.company) out += ' of ' + r.company;
  if (r.topic) out += ' on ' + r.topic;
  if (r.keyword) out += ' mentioning "' + r.keyword + '"';
  if (r.action) out += ' recommended: ' + r.action.toLowerCase().replace(/_/g, ' ');
  return out;
}

function ruleDescription_(r) {
  return ruleSummary_(r) + ' · at least ' + r.min_count + ' in ' + (r.window_hours % 24 === 0 ? r.window_hours / 24 + (r.window_hours === 24 ? ' day' : ' days') : r.window_hours + ' hour' + (r.window_hours === 1 ? '' : 's'));
}

function collectedMs_(a) {
  var t = Date.parse(a.collected_at || a.published_at);
  return isNaN(t) ? 0 : t;
}

/**
 * rules: enabled rules; articles: analysed, relevant articles; notified: {ruleId: {articleId: true}}.
 * -> [{rule, matches, fresh}] where `fresh` are the matches not announced before.
 */
function evaluateAlerts_(rules, articles, notified, nowMs) {
  var fired = [];
  rules.forEach(function (rule) {
    var since = nowMs - rule.window_hours * 3600000;
    var seen = notified[rule.id] || {};
    var matches = articles.filter(function (a) { return a.analysis_status === 'DONE' && collectedMs_(a) >= since && ruleMatches_(rule, a); });
    var fresh = matches.filter(function (a) { return !seen[a.id]; });
    if (matches.length >= rule.min_count && fresh.length) fired.push({ rule: rule, matches: matches, fresh: fresh });
  });
  return fired;
}

function alertEmailHtml_(f, appUrl) {
  var rows = f.fresh.slice(0, 15).map(function (a) {
    return '<li style="margin-bottom:8px;"><a href="' + reportHref_(a.url) + '">' + escapeHtml_(a.headline) + '</a><br><span style="color:#555;font-size:12px;">' +
      escapeHtml_(a.media_name) + ' · ' + escapeHtml_(String(a.sentiment || '').toLowerCase()) + ' · ' + escapeHtml_(String(a.importance || '').toLowerCase()) + ' importance' + '</span></li>';
  }).join('');
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">' +
    '<p><b>' + escapeHtml_(f.rule.name) + '</b><br><span style="color:#555;">' + escapeHtml_(ruleDescription_(f.rule)) + '</span></p>' +
    '<p>' + f.fresh.length + ' new article' + (f.fresh.length === 1 ? '' : 's') + (f.matches.length > f.fresh.length ? ' (' + f.matches.length + ' in the window)' : '') + ':</p><ul style="padding-left:18px;">' + rows + '</ul>' +
    (f.fresh.length > 15 ? '<p>… and ' + (f.fresh.length - 15) + ' more.</p>' : '') +
    (appUrl ? '<p><a href="' + escapeHtml_(appUrl) + '">Open LINE Watch</a></p>' : '') + '</div>';
}

function adminEmails_() {
  var list = parseEmails_(PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS'));
  try { var owner = Session.getEffectiveUser().getEmail().toLowerCase(); if (owner && list.indexOf(owner) < 0) list.push(owner); } catch (e) { /* ignore */ }
  return list;
}

/** Checks every enabled rule; emails and logs what fired. Called at the end of an Update. -> {fired, emailed, error} */
function runAlerts_() {
  var rules = readTab_('alert_rules').map(toRule_).filter(function (r) { return r.enabled; });
  if (!rules.length) return { fired: 0, emailed: 0, error: '' };
  var articles = readTab_('articles').map(toArticle_).filter(function (a) { return a.is_relevant; });
  var notified = {};
  readTab_('alerts').forEach(function (l) {
    if (l.error) return; // a failed email is not "announced": try again next time
    var seen = notified[l.rule_id] = notified[l.rule_id] || {};
    parseJsonList_(l.article_ids).forEach(function (id) { seen[id] = true; });
  });
  var fired = evaluateAlerts_(rules, articles, notified, Date.now());
  var to = adminEmails_().join(',');
  var appUrl = '';
  try { appUrl = ScriptApp.getService().getUrl(); } catch (e) { /* not deployed yet */ }
  var logRows = [];
  var emailed = 0;
  var firstError = '';
  fired.forEach(function (f) {
    var error = '';
    try {
      if (!to) throw new Error('No admin emails are set');
      MailApp.sendEmail({ to: to, subject: '[LINE WATCH] Alert: ' + f.rule.name + ' (' + f.fresh.length + ' new)', htmlBody: alertEmailHtml_(f, appUrl), name: 'LINE Watch' });
      emailed++;
    } catch (e) { error = String(e.message || e).slice(0, 200); firstError = firstError || error; }
    logRows.push(toRow_('alerts', { id: 'f' + Date.now() + '_' + f.rule.id, fired_at: new Date().toISOString(), rule_id: f.rule.id, rule_name: f.rule.name,
      article_ids: f.fresh.map(function (a) { return a.id; }), count: f.fresh.length, emailed_to: error ? '' : to, error: error }));
  });
  appendRows_('alerts', logRows);
  return { fired: fired.length, emailed: emailed, error: firstError };
}

// ---------------------------------------------------------------- page API helpers

function ruleToRow_(rule) {
  return toRow_('alert_rules', rule);
}

function saveRule_(input, email) {
  var rule = validateRule_(input);
  var tab = readTabRaw_('alert_rules');
  var c = colMap_(tab.header);
  if (input.id) {
    for (var i = 0; i < tab.rows.length; i++) {
      if (tab.rows[i][c.id] === String(input.id)) {
        var keep = toRule_(rowToObject_(tab.header, tab.rows[i]));
        var merged = {}; Object.keys(keep).forEach(function (k) { merged[k] = keep[k]; }); Object.keys(rule).forEach(function (k) { merged[k] = rule[k]; });
        var rows = {}; rows[i + 2] = ruleToRow_(merged);
        writeRows_('alert_rules', rows);
        return merged;
      }
    }
    throw new Error('That alert no longer exists');
  }
  if (tab.rows.filter(function (r) { return !isBlankRow_(r); }).length >= ALERT_MAX_RULES) throw new Error('At most ' + ALERT_MAX_RULES + ' alerts');
  rule.id = 'a' + Date.now();
  rule.enabled = true;
  rule.created_by = email;
  rule.created_at = new Date().toISOString();
  appendRows_('alert_rules', [ruleToRow_(rule)]);
  return rule;
}

function rowToObject_(header, row) {
  var o = {};
  header.forEach(function (h, i) { if (h) o[h] = row[i]; });
  return o;
}

function setRuleEnabled_(id, enabled) {
  var tab = readTabRaw_('alert_rules');
  var c = colMap_(tab.header);
  for (var i = 0; i < tab.rows.length; i++) {
    if (tab.rows[i][c.id] === String(id)) { tab.rows[i][c.enabled] = enabled ? 'TRUE' : 'FALSE'; var rows = {}; rows[i + 2] = tab.rows[i]; writeRows_('alert_rules', rows); return true; }
  }
  throw new Error('That alert no longer exists');
}

function deleteRule_(id) {
  var tab = readTabRaw_('alert_rules');
  var c = colMap_(tab.header);
  var keep = tab.rows.filter(function (r) { return !isBlankRow_(r) && r[c.id] !== String(id); });
  if (keep.length === tab.rows.filter(function (r) { return !isBlankRow_(r); }).length) throw new Error('That alert no longer exists');
  clearTab_('alert_rules');
  appendRows_('alert_rules', keep);
}

/** What a rule would have caught: matching analysed articles in the 30 days up to the newest article. */
function alertPreview_(rule, prepared) {
  var since = prepared.anchor - 30 * DAY_MS;
  var hits = prepared.list.filter(function (a) { return a.analysis_status === 'DONE' && a.t >= since && ruleMatches_(rule, a); });
  return { matches_30d: hits.length, sample: hits.slice(0, 3).map(function (a) { return { headline: a.headline, media_name: a.media_name }; }) };
}

function alertsView_(rules, logs) {
  return {
    rules: rules.map(function (r) { r.description = ruleDescription_(r); return r; }),
    recent: logs.slice().sort(function (x, y) { return x.fired_at < y.fired_at ? 1 : -1; }).slice(0, 20).map(function (l) {
      return { fired_at: l.fired_at, rule_name: l.rule_name, count: parseNumber_(l.count, 0), emailed_to: l.emailed_to, error: l.error };
    }),
  };
}
