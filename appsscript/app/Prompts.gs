/**
 * What is sent to Claude and how the answer is read. Pure functions (no Apps Script services), so Node tests them.
 * The instructions are the Python backend's analysis prompt plus the rule for headline-only items (decision D14).
 */

var ANALYSIS_RULES =
  'You are a media analyst on the communications team of LINE Indonesia.\n' +
  'You read several news articles at once and return one structured assessment per article for the team.\n' +
  "Echo each article's id in its result and judge every article independently of the others.\n\n" +
  'Rules:\n' +
  '- Write the summary in the same language as the article (usually Bahasa Indonesia). At most 3 short bullets, facts only.\n' +
  '- sentiment = tone of the coverage towards the main company or topic in the article\n' +
  '  (for LINE coverage: towards LINE; for competitor coverage: towards that competitor; for policy news: towards the topic).\n' +
  '- importance = how much the LINE Indonesia team should care (HIGH: directly about LINE, a major competitor move, or a regulation affecting messaging/platforms;\n' +
  '  MEDIUM: relevant industry context; LOW: passing mention).\n' +
  "- business_impact = likely effect on LINE Indonesia's business or reputation.\n" +
  '- recommended_action: PREPARE_RESPONSE only for negative or risky coverage that may need a public/internal response;\n' +
  '  SHARE_INTERNALLY for important items the wider team should see; MONITOR for developing stories; NO_ACTION_REQUIRED otherwise.\n' +
  '- is_relevant: for LINE coverage a passing mention of any LINE brand or service still counts as relevant (keep it, with importance LOW),\n' +
  '  for example LINE MUSIC named inside an entertainment story. For COMPETITOR and INDUSTRY coverage it is false when the keyword is only\n' +
  '  mentioned in passing in an article that is really about something else (e.g. WhatsApp listed as one app among many in a phone review).\n' +
  '  Always false when the word is used in another sense (e.g. "line" as an ordinary word, or a different company with a similar name\n' +
  '  such as the shipping company NYK Line). When in doubt about a direct mention, keep it relevant.\n' +
  '- topic: only for articles whose Monitoring category is LINE. Pick the single best "Group/Name" from the TOPICS list below,\n' +
  '  using the article\'s subject (e.g. quarterly results -> Business/Earnings; hiring -> Business/HR). Use an empty string for every other category.\n' +
  '- Articles marked "Evidence: HEADLINE ONLY" come from outlets where only the headline and a short snippet are available. Judge from those alone,\n' +
  '  add no detail that is not in them, write one or two bullets that restate what the headline says, and use importance LOW unless the headline itself shows major news.\n';

function analysisSystem_(topics) {
  var lines = topics.filter(function (t) { return t.category === 'LINE' && t.is_active !== false; }).map(function (t) {
    return '- ' + t.group + '/' + t.name + (t.description ? ': ' + t.description : '');
  });
  return ANALYSIS_RULES + '\nTOPICS (for LINE coverage):\n' + lines.join('\n') + '\n';
}

var BODY_CHARS_PER_ARTICLE = 2500;

/** items: {id, category, keyword, media, headline, body, basis ('full' | 'headline')} */
function batchPrompt_(items) {
  return items.map(function (i) {
    var headlineOnly = i.basis === 'headline';
    return '=== ARTICLE id=' + i.id + ' ===\nMonitoring category: ' + i.category + '\nMatched keyword: ' + i.keyword + '\nMedia: ' + i.media +
      '\nEvidence: ' + (headlineOnly ? 'HEADLINE ONLY' : 'full article') + '\nHeadline: ' + i.headline +
      '\n\n' + (headlineOnly ? 'Snippet:\n' : 'Article:\n') + String(i.body || '').slice(0, BODY_CHARS_PER_ARTICLE);
  }).join('\n\n') + '\n\nReturn exactly one result for every article above, using its id.';
}

function analysisSchema_() {
  var en = function (v) { return { type: 'string', enum: v }; };
  var levels = ['HIGH', 'MEDIUM', 'LOW'];
  return {
    type: 'object', additionalProperties: false, required: ['results'],
    properties: { results: { type: 'array', items: {
      type: 'object', additionalProperties: false,
      required: ['id', 'is_relevant', 'summary', 'sentiment', 'importance', 'business_impact', 'recommended_action', 'topic'],
      properties: {
        id: { type: 'integer' }, is_relevant: { type: 'boolean' }, summary: { type: 'array', items: { type: 'string' } },
        sentiment: en(['POSITIVE', 'NEUTRAL', 'NEGATIVE']), importance: en(levels), business_impact: en(levels),
        recommended_action: en(['MONITOR', 'SHARE_INTERNALLY', 'PREPARE_RESPONSE', 'NO_ACTION_REQUIRED']),
        topic: { type: 'string' },
      } } } },
  };
}

/** Request body for Claude Haiku 5.5. No temperature/top_p/top_k: non-default values return a 400. */
function claudeBody_(items, system, model, effort) {
  return {
    model: model, max_tokens: 4096, system: system,
    messages: [{ role: 'user', content: batchPrompt_(items) }],
    output_config: { effort: effort, format: { type: 'json_schema', schema: analysisSchema_() } },
  };
}

/**
 * Reads a Messages API answer -> {results: {id: result}} or {error: {kind, message}}.
 * kinds: refusal, truncated, bad_output
 */
function parseClaude_(msg, wantedIds) {
  if (!msg || msg.stop_reason === 'refusal') return { error: { kind: 'refusal', message: 'Claude declined this batch' } };
  if (msg.stop_reason === 'max_tokens') return { error: { kind: 'truncated', message: 'Claude ran out of output space' } };
  var text = (msg.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  var parsed;
  try { parsed = JSON.parse(text); } catch (e) { return { error: { kind: 'bad_output', message: 'The answer was not valid JSON' } }; }
  var out = {};
  (parsed.results || []).forEach(function (r) {
    if (wantedIds.indexOf(r.id) < 0) return;
    r.summary = (r.summary || []).map(function (s) { return String(s).trim(); }).filter(Boolean).slice(0, 3);
    out[r.id] = r;
  });
  return { results: out };
}

/** Classifies an HTTP failure from the API. */
function claudeErrorKind_(code, bodyText) {
  var t = String(bodyText || '').toLowerCase();
  if (code === 401 || code === 403) return 'auth';
  if (code === 402 || t.indexOf('credit balance') >= 0) return 'credit';
  if (code === 429) return 'rate';
  if (code >= 500) return 'server';
  return 'request';
}

/**
 * Gemini-free topic rule: the model may replace the keyword's topic only where the keyword could not know better
 * (no topic, a "General" topic, or one of the judged topics such as Earnings or HR). LINE articles only.
 */
function refineTopic_(article, chosenKey, topicsByKey) {
  var chosen = topicsByKey[chosenKey || ''];
  if (!chosen || article.category !== 'LINE' || chosen.category !== 'LINE') return article.topic;
  var current = topicsByKey[article.topic || ''];
  return (!current || current.name === 'General' || chosen.judged) ? chosen.key : article.topic;
}

// ---------------------------------------------------------------- English headlines for the report

var TRANSLATE_RULES =
  'You translate Indonesian news headlines and summaries into clear, neutral English for the global comms team of LINE.\n' +
  'Keep names, brands and numbers exactly as written. Do not add facts. Echo each item\'s id.\n' +
  'headline_en: one line. summary_en: keep it to the same length as the source (one to three sentences); empty string if the item has no summary.\n';

function translateSchema_() {
  return {
    type: 'object', additionalProperties: false, required: ['results'],
    properties: { results: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'headline_en', 'summary_en'],
      properties: { id: { type: 'integer' }, headline_en: { type: 'string' }, summary_en: { type: 'string' } } } } },
  };
}

/** items: {id, media, headline, summary} */
function translateBody_(items, model, effort) {
  var text = items.map(function (i) {
    return '=== ITEM id=' + i.id + ' ===\nMedia: ' + i.media + '\nHeadline: ' + i.headline + '\nSummary: ' + (i.summary || '(none)');
  }).join('\n\n') + '\n\nReturn exactly one result for every item above, using its id.';
  return {
    model: model, max_tokens: 4096, system: TRANSLATE_RULES,
    messages: [{ role: 'user', content: text }],
    output_config: { effort: effort, format: { type: 'json_schema', schema: translateSchema_() } },
  };
}

/** Messages API answer -> {results: {id: {headline_en, summary_en}}} or {error: {kind, message}} */
function parseTranslation_(msg, wantedIds) {
  if (!msg || msg.stop_reason === 'refusal') return { error: { kind: 'refusal', message: 'Claude declined this batch' } };
  if (msg.stop_reason === 'max_tokens') return { error: { kind: 'truncated', message: 'Claude ran out of output space' } };
  var text = (msg.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  var parsed;
  try { parsed = JSON.parse(text); } catch (e) { return { error: { kind: 'bad_output', message: 'The answer was not valid JSON' } }; }
  var out = {};
  (parsed.results || []).forEach(function (r) {
    if (wantedIds.indexOf(r.id) >= 0 && String(r.headline_en || '').trim()) out[r.id] = { headline_en: String(r.headline_en).trim(), summary_en: String(r.summary_en || '').trim() };
  });
  return { results: out };
}

// ---------------------------------------------------------------- narratives

var NARRATIVE_RULES =
  'You are a media analyst on the communications team of LINE Indonesia. You receive recent Indonesian news headlines, each with an id.\n' +
  'Group them into narratives: distinct stories or themes that several articles are talking about (for example one product launch, one regulation, one incident, one competitor move).\n' +
  'Rules:\n' +
  '- A narrative needs at least 2 articles. Leave an article out when it belongs to no narrative. An article belongs to at most one narrative.\n' +
  '- At most 12 narratives, most important first (LINE-related ones before the rest).\n' +
  '- name: 2 to 6 words in English. summary: one English sentence saying what the story is. key_phrases: up to 4 short English phrases.\n' +
  '- Use only the ids you were given and judge only from the headlines; add no facts.\n';

function narrativeSchema_() {
  return {
    type: 'object', additionalProperties: false, required: ['narratives'],
    properties: { narratives: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['name', 'summary', 'key_phrases', 'article_ids'],
      properties: { name: { type: 'string' }, summary: { type: 'string' }, key_phrases: { type: 'array', items: { type: 'string' } }, article_ids: { type: 'array', items: { type: 'integer' } } } } } },
  };
}

/** items: {id, category, media, headline} */
function narrativeBody_(items, model, effort) {
  var text = items.map(function (i) { return 'id=' + i.id + ' | ' + i.category + ' | ' + i.media + ' | ' + i.headline; }).join('\n') +
    '\n\nReturn the narratives.';
  return {
    model: model, max_tokens: 4096, system: NARRATIVE_RULES, messages: [{ role: 'user', content: text }],
    output_config: { effort: effort, format: { type: 'json_schema', schema: narrativeSchema_() } },
  };
}

/** Messages API answer -> {narratives: [{name, summary, key_phrases, article_ids}]} or {error}. Drops unknown ids, repeats and groups under 2. */
function parseNarratives_(msg, wantedIds) {
  if (!msg || msg.stop_reason === 'refusal') return { error: { kind: 'refusal', message: 'Claude declined this request' } };
  if (msg.stop_reason === 'max_tokens') return { error: { kind: 'truncated', message: 'Claude ran out of output space' } };
  var text = (msg.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  var parsed;
  try { parsed = JSON.parse(text); } catch (e) { return { error: { kind: 'bad_output', message: 'The answer was not valid JSON' } }; }
  var used = {};
  var out = [];
  (parsed.narratives || []).forEach(function (n) {
    var ids = (n.article_ids || []).filter(function (id) { if (wantedIds.indexOf(id) < 0 || used[id]) return false; used[id] = true; return true; });
    if (ids.length < 2 || !String(n.name || '').trim()) { ids.forEach(function (id) { delete used[id]; }); return; }
    out.push({ name: String(n.name).trim().slice(0, 80), summary: String(n.summary || '').trim().slice(0, 300),
      key_phrases: (n.key_phrases || []).map(function (p) { return String(p).trim(); }).filter(Boolean).slice(0, 4), article_ids: ids });
  });
  return { narratives: out.slice(0, 12) };
}
