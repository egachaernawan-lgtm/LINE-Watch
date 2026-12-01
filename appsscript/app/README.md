# LINE Watch on Apps Script (phase 1)

Read-only web app: **Home** dashboard, **Latest feed** with filters and search, **LINE / Competitor / Industry / Government** pages, and the **Topic library**. Data lives in a Google Sheet. Access is limited to the allow-list. The **Update** button (collect and analyse new articles) arrives in phase 2; today the Sheet holds the 108 real analysed articles of the Vercel demo as starter data.

Without `clasp`, install by pasting files into the editor. Takes about 15 minutes the first time, about 2 minutes for later updates.

## Install

1. Signed in as **ega.chaernawan@linecorp.com**, create a new Google Sheet named `LINE Watch` (not the spike Sheet).
2. **Extensions > Apps Script.** Create these files (script files: **+ > Script**; page files: **+ > HTML**; type the name without the extension) and paste the matching file from `appsscript/app/`:

   | Editor name | Type | From |
   |---|---|---|
   | `Code` (rename the default `Code.gs`) | Script | `Code.gs` |
   | `Auth`, `Schema`, `Data`, `Logic` | Script | `Auth.gs`, `Schema.gs`, `Data.gs`, `Logic.gs` |
   | `SeedData` | Script | `SeedData.gs` (library and sources, 36 KB) |
   | `SeedArticles` | Script | `SeedArticles.gs` (starter articles, 166 KB: the editor may take a few seconds) |
   | `Index`, `Styles`, `App` | HTML | `Index.html`, `Styles.html`, `App.html` |

   **Project Settings** (gear) > tick **Show "appsscript.json" manifest file in editor**, then replace its content with `appsscript.json`.
3. Pick `setup` in the function dropdown and **Run**. Approve the permissions (**Advanced > Go to LINE Watch**). It creates the tabs (`articles`, `sources`, `keywords`, `topics`, `runs`, `settings`), loads the 63 topics, 78 keywords and 37 sources, and sets the allow-list.
4. Run `seedArticles` (loads the 108 starter articles). Both functions are safe to run again.
5. **Project Settings > Script properties**: check `ADMIN_EMAILS` and `ALLOWED_EMAILS` (both start as Bambang and Wulandari). The script owner is always an admin. Add up to 8 more operators to `ALLOWED_EMAILS`, comma separated. (`ANTHROPIC_API_KEY` is needed from phase 2.)
6. **Deploy > New deployment > Web app**: Execute as **Me**, Who has access **Anyone within linecorp.com** (the company domain). **Deploy**, copy the URL.
7. Open the URL. You should see **Home** with "108 articles · data up to 2 Nov 2026". Ask Bambang and Wulandari to open it too. Someone not on the list sees a "No access" page.

## Updating later

Paste the changed files, **Save**, then **Deploy > Manage deployments > pencil > Version: New version > Deploy**. The URL stays the same. Changes to `topics.yaml`, `keywords.yaml` or the starter data: regenerate with

```bash
cd backend && .venv/bin/python ../appsscript/app/tools/build_seed.py
```

then paste the new `SeedData.gs` and clear the `topics`, `keywords` and `sources` tabs (keep the header row) before running `setup` again, because `setup` only fills empty tabs.

## How it works

- **Sheet = database.** All cells are plain text; `Data.gs` converts them. Summaries are stored as JSON lists.
- **"Last 7 days" counts back from the newest article**, not from today, so a Sheet that has not been updated for a while still shows its latest coverage. The page says which date the data runs up to.
- **Every `api_*` call re-checks the allow-list** (`Auth.gs`). The page is open to the company domain; the data is not.
- **Source links:** every card links to the original article. In phase 2, items that only exist on Google News keep the Google News link and are marked "Headline-only analysis" (decision D14).

## Develop and test locally

```bash
node --test appsscript/app/test/app.test.mjs      # server logic, access control, seed data (12 tests)
node appsscript/app/dev/dev-server.mjs            # the real page on http://localhost:3200 with an in-memory Sheet
DEV_EMAIL=stranger@example.com node appsscript/app/dev/dev-server.mjs   # see the no-access page
```

The harness (`dev/harness.mjs`) loads the real `.gs` files with stand-ins for `SpreadsheetApp`, `Session`, `PropertiesService` and `HtmlService`.

## Troubleshooting

- **"The 'articles' tab is missing":** run `setup()` from the editor.
- **No access page for an operator:** their exact email is missing from `ALLOWED_EMAILS` (Project Settings > Script properties).
- **Blank page or "Could not load":** open **Executions** in the editor and read the error. After pasting a new version, redeploy a **New version**.
- **Home shows 0 articles:** run `seedArticles()`, or check that the `articles` tab has rows below the header.
