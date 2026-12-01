// Serves the real web app page locally, with google.script.run replaced by a call to the real .gs code
// running in a Node vm against an in-memory Sheet seeded like a fresh install.
//   node appsscript/app/dev/dev-server.mjs            (port 3200, signed in as an admin)
//   DEV_EMAIL=stranger@example.com node ...           (see the no-access page)
import http from "node:http";
import { installedApp } from "./harness.mjs";
import { useFixtures } from "./fixtures.mjs";

const port = Number(process.env.PORT) || 3200;
const app = installedApp({ email: process.env.DEV_EMAIL || "bambang.ramdhan@linecorp.com" });
// The Update button runs against canned feeds and a fake Claude (no network, no key needed).
app.props.ANTHROPIC_API_KEY = "dev-key";
useFixtures(app);
app.ctx.CHUNK_BUDGET_MS = 0; // one step per chunk, so the progress bar moves
const STEP_DELAY_MS = Number(process.env.STEP_DELAY_MS ?? 1500);

const SHIM = `<script>
window.google = { script: { get run() {
  let ok = () => {}, fail = () => {};
  const run = new Proxy({}, { get: (_, fn) => {
    if (fn === 'withSuccessHandler') return (f) => { ok = f; return run; };
    if (fn === 'withFailureHandler') return (f) => { fail = f; return run; };
    return (...args) => fetch('/rpc', { method: 'POST', body: JSON.stringify({ fn, args }) })
      .then((r) => r.json()).then((r) => (r.error ? fail({ message: r.error }) : ok(r.result)));
  } });
  return run;
} } };
</script>`;

http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/rpc") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { fn, args } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      setTimeout(() => {
        try {
          if (!/^api_\w+$/.test(fn)) throw new Error("not callable from the page");
          res.end(JSON.stringify({ result: app.call(fn, ...args) ?? null }));
        } catch (e) {
          res.end(JSON.stringify({ error: e.message }));
        }
      }, fn === "api_runChunk" ? STEP_DELAY_MS : 0);
    });
    return;
  }
  if (req.url === "/frame") { // the app inside a sandboxed iframe, as Apps Script serves it
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end('<!doctype html><title>frame</title><iframe id="app" src="/" style="border:0;width:100%;height:95vh" ' +
      'sandbox="allow-downloads allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation"></iframe>');
    return;
  }
  const out = app.call("doGet").getContent();
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(out.replace("<script>window.BOOT", SHIM + "<script>window.BOOT"));
}).listen(port, () => console.log(`LINE Watch (Apps Script app, local) on http://localhost:${port}`));
