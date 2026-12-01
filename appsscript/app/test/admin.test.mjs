import test from "node:test";
import assert from "node:assert/strict";
import { installedApp, clone } from "../dev/harness.mjs";

const OWNER = "ega.chaernawan@linecorp.com";

test("access: valid lists are saved, admins are always allowed, and the rules protect against lock-out", () => {
  const app = installedApp();
  const r = app.call("api_saveAccess", "a@linecorp.com; b@linecorp.com", "bambang.ramdhan@linecorp.com");
  assert.deepEqual(r.allowed.sort(), ["a@linecorp.com", "b@linecorp.com", "bambang.ramdhan@linecorp.com"]);
  assert.equal(app.props.ADMIN_EMAILS, "bambang.ramdhan@linecorp.com");
  assert.ok(app.props.ALLOWED_EMAILS.includes("bambang.ramdhan@linecorp.com"));
  assert.throws(() => app.call("api_saveAccess", "x@linecorp.com", ""), /at least one admin/);
  assert.throws(() => app.call("api_saveAccess", "not-an-email", "bambang.ramdhan@linecorp.com"), /Not an email/);
  assert.throws(() => app.call("api_saveAccess", "", "someone.else@linecorp.com"), /remove yourself/);
  const eleven = Array.from({ length: 10 }, (_, i) => `p${i}@linecorp.com`).join(",");
  assert.throws(() => app.call("api_saveAccess", eleven, "bambang.ramdhan@linecorp.com"), /At most 10/);
});

test("the script owner can always save, even when not in the lists", () => {
  const app = installedApp({ email: OWNER });
  assert.doesNotThrow(() => app.call("api_saveAccess", "", "bambang.ramdhan@linecorp.com"));
});

test("operators cannot open or change anything on the admin page", () => {
  const app = installedApp({ properties: { ALLOWED_EMAILS: "op@linecorp.com", ADMIN_EMAILS: "bambang.ramdhan@linecorp.com" } });
  app.setUser("op@linecorp.com");
  for (const [fn, args] of [["api_admin", []], ["api_saveAccess", ["a@linecorp.com", "a@linecorp.com"]], ["api_saveSource", [{}]], ["api_toggleSource", ["x", false]], ["api_deleteSource", ["x"]],
    ["api_saveKeyword", [{}]], ["api_toggleKeyword", ["LINE", false]], ["api_deleteKeyword", ["LINE"]], ["api_archiveOld", []]]) {
    assert.throws(() => app.call(fn, ...args), /Only admins/, fn);
  }
});

test("sources: add, update, pause, delete, and bad input is refused", () => {
  const app = installedApp();
  const count = () => app.call("api_admin").sources.length;
  const n = count();
  app.call("api_saveSource", { media_name: "Test Outlet", kind: "rss", feed_url: "https://test.example.id/rss", media_type: "national" });
  assert.equal(count(), n + 1);
  app.call("api_saveSource", { media_name: "Test Outlet Renamed", kind: "rss", feed_url: "https://test.example.id/rss", media_type: "business" });
  assert.equal(count(), n + 1, "same feed address updates the row");
  let row = app.call("api_admin").sources.find((s) => s.feed_url === "https://test.example.id/rss");
  assert.equal(row.media_name, "Test Outlet Renamed");
  assert.equal(row.is_active, true);
  app.call("api_toggleSource", row.feed_url, false);
  assert.equal(app.call("api_admin").sources.find((s) => s.feed_url === row.feed_url).is_active, false);
  app.call("api_deleteSource", row.feed_url);
  assert.equal(count(), n);
  assert.throws(() => app.call("api_saveSource", { media_name: "X", feed_url: "http://insecure.example/rss" }), /https/);
  assert.throws(() => app.call("api_saveSource", { media_name: "", feed_url: "https://a.id/x" }), /name/);
  assert.throws(() => app.call("api_deleteSource", "https://nope.example/x"), /no longer exists/);
});

test("keywords: add with defaults, rename, pause, delete; duplicates and unknown topics are refused", () => {
  const app = installedApp();
  const find = (t) => app.call("api_admin").keywords.find((k) => k.term === t);
  const topic = app.call("api_admin").topics[0].key;
  app.call("api_saveKeyword", { term: "Zalo", category: "COMPETITOR", company: "Zalo", aliases: "Zalo Pay, ZaloPay", topic: "" });
  const k = find("Zalo");
  assert.deepEqual(k.aliases, ["Zalo Pay", "ZaloPay"]);
  assert.equal(k.scope, "anywhere", "competitors count anywhere by default");
  app.call("api_saveKeyword", { term: "zalo", category: "COMPETITOR", original_term: "Zalo", company: "Zalo", aliases: "", topic: "" });
  assert.ok(find("zalo") && !find("Zalo"), "renamed in place");
  assert.throws(() => app.call("api_saveKeyword", { term: "LINE", category: "LINE" }), /already exists/);
  assert.throws(() => app.call("api_saveKeyword", { term: "Bogus", category: "LINE", topic: "no/such" }), /Unknown topic/);
  assert.throws(() => app.call("api_saveKeyword", { term: "x", category: "LINE" }), /at least 2/);
  assert.doesNotThrow(() => app.call("api_saveKeyword", { term: "Viber Out", category: "COMPETITOR", topic }));
  app.call("api_toggleKeyword", "Viber Out", false);
  assert.equal(find("Viber Out").is_active, false);
  app.call("api_saveKeyword", { term: "Viber Out", category: "COMPETITOR", original_term: "Viber Out", topic });
  assert.equal(find("Viber Out").is_active, false, "editing keeps it paused");
  app.call("api_deleteKeyword", "Viber Out");
  assert.ok(!find("Viber Out"));
});

function ageArticles(app, days, count) {
  const sheet = app.sheets.get("articles");
  const header = sheet.getDataRange().getValues()[0];
  const col = (n) => header.indexOf(n) + 1;
  for (let r = 2; r < 2 + count; r++) {
    const iso = new Date(Date.now() - days * 86400000).toISOString();
    sheet.set(r, col("published_at"), iso); sheet.set(r, col("collected_at"), iso); sheet.set(r, col("body"), "page text");
  }
}

test("archive: old articles move to a yearly tab of a separate spreadsheet, the rest stay, and it is repeatable", () => {
  const app = installedApp();
  ageArticles(app, 120, 10);
  ageArticles(app, 10, 0);
  assert.equal(app.call("api_admin").archive.eligible, 10);
  const r = app.call("api_archiveOld");
  assert.equal(r.moved, 10);
  assert.match(r.url, /spreadsheets\/d\//);
  assert.equal(app.sheets.get("articles").getLastRow() - 1, 98);
  const arch = [...app.archives.values()][0];
  const year = r.years[0];
  const tab = arch.sheets.get("articles_" + year);
  assert.equal(tab.getLastRow() - 1, 10);
  const header = tab.getDataRange().getValues()[0];
  assert.deepEqual(header.slice(0, 3), ["id", "url", "headline"]);
  assert.equal(tab.get(2, header.indexOf("body") + 1), "", "page text is not archived");
  assert.equal(app.call("api_admin").archive.eligible, 0);
  assert.equal(app.call("api_archiveOld").moved, 0);
  ageArticles(app, 130, 3);
  app.call("api_archiveOld");
  assert.equal([...app.archives.values()].length, 1, "the same archive spreadsheet is reused");
});

test("archive keeps unanalysed articles and never loses rows when the archive refuses them", () => {
  const app = installedApp();
  ageArticles(app, 120, 5);
  const sheet = app.sheets.get("articles");
  const header = sheet.getDataRange().getValues()[0];
  sheet.set(2, header.indexOf("analysis_status") + 1, "PENDING");
  assert.equal(app.call("api_archiveOld").moved, 4, "the pending one stays");
  const app2 = installedApp();
  ageArticles(app2, 120, 5);
  app2.ctx.SpreadsheetApp.create = () => ({ getId: () => "bad", getUrl: () => "", getSheetByName: () => null, insertSheet: () => ({ getMaxColumns: () => 99, getMaxRows: () => 999, insertColumnsAfter() {}, getRange: () => ({ setNumberFormat() { return this; }, setValues() { return this; }, setFontWeight() { return this; }, setBackground() { return this; } }), setFrozenRows() {}, getLastRow: () => 0 }) });
  assert.throws(() => app2.call("api_archiveOld"), /did not accept/);
  assert.equal(app2.sheets.get("articles").getLastRow() - 1, 108, "nothing was removed");
});
