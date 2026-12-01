# LINE WATCH: Product Requirements Document

Status: draft v3 (Apps Script rollout mandated; operator-triggered updates). Owner: Ega Chaernawan. Last updated: 2026-11-17.

Related: [README.md](README.md) (run and deploy), [ARCHITECTURE.md](ARCHITECTURE.md) (current Python/GCP design), [DEMO-SCRIPT.md](DEMO-SCRIPT.md) (stakeholder demo), `design/wireframes/design_handoff_line_watch/README.md` (screen spec and tokens).

## 1. Summary

LINE WATCH is an AI media-monitoring platform for the LINE Indonesia comms, PR and policy teams. It collects news about LINE, competitors, the industry and government policy from Indonesian media, removes duplicates, analyses each article with Gemini, and presents the results in a dashboard and a daily/monthly report.

The global team has asked for the product to be rolled out on **Google Apps Script** inside the company's Google Workspace. The existing Vercel demo and the Python (FastAPI + Postgres) implementation stay in place.

## 2. Problem and goals

Comms teams monitor coverage by hand. It is slow, inconsistent, and misses negative coverage until it spreads.

Goals:
1. Collect relevant coverage automatically every 15 minutes from the configured sources.
2. Give every article an AI summary (max 3 bullets), sentiment, importance, business impact and a recommended action.
3. Show LINE coverage first, so it is never buried behind other news.
4. Produce the Global Daily Monitoring report without manual work.
5. Keep every claim verifiable: every article card links to the original source.

Non-goals (this version):
- Mobile layouts, a notification centre, settings screens and drag-reorder in reports (listed as not yet designed in the design handoff).
- Social-media monitoring. Sources are news media, publisher feeds and government pages.
- Automated emailing of reports. The Reports menu downloads PDF, Excel, CSV or HTML; scheduled email was removed from the Python design.

## 3. Users

| User | Needs |
|---|---|
| Comms / PR analyst | Latest coverage, filters, article detail with AI analysis, daily report |
| Policy / government relations | Government and regulation coverage, negative-sentiment alerts |
| Team lead / stakeholder | Dashboard: volume, negative coverage about LINE, share of voice, top media |
| Admin (`ADMIN_EMAILS`) | Edit keywords and sources, regenerate reports |

Access is restricted to an allow-list of up to 10 operator emails (decision D2, section 9).

## 4. Functional requirements

| # | Requirement | Status in current implementation |
|---|---|---|
| F1 | Collect from RSS feeds, Google News RSS per keyword, and government pages; 35 sources and 35 keywords seeded | Done (Python) |
| F2 | Keep only recent items (last 48 hours) that match a keyword; classify as LINE, Competitor, Industry or Government | Done |
| F3 | Deduplicate by canonical URL hash and by title fingerprint (48 hours); count other outlets as `Media (+N)` | Done |
| F4 | Gemini analysis with structured JSON output: relevance, summary (max 3), sentiment, importance, business impact, recommended action | Done |
| F5 | LINE items analysed first; failed items stay pending and retry, up to 3 attempts; quota errors do not count as attempts | Done |
| F6 | Dashboard: coverage volume, negative coverage about LINE, share of voice, top media | Done (Next.js) |
| F7 | Feed with filters (sentiment, category, period, media) and search; detail view; every card shows a clickable source link | Done |
| F8 | Reports: pick a date, preview, download PDF, Excel, CSV or HTML; English headlines and LINE summaries via Gemini | Done |
| F9 | Mirror analysed articles to Google Sheets | Done (Python), skipped when not configured |
| F10 | Google Login with allow-list; admin role | Done (NextAuth + backend JWT) |
| F11 | Demo mode: read-only snapshot plus a live "Fetch latest news" button (Vercel, no backend) | Done |
| F12 | Narratives and Alerts screens | Built for Apps Script in phase 3 (2026-12-01): Claude-made story list with a feed filter (no bubble map); alert rules checked after each Update and emailed to the admins. Not built in the Python stack |
| F13 | Topic library: topics and subtopics from the team's keyword sheets (`docs/keywords.md`, `docs/keywords-external.md`) with keywords, per-topic article counts, feed filter and a Library page; Indonesian media only; LINE service mentions kept even in passing; daily report capped at 5 articles per competitor/industry topic | Done (Python + Next.js demo) |

## 5. Delivery targets

Three targets share one product definition. Features are kept consistent across them.

| Target | Purpose | Stack | State |
|---|---|---|---|
| **A. Vercel demo** | Stakeholder demo, zero infrastructure | Next.js, `snapshot.json`, `/api/fetch-latest` | Live. Keep as is. |
| **B. Python full stack** | Reference implementation, local development | FastAPI, Postgres, Gemini, Cloud Scheduler | Working locally. Keep as reference and fallback. |
| **C. Google Apps Script** | Production rollout inside Google Workspace | Apps Script, Google Sheets, Gemini REST, `clasp` | New. Scope in section 6. |

Rule: changes to analysis rules (prompts, categories, keywords) are made in one place and exported to the others (`keywords.yaml`, `sources.yaml`, `live-config.json`) so targets do not drift.

## 6. Apps Script rollout (target C)

### 6.1 Decision

The global team requires the full rollout on Apps Script and the company has Google Workspace. The goal is production use, not only a demo.

### 6.2 Architecture

```
LINE-Watch/
├── frontend/      Next.js, Vercel (unchanged)
├── backend/       FastAPI + Postgres (unchanged, reference)
└── appsscript/    new, deployed with clasp from git
```

- **Data:** Google Sheets, one tab each for `articles`, `sources`, `keywords`, `reports`, `runs`. The schema mirrors the Postgres tables. Postgres is not reachable from Apps Script's JDBC service. Move older rows to archive tabs monthly. BigQuery is the upgrade path if volume outgrows Sheets.
- **Access:** web app executing as the user accessing it, restricted to an allow-list of up to 10 emails plus the admin list, both in Script Properties. Owner account: ega.chaernawan@linecorp.com. The default `script.google.com` web app URL is used (no custom domain).
- **Updates are operator-triggered (D10).** An operator presses **Update** in the UI each morning; nothing runs on a schedule. The button starts a resumable job (see 6.5). A scheduled backup trigger can be added later if the team wants one.
- **Gemini:** REST API with the key in Script Properties; `UrlFetchApp.fetchAll` for parallel requests; retry with backoff on 429 and 5xx.
- **UI:** plain HTML, CSS and JS served by `HtmlService`, ported from the Next.js screens and design tokens.
- **Operations:** separate dev and production deployments, failure emails to the admin, run history in the `runs` tab.

### 6.3 Phases (all three are in scope)

1. **Foundation and dashboard (read-only).**
   - `clasp` project in git, Sheet schema, web app shell with Workspace access control.
   - Load the existing snapshot into the Sheet so the dashboard shows real data on day one.
   - Home dashboard and article feed with filters, search and the original-source link on every card.
   - Done when: the global team can open the web app with their Workspace account and browse real analysed articles.
2. **Ingestion and analysis.**
   - Collect the feeds from `sources.yaml` and `keywords.yaml`; keyword filter and classification (F1, F2).
   - Google News items keep their Google News link as the source link and are analysed from the headline and snippet only, marked "headline-only" (D14). Direct publisher feeds get full-article analysis.
   - Dedupe by URL hash and title fingerprint (F3).
   - Gemini analysis in small batches that fit one execution; LINE first; retry rules as F5.
   - Done when: after the operator presses Update, new articles appear in the Sheet and dashboard with analysis, and a failed LLM call never loses an article.
3. **Reports and operations.**
   - Daily and monthly report (F8): HTML preview, PDF, Excel, CSV, plus a Google Doc/Drive export.
   - Narratives and Alerts screens (F12): ported from the design handoff (Narratives, Alerts list, Create alert).
   - Admin page for keywords and sources; failure alerts; dev/prod deployments; runbook.
   - Done when (revised for manual updates, D10): an operator opens the daily report after the morning Update and downloads it without further work, an alert fires for matching new coverage, and the team has a runbook for failures.
   - Built (2026-12-01): daily report with English headlines and PDF/Excel/CSV/HTML; Narratives; Alerts; Admin page (access, sources, keywords); 90-day archive (D7); runbook. **Not built:** monthly report, Google Doc/Drive export, dev/prod deployments, failure emails other than alerts, the Narratives bubble map, alert channels other than email.

### 6.4 Known constraints and risks

| Risk | Impact | Mitigation |
|---|---|---|
| Per-execution time limit (about 6 minutes; confirm the limit for the Workspace edition) | A full ingest plus analysis cannot run in one execution | Split into small batches per trigger run; keep a work queue in the Sheet |
| Daily quotas (URL fetches, trigger runtime, email) | Runs stop when exhausted | Measure real usage in phase 2; budget for 35 sources every 15 minutes; alert on quota errors |
| No article-extraction library | Less accurate body text and summaries | Use feed text plus simple HTML cleaning; check accuracy against labelled samples (section 7) |
| Google News links cannot be decoded from Apps Script | The spike got HTTP 429 on every decode call, so outlets reachable only through Google News (Kompas, Kontan, Bisnis, Suara, IDN Times) and the brand-keyword searches have no full text | Option A (D14): keep the Google News link (it still opens the publisher page), analyse from headline and snippet, mark "headline-only". Revisit a decoder outside Apps Script only if the team finds the gap matters |
| Gemini billing deferred (D6) | Free-tier quotas returned 429 errors in testing, so live analysis in phase 2 may be incomplete | Billing is enabled on the owner's own account (D11) so quota errors should not block the pilot; hand over to a company-owned project later |
| Sheets as database | Slow past tens of thousands of rows; 10M-cell limit | Monthly archive tabs; BigQuery later |
| Gemini model availability | On 2026-11-05 `gemini-3.8-flash` hung without error while `gemini-3.1-flash-lite` answered in about 1.5 seconds | Configurable model name, request timeout, fallback model |
| Platform lock-in | Apps Script limits may become a ceiling | Keep the Python backend as reference and fallback |

## 7. Non-functional requirements and success metrics

Proposed targets, to be confirmed with the global team:

- **Freshness:** new relevant articles visible within 15 minutes of collection.
- **Reliability:** no article lost when Gemini fails or is rate-limited; failures retried automatically.
- **Accuracy:** AI relevance and sentiment agree with analyst judgement on at least 85% of a labelled sample of 30 articles (target to agree with the team; measure before launch).
- **Traceability:** 100% of article cards link to the original source.
- **Cost:** Gemini roughly $0.08 to $0.50 per day at about 100 articles per day, depending on the model (estimate from 2026-10-27 pricing; Flash prices are scheduled to change on 2027-01-01).
- **Security:** Workspace-only access; secrets in Script Properties, never in code or Sheets.
- **Language:** articles in Indonesian; report headlines and LINE summaries in English.

## 8. Milestones

| Milestone | Content |
|---|---|
| M0 | PRD approved; `appsscript/` skeleton, `clasp` login, Sheet schema (owner account confirmed) |
| M1 | Phase 1 complete: read-only dashboard on real data |
| M1.5 | Feasibility spike (section 6.5): **passed with one finding** (2026-11-17): everything fits the limits except Google News decoding (blocked, see D14) |
| M2 | Phase 2 complete: the operator's Update button collects and analyses new articles, with progress shown |
| M3 | Phase 3 complete: reports, admin, alerts, runbook; pilot with the comms team |
| M4 | Full rollout |

Dates are to be set after M0.

## 9. Open decisions

Decided on 2026-11-10:

| # | Decision | Outcome |
|---|---|---|
| D1 | Owner account | ega.chaernawan@linecorp.com owns the Apps Script project and the Sheets |
| D2 | Access model | Allow-list of up to 10 operator emails. Starts with 2 admins: bambang.ramdhan@linecorp.com and wulandari.fajarriani@linecorp.com |
| D3 | Custom domain | Not needed; use the default web app URL |
| D4 | Google News-only outlets | Superseded by D14 (decoding is blocked from Apps Script) |
| D5 | Narratives and Alerts (F12) | In scope for rollout (phase 3) |
| D6 | Gemini | Billing owner was to be bambang.ramdhan@linecorp.com (about 2026-11-24); superseded by D11 for now |
| D7 | Retention | 90 days in the main `articles` tab; older rows moved monthly to a yearly archive spreadsheet and kept; reports kept forever |
| D8 | Alert delivery | Alerts are emailed to the admins (D2) via Apps Script `MailApp`, and also shown on the Alerts screen |
| D9 | Narratives | Gemini groups recent articles by topic into narratives (accepted as the starting approach; review after the pilot) |

| D10 | How updates run | Manual: an operator presses **Update** in the UI each morning. No scheduled triggers. The page shows when it was last updated |
| D11 | Billing | Available on 2026-11-17 on the owner's own account. Needs a handover to a company-owned billing project and a key rotation later |
| D13 | LLM provider | Candidate: Claude Haiku 5.5 (prepaid credit, about $5 to start; $0.10 / $0.50 per million input/output tokens, tokens count about 30% higher than older models). Gemini stays supported in the spike. Decide after the spike compares quality on real articles |
| D12 | Platform | Apps Script is mandated by the CPO and the global team. The Python stack stays as the reference implementation |

| D14 | Google News handling | Option A: keep the Google News link as the source link, analyse from headline and snippet only, flag "headline-only"; direct feeds get full text. Direct feeds confirmed working from Apps Script: Tribunnews, Kumparan, Tempo, Katadata and the existing list; Bisnis returns 403; Kompas, Kontan, Suara, IDN Times have no usable feed |

Still open:
1. **Remaining operators:** up to 8 more emails can be added later; roles (admin or operator) to be set when they are.
2. **Alert rules:** three starting rules are in place (negative LINE coverage; high-importance LINE coverage; coverage whose recommended action is Prepare response). The admins confirm or change them.

### 6.5 Operator-triggered update and the feasibility spike

A morning run (35 sources, Google News link decoding, page fetches, Gemini analysis of hundreds of articles) cannot finish in one execution (about 6 minutes). Design:

1. **Update** creates a job row in the Sheet and starts the first chunk.
2. Each chunk does a bounded amount of work (collect feeds, then fetch and classify, then analyse in batches) and queues the next with a one-time trigger, so it continues if the tab is closed.
3. The page shows progress and "last updated". Only allow-listed operators can start a run.
4. Cost control: Gemini is only called when a run is started.

Before building, a **feasibility spike** (`appsscript/spike/`) measures, inside Apps Script: feed fetch and parse time, Google News link decoding (success rate, time), article page fetch, one Gemini batch call, and a Sheet write, plus the number of URL fetches used. Pass criteria are in `appsscript/spike/README.md`.

### 6.6 Spike results (2026-11-17)

| Step | Result |
|---|---|
| Collect 9 feeds | 2.8 s, 504 items (35 sources projects to about 11 s) |
| Google News decode | **0 of 12, HTTP 429** even after retries; not a temporary throttle |
| Fetch 15 article pages | 15 of 15 ok in 4.2 s, average 3,597 characters |
| Claude Haiku 5.5, batch of 5 | 5 of 5 analyses in 8 s; Indonesian summaries accurate and concise |
| Sheet write | 1.5 s |
| Whole run | 37 s, 40 URL fetches |

A full morning run (about 35 feeds, 650 pages, 50 LLM batches, requests in parallel) is projected at 1 to 2 chunks of 5 minutes and roughly 750 URL fetches, well inside the limits. Caveat: the spike prompt did not pass the monitoring category and matched keyword, so it flagged competitor articles as not relevant to LINE; the real prompt (as in the Python backend) includes them and must be re-checked in phase 2. Headline-only analysis (D14) is not yet tested.

## 10. Current status (2026-11-17)

- Python stack: ingestion, analysis and reports work locally. About 800 articles are stored; analysis is being caught up at about 50 articles per run on `gemini-3.1-flash-lite`.
- Vercel demo: live from `snapshot.json`.
- Apps Script: **resumed** (2026-11-17). Decisions D1 to D14 are resolved (section 9). `clasp` login is blocked by the Workspace policy, so code is pasted into the editor by hand. The feasibility spike ran (M1.5): see 6.6. **Phase 1 and phase 2 are installed and working** (2026-12-01); the first real Update against live feeds and the Anthropic API is still to be reviewed. **Phase 3 is built** (2026-12-01, not installed yet): reports, Narratives, Alerts, Admin page, archive, runbook; 72 tests pass and the pages were checked in a browser against a fake Claude. Not yet exercised for real: the English translation and narrative requests, alert emails, PDF/Excel export in Google's runtime, and the archive spreadsheet (needs the new Sheets and Send-email permissions). Next: install phase 3 (README, "Upgrading from phase 2"), run through the checks, confirm the starting alert rules with the admins, then the pilot.
- Topic library (F13): built on the Python stack and the Next.js app (Library page, topic filter). Apps Script phases will need to port the topic model.
