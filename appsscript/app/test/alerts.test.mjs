import test from "node:test";
import assert from "node:assert/strict";
import { installedApp, clone } from "../dev/harness.mjs";

const NOW = Date.parse("2026-12-01T10:00:00Z");
const art = (o) => ({ id: 1, category: "LINE", sentiment: "NEGATIVE", importance: "HIGH", recommended_action: "MONITOR", company: "LINE", topic: "x", headline: "H", keyword_trigger: "LINE", analysis_status: "DONE", collected_at: new Date(NOW - 3600000).toISOString(), media_name: "M", url: "https://a.id", ...o });
const rule = (o) => ({ id: "r1", name: "R", category: "LINE", sentiment: "NEGATIVE", importance: "", action: "", company: "", topic: "", keyword: "", min_count: 1, window_hours: 24, ...o });

test("a rule fires on fresh matches inside its window, and only once per article", () => {
  const { ctx } = installedApp();
  const e = (rules, arts, notified = {}) => clone(ctx.evaluateAlerts_(rules, arts, notified, NOW));
  assert.equal(e([rule()], [art({})]).length, 1);
  assert.equal(e([rule()], [art({ sentiment: "POSITIVE" })]).length, 0, "wrong sentiment");
  assert.equal(e([rule()], [art({ collected_at: new Date(NOW - 30 * 3600000).toISOString() })]).length, 0, "outside the window");
  assert.equal(e([rule()], [art({ analysis_status: "PENDING" })]).length, 0, "not analysed yet");
  assert.equal(e([rule()], [art({})], { r1: { 1: true } }).length, 0, "already announced");
  const f = e([rule({ min_count: 2 })], [art({ id: 1 }), art({ id: 2 })], { r1: { 1: true } });
  assert.equal(f.length, 1);
  assert.deepEqual(f[0].fresh.map((a) => a.id), [2]);
  assert.equal(e([rule({ min_count: 3 })], [art({ id: 1 }), art({ id: 2 })]).length, 0, "below the threshold");
});

test("rules are validated: filters, ranges, and a readable name", () => {
  const { ctx } = installedApp();
  const v = (x) => clone(ctx.validateRule_(x));
  assert.equal(v({ category: "LINE", sentiment: "NEGATIVE", min_count: 1, window_hours: 24 }).name, "Negative LINE coverage");
  assert.throws(() => v({ min_count: 1, window_hours: 24 }), /at least one filter/);
  assert.throws(() => v({ category: "LINE", min_count: 0, window_hours: 24 }), /between 1 and 50/);
  assert.throws(() => v({ category: "LINE", min_count: 1, window_hours: 500 }), /7 days/);
  assert.throws(() => v({ category: "BOGUS", min_count: 1, window_hours: 24 }), /Unknown category/);
});

test("setup writes the three starting rules once", () => {
  const app = installedApp();
  const view = app.call("api_alerts");
  assert.equal(view.rules.length, 3);
  assert.equal(view.can_edit, true);
  app.call("setup");
  assert.equal(app.call("api_alerts").rules.length, 3);
});

test("only admins change alerts; operators can read them", () => {
  const app = installedApp({ properties: { ALLOWED_EMAILS: "op@linecorp.com", ADMIN_EMAILS: "bambang.ramdhan@linecorp.com" } });
  app.call("setup");
  app.setUser("op@linecorp.com");
  assert.equal(app.call("api_alerts").can_edit, false);
  assert.throws(() => app.call("api_saveAlert", { category: "LINE", min_count: 1, window_hours: 24 }), /Only admins/);
  assert.throws(() => app.call("api_toggleAlert", "a_default1", false), /Only admins/);
  assert.throws(() => app.call("api_deleteAlert", "a_default1"), /Only admins/);
});

test("admins create, pause, edit and delete a rule", () => {
  const app = installedApp();
  const saved = app.call("api_saveAlert", { name: "Grab watch", company: "Grab", min_count: 2, window_hours: 48 });
  assert.match(saved.id, /^a\d+/);
  assert.equal(saved.enabled, true);
  let rules = app.call("api_alerts").rules;
  assert.equal(rules.length, 4);
  app.call("api_toggleAlert", saved.id, false);
  assert.equal(app.call("api_alerts").rules.find((r) => r.id === saved.id).enabled, false);
  app.call("api_saveAlert", { id: saved.id, name: "Grab watch 2", company: "Grab", min_count: 3, window_hours: 48 });
  const edited = app.call("api_alerts").rules.find((r) => r.id === saved.id);
  assert.equal(edited.name, "Grab watch 2");
  assert.equal(edited.min_count, 3);
  assert.equal(edited.enabled, false, "editing keeps it paused");
  app.call("api_deleteAlert", saved.id);
  assert.equal(app.call("api_alerts").rules.length, 3);
  assert.throws(() => app.call("api_deleteAlert", saved.id), /no longer exists/);
});

test("the preview says how many articles a rule would have caught", () => {
  const app = installedApp();
  const p = app.call("api_alertPreview", { category: "COMPETITOR", min_count: 1, window_hours: 24 });
  assert.ok(p.matches_30d > 0 && p.sample.length > 0);
});

test("runAlerts_ emails the admins, logs it, and does not repeat; a failed email is retried", () => {
  const app = installedApp();
  app.ctx.__now = Date.now();
  const sheet = app.sheets.get("articles");
  const header = sheet.getDataRange().getValues()[0];
  // make the newest article a fresh, analysed, negative LINE article
  const row = 2;
  const set = (col, v) => sheet.set(row, header.indexOf(col) + 1, v);
  set("category", "LINE"); set("sentiment", "NEGATIVE"); set("importance", "HIGH"); set("analysis_status", "DONE"); set("is_relevant", "TRUE"); set("collected_at", new Date().toISOString());
  app.state.mailError = "Service invoked too many times";
  let r = app.call("runAlerts_");
  assert.ok(r.fired >= 1);
  assert.equal(r.emailed, 0);
  assert.match(r.error, /too many/);
  assert.equal(app.mails.length, 0);
  app.state.mailError = "";
  r = app.call("runAlerts_");
  assert.ok(r.emailed >= 1, "the failed alert is sent now");
  assert.match(app.mails[0].to, /bambang\.ramdhan@linecorp\.com/);
  assert.match(app.mails[0].subject, /^\[LINE WATCH\] Alert:/);
  assert.ok(!app.mails[0].htmlBody.includes("<script"));
  const sent = app.mails.length;
  r = app.call("runAlerts_");
  assert.equal(r.fired, 0);
  assert.equal(app.mails.length, sent, "announced once");
  assert.ok(app.call("api_alerts").recent.length >= 2);
});
