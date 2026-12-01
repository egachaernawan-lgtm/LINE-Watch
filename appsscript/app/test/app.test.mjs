import test from "node:test";
import assert from "node:assert/strict";
import { clone, createApp, installedApp } from "../dev/harness.mjs";

const rows = (app, tab) => app.sheets.get(tab).getLastRow() - 1;

test("setup creates every tab with its header and loads the library once", () => {
  const app = createApp();
  app.call("setup");
  const cols = clone(app.ctx.TAB_COLUMNS);
  for (const tab of Object.keys(cols)) assert.deepEqual(app.sheets.get(tab).getDataRange().getValues()[0].slice(0, cols[tab].length), cols[tab], tab);
  assert.equal(rows(app, "topics"), 63);
  assert.equal(rows(app, "keywords"), 78);
  assert.equal(rows(app, "sources"), 37);
  app.call("setup");
  assert.equal(rows(app, "topics"), 63, "second run adds nothing");
  assert.match(app.props.ADMIN_EMAILS, /bambang\.ramdhan@linecorp\.com/);
});

test("seedArticles loads the starter articles once", () => {
  const app = installedApp();
  assert.equal(rows(app, "articles"), 108);
  app.call("seedArticles");
  assert.equal(rows(app, "articles"), 108);
});

test("every seeded keyword points at a real topic and every article has a topic", () => {
  const app = installedApp();
  const keys = new Set(app.ctx.SEED.topics.map((t) => t.key));
  assert.ok(app.ctx.SEED.keywords.every((k) => keys.has(k.topic)));
  assert.ok(app.ctx.SEED_ARTICLES.every((a) => keys.has(a.topic)));
});

test("articles: default 7-day window counts back from the newest article, so a stale Sheet is not empty", () => {
  const app = installedApp();
  const r = app.call("api_articles", {});
  assert.ok(r.total > 0 && r.items.length > 0);
  const all = app.call("api_articles", { period: "all", page_size: 100 });
  assert.equal(all.total, 108);
  assert.ok(r.total < all.total, "the 7-day window excludes older articles");
  const times = all.items.map((a) => Date.parse(a.published_at || a.collected_at));
  assert.deepEqual(times, [...times].sort((a, b) => b - a), "newest first");
});

test("articles: filters, search, topic and paging", () => {
  const app = installedApp();
  const base = { period: "all", page_size: 100 };
  const line = app.call("api_articles", { ...base, category: "LINE" });
  assert.ok(line.items.every((a) => a.category === "LINE"));
  const neg = app.call("api_articles", { ...base, sentiment: "NEGATIVE" });
  assert.ok(neg.total > 0 && neg.items.every((a) => a.sentiment === "NEGATIVE"));
  const search = app.call("api_articles", { ...base, q: "whatsapp" });
  assert.ok(search.total > 0 && search.items.every((a) => JSON.stringify(a).toLowerCase().includes("whatsapp")));
  const topic = search.items[0].topic;
  const byTopic = app.call("api_articles", { ...base, topic });
  assert.ok(byTopic.total > 0 && byTopic.items.every((a) => a.topic === topic));
  const p1 = app.call("api_articles", { period: "all", page: 1, page_size: 10 });
  const p2 = app.call("api_articles", { period: "all", page: 2, page_size: 10 });
  assert.equal(p1.items.length, 10);
  assert.ok(p1.items.every((a) => !p2.items.some((b) => b.id === a.id)));
  assert.ok(!("body" in p1.items[0]), "the list never carries article text");
});

test("irrelevant articles are hidden", () => {
  const app = installedApp();
  const sh = app.sheets.get("articles");
  const col = app.ctx.TAB_COLUMNS.articles.indexOf("is_relevant") + 1;
  sh.set(2, col, "FALSE");
  assert.equal(app.call("api_articles", { period: "all", page_size: 100 }).total, 107);
});

test("overview numbers add up", () => {
  const app = installedApp();
  const o = app.call("api_overview", "all");
  assert.equal(o.total, 108);
  assert.equal(o.by_category.reduce((s, c) => s + c.count, 0), o.total);
  assert.equal(o.daily.reduce((s, d) => s + d.total, 0), o.total);
  assert.equal(o.line_total, o.by_category.find((c) => c.label === "LINE")?.count ?? 0);
  assert.equal(o.negative_line, app.call("api_articles", { period: "all", category: "LINE", sentiment: "NEGATIVE" }).total);
  assert.equal(o.headline_only, 0);
  assert.ok(o.top_media.length <= 10);
});

test("headline-only analysis is counted and flagged", () => {
  const app = installedApp();
  const sh = app.sheets.get("articles");
  sh.set(2, app.ctx.TAB_COLUMNS.articles.indexOf("analysis_basis") + 1, "headline");
  assert.equal(app.call("api_overview", "all").headline_only, 1);
  const flagged = app.call("api_articles", { period: "all", page_size: 100 }).items.filter((a) => a.analysis_basis === "headline");
  assert.equal(flagged.length, 1);
});

test("library has all topics, keywords and counts", () => {
  const app = installedApp();
  const lib = app.call("api_library");
  assert.deepEqual(lib.groups.map((g) => g.name), ["Business", "Tech", "Service", "Leadership", "Competitor", "Industry"]);
  const topics = lib.groups.flatMap((g) => g.topics);
  assert.equal(topics.length, 63);
  assert.equal(topics.reduce((s, t) => s + t.articles_total, 0), 108);
  const bank = topics.find((t) => t.key === "Service/LINE Bank");
  assert.ok(bank.keywords.some((k) => k.aliases.includes("LINE Bank by Hana Bank")));
  assert.equal(topics.find((t) => t.key === "Competitor/WhatsApp").report_cap, 5);
  assert.equal(topics.find((t) => t.key === "Business/Earnings").judged, true);
});

test("access: only the allow-list may call the API; the owner is always admin", () => {
  const app = installedApp({ email: "stranger@example.com" });
  assert.throws(() => app.call("api_articles", {}), /No access/);
  assert.throws(() => app.call("api_library"), /No access/);
  assert.throws(() => app.call("api_bootstrap"), /No access/);
  app.setUser("wulandari.fajarriani@linecorp.com");
  assert.equal(app.call("api_bootstrap").user.isAdmin, true);
  app.props.ALLOWED_EMAILS += ",operator@linecorp.com";
  app.setUser("Operator@LINECORP.com");
  const b = app.call("api_bootstrap");
  assert.equal(b.user.isAdmin, false);
  assert.equal(b.meta.article_count, 108);
  app.setUser("ega.chaernawan@linecorp.com");
  assert.equal(app.call("api_bootstrap").user.isAdmin, true);
  app.setUser("");
  assert.throws(() => app.call("api_overview", "7"), /No access/);
});

test("the page: allowed users get the app, others a no-access page that escapes the email", () => {
  const app = installedApp();
  const page = app.call("doGet").getContent();
  assert.match(page, /window\.BOOT = \{"email":"bambang/);
  assert.ok(page.includes("api_bootstrap") && !page.includes("<?!="), "templates fully expanded");
  app.setUser("<script>alert(1)</script>@x.com");
  const denied = app.call("doGet").getContent();
  assert.ok(!denied.includes("<script>alert(1)"), "email is escaped");
  assert.match(denied, /No access to LINE Watch/);
});

test("cell conversion tolerates dates, blanks and bad JSON", () => {
  const app = createApp();
  const { rowsToObjects_, toArticle_, parseJsonList_ } = app.ctx;
  const objs = clone(rowsToObjects_([["id", "published_at", "summary"], [7, new Date("2026-11-02T04:00:00Z"), "not json"], ["", "", ""]]));
  assert.equal(objs.length, 1, "blank row skipped");
  assert.equal(objs[0].published_at, "2026-11-02T04:00:00.000Z");
  assert.deepEqual(clone(parseJsonList_("not json")), ["not json"]);
  assert.deepEqual(clone(parseJsonList_("")), []);
  assert.equal(toArticle_({ id: "12", is_relevant: "", duplicate_count: "" }).is_relevant, true);
});

test("setup reports the tabs it created, so a re-run after an upgrade shows the new ones", () => {
  const app = createApp();
  app.call("setup");
  assert.match(app.toasts.at(-1), /new tabs: articles, sources, keywords, topics, runs, settings, queue, seen, alert_rules, alerts, narratives/);
  app.call("setup");
  assert.match(app.toasts.at(-1), /new tabs: none/);
  app.sheets.delete("queue");
  app.sheets.delete("seen");
  app.call("setup");
  assert.match(app.toasts.at(-1), /new tabs: queue, seen/);
  assert.deepEqual([...app.sheets.keys()].sort(), ["alert_rules", "alerts", "articles", "keywords", "narratives", "queue", "runs", "seen", "settings", "sources", "topics"]);
});
