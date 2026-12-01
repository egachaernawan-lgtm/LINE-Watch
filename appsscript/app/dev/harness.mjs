// Loads the real .gs files of the web app into a Node vm with stand-ins for the Google services
// (in-memory spreadsheet, signed-in user, script properties, HtmlService). Used by the tests and dev-server.mjs.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const GS_FILES = ["SeedData.gs", "SeedArticles.gs", "Logic.gs", "Auth.gs", "Schema.gs", "Data.gs", "Code.gs"];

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
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
}

export class FakeSheet {
  constructor(name) { this.name = name; this.grid = []; this.cols = 1; }
  get(r, c) { return (this.grid[r - 1] || [])[c - 1] ?? ""; }
  set(r, c, v) { (this.grid[r - 1] ||= [])[c - 1] = v; this.cols = Math.max(this.cols, c); }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(1, this.grid.length), this.cols); }
  getRange(r, c, nr = 1, nc = 1) { return new FakeRange(this, r, c, nr, nc); }
  getLastRow() { return this.grid.filter((row) => row && row.some((v) => v !== "")).length; }
  getMaxRows() { return Math.max(1000, this.grid.length); }
  getMaxColumns() { return Math.max(26, this.cols); }
  insertColumnsAfter() {}
  setFrozenRows() {}
}

/** google.script.run hands data to the page as JSON; do the same here (also avoids cross-realm array quirks). */
export const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

export function createApp({ email = "bambang.ramdhan@linecorp.com", owner = "ega.chaernawan@linecorp.com", properties = {} } = {}) {
  const sheets = new Map();
  const props = { ...properties };
  const toasts = [];
  const ss = {
    getSheetByName: (n) => sheets.get(n) ?? null,
    insertSheet: (n) => { const s = new FakeSheet(n); sheets.set(n, s); return s; },
    toast: (m) => toasts.push(m),
  };
  const state = { email };
  const ctx = vm.createContext({
    console, JSON, Date, Math, Number, String, Object, Array, RegExp, Error, isNaN, Promise,
    Logger: { log: () => {} },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    Session: { getActiveUser: () => ({ getEmail: () => state.email }), getEffectiveUser: () => ({ getEmail: () => owner }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: "ALLOWALL" },
      createHtmlOutputFromFile: (name) => ({ getContent: () => readFileSync(join(APP_DIR, `${name}.html`), "utf8") }),
      createHtmlOutput: (html) => ({ html, setTitle() { return this; }, getContent() { return this.html; } }),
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
  return { ctx, sheets, props, toasts, setUser: (e) => { state.email = e; }, call: (fn, ...args) => { const r = ctx[fn](...args); return r && typeof r.getContent === "function" ? r : clone(r); } };
}

/** App with setup() and seedArticles() already run, like a freshly installed Sheet. */
export function installedApp(options) {
  const app = createApp(options);
  app.call("setup");
  app.call("seedArticles");
  return app;
}
