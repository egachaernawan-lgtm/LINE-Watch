import test from "node:test";
import assert from "node:assert/strict";
import { installedApp } from "../dev/harness.mjs";
import { fakeClaude, useFixtures } from "../dev/fixtures.mjs";

// fixtures live in dev/fixtures.mjs; the tests below describe what a run over them must do

function newApp({ key = "test-key", llm } = {}) {
  const app = installedApp();
  if (key) app.props.ANTHROPIC_API_KEY = key;
  useFixtures(app, llm);
  return app;
}

function runToEnd(app, maxChunks = 60) {
  let st = app.call("api_startUpdate");
  let chunks = 0;
  while (st.status === "running" && chunks++ < maxChunks) st = app.call("api_runChunk", st.run_id);
  return { st, chunks };
}

const all = (app) => [1, 2].flatMap((page) => app.call("api_articles", { period: "all", page_size: 100, page }).items);
const seedMax = (app) => Math.max(...app.ctx.SEED_ARTICLES.map((a) => a.id)); // the starter articles keep their original ids
const byHeadline = (app, text) => all(app).find((a) => a.headline.includes(text));

// ---------------------------------------------------------------- tests

test("a full update collects, matches, de-duplicates and analyses", () => {
  const app = newApp();
  const { st } = runToEnd(app);
  assert.equal(st.status, "done", st.message);
  const c = st.counters;
  assert.deepEqual([c.sources, c.source_errors, c.found], [3, 1, 10]);
  assert.deepEqual([c.old, c.foreign, c.queued, c.matched, c.inserted, c.duplicates], [1, 2, 7, 5, 4, 1]);
  assert.deepEqual([c.analyzed, c.failed], [4, 0]);
  assert.equal(st.percent, 100);
  assert.match(st.message, /4 new articles, 1 duplicate, 4 analysed/);

  const pay = byHeadline(app, "LINE Pay luncurkan");
  assert.deepEqual([pay.category, pay.analysis_basis, pay.source_kind, pay.sentiment, pay.media_name], ["LINE", "full", "rss", "POSITIVE", "Example ID"]);
  assert.equal(pay.topic, "Business/Earnings", "the model's judged topic replaces a specific keyword topic");
  assert.deepEqual(pay.summary, ["Ringkasan: LINE Pay luncurkan fitur baru"]);

  const mma = byHeadline(app, "Voting MMA");
  assert.equal(mma.keyword_trigger, "LINE MUSIC", "a passing mention found in the page text is collected");
  assert.equal(mma.topic, "Service/LINE MUSIC", "a non-judged model topic does not override the keyword's topic");

  const wa = byHeadline(app, "WhatsApp rilis");
  assert.deepEqual([wa.category, wa.topic], ["COMPETITOR", "Competitor/WhatsApp"]);
  assert.ok(!app.requests.some((r) => r.url === "https://feed.example.id/wa"), "feed text was long enough: no page download");

  const gn = byHeadline(app, "LINE Webtoon hadirkan");
  assert.deepEqual([gn.analysis_basis, gn.source_kind, gn.media_name, gn.headline, gn.duplicate_count], ["headline", "google_news", "Kompas.com", "LINE Webtoon hadirkan komik baru", 1]);
  assert.match(gn.url, /^https:\/\/news\.google\.com\/rss\/articles\/AAA/, "Google News items keep the Google News link");

  assert.equal(byHeadline(app, "LINE story asing"), undefined, "foreign domain dropped");
  assert.equal(byHeadline(app, "LINE lama"), undefined, "old item dropped");
  assert.equal(byHeadline(app, "olahraga"), undefined, "no keyword, not stored");
  assert.equal(all(app).length, 108 + 4);
});

test("bookkeeping: queue cleared, seen remembered, sources updated, last update set, trigger removed", () => {
  const app = newApp();
  runToEnd(app);
  assert.equal(app.sheets.get("queue").getLastRow(), 1, "queue emptied");
  assert.ok(app.sheets.get("seen").getLastRow() > 1);
  const sources = app.sheets.get("sources").getDataRange().getValues();
  const col = (n) => sources[0].indexOf(n);
  const dead = sources.find((r) => r[0] === "Dead Feed");
  assert.match(dead[col("last_error")], /DNS error/);
  assert.equal(sources.find((r) => r[0] === "Example ID")[col("last_error")], "");
  assert.ok(sources.find((r) => r[0] === "Example ID")[col("last_polled_at")]);
  assert.ok(app.call("api_bootstrap").meta.last_update_at);
  assert.equal(app.triggers.length, 0);
  assert.equal(app.call("api_runStatus").status, "done");
});

test("a second update right after the first finds nothing new and re-fetches nothing", () => {
  const app = newApp();
  runToEnd(app);
  const before = app.requests.length;
  const { st } = runToEnd(app);
  assert.equal(st.status, "done");
  assert.deepEqual([st.counters.inserted, st.counters.duplicates, st.counters.queued], [0, 0, 0]);
  const pageFetches = app.requests.slice(before).filter((r) => r.url.startsWith("https://feed.example.id/") && !r.url.endsWith(".xml"));
  assert.equal(pageFetches.length, 0, "articles and non-matching items are remembered");
  assert.equal(all(app).length, 112);
});

test("work is split into chunks, resumes where it stopped, and a backup trigger carries it on", () => {
  const app = newApp();
  app.ctx.CHUNK_BUDGET_MS = 0; // every chunk does exactly one step
  let st = app.call("api_startUpdate");
  assert.equal(app.triggers.length, 1, "backup trigger scheduled at the start");
  const stages = [];
  let chunks = 0;
  while (st.status === "running" && chunks++ < 60) {
    st = app.call("api_runChunk", st.run_id);
    stages.push(st.stage);
  }
  assert.equal(st.status, "done", st.message);
  assert.ok(chunks >= 3, `expected one step per chunk, got ${chunks} chunks`);
  assert.deepEqual([...new Set(stages)].filter((s) => s !== "done"), ["enrich", "analyze"]);
  assert.equal(st.counters.inserted, 4);
  assert.equal(all(app).length, 112);
  assert.equal(app.triggers.length, 0, "backup trigger removed when the run finishes");
});

test("the backup trigger target continues the active run and ignores idle time", () => {
  const app = newApp();
  app.ctx.continueRun_(); // nothing active: no-op
  assert.equal(app.call("api_runStatus").status, "none");
  app.ctx.CHUNK_BUDGET_MS = 0;
  app.call("api_startUpdate");
  for (let i = 0; i < 40 && app.call("api_runStatus").status === "running"; i++) app.ctx.continueRun_();
  assert.equal(app.call("api_runStatus").status, "done");
  assert.equal(all(app).length, 112);
});

test("only one run at a time: a second start returns the active run; a held lock does no work", () => {
  const app = newApp();
  const a = app.call("api_startUpdate");
  const b = app.call("api_startUpdate");
  assert.equal(a.run_id, b.run_id);
  app.lock.held = true;
  const busy = app.call("api_runChunk", a.run_id);
  assert.equal(busy.status, "running");
  assert.equal(app.requests.length, 0, "no work while another chunk holds the lock");
  app.lock.held = false;
  assert.equal(runToEnd(app).st.status, "done");
});

test("a run that stopped responding is replaced by a new one", () => {
  const app = newApp();
  const a = app.call("api_startUpdate");
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60000;
  try {
    const b = app.call("api_startUpdate");
    assert.notEqual(a.run_id, b.run_id);
    assert.equal(b.status, "running");
  } finally { Date.now = realNow; }
  const runs = app.sheets.get("runs").getDataRange().getValues();
  assert.deepEqual(runs.slice(1).map((r) => r[3]), ["failed", "running"]);
});

test("without an Anthropic key articles are collected but stay pending, with a clear message", () => {
  const app = newApp({ key: "" });
  const { st } = runToEnd(app);
  assert.equal(st.status, "done");
  assert.equal(st.counters.inserted, 4);
  assert.equal(st.counters.analyzed, 0);
  assert.match(st.message, /ANTHROPIC_API_KEY is not set/);
  assert.equal(byHeadline(app, "LINE Pay luncurkan").sentiment, "");
});

test("exhausted credit stops analysis without burning attempts, and a later update finishes the job", () => {
  let broke = true;
  const app = newApp({ llm: (req) => (broke ? { code: 400, text: JSON.stringify({ error: { message: "Your credit balance is too low to access the Anthropic API." } }) } : fakeClaude(req)) });
  const first = runToEnd(app).st;
  assert.equal(first.status, "done");
  assert.match(first.message, /credit balance is too low/i);
  assert.equal(first.counters.analyzed, 0);
  const attempts = app.sheets.get("articles").getDataRange().getValues().slice(1).map((r) => r[24]).filter(Boolean);
  assert.ok(attempts.every((a) => a === "0"), "credit problems are not the articles' fault");
  broke = false;
  const second = runToEnd(app).st;
  assert.equal(second.counters.analyzed, 4);
  assert.equal(byHeadline(app, "LINE Pay luncurkan").sentiment, "POSITIVE");
});

test("a rate limit is retried after a pause and then succeeds", () => {
  let calls = 0;
  const app = newApp({ llm: (req) => (calls++ < 1 ? { code: 429, text: JSON.stringify({ error: { message: "rate limited" } }) } : fakeClaude(req)) });
  const { st } = runToEnd(app);
  assert.equal(st.counters.analyzed, 4);
  assert.ok(app.sleeps.length > 0, "waited before retrying");
});

test("unreadable answers count as attempts and the article is given up on after three", () => {
  const app = newApp({ llm: () => ({ code: 200, text: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "not json" }] }) }) });
  runToEnd(app);
  const status = () => app.sheets.get("articles").getDataRange().getValues().slice(1).filter((r) => Number(r[0]) > seedMax(app)).map((r) => r[11]);
  assert.ok(status().every((s) => s === "PENDING"), "still pending after one failed attempt");
  runToEnd(app);
  runToEnd(app);
  assert.ok(status().every((s) => s === "FAILED"), "given up after MAX_ATTEMPTS");
  const calls = app.requests.filter((r) => r.url.startsWith("https://api.anthropic.com/")).length;
  runToEnd(app);
  assert.equal(app.requests.filter((r) => r.url.startsWith("https://api.anthropic.com/")).length, calls, "no further attempts");
});

test("LINE coverage is analysed before other categories when time or quota is short", () => {
  const app = newApp();
  app.ctx.LLM_BATCH = 1; app.ctx.LLM_PARALLEL = 1; // one article per step
  app.ctx.CHUNK_BUDGET_MS = 0;
  let st = app.call("api_startUpdate");
  while (app.call("api_runStatus").stage !== "analyze") st = app.call("api_runChunk", st.run_id);
  st = app.call("api_runChunk", st.run_id); // exactly one analysis step
  const done = all(app).filter((a) => a.id > seedMax(app) && a.sentiment).map((a) => a.category);
  assert.deepEqual(done, ["LINE"]);
});

test("cancel: admins only; the run stops and keeps what it collected", () => {
  const app = newApp();
  const a = app.call("api_startUpdate");
  app.setUser("wulandari.fajarriani@linecorp.com");
  app.props.ALLOWED_EMAILS += ",operator@linecorp.com";
  app.setUser("operator@linecorp.com");
  assert.throws(() => app.call("api_cancelRun", a.run_id), /Only admins/);
  app.setUser("wulandari.fajarriani@linecorp.com");
  assert.equal(app.call("api_cancelRun", a.run_id).status, "cancelled");
  assert.equal(app.call("api_runChunk", a.run_id).status, "cancelled", "a cancelled run does no more work");
  assert.equal(app.requests.length, 0);
});

test("access: strangers cannot start or drive an update", () => {
  const app = newApp();
  app.setUser("stranger@example.com");
  assert.throws(() => app.call("api_startUpdate"), /No access/);
  assert.throws(() => app.call("api_runChunk", "r1"), /No access/);
  assert.throws(() => app.call("api_runStatus"), /No access/);
});

test("an unexpected error ends the run as failed with the reason, and clears the trigger", () => {
  const app = newApp();
  // a broken feed is handled per feed, so break the Sheet itself
  const st0 = app.call("api_startUpdate");
  app.sheets.delete("queue");
  const st = app.call("api_runChunk", st0.run_id);
  assert.equal(st.status, "failed");
  assert.match(st.message, /queue/);
  assert.equal(app.triggers.length, 0);
});
