import test from "node:test";
import assert from "node:assert/strict";
import { clone, createApp } from "../dev/harness.mjs";

const { ctx } = createApp();
const topics = clone(ctx.SEED.topics).map((t) => ({ ...t, is_active: true }));
const topicsByKey = Object.fromEntries(topics.map((t) => [t.key, t]));

test("the system prompt carries the rules and the LINE topic list only", () => {
  const system = ctx.analysisSystem_(topics);
  assert.match(system, /passing mention of any LINE brand or service still counts as relevant/);
  assert.match(system, /HEADLINE ONLY/);
  assert.ok(system.includes("- Service/LINE Bank: Incl. LINE BK and LINE Bank by Hana Bank"));
  assert.ok(system.includes("- Business/Earnings"));
  assert.ok(!system.includes("Competitor/WhatsApp"), "external topics come from keywords, not from the model");
});

test("the prompt marks headline-only articles and caps article text", () => {
  const p = ctx.batchPrompt_([
    { id: 7, category: "LINE", keyword: "LINE Pay", media: "Kompas.com", headline: "H1", body: "snippet", basis: "headline" },
    { id: 8, category: "COMPETITOR", keyword: "WhatsApp", media: "Tempo", headline: "H2", body: "x".repeat(9000), basis: "full" },
  ]);
  assert.match(p, /=== ARTICLE id=7 ===\nMonitoring category: LINE\nMatched keyword: LINE Pay\nMedia: Kompas.com\nEvidence: HEADLINE ONLY\nHeadline: H1\n\nSnippet:\nsnippet/);
  assert.match(p, /Evidence: full article/);
  assert.ok(p.length < 9000, "body is cut to BODY_CHARS_PER_ARTICLE");
});

test("the request never sends sampling parameters and asks for schema-checked JSON", () => {
  const body = clone(ctx.claudeBody_([{ id: 1, category: "LINE", keyword: "k", media: "m", headline: "h", body: "b", basis: "full" }], "SYS", "claude-haiku-5-5", "low"));
  for (const k of ["temperature", "top_p", "top_k"]) assert.ok(!(k in body));
  assert.deepEqual([body.model, body.system, body.output_config.effort, body.output_config.format.type], ["claude-haiku-5-5", "SYS", "low", "json_schema"]);
  assert.deepEqual(body.output_config.format.schema.properties.results.items.required.sort(),
    ["business_impact", "id", "importance", "is_relevant", "recommended_action", "sentiment", "summary", "topic"].sort());
});

test("answers are read safely", () => {
  const ok = (results) => ({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify({ results }) }] });
  const good = clone(ctx.parseClaude_(ok([{ id: 1, summary: [" a ", "", "b", "c", "d"] }, { id: 99, summary: [] }]), [1, 2]));
  assert.deepEqual(Object.keys(good.results), ["1"], "unknown ids are ignored");
  assert.deepEqual(good.results[1].summary, ["a", "b", "c"], "trimmed, blanks dropped, at most 3");
  assert.equal(clone(ctx.parseClaude_({ stop_reason: "refusal", content: [] }, [1])).error.kind, "refusal");
  assert.equal(clone(ctx.parseClaude_({ stop_reason: "max_tokens", content: [] }, [1])).error.kind, "truncated");
  assert.equal(clone(ctx.parseClaude_({ stop_reason: "end_turn", content: [{ type: "text", text: "{oops" }] }, [1])).error.kind, "bad_output");
});

test("HTTP errors are classified", () => {
  const k = (code, text = "") => ctx.claudeErrorKind_(code, text);
  assert.deepEqual([k(401), k(403), k(402), k(429), k(500), k(529), k(400)], ["auth", "auth", "credit", "rate", "server", "server", "request"]);
  assert.equal(k(400, "Your credit balance is too low to access the API"), "credit");
});

test("topic rule: the model replaces a General or missing keyword topic, or picks a judged one; nothing outside LINE", () => {
  const r = (article, chosen) => ctx.refineTopic_(article, chosen, topicsByKey);
  assert.equal(r({ category: "LINE", topic: "Business/General" }, "Service/LINE Bank"), "Service/LINE Bank");
  assert.equal(r({ category: "LINE", topic: "" }, "Service/LINE Bank"), "Service/LINE Bank");
  assert.equal(r({ category: "LINE", topic: "Service/LINE Pay" }, "Business/Earnings"), "Business/Earnings", "judged topics win");
  assert.equal(r({ category: "LINE", topic: "Service/LINE Pay" }, "Service/LINE Bank"), "Service/LINE Pay", "a specific keyword topic stays");
  assert.equal(r({ category: "COMPETITOR", topic: "Competitor/WhatsApp" }, "Business/Earnings"), "Competitor/WhatsApp");
  assert.equal(r({ category: "LINE", topic: "Service/LINE Pay" }, "Made/Up"), "Service/LINE Pay");
  assert.equal(r({ category: "LINE", topic: "Service/LINE Pay" }, ""), "Service/LINE Pay");
});
