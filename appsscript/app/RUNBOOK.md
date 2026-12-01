# LINE Watch runbook

For the operators and admins of the Apps Script version. Install and upgrade steps are in [README.md](README.md).

## Every morning (any operator, about 5 minutes)

1. Open the web app and press **Update**. Keep the tab open; it takes a few minutes. You can close it: a backup trigger carries on within about 2 minutes.
2. Read the message when it finishes: new articles, duplicates, analysed, still waiting, feeds that failed, alerts fired.
3. **Reports:** pick the date (it opens on the newest day), check the preview, download PDF or Excel and send it the usual way.
4. If an alert email arrived, open **Alerts** > *Recently fired* and decide on the response.

## Every month (an admin)

- **Admin > Archive > Archive now** to move articles older than 90 days to the archive spreadsheet.
- Check **Anthropic usage** (console.anthropic.com) against the budget, and the balance.
- Look at **Admin > Sources** for feeds with a `last_error` that keeps coming back; pause or replace them.
- Review the allow-list (**Admin > Access**).

## When something goes wrong

| You see | Likely cause | What to do |
|---|---|---|
| Update message: `ANTHROPIC_API_KEY is not set` | Key missing or renamed | Project Settings > Script properties: add `ANTHROPIC_API_KEY`. Press Update again |
| "credit balance is too low" / articles stay waiting | Anthropic balance is empty | Add credit in the Anthropic console, press Update: it analyses what is waiting |
| "The Anthropic key was rejected" | Key revoked or wrong | Create a new key, replace the property |
| Rate limit message | Too many requests at once | Wait a minute and press Update again |
| An article shows `FAILED` in the `articles` tab | Claude could not read it 3 times | Nothing needed; it is left out. Delete the row or set `analysis_status` to `PENDING` and `analysis_attempts` to `0` to retry |
| "N feed(s) could not be read" | A publisher feed is down or changed | **Admin > Sources**, read the error. One bad feed never stops a run |
| An update seems stuck (no progress for 10 minutes) | The run stopped responding | Reload the page: press **Resume**, or just press **Update** (a stale run is replaced) |
| Reports show Indonesian headlines | Translation failed (key or credit) | Fix the cause, reload the report: only missing ones are translated |
| Alert not emailed ("email failed") | Mail quota reached or permission missing | The alert is retried at the next Update. If it is a permission, run `setup` from the editor and approve **Send email**, then deploy a New version |
| "Authorization is required" or a blank page after pasting code | New permission not approved, or old deployment | Run `setup` from the editor, approve, then **Deploy > Manage deployments > New version** |
| Menu pages blank or "Could not load" | Old deployment | Deploy a **New version**; open the `/exec` address, not the `/dev` one |
| "No access" page | Email not on the allow-list | An admin adds the exact email in **Admin > Access** |
| Executions failing | Any script error | Editor > **Executions**: open the failed row for the message and send it to the owner |

## Limits to know

- One execution lasts 6 minutes at most; an Update is split into 4-minute chunks and resumes by itself.
- Google quotas for a Workspace account: about 20,000 URL fetches and 1,500 emails per day. A normal morning Update uses a few hundred fetches and at most a few emails.
- The Sheet holds about 90 days of articles (a few thousand rows). If the **articles** tab gets slow, archive.
- The Anthropic API is the only paid service: about $0.0004 per analysed article, and a few cents for English headlines and narratives.

## Changing things

- **Add an operator:** Admin > Access (at most 10 people).
- **Add or pause a feed or keyword:** Admin > Sources / Keywords. Takes effect at the next Update.
- **Change the model:** Script property `LLM_MODEL` (default `claude-haiku-5-5`), `LLM_EFFORT` (default `low`).
- **Rotate the Anthropic key:** create the new key, replace `ANTHROPIC_API_KEY`, then delete the old one in the console. Do this when billing moves to a company-owned account.
- **Hand the project to another owner:** the web app runs as the owner. Transfer the Sheet to the new owner, have them open Extensions > Apps Script, run `setup`, add the key, deploy a New version and share the new URL.

## Backups and rollback

- **Data:** the Sheet keeps version history (File > Version history). Restore a version if rows were deleted by mistake. Archived articles live in the `LINE Watch archive` spreadsheet.
- **Code:** each deployment is a numbered version (Deploy > Manage deployments). To go back, edit the deployment and pick the earlier version.
- Before pasting a new release, note the current version number.

## Who to ask

- Script owner and developer: ega.chaernawan@linecorp.com
- Admins (alerts go here): bambang.ramdhan@linecorp.com, wulandari.fajarriani@linecorp.com
