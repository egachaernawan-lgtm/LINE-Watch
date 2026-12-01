// Canned feeds, article pages and a fake Claude, shared by the tests and the local dev server.
export const FEED_A = "https://feed.example.id/a.xml";
export const FEED_DEAD = "https://dead.example.id/b.xml";
export const FEED_GN = "https://news.google.com/rss/search?q=line";

export const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toUTCString();
const rss = (items) => `<rss><channel>${items.map((i) => `<item><title>${i.title}</title><link>${i.link}</link><pubDate>${i.date}</pubDate>` +
  `<description>${i.desc ?? ""}</description>${i.content ? `<content:encoded><![CDATA[${i.content}]]></content:encoded>` : ""}` +
  `${i.source ? `<source url="${i.source[1]}">${i.source[0]}</source>` : ""}</item>`).join("")}</channel></rss>`;
const html = (text) => `<html><body><p>${text}</p></body></html>`;
const filler = "Kalimat pengisi berita yang cukup panjang. ".repeat(25); // about 1,000 characters


export const FIXTURES = {
  [FEED_A]: { text: rss([
    { title: "LINE Pay luncurkan fitur baru", link: "https://feed.example.id/line-pay", date: hoursAgo(2) },
    { title: "Voting MMA 2026 resmi dibuka", link: "https://feed.example.id/mma", date: hoursAgo(3) },
    { title: "Berita olahraga hari ini", link: "https://feed.example.id/sport", date: hoursAgo(4) },
    { title: "WhatsApp rilis fitur channel baru", link: "https://feed.example.id/wa", date: hoursAgo(1), content: "<p>WhatsApp " + filler + "</p>" },
    { title: "LINE story asing", link: "https://news.example.vn/line", date: hoursAgo(1) },
    { title: "LINE lama", link: "https://feed.example.id/old", date: hoursAgo(240) },
  ]) },
  [FEED_GN]: { text: rss([
    { title: "LINE Webtoon hadirkan komik baru - Kompas.com", link: "https://news.google.com/rss/articles/AAA?oc=5", date: hoursAgo(2), desc: "LINE Webtoon hadirkan komik baru", source: ["Kompas.com", "https://www.kompas.com"] },
    { title: "LINE Webtoon hadirkan komik baru - Detik", link: "https://news.google.com/rss/articles/BBB?oc=5", date: hoursAgo(2), desc: "LINE Webtoon hadirkan komik baru", source: ["Detik", "https://www.detik.com"] },
    { title: "LINE Bank by Hana Bank buka layanan - Viet", link: "https://news.google.com/rss/articles/CCC?oc=5", date: hoursAgo(2), source: ["Viet", "https://www.vietnam.vn"] },
    { title: "Hana Bank cetak laba - Kontan", link: "https://news.google.com/rss/articles/DDD?oc=5", date: hoursAgo(2), desc: "Hana Bank cetak laba", source: ["Kontan", "https://www.kontan.co.id"] },
  ]) },
  "https://feed.example.id/line-pay": { text: html("LINE Pay meluncurkan fitur baru untuk pengguna di Indonesia. " + filler) },
  "https://feed.example.id/mma": { text: html("Voting global dibuka untuk puluhan artis. " + filler + filler + " Penggemar dapat memilih lewat LINE MUSIC dan platform lain.") },
  "https://feed.example.id/sport": { text: html("Hasil pertandingan semalam. " + filler) },
};

/** Fake Claude: one result per article id in the prompt. */
export function fakeClaude(req) {
  const body = JSON.parse(req.payload);
  const prompt = body.messages[0].content;
  const reply = (obj) => ({ code: 200, text: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(obj) }], usage: {} }) });
  if (body.system.startsWith("You translate")) { // English headlines for the report
    return reply({ results: [...prompt.matchAll(/=== ITEM id=(\d+) ===\nMedia: (.*)\nHeadline: (.*)\n/g)].map((m) => ({ id: Number(m[1]), headline_en: `[EN] ${m[3]}`, summary_en: "" })) });
  }
  if (body.system.includes("Group them into narratives")) { // stories
    const ids = [...prompt.matchAll(/id=(\d+) \|/g)].map((m) => Number(m[1]));
    return reply({ narratives: [0, 1, 2].map((k) => ({ name: ["Pay launch", "Messaging features", "Privacy rules"][k], summary: "Sample story " + (k + 1) + ".", key_phrases: ["phrase " + (k + 1)], article_ids: ids.slice(k * 4, k * 4 + 4) })) });
  }
  const results = [...prompt.matchAll(/=== ARTICLE id=(\d+) ===\nMonitoring category: (\w+)\nMatched keyword: (.*)\nMedia: (.*)\nEvidence: (.*)\nHeadline: (.*)\n/g)].map((m) => ({
    id: Number(m[1]), is_relevant: true, summary: [`Ringkasan: ${m[6]}`], sentiment: m[2] === "LINE" ? "POSITIVE" : "NEUTRAL",
    importance: m[2] === "LINE" ? "HIGH" : "LOW", business_impact: "LOW", recommended_action: "MONITOR",
    topic: m[6].includes("Pay") ? "Business/Earnings" : m[6].includes("MMA") ? "Service/LINE Pay" : "",
  }));
  return { code: 200, text: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ results }) }], usage: {} }) };
}

export function router(llm = fakeClaude) {
  return (req) => {
    if (req.url.startsWith("https://api.anthropic.com/")) return llm(req);
    if (req.url.includes("dead.example")) throw new Error("DNS error: " + req.url);
    return FIXTURES[req.url] ?? { code: 404, text: "" };
  };
}


/** Replaces the seeded sources with the three canned ones and routes all HTTP to the fixtures. */
export function useFixtures(app, llm) {
  const { ctx } = app;
  ctx.clearTab_("sources");
  ctx.appendRows_("sources", [
    ctx.toRow_("sources", { media_name: "Example ID", kind: "rss", feed_url: FEED_A, media_type: "national", is_active: true }),
    ctx.toRow_("sources", { media_name: "Dead Feed", kind: "rss", feed_url: FEED_DEAD, media_type: "national", is_active: true }),
    ctx.toRow_("sources", { media_name: "Google News", kind: "google_news", feed_url: FEED_GN, media_type: "national", is_active: true }),
  ]);
  app.setHttp(router(llm));
}
