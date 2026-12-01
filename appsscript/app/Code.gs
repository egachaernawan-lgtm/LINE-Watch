/**
 * LINE Watch web app (phase 1: read-only dashboard, feed and topic library).
 * Entry points: doGet (the page) and the api_* functions the page calls through google.script.run.
 * Every api_* function starts with requireUser_(): the page is open to the company domain, the data is not.
 */

var APP_VERSION = 'phase 3a';

function doGet() {
  var user = currentUser_();
  if (!user.allowed) return noAccessPage_(user.email);
  var t = HtmlService.createTemplateFromFile('Index');
  t.boot = JSON.stringify({ email: user.email, isAdmin: user.isAdmin, version: APP_VERSION }).replace(/</g, '\\u003c');
  return t.evaluate()
    .setTitle('LINE Watch')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Used by Index.html: <?!= include_('Styles') ?> */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

function noAccessPage_(email) {
  var who = email ? escapeHtml_(email) : 'this account';
  return HtmlService.createHtmlOutput(
    '<body style="font-family:sans-serif;max-width:480px;margin:15vh auto;padding:0 16px;color:#111">' +
    '<h2>No access to LINE Watch</h2><p>' + who + ' is not on the allow-list. Ask an admin to add your email.</p></body>')
    .setTitle('LINE Watch');
}

function escapeHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------- API for the page

function api_bootstrap() {
  var user = requireUser_();
  var data = loadData_();
  return {
    user: { email: user.email, isAdmin: user.isAdmin },
    version: APP_VERSION,
    media: mediaNames_(data.prepared),
    meta: {
      data_until: data.prepared.list.length ? new Date(data.prepared.anchor).toISOString() : null,
      article_count: data.prepared.list.length,
      last_update_at: data.settings.last_update_at || null,
      report_day: data.prepared.list.length ? reportDayOf_(data.prepared.anchor) : reportDayOf_(Date.now()),
    },
  };
}

function api_overview(period) {
  requireUser_();
  return overview_(loadData_().prepared, period || '7');
}

function api_articles(params) {
  requireUser_();
  params = params || {};
  var data = loadData_();
  if (params.narrative) { // feed filtered to one narrative: the Sheet holds its article ids
    var n = readTab_('narratives').map(toNarrative_).filter(function (x) { return x.id === String(params.narrative); })[0];
    params.ids = {};
    (n ? n.article_ids : []).forEach(function (id) { params.ids[id] = true; });
    params.period = 'all';
  }
  var out = queryArticles_(data.prepared, params);
  if (params.narrative) out.narrative_name = n ? n.name : '';
  return out;
}

function api_library() {
  requireUser_();
  var data = loadData_();
  return libraryView_(data.topics, data.keywords, data.prepared, data.settings.prominent_media);
}

// ---------------------------------------------------------------- Update job (see Pipeline.gs)

/** Starts an update run, or returns the one already in progress. Any allow-listed operator may start one. */
function api_startUpdate() {
  var user = requireUser_();
  return startUpdate_(user.email);
}

/** Works on the run for up to about 4 minutes and returns its status. The page calls this until the run is done. */
function api_runChunk(runId) {
  requireUser_();
  return runChunk_(String(runId || ''));
}

/** Progress of the active run, or the last finished one. Read-only, so it is safe to poll while a chunk runs. */
function api_runStatus() {
  requireUser_();
  return currentRunStatus_();
}

function api_cancelRun(runId) {
  var user = requireUser_();
  if (!user.isAdmin) throw new Error('Only admins can cancel a run');
  return cancelRun_(String(runId || ''));
}

// ---------------------------------------------------------------- Reports (see Report.gs)

/** The report on screen: tables as HTML plus counts. Translates missing headlines to English first. */
function api_reportPreview(day) {
  requireUser_();
  var r = dailyReport_(String(day || ''), true);
  return {
    day: r.day, label: r.label, html: reportBodyHtml_(r), counts: r.counts, total: r.total, shown: reportShown_Count_(r),
    translated_all: r.translated_all, translation_error: r.translation_error, window: r.window,
  };
}

function reportShown_Count_(r) { return r.sections.reduce(function (n, s) { return n + s.rows.length; }, 0); }

/** A download: {filename, mime, base64}. format: csv | html | xlsx | pdf */
function api_reportFile(day, format) {
  requireUser_();
  return reportFile_(dailyReport_(String(day || ''), true), String(format || ''));
}

// ---------------------------------------------------------------- Alerts (see Alerts.gs)

function api_alerts() {
  var user = requireUser_();
  var view = alertsView_(readTab_('alert_rules').map(toRule_), readTab_('alerts'));
  view.can_edit = user.isAdmin;
  view.admins = adminEmails_();
  view.topics = readTab_('topics').map(toTopic_).filter(function (t) { return t.is_active; }).map(function (t) { return { key: t.key, label: t.group + ' / ' + t.name }; });
  return view;
}

function requireAdmin_() {
  var user = requireUser_();
  if (!user.isAdmin) throw new Error('Only admins can change alerts');
  return user;
}

function api_saveAlert(rule) { var user = requireAdmin_(); var saved = saveRule_(rule || {}, user.email); saved.description = ruleDescription_(saved); return saved; }
function api_toggleAlert(id, enabled) { requireAdmin_(); setRuleEnabled_(id, !!enabled); return true; }
function api_deleteAlert(id) { requireAdmin_(); deleteRule_(id); return true; }
function api_alertPreview(rule) { requireAdmin_(); return alertPreview_(validateRule_(rule), loadData_().prepared); }

// ---------------------------------------------------------------- Narratives (see Narratives.gs)

function api_narratives() {
  requireUser_();
  return narrativesView_(readTab_('narratives').map(toNarrative_), loadData_().prepared);
}

/** Any operator may refresh: it is one Claude request (a few cents at most). */
function api_refreshNarratives() {
  requireUser_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('An update or another refresh is running. Try again in a minute.');
  try { refreshNarratives_(NARRATIVE_DAYS); } finally { lock.releaseLock(); }
  return api_narratives();
}

// ---------------------------------------------------------------- Admin page (see Admin.gs, Archive.gs)

function ownerEmail_() { try { return Session.getEffectiveUser().getEmail().toLowerCase(); } catch (e) { return ''; } }

function api_admin() { requireAdmin_(); return adminView_(ownerEmail_()); }

function api_saveAccess(allowedText, adminText) {
  var user = requireAdmin_();
  var v = validateAccess_(allowedText, adminText, user.email, ownerEmail_());
  var props = PropertiesService.getScriptProperties();
  props.setProperty('ALLOWED_EMAILS', v.allowed.join(','));
  props.setProperty('ADMIN_EMAILS', v.admins.join(','));
  return v;
}

function api_saveSource(source) { requireAdmin_(); return saveSource_(source); }
function api_toggleSource(feedUrl, active) { requireAdmin_(); setSourceActive_(feedUrl, !!active); return true; }
function api_deleteSource(feedUrl) { requireAdmin_(); deleteSource_(feedUrl); return true; }
function api_saveKeyword(keyword) { requireAdmin_(); return saveKeyword_(keyword || {}); }
function api_toggleKeyword(term, active) { requireAdmin_(); setKeywordActive_(term, !!active); return true; }
function api_deleteKeyword(term) { requireAdmin_(); deleteKeyword_(term); return true; }
function api_archiveOld() { requireAdmin_(); return archiveOld_(); }
