import test from "node:test";
import assert from "node:assert/strict";
import { clone, createApp } from "../dev/harness.mjs";

const { ctx } = createApp();
const kw = (term, category, o = {}) => ({ term, category, company: null, aliases: [], case_sensitive: false, scope: "", topic: "T/" + term, is_active: true, ...o });
const rules = ctx.buildRules_([
  kw("LINE", "LINE", { company: "LINE", case_sensitive: true }),
  kw("LINE Pay", "LINE", { company: "LINE" }),
  kw("LINE MUSIC", "LINE", { company: "LINE" }),
  kw("WhatsApp", "COMPETITOR", { company: "WhatsApp" }),
  kw("Google", "COMPETITOR", { company: "Google", case_sensitive: true, scope: "lead" }),
  kw("Privacy", "INDUSTRY", { aliases: ["privasi"] }),
  kw("OJK", "GOVERNMENT", { aliases: ["Otoritas Jasa Keuangan"], case_sensitive: true }),
]);
const classify = (title, body = "") => clone(ctx.classify_(rules, title, body));

test("the ordinary word 'line' is not a match", () => {
  assert.equal(classify("Antrean panjang di line produksi", "The assembly line stopped."), null);
});

test("the LINE brand matches and the longer term wins", () => {
  const m = classify("LINE Pay luncurkan fitur baru");
  assert.deepEqual([m.category, m.trigger, m.company, m.topic], ["LINE", "LINE Pay", "LINE", "T/LINE Pay"]);
});

test("LINE beats a competitor mentioned in the same article", () => {
  const m = classify("LINE dan WhatsApp saling bersaing");
  assert.equal(m.category, "LINE");
  assert.deepEqual(m.keywords.sort(), ["LINE", "WhatsApp"]);
});

test("a passing mention of a LINE service deep in the body is collected", () => {
  const m = classify("Voting MMA 2026 resmi dibuka", "Voting global dibuka. " + "x".repeat(3000) + " Fans memilih lewat LINE MUSIC.");
  assert.equal(m.trigger, "LINE MUSIC");
});

test("a competitor deep in the body counts, a lead-only competitor does not", () => {
  assert.equal(classify("Aplikasi baru", "x".repeat(2000) + " WhatsApp ").category, "COMPETITOR");
  assert.equal(classify("Harga ponsel baru", "x".repeat(2000) + " Google "), null);
  assert.equal(classify("Google rilis fitur baru").category, "COMPETITOR");
});

test("broad industry terms only count in the headline or lead; aliases and case rules work", () => {
  assert.equal(classify("Berita ekonomi", "x".repeat(2000) + " privasi data"), null);
  assert.equal(classify("Soal privasi pengguna").category, "INDUSTRY");
  assert.equal(classify("Otoritas Jasa Keuangan umumkan aturan").category, "GOVERNMENT");
  assert.equal(classify("ojk umumkan aturan"), null, "OJK is case sensitive");
});

test("canonical URL drops tracking, www, fragments and trailing slash; keeps real params", () => {
  const c = (u) => ctx.canonicalUrl_(u);
  assert.equal(c("https://www.Kompas.com/a/b/?utm_source=x&page=all#top"), "https://kompas.com/a/b");
  assert.equal(c("https://site.id/read?id=7&utm_medium=m&b=2"), "https://site.id/read?b=2&id=7");
  assert.equal(ctx.urlKey_("https://www.kompas.com/a/b/"), ctx.urlKey_("https://kompas.com/a/b?utm_campaign=z"));
  assert.notEqual(ctx.urlKey_("https://kompas.com/a"), ctx.urlKey_("https://kompas.com/b"));
  assert.notEqual(ctx.urlKey_("https://news.google.com/rss/articles/X", true), ctx.urlKey_("https://news.google.com/rss/articles/Y", true));
});

test("title fingerprint collapses syndicated copies", () => {
  const f = (t) => ctx.titleFingerprint_(t);
  assert.equal(f("Binance Diretas, Dana Rp 1 T Raib - Kompas.com"), f("Binance diretas dana Rp 1 T raib | Detik"));
  assert.notEqual(f("Berita satu"), f("Berita dua"));
  assert.equal(ctx.stripMediaSuffix_("Judul berita - CNBC Indonesia"), "Judul berita");
});

test("Indonesian media only", () => {
  const ok = (u) => ctx.isIndonesianUrl_(u, ["pasqualepillitteri.it", "blocked.com"]);
  assert.ok(ok("https://www.kompas.com/a") && ok("https://tempo.co/a") && ok("https://herald.id/a") && ok("https://lombokpost.jawapos.com/a"));
  assert.ok(!ok("https://www.vietnam.vn/id/x") && !ok("https://x.it/id/x") && !ok("https://sub.blocked.com/a") && !ok("not a url"));
});

test("feed parsing: RSS, CDATA, entities, dates, Google News publisher", () => {
  const xml = `<rss><channel>
    <item><title><![CDATA[LINE Pay & mitra - Kompas.com]]></title><link>https://news.google.com/rss/articles/CBMiX?oc=5</link>
      <pubDate>Mon, 30 Nov 2026 02:00:00 GMT</pubDate><description>&lt;a href="x"&gt;LINE Pay&lt;/a&gt; kerja sama</description>
      <source url="https://www.kompas.com">Kompas.com</source></item>
    <item><title>Tanpa tautan</title></item>
    <item><title>Direct</title><link>https://tempo.co/read/1</link><content:encoded><![CDATA[<p>Isi <b>penuh</b></p>]]></content:encoded><dc:creator>Ani</dc:creator></item>
  </channel></rss>`;
  const items = clone(ctx.parseFeed_(xml));
  assert.equal(items.length, 2, "an item without a link is dropped");
  assert.deepEqual([items[0].title, items[0].published, items[0].publisher, items[0].publisherUrl],
    ["LINE Pay & mitra - Kompas.com", "2026-11-30T02:00:00.000Z", "Kompas.com", "https://www.kompas.com"]);
  assert.equal(items[0].summary, "LINE Pay kerja sama");
  assert.deepEqual([items[1].content, items[1].author, items[1].published], ["Isi penuh", "Ani", ""]);
  const atom = clone(ctx.parseFeed_(`<feed><entry><title>A</title><link href="https://x.id/a"/><updated>2026-11-30T01:00:00Z</updated><summary>S</summary></entry></feed>`));
  assert.deepEqual([atom[0].link, atom[0].published, atom[0].summary], ["https://x.id/a", "2026-11-30T01:00:00.000Z", "S"]);
});

test("page text prefers paragraphs; freshness window", () => {
  const html = "<html><head><title>x</title></head><body><nav>Menu</nav><p>" + "Kalimat penting. ".repeat(40) + "</p><script>bad()</script></body></html>";
  const t = ctx.pageText_(html);
  assert.ok(t.startsWith("Kalimat penting.") && !t.includes("Menu") && !t.includes("bad()"));
  const now = Date.parse("2026-12-01T00:00:00Z");
  assert.ok(ctx.isFresh_("2026-11-30T10:00:00Z", now, 48) && !ctx.isFresh_("2026-11-20T10:00:00Z", now, 48) && ctx.isFresh_("", now, 48));
});
