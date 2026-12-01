import test from "node:test";
import assert from "node:assert/strict";
import { installedApp, clone } from "../dev/harness.mjs";

const claudeText = (obj) => ({ text: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(obj) }] }) });

const day = (app) => app.call("api_bootstrap").meta.report_day;

test("the report window is the 24 hours before 08:00 WIB and the day of a time round-trips", () => {
  const app = installedApp();
  const w = app.call("reportWindow_", "2026-12-01");
  assert.equal(new Date(w.end).toISOString(), "2026-12-01T01:00:00.000Z");
  assert.equal(w.end - w.start, 86400000);
  assert.equal(app.call("reportDayOf_", w.end - 1), "2026-12-01");
  assert.equal(app.call("reportDayOf_", w.end), "2026-12-02");
  assert.equal(app.call("reportDayOf_", w.start), "2026-12-01");
  assert.equal(app.call("reportLabel_", "2026-12-01"), "1 December 2026");
});

test("preview without a key still lists the coverage, in Indonesian, and says why", () => {
  const app = installedApp();
  const r = app.call("api_reportPreview", day(app));
  assert.ok(r.shown > 0);
  assert.equal(r.translated_all, false);
  assert.match(r.translation_error, /ANTHROPIC_API_KEY/);
  assert.match(r.html, /Global Daily Monitoring report/);
  assert.match(r.html, /Dear all/);
});

test("translation fills English headlines once, stores them, and the second preview makes no request", () => {
  const app = installedApp({ properties: { ANTHROPIC_API_KEY: "k" } });
  app.setHttp((req) => {
    const body = JSON.parse(req.payload);
    const ids = [...body.messages[0].content.matchAll(/id=(\d+) ===/g)].map((m) => Number(m[1]));
    return claudeText({ results: ids.map((id) => ({ id, headline_en: `EN headline ${id}`, summary_en: `EN summary ${id}` })) });
  });
  const first = app.call("api_reportPreview", day(app));
  assert.equal(first.translated_all, true);
  assert.match(first.html, /EN headline \d+/);
  const calls = app.requests.length;
  assert.ok(calls > 0);
  const stored = app.sheets.get("articles").getDataRange().getValues();
  const col = stored[0].indexOf("headline_en");
  assert.ok(stored.slice(1).some((r) => String(r[col]).startsWith("EN headline")));
  app.call("api_reportPreview", day(app));
  assert.equal(app.requests.length, calls, "already translated: nothing to ask");
});

test("a credit error keeps the original headlines and is reported, not thrown", () => {
  const app = installedApp({ properties: { ANTHROPIC_API_KEY: "k" } });
  app.setHttp(() => ({ code: 400, text: JSON.stringify({ error: { message: "Your credit balance is too low" } }) }));
  const r = app.call("api_reportPreview", day(app));
  assert.equal(r.translated_all, false);
  assert.match(r.translation_error, /credit/i);
  assert.ok(r.shown > 0);
});

test("sections keep the report rules: caps, grouping, LINE summaries, escaping", () => {
  const { ctx } = installedApp();
  const art = (o) => ({ id: o.id, category: "COMPETITOR", topic: "t", media_name: "M" + o.id, headline: "H" + o.id, url: "https://x.id/" + o.id, keyword_trigger: "WhatsApp", company: "WhatsApp", summary: ["s"], duplicate_count: 0, ...o });
  const capped = clone(ctx.capPerTopic_([art({ id: 1, media_name: "Obscure" }), art({ id: 2, media_name: "Kompas.com" }), art({ id: 3, media_name: "Other" })], { t: { report_cap: 2 } }, ["kompas"])).map((a) => a.id);
  assert.equal(capped.length, 2);
  assert.ok(capped.includes(2), "prominent media survive the cap");
  const rows = clone(ctx.reportRows_([art({ id: 1, category: "LINE", keyword_trigger: "LINE", company: "LINE", summary: ["Fact one.", "Fact two."], duplicate_count: 2 }), art({ id: 2, category: "LINE", keyword_trigger: "LINE Bank", company: "LINE" })], true));
  assert.equal(rows[0].category, "General");
  assert.equal(rows[0].media, "M1 (+2)");
  assert.equal(rows[0].summary, "Fact one. Fact two.");
  assert.equal(rows[0].show_region, true);
  assert.equal(rows[1].show_region, false);
  const html = ctx.reportBodyHtml_({ label: "x", sections: [{ title: "T", rows: [{ region: "ID", category: "c", media: "m", headline: "<script>alert(1)</script>", url: "javascript:alert(1)", summary: "", show_region: true, show_category: true }] }] });
  assert.ok(!html.includes("<script>") && !html.includes('href="javascript'));
});

test("CSV guards against spreadsheet formulas and quotes properly", () => {
  const { ctx } = installedApp();
  const csv = ctx.reportCsv_({ sections: [{ title: "LINE", rows: [{ region: "ID", category: "c", media: "m", headline: '=HYPERLINK("x")', url: "https://a.id", summary: 'a, "b"' }] }] });
  assert.match(csv, /'=HYPERLINK/);
  assert.match(csv, /"a, ""b"""/);
  assert.ok(csv.endsWith("\r\n"));
});

test("downloads: every format returns a named file, and the Excel package has all its parts", () => {
  const app = installedApp();
  for (const f of ["csv", "html", "xlsx", "pdf"]) {
    const r = app.call("api_reportFile", day(app), f);
    assert.match(r.filename, new RegExp(`^LINE-Watch-Global-Daily-Monitoring-\\d{4}-\\d{2}-\\d{2}\\.${f}$`));
    assert.ok(r.base64.length > 10, f);
  }
  const parts = clone(app.ctx.reportXlsxParts_({ sections: [{ title: "Government & policy", rows: [] }, { title: "LINE", rows: [{ region: "ID", category: "c", media: "m", headline: "h & <i>", url: "u", summary: "" }] }] }));
  assert.deepEqual(parts.map((p) => p.name).slice(0, 5), ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml"]);
  assert.ok(parts.some((p) => p.name === "xl/worksheets/sheet2.xml" && p.content.includes("h &amp; &lt;i&gt;")));
  assert.throws(() => app.call("api_reportFile", day(app), "exe"), /Unknown format/);
  assert.throws(() => app.call("api_reportPreview", "not a date"), /Choose a date/);
});

test("reports need the allow-list", () => {
  const app = installedApp({ email: "stranger@example.com" });
  assert.throws(() => app.call("api_reportPreview", "2026-12-01"));
  assert.throws(() => app.call("api_reportFile", "2026-12-01", "csv"));
});
