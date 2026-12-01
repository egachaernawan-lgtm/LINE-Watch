/**
 * Narratives (PRD F12, D9): Claude groups the recent headlines into stories. Generated on demand ("Refresh narratives"),
 * stored in the `narratives` tab, and shown with live numbers (tone, outlets, dates) computed from the articles.
 * Pure functions here are tested in Node; refreshNarratives_ at the bottom talks to Claude and the Sheet.
 */

var NARRATIVE_DAYS = 7;
var NARRATIVE_MAX_ITEMS = 100;

/** The headlines sent to Claude: analysed, relevant, last N days up to the newest article; LINE first, then newest. */
function narrativeInput_(prepared, days) {
  var since = prepared.anchor - days * DAY_MS;
  var pool = prepared.list.filter(function (a) { return a.analysis_status === 'DONE' && a.t >= since; });
  var rank = function (a) { return a.category === 'LINE' ? 0 : 1; };
  pool.sort(function (x, y) { return rank(x) - rank(y) || y.t - x.t; });
  return pool.slice(0, NARRATIVE_MAX_ITEMS).map(function (a) { return { id: a.id, category: a.category, media: a.media_name, headline: a.headline }; });
}

function toNarrative_(o) {
  return { id: o.id, name: o.name, summary: o.summary, key_phrases: parseJsonList_(o.key_phrases), article_ids: parseJsonList_(o.article_ids), generated_at: o.generated_at, period_days: parseNumber_(o.period_days, NARRATIVE_DAYS) };
}

/** Narrative rows + the articles -> what the page shows, biggest first. Articles that are gone are ignored. */
function narrativesView_(narratives, prepared) {
  var byId = {};
  prepared.list.forEach(function (a) { byId[a.id] = a; });
  var items = narratives.map(function (n) {
    var arts = n.article_ids.map(function (id) { return byId[id]; }).filter(Boolean);
    var tone = { POSITIVE: 0, NEUTRAL: 0, NEGATIVE: 0 };
    arts.forEach(function (a) { if (tone[a.sentiment] !== undefined) tone[a.sentiment]++; });
    var times = arts.map(function (a) { return a.t; });
    return {
      id: n.id, name: n.name, summary: n.summary, key_phrases: n.key_phrases, count: arts.length,
      outlets: countBy_(arts, function (a) { return a.media_name; }, 3), outlet_count: Object.keys(arts.reduce(function (m, a) { m[a.media_name] = 1; return m; }, {})).length,
      tone: tone, categories: countBy_(arts, function (a) { return a.category; }),
      first_at: times.length ? new Date(Math.min.apply(null, times)).toISOString() : null, last_at: times.length ? new Date(Math.max.apply(null, times)).toISOString() : null,
      line_related: arts.some(function (a) { return a.category === 'LINE'; }),
    };
  }).filter(function (n) { return n.count >= 2; });
  items.sort(function (x, y) { return y.count - x.count; });
  return { items: items, generated_at: narratives.length ? narratives[0].generated_at : null, period_days: narratives.length ? narratives[0].period_days : NARRATIVE_DAYS };
}

/** Asks Claude, then replaces the stored narratives. Throws a readable message when it cannot. -> number of narratives */
function refreshNarratives_(days) {
  var prepared = loadData_().prepared;
  var input = narrativeInput_(prepared, days || NARRATIVE_DAYS);
  if (input.length < 4) throw new Error('Not enough analysed articles in the last ' + (days || NARRATIVE_DAYS) + ' days to find stories. Run Update first.');
  var r = clusterNarratives_(input);
  if (r.error) throw new Error(({ credit: 'Anthropic credit is too low. ', auth: 'The Anthropic key was rejected. ', rate: 'Anthropic is rate limiting. Try again in a minute. ' })[r.error.kind] + r.error.message);
  var at = new Date().toISOString();
  var rows = r.narratives.map(function (n, i) {
    return toRow_('narratives', { id: 'n' + Date.now() + '_' + i, name: n.name, summary: n.summary, key_phrases: n.key_phrases, article_ids: n.article_ids, generated_at: at, period_days: days || NARRATIVE_DAYS });
  });
  clearTab_('narratives');
  appendRows_('narratives', rows);
  return rows.length;
}
