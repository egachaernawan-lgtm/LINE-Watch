// Loads the real .gs files of the web app into a Node vm with stand-ins for the Google services
// (in-memory spreadsheet, signed-in user, script properties, HtmlService). Used by the tests and dev-server.mjs.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const GS_FILES = ["SeedData.gs", "SeedArticles.gs", "Logic.gs", "Classify.gs", "Prompts.gs", "Llm.gs", "Pipeline.gs", "Report.gs", "Alerts.gs", "Narratives.gs", "Admin.gs", "Archive.gs", "Auth.gs", "Schema.gs", "Data.gs", "Code.gs"];

class FakeRange {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  setValues(rows) {
    rows.forEach((row, i) => row.forEach((v, j) => { this.sheet.set(this.r + i, this.c + j, v); }));
    return this;
  }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sheet.get(this.r + i, this.c + j)); out.push(row); }
    return out;
  }
  setValue(v) { this.sheet.set(this.r, this.c, v); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.set(this.r + i, this.c + j, ""); return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
}

export class FakeSheet {
  constructor(name) { this.name = name; this.grid = []; this.cols = 1; }
  get(r, c) { return (this.grid[r - 1] || [])[c - 1] ?? ""; }
  set(r, c, v) { (this.grid[r - 1] ||= [])[c - 1] = v; this.cols = Math.max(this.cols, c); }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(1, this.getLastRow()), this.cols); }
  getRange(r, c, nr = 1, nc = 1) { return new FakeRange(this, r, c, nr, nc); }
  getLastRow() { for (let r = this.grid.length; r >= 1; r--) if ((this.grid[r - 1] || []).some((v) => v !== "" && v != null)) return r; return 0; }
  getMaxRows() { return Math.max(1000, this.grid.length); }
  getMaxColumns() { return Math.max(26, this.cols); }
  insertColumnsAfter() {}
  insertRowsAfter() {}
  setFrozenRows() {}
}

/** google.script.run hands data to the page as JSON; do the same here (also avoids cross-realm array quirks). */
export const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

export function createApp({ email = "bambang.ramdhan@linecorp.com", owner = "ega.chaernawan@linecorp.com", properties = {} } = {}) {
  const sheets = new Map();
  const archives = new Map();
  const props = { ...properties };
  const toasts = [];
  const ss = {
    getSheetByName: (n) => sheets.get(n) ?? null,
    insertSheet: (n) => { const s = new FakeSheet(n); sheets.set(n, s); return s; },
    toast: (m) => toasts.push(m),
  };
  const state = { email, http: () => { throw new Error("no http handler set"); } };
  const requests = [];
  const triggers = [];
  const lock = { held: false };
  const sleeps = [];
  const mails = [];
  const respond = (req) => {
    requests.push(req);
    const r = state.http(req);
    return { getResponseCode: () => r.code ?? 200, getContentText: () => r.text ?? "", getHeaders: () => ({}) };
  };
  const ctx = vm.createContext({
    console, JSON, Date, Math, Number, String, Object, Array, RegExp, Error, isNaN, Promise,
    Logger: { log: () => {} },
    Utilities: {
      sleep: (ms) => sleeps.push(ms),
      Charset: { UTF_8: "UTF-8" },
      base64Encode: (x) => Buffer.from(x).toString("base64"),
      newBlob: (content, type, name) => ({ content, type, name, getBytes: () => Buffer.from(content) }),
      zip: (blobs) => ({ blobs, getBytes: () => Buffer.from(JSON.stringify(blobs.map((b) => b.name))) }),
    },
    UrlFetchApp: { fetchAll: (reqs) => reqs.map(respond), fetch: (url, opts) => respond({ url, ...opts }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (lock.held) return false; lock.held = true; return true; }, releaseLock: () => { lock.held = false; } }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: (fn) => ({ timeBased: () => ({ after: (ms) => ({ create: () => { const t = { getHandlerFunction: () => fn, ms }; triggers.push(t); return t; } }) }) }),
    },
    MailApp: { sendEmail: (m) => { if (state.mailError) throw new Error(state.mailError); mails.push(m); } },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      create: (name) => { const id = "arch" + (archives.size + 1); const map = new Map(); const a = { name, id, sheets: map, getId: () => id, getUrl: () => "https://docs.google.com/spreadsheets/d/" + id, getSheetByName: (n) => map.get(n) ?? null, insertSheet: (n) => { const sh = new FakeSheet(n); map.set(n, sh); return sh; } }; archives.set(id, a); return a; },
      openById: (id) => { if (!archives.has(id)) throw new Error("no such spreadsheet"); return archives.get(id); },
    },
    Session: { getActiveUser: () => ({ getEmail: () => state.email }), getEffectiveUser: () => ({ getEmail: () => owner }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: "ALLOWALL" },
      createHtmlOutputFromFile: (name) => ({ getContent: () => readFileSync(join(APP_DIR, `${name}.html`), "utf8") }),
      createHtmlOutput: (html) => ({ html, setTitle() { return this; }, getContent() { return this.html; }, getBlob() { return { getAs: () => ({ getBytes: () => Buffer.from(html) }) }; } }),
      createTemplateFromFile: (name) => ({
        evaluate() {
          let html = readFileSync(join(APP_DIR, `${name}.html`), "utf8");
          html = html.replace(/<\?!= include_\('(\w+)'\) \?>/g, (_, f) => ctx.include_(f)).replace(/<\?!= boot \?>/g, this.boot);
          return { html, setTitle() { return this; }, addMetaTag() { return this; }, setXFrameOptionsMode() { return this; }, getContent() { return this.html; } };
        },
      }),
    },
  });
  for (const f of GS_FILES) vm.runInContext(readFileSync(join(APP_DIR, f), "utf8"), ctx, { filename: f });
  return { ctx, sheets, archives, props, toasts, requests, triggers, lock, sleeps, mails, state, setHttp: (fn) => { state.http = fn; }, setUser: (e) => { state.email = e; }, call: (fn, ...args) => { const r = ctx[fn](...args); return r && typeof r.getContent === "function" ? r : clone(r); } };
}

/** App with setup() and seedArticles() already run, like a freshly installed Sheet. */
export function installedApp(options) {
  const app = createApp(options);
  app.call("setup");
  app.call("seedArticles");
  return app;
}
