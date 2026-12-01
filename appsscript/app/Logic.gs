/**
 * Pure data logic for the LINE Watch web app: filtering, search, overview numbers, topic library view.
 * No Apps Script services are used here, so the same code runs under Node in test/logic.test.mjs.
 *
 * "Last N days" is counted back from the newest article (the data's own clock), not from today, so a
 * Sheet that has not been updated for a few days still shows its latest coverage instead of empty pages.
 */

var DAY_MS = 86400000;
var JAKARTA_OFFSET_MS = 7 * 3600000; // Asia/Jakarta has no daylight saving
var PERIODS = ['1', '7', '30', '90', 'all'];

function effectiveTime_(a) {
  var t = Date.parse(a.published_at || a.collected_at);
  return isNaN(t) ? 0 : t;
}

/** Relevant articles, newest first, plus the anchor time (the newest article). */
function prepare_(articles) {
  var list = articles.filter(function (a) { return a.is_relevant; });
  list.forEach(function (a) { a.t = effectiveTime_(a); });
  list.sort(function (x, y) { return y.t - x.t || y.id - x.id; });
  return { list: list, anchor: list.length ? list[0].t : Date.now() };
}

function periodStart_(anchor, period) {
  if (period === 'all') return -Infinity;
  var days = PERIODS.indexOf(String(period)) >= 0 ? Number(period) : 7;
  return anchor - days * DAY_MS;
}

function normalizeText_(s) {
  return String(s == null ? '' : s).toLowerCase();
}

function publicArticle_(a) {
  return {
    id: a.id, url: a.url, headline: a.headline, media_name: a.media_name,
    published_at: a.published_at, collected_at: a.collected_at, category: a.category, topic: a.topic,
    company: a.company, keyword_trigger: a.keyword_trigger, sentiment: a.sentiment, importance: a.importance,
    business_impact: a.business_impact, recommended_action: a.recommended_action, summary: a.summary,
    analysis_basis: a.analysis_basis, source_kind: a.source_kind, duplicate_count: a.duplicate_count,
  };
}

/** params: category, sentiment, importance, media, topic, company, q, period, page, page_size */
function queryArticles_(prepared, params) {
  params = params || {};
  var start = periodStart_(prepared.anchor, params.period || '7');
  var q = normalizeText_(params.q).trim();
  var matches = prepared.list.filter(function (a) {
    if (a.t < start) return false;
    if (params.category && a.category !== params.category) return false;
    if (params.sentiment && a.sentiment !== params.sentiment) return false;
    if (params.importance && a.importance !== params.importance) return false;
    if (params.media && a.media_name !== params.media) return false;
    if (params.company && a.company !== params.company) return false;
    if (params.topic && a.topic !== params.topic) return false;
    if (params.ids && !params.ids[a.id]) return false;
    if (q) {
      var hay = normalizeText_([a.headline, a.media_name, a.keyword_trigger, a.company, a.topic].concat(a.summary || []).join(' '));
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  });
  var pageSize = Math.min(100, Math.max(1, Number(params.page_size) || 20));
  var page = Math.max(1, Number(params.page) || 1);
  return {
    items: matches.slice((page - 1) * pageSize, page * pageSize).map(publicArticle_),
    total: matches.length, page: page, page_size: pageSize,
  };
}

function mediaNames_(prepared) {
  var seen = {};
  prepared.list.forEach(function (a) { seen[a.media_name] = true; });
  return Object.keys(seen).sort();
}

function countBy_(items, keyFn, limit) {
  var tally = {};
  items.forEach(function (it) { var k = keyFn(it) || 'Unknown'; tally[k] = (tally[k] || 0) + 1; });
  var out = Object.keys(tally).map(function (k) { return { label: k, count: tally[k] }; });
  out.sort(function (a, b) { return b.count - a.count || (a.label < b.label ? -1 : 1); });
  return limit ? out.slice(0, limit) : out;
}

function overview_(prepared, period) {
  var start = periodStart_(prepared.anchor, period);
  var recent = prepared.list.filter(function (a) { return a.t >= start; });
  var perDay = {};
  recent.forEach(function (a) {
    var day = new Date(a.t + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
    var row = perDay[day] || (perDay[day] = { day: day, total: 0, negative: 0 });
    row.total++;
    if (a.sentiment === 'NEGATIVE') row.negative++;
  });
  var line = recent.filter(function (a) { return a.category === 'LINE'; });
  return {
    period: String(period),
    total: recent.length,
    line_total: line.length,
    by_category: countBy_(recent, function (a) { return a.category; }),
    by_sentiment: countBy_(recent.filter(function (a) { return a.sentiment; }), function (a) { return a.sentiment; }),
    top_media: countBy_(recent, function (a) { return a.media_name; }, 10),
    share_of_voice: countBy_(recent.filter(function (a) { return (a.category === 'LINE' || a.category === 'COMPETITOR') && a.company; }), function (a) { return a.company; }),
    daily: Object.keys(perDay).sort().map(function (d) { return perDay[d]; }),
    negative_line: line.filter(function (a) { return a.sentiment === 'NEGATIVE'; }).length,
    headline_only: recent.filter(function (a) { return a.analysis_basis === 'headline'; }).length,
    latest_line: line.slice(0, 5).map(publicArticle_),
  };
}

/** Same shape as the Python backend's GET /library. topics/keywords are already parsed row objects. */
function libraryView_(topics, keywords, prepared, prominent) {
  var recentStart = prepared.anchor - 30 * DAY_MS;
  var counts = {};
  prepared.list.forEach(function (a) {
    if (!a.topic) return;
    var c = counts[a.topic] || (counts[a.topic] = { recent: 0, total: 0 });
    c.total++;
    if (a.t >= recentStart) c.recent++;
  });
  var byTopic = {};
  keywords.forEach(function (k) { (byTopic[k.topic] = byTopic[k.topic] || []).push(k); });
  var groups = [];
  var groupIndex = {};
  topics.filter(function (t) { return t.is_active; }).sort(function (a, b) { return a.sort_order - b.sort_order; }).forEach(function (t) {
    var g = groupIndex[t.group];
    if (!g) { g = groupIndex[t.group] = { name: t.group, description: t.group_description || null, topics: [] }; groups.push(g); }
    var c = counts[t.key] || { recent: 0, total: 0 };
    g.topics.push({
      key: t.key, name: t.name, category: t.category, description: t.description || null,
      report_cap: t.report_cap, judged: t.judged,
      keywords: (byTopic[t.key] || []).map(function (k) {
        return { term: k.term, aliases: k.aliases, case_sensitive: k.case_sensitive, scope: k.scope, is_active: k.is_active };
      }),
      articles_30d: c.recent, articles_total: c.total,
    });
  });
  return { groups: groups, prominent_media: prominent || [] };
}
