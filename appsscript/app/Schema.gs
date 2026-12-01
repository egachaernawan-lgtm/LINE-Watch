/**
 * The Sheet is the database. One tab per table, header in row 1. All cells are plain text so Google Sheets
 * never turns an ISO date or a "TRUE" into another type; Data.gs converts values when reading.
 *
 * Run setup() once from the editor (and again after pasting a new version: it only creates what is missing).
 */

var TAB_COLUMNS = {
  articles: ['id', 'url', 'headline', 'media_name', 'published_at', 'collected_at', 'category', 'topic', 'company',
    'keyword_trigger', 'is_relevant', 'analysis_status', 'analysis_basis', 'sentiment', 'importance', 'business_impact',
    'recommended_action', 'summary', 'duplicate_count', 'source_kind', 'url_hash', 'headline_en', 'summary_en', 'body', 'analysis_attempts'],
  sources: ['media_name', 'kind', 'feed_url', 'media_type', 'is_active', 'last_polled_at', 'last_error'],
  keywords: ['term', 'category', 'company', 'aliases', 'case_sensitive', 'scope', 'topic', 'is_active'],
  topics: ['key', 'group', 'name', 'category', 'description', 'group_description', 'report_cap', 'judged', 'sort_order', 'is_active'],
  runs: ['run_id', 'started_at', 'finished_at', 'status', 'started_by', 'stats', 'state', 'message'],
  settings: ['key', 'value'],
  // work area of an update run: items found in the feeds that still need their page read and keyword check
  queue: ['key', 'source', 'source_kind', 'url', 'title', 'snippet', 'content', 'published_at', 'publisher', 'publisher_url', 'status'],
  // items already looked at that did not match any keyword, so tomorrow's run does not fetch them again
  seen: ['key', 'seen_at'],
  // alert rules (Alerts.gs) and the log of alerts that fired
  alert_rules: ['id', 'name', 'enabled', 'category', 'company', 'topic', 'sentiment', 'importance', 'action', 'keyword', 'min_count', 'window_hours', 'created_by', 'created_at'],
  alerts: ['id', 'fired_at', 'rule_id', 'rule_name', 'article_ids', 'count', 'emailed_to', 'error'],
  // story groups made by Claude (Narratives.gs)
  narratives: ['id', 'name', 'summary', 'key_phrases', 'article_ids', 'generated_at', 'period_days'],
};

/** Default operators (the PRD's starting allow-list). Only written when the property is not set yet. */
var DEFAULT_ADMINS = 'bambang.ramdhan@linecorp.com,wulandari.fajarriani@linecorp.com';

/** Object -> row of text cells in the tab's column order. Arrays/objects become JSON, booleans TRUE/FALSE. */
function toRow_(tab, obj) {
  return TAB_COLUMNS[tab].map(function (col) {
    var v = obj[col];
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  });
}

function ensureTab_(ss, name, schemaTab) {
  var tab = schemaTab || name;
  var sh = ss.getSheetByName(name);
  var created = false;
  if (!sh) { sh = ss.insertSheet(name); created = true; }
  var cols = TAB_COLUMNS[tab];
  if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
  sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@'); // plain text everywhere
  sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#e6f9ee');
  sh.setFrozenRows(1);
  return { sheet: sh, created: created };
}

function writeRowsIfEmpty_(sh, tab, objects) {
  if (sh.getLastRow() > 1 || !objects.length) return 0;
  var rows = objects.map(function (o) { return toRow_(tab, o); });
  sh.getRange(2, 1, rows.length, TAB_COLUMNS[tab].length).setValues(rows);
  return rows.length;
}

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var done = [];
  var created = [];
  Object.keys(TAB_COLUMNS).forEach(function (tab) { if (ensureTab_(ss, tab).created) created.push(tab); });

  done.push(writeRowsIfEmpty_(ss.getSheetByName('topics'), 'topics', SEED.topics.map(function (t) { return withDefaults_(t, { is_active: true }); })) + ' topics');
  done.push(writeRowsIfEmpty_(ss.getSheetByName('keywords'), 'keywords', SEED.keywords.map(function (k) { return withDefaults_(k, { is_active: true }); })) + ' keywords');
  done.push(writeRowsIfEmpty_(ss.getSheetByName('sources'), 'sources', SEED.sources.map(function (s) { return withDefaults_(s, { is_active: true }); })) + ' sources');
  done.push(writeRowsIfEmpty_(ss.getSheetByName('alert_rules'), 'alert_rules', ALERT_DEFAULT_RULES.map(function (r, i) {
    return withDefaults_(r, { id: 'a_default' + (i + 1), enabled: true, created_by: 'setup', created_at: new Date().toISOString() });
  })) + ' alert rules');
  var settings = ss.getSheetByName('settings');
  done.push(writeRowsIfEmpty_(settings, 'settings', [
    { key: 'prominent_media', value: SEED.prominent_media },
    { key: 'last_update_at', value: '' },
  ]) + ' settings');

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_EMAILS')) props.setProperty('ADMIN_EMAILS', DEFAULT_ADMINS);
  if (!props.getProperty('ALLOWED_EMAILS')) props.setProperty('ALLOWED_EMAILS', DEFAULT_ADMINS);

  var msg = 'Setup done. ' + Object.keys(TAB_COLUMNS).length + ' tabs checked, new tabs: ' + (created.join(', ') || 'none') + '. Rows added: ' + done.join(', ') +
    '. Next: run seedArticles() if the articles tab is empty, then Deploy > New deployment > Web app.';
  Logger.log(msg);
  ss.toast(msg, 'LINE Watch', 10);
}

/** Loads the 108 real analysed articles from the demo snapshot so the dashboard has content. Safe to run twice. */
function seedArticles() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ensureTab_(ss, 'articles').sheet;
  var n = writeRowsIfEmpty_(sh, 'articles', SEED_ARTICLES.map(function (a) { return withDefaults_(a, { is_relevant: true }); }));
  var msg = n ? 'Loaded ' + n + ' starter articles.' : 'The articles tab already has data; nothing loaded.';
  Logger.log(msg);
  ss.toast(msg, 'LINE Watch', 8);
}

function withDefaults_(obj, defaults) {
  var out = {};
  Object.keys(defaults).forEach(function (k) { out[k] = defaults[k]; });
  Object.keys(obj).forEach(function (k) { out[k] = obj[k]; });
  return out;
}
