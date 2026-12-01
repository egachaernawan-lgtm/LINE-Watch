/**
 * The Global Daily Monitoring report (port of backend/app/services/reports): LINE / Competitor / Industry /
 * Government tables with English headlines, as an on-screen preview and as HTML, CSV, Excel and PDF files.
 *
 * The report for day D covers the 24 hours before 08:00 WIB on D. Selection, layout and the file formats are pure
 * functions (tested in Node); only ensureEnglish_ and the file wrappers at the bottom touch Apps Script services.
 */

var REPORT_MAX_PER_SECTION = 30;
var REPORT_TRANSLATE_BATCH = 8;
var REPORT_TRANSLATE_PARALLEL = 4;
// [title, category, show the summary paragraph under each headline]
var REPORT_SECTIONS = [['LINE', 'LINE', true], ['Competitor', 'COMPETITOR', false], ['Industry', 'INDUSTRY', false], ['Government & policy', 'GOVERNMENT', false]];
var REPORT_GENERAL_LINE = ['line', 'line indonesia', 'ly corporation', 'ly corp', 'line yahoo'];
var REPORT_TOPIC_LABELS = { 'artificial intelligence': 'AI', 'social media': 'Social Media', 'fintech': 'Fintech' };
var REPORT_LEVEL_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 };
var REPORT_ENDING =
  'This news monitoring report is intended solely for the internal reference of relevant LINE Plus employees. The contents herein may not be ' +
  'distributed or transmitted externally in their current form. Should you wish to share any portion of this report with external parties, it is ' +
  'your responsibility to ensure that the content is appropriately edited prior to transmission. Please be advised that any legal liability arising ' +
  'from such external distribution shall rest with the individual responsible for the transmission.';

// ---------------------------------------------------------------- selection (pure)

function reportDayValid_(day) { return /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) && !isNaN(Date.parse(day + 'T00:00:00Z')); }

/** The 24 hours before 08:00 WIB on `day` (YYYY-MM-DD) -> {start, end} in ms. */
function reportWindow_(day) {
  var end = Date.parse(day + 'T08:00:00+07:00');
  return { start: end - DAY_MS, end: end };
}

/** The report day whose window contains time tMs. */
function reportDayOf_(tMs) { return new Date(tMs + JAKARTA_OFFSET_MS + 16 * 3600000).toISOString().slice(0, 10); }

function reportLabel_(day) {
  var d = new Date(day + 'T00:00:00Z');
  return d.getUTCDate() + ' ' + ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getUTCMonth()] + ' ' + d.getUTCFullYear();
}

function isProminent_(media, prominent) {
  var m = String(media || '').toLowerCase();
  return (prominent || []).some(function (p) { return m.indexOf(String(p).toLowerCase()) >= 0; });
}

/** At most `report_cap` articles per topic, prominent media first, then the existing order. No cap or no topic: untouched. */
function capPerTopic_(articles, topicsByKey, prominent) {
  var groups = {};
  articles.forEach(function (a) { (groups[a.topic || ''] = groups[a.topic || ''] || []).push(a); });
  var drop = {};
  Object.keys(groups).forEach(function (key) {
    var items = groups[key];
    var cap = topicsByKey[key] ? topicsByKey[key].report_cap : null;
    if (cap === null || cap === undefined || items.length <= cap) return;
    items.slice().sort(function (x, y) { return (isProminent_(x.media_name, prominent) ? 0 : 1) - (isProminent_(y.media_name, prominent) ? 0 : 1); })
      .slice(cap).forEach(function (a) { drop[a.id] = true; });
  });
  return articles.filter(function (a) { return !drop[a.id]; });
}

/** Analysed articles of the window, best first (importance, then newest), capped per topic. list = prepared.list (has .t). */
function selectForReport_(list, day, topicsByKey, prominent) {
  var w = reportWindow_(day);
  var picked = list.filter(function (a) { return a.analysis_status === 'DONE' && a.t >= w.start && a.t < w.end; });
  picked.sort(function (x, y) {
    var lx = REPORT_LEVEL_ORDER[x.importance], ly = REPORT_LEVEL_ORDER[y.importance];
    return (lx === undefined ? 3 : lx) - (ly === undefined ? 3 : ly) || y.t - x.t;
  });
  return capPerTopic_(picked, topicsByKey, prominent);
}

/** The articles that appear in the report: the best REPORT_MAX_PER_SECTION of every section. */
function reportShown_(selected) {
  var out = [];
  REPORT_SECTIONS.forEach(function (s) { out = out.concat(selected.filter(function (a) { return a.category === s[1]; }).slice(0, REPORT_MAX_PER_SECTION)); });
  return out;
}

// ---------------------------------------------------------------- layout (pure)

function reportSubCategory_(a) {
  if (a.category === 'COMPETITOR') return a.company || a.keyword_trigger;
  if (a.category === 'LINE') return REPORT_GENERAL_LINE.indexOf(String(a.keyword_trigger).toLowerCase()) >= 0 ? 'General' : a.keyword_trigger;
  return REPORT_TOPIC_LABELS[String(a.keyword_trigger).toLowerCase()] || a.keyword_trigger;
}

function reportMedia_(a) { return a.duplicate_count ? a.media_name + ' (+' + a.duplicate_count + ')' : a.media_name; }

/** Articles of one section (best first) -> rows grouped by sub-category, best-ranked group first. Every row carries every field. */
function reportRows_(articles, withSummary) {
  var order = [];
  var groups = {};
  articles.slice(0, REPORT_MAX_PER_SECTION).forEach(function (a) {
    var key = reportSubCategory_(a);
    if (!groups[key]) { groups[key] = []; order.push(key); }
    groups[key].push(a);
  });
  var rows = [];
  order.forEach(function (key) {
    groups[key].forEach(function (a, i) {
      rows.push({
        region: 'ID', category: key, media: reportMedia_(a), headline: a.headline_en || a.headline, url: a.url,
        summary: withSummary ? (a.summary_en || (a.summary || []).join(' ')) : '',
        show_region: rows.length === 0, show_category: i === 0,
        translated: !!a.headline_en,
      });
    });
  });
  return rows;
}

function buildReport_(selected, day) {
  var counts = {};
  var sections = REPORT_SECTIONS.map(function (s) {
    var items = selected.filter(function (a) { return a.category === s[1]; });
    counts[s[1]] = items.length;
    return { title: s[0], category: s[1], rows: reportRows_(items, s[2]) };
  });
  return { day: day, label: reportLabel_(day), subject: '[LINE WATCH] Global Daily Monitoring report - ' + reportLabel_(day), sections: sections, counts: counts };
}

// ---------------------------------------------------------------- formats (pure)

function reportHref_(u) { return /^https?:\/\//i.test(u || '') ? escapeHtml_(u) : '#'; }

var RPT_CELL = 'border:1px solid #d9dde1;padding:6px 8px;vertical-align:top;';

/** The tables only (also used for the on-screen preview). Inline styles, so it survives email and PDF. */
function reportBodyHtml_(report) {
  var out = '<p style="margin:0 0 12px;">Dear all,</p><p style="margin:0 0 18px;">Please find below the Global Daily Monitoring report for ' + escapeHtml_(report.label) + '.</p>';
  report.sections.forEach(function (s) {
    out += '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;table-layout:fixed;max-width:980px;margin:0 0 24px;font-size:13px;">' +
      '<tr><td colspan="4" style="background:#06c755;color:#ffffff;font-weight:bold;font-size:14px;padding:8px 10px;border:1px solid #06c755;">' + escapeHtml_(s.title) + '</td></tr>' +
      '<tr style="background:#f1f3f4;font-weight:bold;"><td style="' + RPT_CELL + 'width:7%;">Region</td><td style="' + RPT_CELL + 'width:15%;">Category</td><td style="' + RPT_CELL + 'width:18%;">Media</td><td style="' + RPT_CELL + '">Headline</td></tr>';
    if (!s.rows.length) out += '<tr><td colspan="4" style="' + RPT_CELL + 'color:#666666;">No relevant coverage in the last 24 hours.</td></tr>';
    s.rows.forEach(function (r) {
      out += '<tr><td style="' + RPT_CELL + '">' + (r.show_region ? escapeHtml_(r.region) : '') + '</td><td style="' + RPT_CELL + '">' + (r.show_category ? escapeHtml_(r.category) : '') +
        '</td><td style="' + RPT_CELL + '">' + escapeHtml_(r.media) + '</td><td style="' + RPT_CELL + '"><a href="' + reportHref_(r.url) + '" style="color:#0b57d0;text-decoration:underline;">' + escapeHtml_(r.headline) + '</a></td></tr>';
      if (r.summary) out += '<tr><td style="' + RPT_CELL + '">&nbsp;</td><td style="' + RPT_CELL + '">&nbsp;</td><td style="' + RPT_CELL + '">&nbsp;</td><td style="' + RPT_CELL + 'color:#444444;">' + escapeHtml_(r.summary) + '</td></tr>';
    });
    out += '</table>';
  });
  return out + '<p style="margin:24px 0 0;max-width:980px;font-size:12px;color:#555555;">' + escapeHtml_(REPORT_ENDING) + '</p>';
}

function reportDocumentHtml_(report) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Global Daily Monitoring report - ' + escapeHtml_(report.label) + '</title></head>' +
    '<body style="margin:0;padding:16px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#222222;">' + reportBodyHtml_(report) + '</body></html>';
}

function csvCell_(v) {
  var s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // a spreadsheet would run this as a formula
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

var REPORT_COLUMNS = ['Section', 'Region', 'Category', 'Media', 'Headline', 'Summary', 'URL'];

function reportTable_(report) {
  var rows = [];
  report.sections.forEach(function (s) {
    s.rows.forEach(function (r) { rows.push([s.title, r.region, r.category, r.media, r.headline, r.summary, r.url]); });
  });
  return rows;
}

function reportCsv_(report) {
  return [REPORT_COLUMNS].concat(reportTable_(report)).map(function (r) { return r.map(csvCell_).join(','); }).join('\r\n') + '\r\n';
}

// ---- Excel: a hand-written .xlsx (zip of XML parts, text cells only), one sheet per section

function xmlText_(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function xlsxColumn_(i) { return String.fromCharCode(65 + i); } // A..G

function xlsxSheetXml_(rows) {
  var body = rows.map(function (cells, r) {
    return '<row r="' + (r + 1) + '">' + cells.map(function (v, c) {
      return '<c r="' + xlsxColumn_(c) + (r + 1) + '" t="inlineStr"' + (r === 0 ? ' s="1"' : '') + '><is><t xml:space="preserve">' + xmlText_(v) + '</t></is></c>';
    }).join('') + '</row>';
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<cols><col min="1" max="1" width="14" customWidth="1"/><col min="2" max="2" width="8" customWidth="1"/><col min="3" max="3" width="18" customWidth="1"/><col min="4" max="4" width="20" customWidth="1"/><col min="5" max="5" width="70" customWidth="1"/><col min="6" max="6" width="60" customWidth="1"/><col min="7" max="7" width="60" customWidth="1"/></cols>' +
    '<sheetData>' + body + '</sheetData></worksheet>';
}

/** -> [{name, content}] the files of the .xlsx package */
function reportXlsxParts_(report) {
  var sheetNames = report.sections.map(function (s) { return s.title.replace(/[^A-Za-z ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet'; });
  var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  var parts = [
    { name: '[Content_Types].xml', content: head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheetNames.map(function (_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>' },
    { name: '_rels/.rels', content: head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', content: head + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheetNames.map(function (n, i) { return '<sheet name="' + xmlText_(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', content: head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheetNames.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheetNames.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', content: head + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
  ];
  report.sections.forEach(function (s, i) {
    var rows = [REPORT_COLUMNS].concat(s.rows.map(function (r) { return [s.title, r.region, r.category, r.media, r.headline, r.summary, r.url]; }));
    parts.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', content: xlsxSheetXml_(rows) });
  });
  return parts;
}

// ---------------------------------------------------------------- English headlines (Claude)

/**
 * Fills headline_en / summary_en (once per article, stored in the articles tab) for the articles in `shown`.
 * Never throws: a missing key or credit leaves the Indonesian headline and says why. -> {complete, error}
 */
function ensureEnglish_(shown) {
  var missing = shown.filter(function (a) { return !a.headline_en; });
  if (!missing.length) return { complete: true, error: '' };
  var batches = [];
  for (var i = 0; i < missing.length; i += REPORT_TRANSLATE_BATCH) {
    batches.push(missing.slice(i, i + REPORT_TRANSLATE_BATCH).map(function (a) {
      return { id: a.id, media: a.media_name, headline: a.headline, summary: (a.summary || []).join(' ') };
    }));
  }
  var byId = {};
  missing.forEach(function (a) { byId[a.id] = a; });
  var error = '';
  var found = {};
  try {
    for (var g = 0; g < batches.length; g += REPORT_TRANSLATE_PARALLEL) {
      translateBatches_(batches.slice(g, g + REPORT_TRANSLATE_PARALLEL)).forEach(function (r) {
        if (!r || r.error) { error = error || (r && r.error ? r.error.message : 'no answer'); return; }
        Object.keys(r.results).forEach(function (id) { found[id] = r.results[id]; });
      });
      if (error) break;
    }
  } catch (e) { error = String(e.message || e); }
  Object.keys(found).forEach(function (id) { byId[id].headline_en = found[id].headline_en; byId[id].summary_en = found[id].summary_en; });
  if (Object.keys(found).length) saveEnglish_(found);
  var complete = missing.every(function (a) { return !!a.headline_en; });
  return { complete: complete, error: complete ? '' : (error || 'Some headlines could not be translated') };
}

function saveEnglish_(found) {
  var tab = readTabRaw_('articles');
  var c = colMap_(tab.header);
  var updates = {};
  tab.rows.forEach(function (row, i) {
    var f = found[row[c.id]];
    if (!f) return;
    row[c.headline_en] = f.headline_en;
    row[c.summary_en] = f.summary_en;
    updates[i + 2] = row;
  });
  writeRows_('articles', updates);
}

// ---------------------------------------------------------------- entry points (used by Code.gs)

function dailyReport_(day, translate) {
  if (!reportDayValid_(day)) throw new Error('Choose a date');
  var data = loadData_();
  var topicsByKey = {};
  data.topics.forEach(function (t) { topicsByKey[t.key] = t; });
  var selected = selectForReport_(data.prepared.list, day, topicsByKey, data.settings.prominent_media || []);
  var shown = reportShown_(selected);
  var english = translate ? ensureEnglish_(shown) : { complete: false, error: '' };
  var report = buildReport_(shown, day);
  report.translated_all = english.complete;
  report.translation_error = english.error;
  report.total = selected.length;
  report.window = reportWindow_(day);
  return report;
}

var REPORT_FORMATS = {
  csv: { ext: 'csv', mime: 'text/csv' },
  html: { ext: 'html', mime: 'text/html' },
  xlsx: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  pdf: { ext: 'pdf', mime: 'application/pdf' },
};

/** -> {filename, mime, base64} */
function reportFile_(report, format) {
  var f = REPORT_FORMATS[format];
  if (!f) throw new Error('Unknown format');
  var b64;
  if (format === 'csv') b64 = Utilities.base64Encode('﻿' + reportCsv_(report), Utilities.Charset.UTF_8);
  else if (format === 'html') b64 = Utilities.base64Encode(reportDocumentHtml_(report), Utilities.Charset.UTF_8);
  else if (format === 'xlsx') {
    var blobs = reportXlsxParts_(report).map(function (p) { return Utilities.newBlob(p.content, 'application/xml', p.name); });
    b64 = Utilities.base64Encode(Utilities.zip(blobs, 'report.xlsx').getBytes());
  } else {
    b64 = Utilities.base64Encode(HtmlService.createHtmlOutput(reportDocumentHtml_(report)).getBlob().getAs('application/pdf').getBytes());
  }
  return { filename: 'LINE-Watch-Global-Daily-Monitoring-' + report.day + '.' + f.ext, mime: f.mime, base64: b64 };
}
