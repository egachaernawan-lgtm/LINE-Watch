# Apps Script feasibility spike

Throwaway test. It answers one question before we build: **does a morning update (collect, decode Google News links, fetch pages, analyse with an LLM) fit inside Apps Script's limits?** Nothing here is the product; the real code comes after this passes.

Already checked in Node (`node appsscript/spike/local-check.mjs`): all 9 feeds parse, the Google News decoder resolves 8 of 8 links to the publisher URL, page text extracts. What Node cannot tell us is how Apps Script behaves: Google may treat its servers differently, and the time and quota limits are only visible there.

## Run it (about 10 minutes)

1. Signed in as **ega.chaernawan@linecorp.com**, create a new Google Sheet named `LINE Watch Spike`.
2. **Extensions > Apps Script.** In the editor:
   - Rename `Code.gs` to `Spike.gs` and replace its content with `appsscript/spike/Spike.gs`.
   - **Project Settings** (gear icon) > tick **Show "appsscript.json" manifest file in editor**. Back in Editor, open `appsscript.json` and replace its content with `appsscript/spike/appsscript.json`.
3. **Project Settings > Script properties > Add script property**: name `ANTHROPIC_API_KEY`, value = your Anthropic API key (Claude Haiku 5.5, prepaid credit from console.anthropic.com). To test Gemini instead, add `GEMINI_API_KEY`; if both exist, `LLM_PROVIDER` (`anthropic` or `gemini`) picks, default `anthropic`. Do not paste a key anywhere else, and do not send it to me.
4. Select `testDecodeOnly` in the function dropdown and **Run**. Approve the permissions (if Google warns the app is unverified: **Advanced > Go to LINE Watch Spike**; this is your own script). Open **Execution log**: you should see 5 publisher URLs, not `FAILED`.
5. Select `runSpike` and **Run**. It takes about a minute. When it finishes, open the **SpikeLog** tab (timings, counts, projection) and the **Spike** tab (articles with Gemini's analysis).
6. Send me the **SpikeLog** tab contents (copy the cells or a screenshot). It has no secrets.

## What passes

| Check | Pass |
|---|---|
| Google News decode | at least 10 of 12 links resolve; no "redirect (blocked?)" notes |
| Article pages | at least 70% return 200+ characters of text |
| LLM | the batch of 5 returns 5 analyses in under 60 s |
| Projection | the full morning run fits in about 4 chunks of 5 minutes or less |
| Fetch quota | projected URL fetches for a full run (about 1,200) are well under your daily quota. Check yours at https://developers.google.com/apps-script/guides/services/quotas |

The projection scales the measured times to a full run (35 sources, about 400 Google News links, 650 pages, 250 analyses; numbers taken from a Python ingest run). It assumes the requests run one batch after another, so it is a pessimistic estimate.

## If something fails

- **Decode says `HTTP 3xx redirect (blocked?)`:** Google is not serving the article page to Apps Script. Tell me; the fallback is keeping the Google News link (it still opens the publisher page) or decoding another way.
- **`Anthropic HTTP 401/402/429`:** key wrong, no credit left, or rate limit. **`HTTP 400`:** read the message; Haiku 5.5 rejects `temperature`, so do not add one. **`HTTP 404`:** model name in `SPIKE.models`. (Gemini equivalents: 429 quota, 404 model.)
- **`Exceeded maximum execution time`:** lower `maxDecode` and `maxPages` at the top of `Spike.gs` and tell me the numbers, because that is exactly the limit we are testing.
- **`Authorization required` again:** run `testDecodeOnly` first and approve it.
