/**
 * Retention (PRD D7): articles stay 90 days in the main `articles` tab; older ones move to a yearly archive
 * spreadsheet (one tab per year, same columns, without the stored page text) and are kept. Admin-triggered.
 * The archive is appended and checked first; only then are the rows removed from the main tab, so a failure
 * never loses an article.
 */

var ARCHIVE_DAYS = 90;
var ARCHIVE_SETTING = 'archive_spreadsheet_id';

function archiveCutoff_(nowMs) { return nowMs - ARCHIVE_DAYS * DAY_MS; }

/** The year tab an article belongs to, from its own date. */
function archiveYear_(article) {
  var t = effectiveTime_(article);
  return t ? new Date(t + JAKARTA_OFFSET_MS).getUTCFullYear() : new Date().getUTCFullYear();
}

function archiveStatus_(articles) {
  var cutoff = archiveCutoff_(Date.now());
  var old = articles.filter(function (a) { var t = effectiveTime_(a); return t && t < cutoff; });
  var settings = toSettings_(readTab_('settings'));
  return { eligible: old.length, days: ARCHIVE_DAYS, spreadsheet_id: settings[ARCHIVE_SETTING] || '', last_archived_at: settings.last_archived_at || '' };
}

function openArchive_() {
  var id = toSettings_(readTab_('settings'))[ARCHIVE_SETTING];
  if (id) return SpreadsheetApp.openById(String(id));
  var ss = SpreadsheetApp.create('LINE Watch archive');
  setSetting_(ARCHIVE_SETTING, ss.getId());
  return ss;
}

/** Moves articles older than ARCHIVE_DAYS. -> {moved, years, url} */
function archiveOld_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('An update is running. Try again when it has finished.');
  try {
    var tab = readTabRaw_('articles');
    var c = colMap_(tab.header);
    var cutoff = archiveCutoff_(Date.now());
    var byYear = {};
    var keep = [];
    var moved = 0;
    tab.rows.forEach(function (row) {
      if (isBlankRow_(row)) return;
      var a = toArticle_(rowToObject_(tab.header, row));
      var t = effectiveTime_(a);
      if (!t || t >= cutoff || row[c.analysis_status] === 'PENDING') { keep.push(row); return; } // undated and unanalysed rows stay
      var copy = row.slice();
      copy[c.body] = '';
      (byYear[archiveYear_(a)] = byYear[archiveYear_(a)] || []).push(copy);
      moved++;
    });
    if (!moved) return { moved: 0, years: [], url: '' };
    var ss = openArchive_();
    var years = Object.keys(byYear).sort();
    years.forEach(function (year) {
      var info = ensureTab_(ss, 'articles_' + year, 'articles');
      var before = info.sheet.getLastRow();
      var rows = byYear[year];
      var start = before + 1;
      if (start + rows.length - 1 > info.sheet.getMaxRows()) info.sheet.insertRowsAfter(info.sheet.getMaxRows(), start + rows.length - 1 - info.sheet.getMaxRows());
      info.sheet.getRange(start, 1, rows.length, TAB_COLUMNS.articles.length).setValues(rows);
      if (info.sheet.getLastRow() - before !== rows.length) throw new Error('The archive did not accept all rows for ' + year + '. Nothing was removed.');
    });
    clearTab_('articles');
    appendRows_('articles', keep);
    setSetting_('last_archived_at', new Date().toISOString());
    return { moved: moved, years: years, url: ss.getUrl ? ss.getUrl() : '' };
  } finally { lock.releaseLock(); }
}
