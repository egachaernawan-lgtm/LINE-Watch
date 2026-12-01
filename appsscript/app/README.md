# LINE Watch on Apps Script (phase 3)

Web app on a Google Sheet: **Home** dashboard, **Latest feed** with filters and search, **LINE / Competitor / Industry / Government** pages, **Narratives** (stories found by Claude), **Alerts** (emailed to the admins), **Topic library**, **Reports** (Global Daily Monitoring as PDF, Excel, CSV and HTML), an **Admin** page, and the **Update** button that collects new articles from the media feeds and analyses them with Claude Haiku. Access is limited to the allow-list. Day-to-day operation and failures: see [RUNBOOK.md](RUNBOOK.md).

Without `clasp`, you install by pasting files into the editor. Paste each file from `appsscript/app/` **in full** (select all in your editor before copying; do not copy from a translated page, translation changes code).

## Files

| Editor name | Type | From | Added in |
|---|---|---|---|
| `Code`, `Auth`, `Schema`, `Data`, `Logic` | Script | `Code.gs`, `Auth.gs`, `Schema.gs`, `Data.gs`, `Logic.gs` | phase 1 (all but `Auth` changed later) |
| `SeedData`, `SeedArticles` | Script | `SeedData.gs`, `SeedArticles.gs` | phase 1 |
| `Classify`, `Prompts`, `Llm`, `Pipeline` | Script | `Classify.gs`, `Prompts.gs`, `Llm.gs`, `Pipeline.gs` | phase 2 (`Prompts`, `Llm`, `Pipeline` changed in phase 3) |
| `Report`, `Alerts`, `Narratives`, `Admin`, `Archive` | Script | `Report.gs`, `Alerts.gs`, `Narratives.gs`, `Admin.gs`, `Archive.gs` | **phase 3** |
| `Index`, `Styles`, `App` | HTML | `Index.html`, `Styles.html`, `App.html` | phase 1 (`Styles` and `App` changed in phase 3) |
| `appsscript.json` | Manifest | `appsscript.json` (Project Settings > Show manifest file) | phase 1 (new permissions in phase 3) |

## Fresh install

1. Signed in as **ega.chaernawan@linecorp.com**, create a new Google Sheet named `LINE Watch`, then **Extensions > Apps Script**.
2. Create every file in the table above (script: **+ > Script**; page: **+ > HTML**; type the name without the extension), paste its content, and **Save**. Paste `appsscript.json` into the manifest.
3. Open the **Schema** file, pick **`setup`** in the function dropdown, **Run**, approve the permissions (**Advanced > Go to LINE Watch**). It creates the tabs and loads the topics, keywords, sources, the three starting alert rules and the allow-list.
4. Still in **Schema**, run **`seedArticles`** (108 starter articles). Skip it if you want to start empty and press Update instead.
5. **Project Settings > Script properties**: check `ADMIN_EMAILS` and `ALLOWED_EMAILS` (start as Bambang and Wulandari; add up to 8 more operators to `ALLOWED_EMAILS`) and **add `ANTHROPIC_API_KEY`** (from console.anthropic.com, with credit). Optional: `LLM_MODEL` (default `claude-haiku-5-5`), `LLM_EFFORT` (default `low`).
6. **Deploy > New deployment > Web app**: Execute as **Me**, Who has access **Anyone within linecorp.com**. Copy the URL.

## Upgrading from phase 2

**Phase 3 changes 10 files and adds 5. Paste each one in full, then Save.**

New files (create them as Script):
- [ ] `Report` (from `Report.gs`)
- [ ] `Alerts` (from `Alerts.gs`)
- [ ] `Narratives` (from `Narratives.gs`)
- [ ] `Admin` (from `Admin.gs`)
- [ ] `Archive` (from `Archive.gs`)

Existing files to replace with the new content:
- [ ] `Code` (`Code.gs`)
- [ ] `Data` (`Data.gs`)
- [ ] `Schema` (`Schema.gs`)
- [ ] `Logic` (`Logic.gs`)
- [ ] `Prompts` (`Prompts.gs`)
- [ ] `Llm` (`Llm.gs`)
- [ ] `Pipeline` (`Pipeline.gs`)
- [ ] `Styles` (`Styles.html`)
- [ ] `App` (`App.html`)
- [ ] `appsscript.json` (the manifest; **two permission changes**, see below)

Not changed since phase 2, leave as they are: `Auth`, `Classify`, `SeedData`, `SeedArticles`, `Index`.

Then:

1. Run **`setup`** from the **Schema** file and approve the new permissions when asked (**Advanced > Go to LINE Watch**): the manifest now asks for **Google Sheets (all your spreadsheets)**, needed to create the yearly archive spreadsheet, and **Send email**, needed for alerts. `setup` also creates the tabs `alert_rules`, `alerts` and `narratives` and the three starting alert rules.
2. **Deploy > Manage deployments > pencil > Version: New version > Deploy**, then hard-refresh the web app (Cmd+Shift+R). Until you do the first step, the web app may show "Authorization is required".
3. Check the starting alert rules on the **Alerts** page with the other admin and adjust them.

## Upgrading from phase 1

Do the **phase 2 upgrade** first (create `Classify`, `Prompts`, `Llm`, `Pipeline`, replace `Code`, `Data`, `Schema`, `SeedData`, `Index`, `Styles`, `App`, `appsscript.json`, add the `ANTHROPIC_API_KEY` property), then the phase 3 upgrade above. Simplest: treat it as a fresh install of every file in the table at the top.

## Using Update

Press **Update** (top right). It asks for confirmation, then runs in the background and shows progress:

1. **Collecting:** reads all active sources in `sources` (direct publisher feeds and Google News searches). Items older than 48 hours, from foreign domains, or already known are dropped.
2. **Reading articles and matching keywords:** downloads the page of each direct item whose feed text is short, and keeps items that match a keyword in `keywords` (same rules as the Python backend). Duplicates of a story already collected only raise that article's duplicate count.
3. **Analysing with Claude:** 5 articles per request, 4 requests at a time, LINE coverage first. Items from Google News outlets have no page text, so they are analysed from the headline and snippet and marked **Headline-only analysis**; their link opens the publisher's page.

A run takes a few minutes. The page keeps it going while open. If you close the tab, a backup trigger continues it within about 2 minutes. If a run seems stuck, reload: a **Resume** button appears. Only one run can be active. Admins can **Cancel**.

**If analysis cannot finish** (no key, no credit, rate limit), the articles are still collected and stay "pending"; the message after the run says why. Press Update again later; it analyses what is pending. An article that gets unreadable answers three times is given up on (`FAILED` in the `articles` tab).

**Alerts:** when the run finishes, every enabled alert rule is checked and a fired one is emailed to the admins (also listed under *Recently fired* on the Alerts page). The run's message says how many fired.

**Cost:** about $0.0004 per analysed article on Claude Haiku 5.5 (estimate; check your Anthropic usage page).

## Reports

**Reports** shows the Global Daily Monitoring report for a date: the 24 hours before 08:00 WIB on that date, in the global format (Region, Category, Media, Headline; LINE with summaries; at most 30 rows per section; competitor and industry topics capped by `report_cap`, prominent media first). It opens on the day of the newest article.

- Headlines and LINE summaries are shown **in English**. The first time a report is opened, missing translations are made by Claude (a few cents) and **stored in the `articles` tab**, so the next opening is instant. If the key or credit is missing, the page says so and shows the original headlines.
- **Download PDF / Excel / CSV / HTML.** Excel has one sheet per section; CSV cells starting with `=`, `+`, `-` or `@` are prefixed with `'` so a spreadsheet never runs them.
- The monthly report of the Python version is **not** built here yet.

## Narratives

**Narratives > Refresh narratives** sends the headlines of the last 7 days (up to 100, LINE first) to Claude in one request and stores the stories it finds in the `narratives` tab (name, one-line summary, key phrases). Each card shows tone, outlets and dates, computed from the articles; **View coverage** opens the feed filtered to that story. Refresh whenever you want; each refresh replaces the old stories. There is no bubble map (the list view only).

## Alerts

Admins manage rules on **Alerts** (or in the `alert_rules` tab). A rule is a set of filters (category, sentiment, importance, recommended action, topic, company, headline contains) plus **at least N articles within a window** (1 hour to 7 days, by collection time). After every Update, each enabled rule is checked; if it matches and has at least one article not announced before, one email goes to the admins (`ADMIN_EMAILS` plus the script owner) and a row is written to the `alerts` tab. The same article is never announced twice for a rule; a failed email is retried at the next Update.

Starting rules (to be confirmed by the admins): negative coverage of LINE; high-importance LINE coverage; coverage whose recommended action is *Prepare response*.

## Admin page (admins only)

- **Access:** edit admins and operators (at most 10 people in total, at least one admin; you cannot remove yourself). Saved to Script properties.
- **Sources:** add or update a feed (https only), pause, delete. The last read time and last error of each feed are shown.
- **Keywords:** add, edit, pause, delete. Competitor and LINE terms count anywhere in the article by default; industry and government terms only in the headline and first paragraph. New keywords apply from the next Update.
- **Archive:** moves articles older than **90 days** to a separate spreadsheet (`LINE Watch archive`, created in the owner's Drive, one tab per year, kept forever, without the stored page text). Rows are copied and checked first and only then removed; articles still waiting for analysis stay. It is a button, not a schedule: press it about once a month. Reports and the dashboard only see the main tab afterwards.

## How it works

- **Sheet = database.** Tabs: `articles`, `sources`, `keywords`, `topics`, `runs`, `settings`, `alert_rules`, `alerts`, `narratives`, plus `queue` (the work list of a run, emptied when it finishes) and `seen` (items already looked at that matched no keyword). All cells are plain text.
- **Chunks.** One execution is limited to about 6 minutes, so a run is a resumable job: state in `runs`, work list in `queue`. Each chunk stops after 4 minutes. One script lock prevents two chunks at once.
- **"Last 7 days" counts back from the newest article**, not from today. The page says which date the data runs up to.
- **Every `api_*` call re-checks the allow-list** (`Auth.gs`).
- Editing the library: change `topics`/`keywords` in the Sheet directly, or regenerate the seed (`cd backend && .venv/bin/python ../appsscript/app/tools/build_seed.py`), paste `SeedData.gs`, clear the three tabs (keep the header row) and run `setup` again.

## Develop and test locally

```bash
node --test appsscript/app/test/*.test.mjs      # 72 tests: server logic, access, classifier, prompts, whole update runs, reports, alerts, narratives, admin, archive
node appsscript/app/dev/dev-server.mjs          # the real page on http://localhost:3200 with an in-memory Sheet, canned feeds and a fake Claude
```

The harness (`dev/harness.mjs`) loads the real `.gs` files with stand-ins for the Google services; `dev/fixtures.mjs` holds the canned feeds, pages and Claude answers.

## Troubleshooting

- **"The 'queue' tab is missing" (or another tab):** run `setup()` again from the Schema file.
- **"Authorization is required" after an upgrade:** run `setup()` from the editor and approve the new permissions, then deploy a New version.
- **Update says `ANTHROPIC_API_KEY is not set`:** add it under Project Settings > Script properties; run Update again.
- **"credit balance is too low":** add credit in the Anthropic console.
- **A feed shows an error:** open the `sources` tab and read `last_error`; one broken feed never stops a run.
- **Blank page or "Could not load":** open **Executions** in the editor. After pasting a new version, deploy a **New version**.
- **No access page:** the operator's exact email is missing from `ALLOWED_EMAILS`.
