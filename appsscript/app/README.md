# LINE Watch on Apps Script (phase 2)

Web app on a Google Sheet: **Home** dashboard, **Latest feed** with filters and search, **LINE / Competitor / Industry / Government** pages, **Topic library**, and the **Update** button that collects new articles from the media feeds and analyses them with Claude Haiku. Access is limited to the allow-list.

Without `clasp`, you install by pasting files into the editor. Paste each file from `appsscript/app/` **in full** (select all in your editor before copying; do not copy from a translated page, translation changes code).

## Files

| Editor name | Type | From | Added in |
|---|---|---|---|
| `Code`, `Auth`, `Schema`, `Data`, `Logic` | Script | `Code.gs`, `Auth.gs`, `Schema.gs`, `Data.gs`, `Logic.gs` | phase 1 (Code, Schema and Data changed in phase 2) |
| `SeedData`, `SeedArticles` | Script | `SeedData.gs`, `SeedArticles.gs` | phase 1 (SeedData changed in phase 2) |
| `Classify`, `Prompts`, `Llm`, `Pipeline` | Script | `Classify.gs`, `Prompts.gs`, `Llm.gs`, `Pipeline.gs` | **phase 2** |
| `Index`, `Styles`, `App` | HTML | `Index.html`, `Styles.html`, `App.html` | phase 1 (all changed in phase 2) |
| `appsscript.json` | Manifest | `appsscript.json` (Project Settings > Show manifest file) | phase 1 (new permission in phase 2) |

## Fresh install

1. Signed in as **ega.chaernawan@linecorp.com**, create a new Google Sheet named `LINE Watch`, then **Extensions > Apps Script**.
2. Create every file in the table above (script: **+ > Script**; page: **+ > HTML**; type the name without the extension), paste its content, and **Save**. Paste `appsscript.json` into the manifest.
3. Open the **Schema** file, pick **`setup`** in the function dropdown, **Run**, approve the permissions (**Advanced > Go to LINE Watch**). It creates the tabs and loads the topics, keywords, sources and allow-list.
4. Still in **Schema**, run **`seedArticles`** (108 starter articles). Skip it if you want to start empty and press Update instead.
5. **Project Settings > Script properties**: check `ADMIN_EMAILS` and `ALLOWED_EMAILS` (start as Bambang and Wulandari; add up to 8 more operators to `ALLOWED_EMAILS`) and **add `ANTHROPIC_API_KEY`** (from console.anthropic.com, with credit). Optional: `LLM_MODEL` (default `claude-haiku-5-5`), `LLM_EFFORT` (default `low`).
6. **Deploy > New deployment > Web app**: Execute as **Me**, Who has access **Anyone within linecorp.com**. Copy the URL.

## Upgrading from phase 1

**Phase 2 changes 12 files. Paste each one in full, then Save.**

New files (create them: Script for `.gs`, HTML for `.html`):
- [ ] `Classify` (from `Classify.gs`)
- [ ] `Prompts` (from `Prompts.gs`)
- [ ] `Llm` (from `Llm.gs`)
- [ ] `Pipeline` (from `Pipeline.gs`)

Existing files to replace with the new content:
- [ ] `Code` (`Code.gs`)
- [ ] `Data` (`Data.gs`)
- [ ] `Schema` (`Schema.gs`)
- [ ] `SeedData` (`SeedData.gs`)
- [ ] `Index` (`Index.html`)
- [ ] `Styles` (`Styles.html`)
- [ ] `App` (`App.html`)
- [ ] `appsscript.json` (the manifest; it has one new permission)

Not changed since phase 1, leave as they are: `Auth`, `Logic`, `SeedArticles`.

Then:

1. Run **`setup`** again from the **Schema** file (see step 2 below).
2. `setup` adds the new `queue` and `seen` tabs and the new columns of `articles` and `runs`, and approves the new permission (managing the backup trigger). Existing data is untouched; it only fills tabs that are empty. Its message lists the new tabs it created (`new tabs: queue, seen`).
3. Add the `ANTHROPIC_API_KEY` script property.
4. **Deploy > Manage deployments > pencil > Version: New version > Deploy.** The web app URL serves the deployed version, not the code you just saved, so skipping this leaves the old page (with the Update button still disabled).
5. Hard-refresh the web app (Cmd+Shift+R).

## Using Update

Press **Update** (top right). It asks for confirmation, then runs in the background and shows progress:

1. **Collecting:** reads all active sources in `sources` (direct publisher feeds and Google News searches). Items older than 48 hours, from foreign domains, or already known are dropped.
2. **Reading articles and matching keywords:** downloads the page of each direct item whose feed text is short, and keeps items that match a keyword in `keywords` (same rules as the Python backend). Duplicates of a story already collected only raise that article's duplicate count.
3. **Analysing with Claude:** 5 articles per request, 4 requests at a time, LINE coverage first. Items from Google News outlets have no page text, so they are analysed from the headline and snippet and marked **Headline-only analysis**; their link opens the publisher's page.

A run takes a few minutes. The page keeps it going while open. If you close the tab, a backup trigger continues it within about 2 minutes. If a run seems stuck, reload: a **Resume** button appears. Only one run can be active. Admins can **Cancel**.

**If analysis cannot finish** (no key, no credit, rate limit), the articles are still collected and stay "pending"; the message after the run says why. Press Update again later; it analyses what is pending. An article that gets unreadable answers three times is given up on (`FAILED` in the `articles` tab).

**Cost:** about $0.0004 per analysed article on Claude Haiku 5.5 (estimate; check your Anthropic usage page).

## How it works

- **Sheet = database.** Tabs: `articles`, `sources`, `keywords`, `topics`, `runs`, `settings`, plus `queue` (the work list of a run, emptied when it finishes) and `seen` (items already looked at that matched no keyword). All cells are plain text.
- **Chunks.** One execution is limited to about 6 minutes, so a run is a resumable job: state in `runs`, work list in `queue`. Each chunk stops after 4 minutes. One script lock prevents two chunks at once.
- **"Last 7 days" counts back from the newest article**, not from today. The page says which date the data runs up to.
- **Every `api_*` call re-checks the allow-list** (`Auth.gs`).
- Editing the library: change `topics`/`keywords` in the Sheet directly, or regenerate the seed (`cd backend && .venv/bin/python ../appsscript/app/tools/build_seed.py`), paste `SeedData.gs`, clear the three tabs (keep the header row) and run `setup` again.

## Develop and test locally

```bash
node --test appsscript/app/test/*.test.mjs      # 44 tests: server logic, access, classifier, prompts, whole update runs
node appsscript/app/dev/dev-server.mjs          # the real page on http://localhost:3200 with an in-memory Sheet, canned feeds and a fake Claude
```

The harness (`dev/harness.mjs`) loads the real `.gs` files with stand-ins for the Google services; `dev/fixtures.mjs` holds the canned feeds, pages and Claude answers.

## Troubleshooting

- **"The 'queue' tab is missing" (or another tab):** run `setup()` again from the Schema file.
- **Update says `ANTHROPIC_API_KEY is not set`:** add it under Project Settings > Script properties; run Update again.
- **"credit balance is too low":** add credit in the Anthropic console.
- **A feed shows an error:** open the `sources` tab and read `last_error`; one broken feed never stops a run.
- **Blank page or "Could not load":** open **Executions** in the editor. After pasting a new version, deploy a **New version**.
- **No access page:** the operator's exact email is missing from `ALLOWED_EMAILS`.
