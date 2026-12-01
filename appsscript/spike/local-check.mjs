// Runs the pure helpers of Spike.gs in Node against the real feeds and Google News.
// Verifies the port (parsing, Google News decoding) before pasting into Apps Script.
// Usage: node appsscript/spike/local-check.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const ctx = vm.createContext({ console, encodeURIComponent, JSON, Number, String, Object, Array, RegExp, Math });
vm.runInContext(readFileSync(join(here, "Spike.gs"), "utf8"), ctx, { filename: "Spike.gs" });
const S = vm.runInContext("({SPIKE, parseRss_, matchesKeywords_, pickGn_, stripHtml_, gnArticleId_, gnParamsUrl_, parseGnParams_, buildBatchBody_, parseBatchResponse_, buildAnthropicBody_, geminiSchema_, jsonSchema_, resultsById_})", ctx);

const get = async (url, opts = {}) => {
  const r = await fetch(url, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (compatible; Google-Apps-Script)" }, ...opts });
  return { ok: r.ok, code: r.status, text: await r.text() };
};
let failures = 0;
const check = (name, pass, detail = "") => {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

// 1. feeds parse
let gnItems = [];
let directItems = [];
for (const feed of S.SPIKE.feeds) {
  const t0 = Date.now();
  const res = await get(feed.url);
  const items = res.ok ? S.parseRss_(res.text) : [];
  check(`feed ${feed.name}`, items.length > 0, `${items.length} items, ${Date.now() - t0} ms`);
  items.forEach((it) => Object.assign(it, { feed: feed.name, gn: !!feed.gn }));
  (feed.gn ? gnItems : directItems).push(...items);
}

// 2. Google News decode: params page + one batchexecute for all
const picked = S.pickGn_(gnItems, 8);
const ready = [];
for (const [i, it] of picked.entries()) {
  const id = S.gnArticleId_(it.link);
  const page = await get(S.gnParamsUrl_(id));
  const params = page.ok ? S.parseGnParams_(page.text) : null;
  check(`gn params ${i}`, !!params, params ? "" : `HTTP ${page.code}`);
  if (params) ready.push({ i, id, ts: params.ts, sg: params.sg });
}
let decoded = {};
if (ready.length) {
  const res = await get("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "Mozilla/5.0 (compatible; Google-Apps-Script)" },
    body: S.buildBatchBody_(ready),
  });
  check("batchexecute", res.ok, `HTTP ${res.code}`);
  if (res.ok) decoded = S.parseBatchResponse_(res.text);
}
let okCount = 0;
for (const r of ready) {
  const url = decoded[String(r.i)];
  const good = !!url && !/news\.google\.com/.test(url);
  if (good) okCount++;
  console.log(`      ${good ? url : "NO URL"}  <-  ${picked[r.i].title.slice(0, 55)}`);
}
check("decode success rate >= 80%", picked.length > 0 && okCount / picked.length >= 0.8, `${okCount}/${picked.length}`);

// 3. page text extraction on two decoded pages
for (const url of Object.values(decoded).slice(0, 2)) {
  const page = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; Google-Apps-Script)" } });
  const text = S.stripHtml_(await page.text());
  check(`page text ${new URL(url).hostname}`, text.length >= 200, `${text.length} chars`);
}

// 4. LLM request shapes
const body = S.buildAnthropicBody_([{ feed: "x", title: "t", text: "a".repeat(300) }], S.SPIKE.models.anthropic);
check("anthropic body: no sampling params", !("temperature" in body) && !("top_p" in body) && !("top_k" in body));
check("anthropic body: json schema output", body.output_config.format.type === "json_schema" && body.output_config.format.schema.required[0] === "results");
check("gemini schema: upper-case types, no additionalProperties", JSON.stringify(S.geminiSchema_()).includes('"OBJECT"') && !JSON.stringify(S.geminiSchema_()).includes("additionalProperties"));

const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.log("SKIP  live Claude call (set ANTHROPIC_API_KEY in your shell to run it)");
} else {
  const articles = [];
  for (const [i, url] of Object.values(decoded).slice(0, 3).entries()) {
    const page = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; Google-Apps-Script)" } });
    articles.push({ feed: "test", title: picked[i]?.title ?? url, text: S.stripHtml_(await page.text()) });
  }
  const t0 = Date.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(S.buildAnthropicBody_(articles, S.SPIKE.models.anthropic)),
  });
  const msg = await res.json();
  if (res.status !== 200) {
    check("live Claude call", false, `HTTP ${res.status} ${JSON.stringify(msg).slice(0, 200)}`);
  } else {
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const out = S.resultsById_(JSON.parse(text));
    check("live Claude call", Object.keys(out).length === articles.length, `${Object.keys(out).length}/${articles.length} results in ${Date.now() - t0} ms, ${msg.usage.input_tokens} in / ${msg.usage.output_tokens} out tokens, stop=${msg.stop_reason}`);
    for (const r of Object.values(out)) console.log(`      ${r.sentiment}/${r.importance}  ${(r.summary[0] ?? "").slice(0, 80)}`);
  }
}

// 5. keyword filter sanity
check("keyword filter", S.matchesKeywords_("LINE Pay luncurkan fitur") && S.matchesKeywords_("Fitur baru WhatsApp") && !S.matchesKeywords_("Antrean di line produksi"));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
