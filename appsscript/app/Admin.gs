/**
 * Admin page: who may use the app, which feeds are polled, which keywords are matched. Admin-only.
 * Everything here edits the Sheet tabs (or Script properties for access) exactly like editing them by hand,
 * with the checks a hand edit does not give (valid values, no lock-out, at most 10 people).
 * Validation helpers are pure (tested in Node); the save functions read and write the Sheet.
 */

var MAX_OPERATORS = 10;
var SOURCE_KINDS = ['rss', 'google_news'];
var SOURCE_MEDIA_TYPES = ['national', 'technology', 'business', 'government', 'press_release'];
var KEYWORD_SCOPES = ['lead', 'anywhere'];
var EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

// ---------------------------------------------------------------- access (pure)

/** -> {allowed: [...], admins: [...]} lower-cased and de-duplicated; admins are always allowed. Throws a readable message. */
function validateAccess_(allowedText, adminText, actingEmail, ownerEmail) {
  var admins = unique_(parseEmails_(adminText));
  var allowed = unique_(parseEmails_(allowedText).concat(admins));
  var bad = allowed.filter(function (e) { return !EMAIL_PATTERN.test(e); });
  if (bad.length) throw new Error('Not an email address: ' + bad[0]);
  if (!admins.length) throw new Error('Keep at least one admin');
  if (allowed.length > MAX_OPERATORS) throw new Error('At most ' + MAX_OPERATORS + ' people can use LINE Watch (you listed ' + allowed.length + ')');
  var self = String(actingEmail || '').toLowerCase();
  var owner = String(ownerEmail || '').toLowerCase();
  if (self && self !== owner && admins.indexOf(self) < 0) throw new Error('You cannot remove yourself as an admin');
  return { allowed: allowed, admins: admins };
}

function unique_(list) {
  var seen = {};
  return list.filter(function (x) { if (seen[x]) return false; seen[x] = true; return true; });
}

// ---------------------------------------------------------------- source and keyword validation (pure)

function validateSource_(input) {
  input = input || {};
  var s = {
    media_name: String(input.media_name || '').trim().slice(0, 80),
    kind: String(input.kind || 'rss'),
    feed_url: String(input.feed_url || '').trim(),
    media_type: String(input.media_type || 'national'),
  };
  if (!s.media_name) throw new Error('Give the outlet a name');
  if (SOURCE_KINDS.indexOf(s.kind) < 0) throw new Error('Unknown kind');
  if (SOURCE_MEDIA_TYPES.indexOf(s.media_type) < 0) throw new Error('Unknown media type');
  if (!/^https:\/\/[^\s]+$/i.test(s.feed_url)) throw new Error('The feed address must start with https://');
  return s;
}

function validateKeyword_(input, topicKeys) {
  input = input || {};
  var k = {
    term: String(input.term || '').trim().slice(0, 80),
    category: String(input.category || ''),
    company: String(input.company || '').trim().slice(0, 60),
    aliases: (Array.isArray(input.aliases) ? input.aliases : String(input.aliases || '').split(',')).map(function (a) { return String(a).trim(); }).filter(Boolean).slice(0, 10),
    case_sensitive: input.case_sensitive === true || String(input.case_sensitive).toUpperCase() === 'TRUE',
    scope: String(input.scope || ''),
    topic: String(input.topic || '').trim(),
  };
  if (k.term.length < 2) throw new Error('The search term needs at least 2 characters');
  if (ALERT_CATEGORIES.indexOf(k.category) < 0) throw new Error('Choose a category');
  if (!k.scope) k.scope = (k.category === 'LINE' || k.category === 'COMPETITOR') ? 'anywhere' : 'lead';
  if (KEYWORD_SCOPES.indexOf(k.scope) < 0) throw new Error('Unknown scope');
  if (k.topic && topicKeys.indexOf(k.topic) < 0) throw new Error('Unknown topic');
  return k;
}

// ---------------------------------------------------------------- Sheet edits

function findRow_(tab, matchFn) {
  var t = readTabRaw_(tab);
  var c = colMap_(t.header);
  for (var i = 0; i < t.rows.length; i++) if (!isBlankRow_(t.rows[i]) && matchFn(t.rows[i], c)) return { tab: t, c: c, index: i, row: t.rows[i] };
  return null;
}

function setCell_(tab, found, column, value) {
  found.row[found.c[column]] = value;
  var rows = {}; rows[found.index + 2] = found.row;
  writeRows_(tab, rows);
}

function saveSource_(input) {
  var s = validateSource_(input);
  var found = findRow_('sources', function (r, c) { return r[c.feed_url] === s.feed_url; });
  if (found) {
    ['media_name', 'kind', 'media_type'].forEach(function (col) { found.row[found.c[col]] = s[col]; });
    var rows = {}; rows[found.index + 2] = found.row; writeRows_('sources', rows);
  } else {
    s.is_active = true;
    appendRows_('sources', [toRow_('sources', s)]);
  }
  return s;
}

function setSourceActive_(feedUrl, active) {
  var found = findRow_('sources', function (r, c) { return r[c.feed_url] === String(feedUrl); });
  if (!found) throw new Error('That source no longer exists');
  setCell_('sources', found, 'is_active', active ? 'TRUE' : 'FALSE');
}

function deleteSource_(feedUrl) { deleteWhere_('sources', function (r, c) { return r[c.feed_url] === String(feedUrl); }, 'source'); }

function saveKeyword_(input) {
  var topicKeys = readTab_('topics').map(function (t) { return t.key; });
  var k = validateKeyword_(input, topicKeys);
  var original = String(input.original_term || '').toLowerCase();
  var same = function (term) { return function (r, c) { return r[c.term].toLowerCase() === term.toLowerCase(); }; };
  var dup = findRow_('keywords', same(k.term));
  if (dup && dup.row[dup.c.term].toLowerCase() !== original) throw new Error('"' + k.term + '" already exists');
  var found = original ? findRow_('keywords', same(original)) : null;
  var cells = toRow_('keywords', { term: k.term, category: k.category, company: k.company, aliases: k.aliases, case_sensitive: k.case_sensitive, scope: k.scope, topic: k.topic, is_active: found ? found.row[found.c.is_active] !== 'FALSE' : true });
  if (found) { var rows = {}; rows[found.index + 2] = cells; writeRows_('keywords', rows); }
  else appendRows_('keywords', [cells]);
  return k;
}

function setKeywordActive_(term, active) {
  var found = findRow_('keywords', function (r, c) { return r[c.term].toLowerCase() === String(term).toLowerCase(); });
  if (!found) throw new Error('That keyword no longer exists');
  setCell_('keywords', found, 'is_active', active ? 'TRUE' : 'FALSE');
}

function deleteKeyword_(term) { deleteWhere_('keywords', function (r, c) { return r[c.term].toLowerCase() === String(term).toLowerCase(); }, 'keyword'); }

function deleteWhere_(tab, matchFn, label) {
  var t = readTabRaw_(tab);
  var c = colMap_(t.header);
  var live = t.rows.filter(function (r) { return !isBlankRow_(r); });
  var keep = live.filter(function (r) { return !matchFn(r, c); });
  if (keep.length === live.length) throw new Error('That ' + label + ' no longer exists');
  clearTab_(tab);
  appendRows_(tab, keep);
}

// ---------------------------------------------------------------- the page's view

function adminView_(ownerEmail) {
  var props = PropertiesService.getScriptProperties();
  var topics = readTab_('topics').map(toTopic_).filter(function (t) { return t.is_active; });
  var articles = readTab_('articles');
  return {
    access: { allowed: parseEmails_(props.getProperty('ALLOWED_EMAILS')), admins: parseEmails_(props.getProperty('ADMIN_EMAILS')), owner: ownerEmail, max: MAX_OPERATORS },
    sources: readTab_('sources').map(function (s) { return { media_name: s.media_name, kind: s.kind, feed_url: s.feed_url, media_type: s.media_type, is_active: parseBool_(s.is_active, true), last_polled_at: s.last_polled_at, last_error: s.last_error }; }),
    keywords: readTab_('keywords').map(toKeyword_),
    topics: topics.map(function (t) { return { key: t.key, label: t.group + ' / ' + t.name }; }),
    archive: archiveStatus_(articles.map(toArticle_)),
  };
}
