import test from "node:test";
import assert from "node:assert/strict";
import { installedApp, clone } from "../dev/harness.mjs";

const reply = (obj) => ({ text: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(obj) }] }) });

test("parseNarratives_ keeps valid groups only: known ids, no repeats, at least two articles", () => {
  const { ctx } = installedApp();
  const msg = { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ narratives: [
    { name: "Story A", summary: "A.", key_phrases: ["x", "y"], article_ids: [1, 2, 99] },
    { name: "Story B", summary: "B.", key_phrases: [], article_ids: [2, 3] },
    { name: "Story C", summary: "C.", key_phrases: [], article_ids: [3, 4] },
    { name: "", summary: "", key_phrases: [], article_ids: [5, 6] },
  ] }) }] };
  const r = clone(ctx.parseNarratives_(msg, [1, 2, 3, 4, 5, 6]));
  assert.deepEqual(r.narratives.map((n) => n.name), ["Story A", "Story C"]);
  assert.deepEqual(r.narratives[0].article_ids, [1, 2]);
  assert.deepEqual(r.narratives[1].article_ids, [3, 4], "an id freed by a dropped group can be used again");
  assert.equal(clone(ctx.parseNarratives_({ stop_reason: "refusal" }, [])).error.kind, "refusal");
});

test("refresh stores Claude's stories and the page shows them with live numbers", () => {
  const app = installedApp({ properties: { ANTHROPIC_API_KEY: "k" } });
  app.setHttp((req) => {
    const ids = [...JSON.parse(req.payload).messages[0].content.matchAll(/id=(\d+) \|/g)].map((m) => Number(m[1]));
    assert.ok(ids.length >= 4 && ids.length <= 100);
    return reply({ narratives: [{ name: "Big story", summary: "It happened.", key_phrases: ["one"], article_ids: ids.slice(0, 3) }, { name: "Small", summary: "s", key_phrases: [], article_ids: ids.slice(3, 5) }] });
  });
  const v = app.call("api_refreshNarratives");
  assert.equal(v.items.length, 2);
  assert.equal(v.items[0].name, "Big story");
  assert.equal(v.items[0].count, 3);
  assert.ok(v.items[0].outlets.length > 0);
  assert.equal(v.items[0].tone.POSITIVE + v.items[0].tone.NEUTRAL + v.items[0].tone.NEGATIVE, 3);
  assert.equal(app.call("api_narratives").items.length, 2, "stored in the Sheet");
  const second = app.call("api_refreshNarratives");
  assert.equal(second.items.length, 2, "a refresh replaces the old stories");
});

test("the feed can be filtered to one narrative", () => {
  const app = installedApp({ properties: { ANTHROPIC_API_KEY: "k" } });
  app.setHttp((req) => {
    const ids = [...JSON.parse(req.payload).messages[0].content.matchAll(/id=(\d+) \|/g)].map((m) => Number(m[1]));
    return reply({ narratives: [{ name: "Only", summary: "s", key_phrases: [], article_ids: ids.slice(0, 3) }] });
  });
  const v = app.call("api_refreshNarratives");
  const r = app.call("api_articles", { narrative: v.items[0].id });
  assert.equal(r.total, 3);
  assert.equal(r.narrative_name, "Only");
  assert.equal(app.call("api_articles", { narrative: "nope" }).total, 0);
});

test("refresh explains problems instead of failing silently", () => {
  const noKey = installedApp();
  assert.throws(() => noKey.call("api_refreshNarratives"), /ANTHROPIC_API_KEY/);
  const app = installedApp({ properties: { ANTHROPIC_API_KEY: "k" } });
  app.setHttp(() => ({ code: 400, text: JSON.stringify({ error: { message: "credit balance is too low" } }) }));
  assert.throws(() => app.call("api_refreshNarratives"), /credit/i);
  const empty = installedApp({ properties: { ANTHROPIC_API_KEY: "k" } });
  const sheet = empty.sheets.get("articles");
  for (let r = 2; r <= 200; r++) for (let c = 1; c <= 25; c++) sheet.set(r, c, "");
  assert.throws(() => empty.call("api_refreshNarratives"), /Not enough analysed articles/);
});

test("narratives need the allow-list", () => {
  const app = installedApp({ email: "stranger@example.com" });
  assert.throws(() => app.call("api_narratives"));
  assert.throws(() => app.call("api_refreshNarratives"));
});
