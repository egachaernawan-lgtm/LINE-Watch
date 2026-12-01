/**
 * Reading the Sheet: tab -> array of objects with real types. Cells are text (see Schema.gs), so numbers,
 * booleans and JSON arrays are converted here. Pure conversion helpers are separate so Node can test them.
 */

function cellText_(v) {
  if (v instanceof Date) return v.toISOString();
  return v == null ? '' : String(v);
}

function parseBool_(v, fallback) {
  var s = cellText_(v).trim().toUpperCase();
  if (s === 'TRUE') return true;
  if (s === 'FALSE') return false;
  return fallback;
}

function parseJsonList_(v) {
  var s = cellText_(v).trim();
  if (!s) return [];
  try { var x = JSON.parse(s); return Array.isArray(x) ? x : []; } catch (e) { return [s]; }
}

function parseNumber_(v, fallback) {
  var n = Number(cellText_(v));
  return cellText_(v).trim() === '' || isNaN(n) ? fallback : n;
}

/** values = sheet.getDataRange().getValues() (header row first) -> [{column: text}] skipping blank rows */
function rowsToObjects_(values) {
  if (!values || values.length < 2) return [];
  var header = values[0].map(cellText_);
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    if (row.every(function (c) { return cellText_(c) === ''; })) continue;
    var o = {};
    header.forEach(function (h, i) { if (h) o[h] = cellText_(row[i]); });
    out.push(o);
  }
  return out;
}

function toArticle_(o) {
  return {
    id: parseNumber_(o.id, 0), url: o.url, headline: o.headline, media_name: o.media_name,
    published_at: o.published_at, collected_at: o.collected_at, category: o.category, topic: o.topic,
    company: o.company, keyword_trigger: o.keyword_trigger, is_relevant: parseBool_(o.is_relevant, true),
    analysis_status: o.analysis_status, analysis_basis: o.analysis_basis || 'full',
    sentiment: o.sentiment, importance: o.importance, business_impact: o.business_impact,
    recommended_action: o.recommended_action, summary: parseJsonList_(o.summary),
    duplicate_count: parseNumber_(o.duplicate_count, 0), source_kind: o.source_kind || 'rss',
  };
}

function toTopic_(o) {
  return {
    key: o.key, group: o.group, name: o.name, category: o.category, description: o.description,
    group_description: o.group_description, report_cap: parseNumber_(o.report_cap, null),
    judged: parseBool_(o.judged, false), sort_order: parseNumber_(o.sort_order, 0), is_active: parseBool_(o.is_active, true),
  };
}

function toKeyword_(o) {
  return {
    term: o.term, category: o.category, company: o.company, aliases: parseJsonList_(o.aliases),
    case_sensitive: parseBool_(o.case_sensitive, false), scope: o.scope || 'lead', topic: o.topic,
    is_active: parseBool_(o.is_active, true),
  };
}

/** Settings tab -> {key: parsed value or text} */
function toSettings_(objects) {
  var out = {};
  objects.forEach(function (o) {
    var v = o.value;
    try { var parsed = JSON.parse(v); out[o.key] = parsed; } catch (e) { out[o.key] = v; }
  });
  return out;
}

// ---------------------------------------------------------------- Sheet access

function readTab_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('The "' + name + '" tab is missing. Run setup() from the Apps Script editor.');
  return rowsToObjects_(sh.getDataRange().getValues());
}

/** Everything the page needs, read once per request. */
function loadData_() {
  return {
    prepared: prepare_(readTab_('articles').map(toArticle_)),
    topics: readTab_('topics').map(toTopic_),
    keywords: readTab_('keywords').map(toKeyword_),
    settings: toSettings_(readTab_('settings')),
  };
}
