# Flyball content CLI

From the repo root, run `node packages/content-cli/bin/flyball.js <command>`. Add `--json` for the machine-readable `{ok, code, data, warnings, next}` envelope. Existing callers can still read `command` and `error`. Run `help --json` for arguments, side effects, codes and recovery steps. Exit 0 means pass, 1 means error and 2 means overlap review. Tokens come from `SANITY_API_READ_TOKEN`, `SANITY_API_WRITE_TOKEN`, or `~/.config/sanity/token`; keep tokens and real drafts outside this public repo.

## Ordered recipe

1. Check the run's authorisation for each Sanity write and production deploy. **Done:** the exact approval is recorded. Otherwise use dry runs only.
2. Run `overlap --title "<title>" --query "<primary query>" --plan <plan.json>` before drafting. Follow the result’s `next` steps. Use `get <slug|id> --markdown` to read a rival or the page selected for refresh. Preserve `flyball:block` comments: they carry Studio-only data.
3. Run `images pick --query "<brief>" [--tags moment-box-turn,breed-border-collie]`. Choose any candidate with alt text, a credit and a positive `licence` or a credit naming Pexels, Unsplash or explicit permission. Then run `images use <file.md> <source> --alt "<what the image shows>" [--credit "<credit>"] [--dry-run]`. A candidate can be a Sanity asset ID, a Pexels photo page, an HTTPS image URL or a local file. For a source outside the draft’s `image_candidates`, use a Pexels or Unsplash image with a credit. The Pexels API supplies the credit for a Pexels photo page. `--credit` must match any credit on the selected candidate. The CLI checks permission, including the `permission-unconfirmed` tag on candidates and Sanity assets, before uploading. It records alt text, credit and source on the asset and sets the draft’s `image` frontmatter.
4. Finish the vault draft, source ledger, SEO and humanizer passes, disclosure and sponsor placement. Run `overlap <file.md> --plan <plan.json>` after the final edit to a new draft, then run `validate <file.md>` and `links verify <file.md>`. **Done** when validation and link checks pass, warnings are reviewed and affiliate stock has current evidence. Supply evidence with `links verify <file.md> --evidence <stock-check.json> [--on YYYY-MM-DD] [--days 7]`. The date defaults to today in Europe/London. Future dates support preflight. Past dates are rejected. Each evidence entry has a `url` and a full ISO timestamp with a timezone in `checked_at`. URLs match after removing one trailing slash from the path. Query parameters, including affiliate tags, must match. Within the inclusive London-date window, the newest check must say `in_stock: true` to verify stock or `opened_in_browser: true` to clear a 403 or 503. A conflicting boolean anywhere in that window blocks clearance for that check. `evidenceCleared` lists the checks that passed using evidence.
5. For a new page, run `stage <file.md> --dry-run` and review the full candidate. **Done:** it matches the reviewed draft; after draft writes are authorised, run `stage <file.md>` and inspect it in Studio. `stage` requires a matching overlap receipt and refuses existing published IDs and slugs.
6. For an existing page, create a Markdown file with `sanity_id` or `target_slug` and an explicit `fields` list. Fields currently supported are `title`, `description`, `seoTitle`, `seoDescription`, and `richText`. Run `refresh <file.md> --dry-run`. **Done:** the field-by-field diff, protected content, published revision and proposed draft creation match the intended change. Once draft creation is authorised, run `refresh <file.md>`: it creates a draft only if none exists and records the published revision, field diff and draft hash in `flyball-content/pipeline/receipts/<slug>.json` (override the root with `FLYBALL_CONTENT_DIR`). Keep and sync this receipt to the machine used for publication: publication uses it to guard the published revision atomically. Without it, publish follows the ordinary draft promotion path. If creation fails or its outcome is uncertain, inspect Sanity before removing the retained receipt.
7. Run `publish <slug> --dry-run`, inspect the draft status and published revision guard, and review in Studio. For new posts, the staged document must still match the overlap receipt binding. For refreshes, changes outside the fields in the refresh receipt are refused. If the published revision moved, the transaction fails without deleting the draft. **Done:** the intended versions and changes are confirmed. Once publication and deploy are authorised, run `publish <slug>`. A successful Sanity write registers the publication in the local outcomes ledger.
8. **Done:** the specifically correlated deploy succeeds and live verification passes. `deploy-status [--wait] [--timeout <seconds>]` checks the latest run independently; `verify <slug>` checks the post, blog index and sitemap. If publish reports a later dispatch or deploy error, Sanity may already be published: inspect state before retrying.

9. On Monday, run `outcomes collect --json` followed by `outcomes report --since YYYY-MM-DD`. Use the previous brief’s Pacific date and quote the results table. At the monthly audit, run `demand --plan /path/to/plan.json --json` and use `refreshCandidates` to shortlist pages. Check `alreadyPlanned` before proposing a refresh.

## Check for overlapping intent

```sh
node packages/content-cli/bin/flyball.js overlap --title "Crufts 2027 spectator guide" --query "crufts flyball" --plan /path/to/plan.json --json
node packages/content-cli/bin/flyball.js overlap /path/to/draft.md --plan /path/to/plan.json --json
node packages/content-cli/bin/flyball.js overlap --site --gsc /path/to/audit-YYYY-MM-DD.json --json
```

- Draft checks use `primary_query`, `target_query`, the first keyword, then the title. Retrieval returns up to five rivals from published Sanity pages, the GSC cache and the supplied plan. Each result includes its matching tokens or query impressions. Jev judges each pair using the same spend cap as `plan score`.
- `INTENT_OVERLAP` blocks staging and publishing. `INTENT_OVERLAP_REVIEW` exits 2 and gives the editor a decision to make. `LINK_SUGGESTED` exits 0 and includes an internal-link action.
- Draft receipts in `pipeline/overlap-receipts` under the content vault store the SHA-256 of the exact file bytes and the model answers. A receipt expires after seven days. Re-running `overlap` reuses the answers only while the draft and the retrieved rival evidence match. A new or revised rival triggers another Jev check. Any draft edit, including image frontmatter, requires another check. Use the same `--receipt <dir>` for `overlap`, `validate`, `stage` and `publish` if you override the default. For an exceptional override of a missing receipt, set `FLYBALL_ALLOW_NO_OVERLAP=1` and supply `--no-overlap-receipt --reason <text>` to `stage` or `publish`. The command records the reason in `data.overlapReceiptOverride` when it uses the override. Refreshes use their existing revision receipt and are exempt from the overlap gate.
- The default GSC input is the newest dated full audit under `pipeline/` or `FLYBALL_GSC_DIR` (`~/mcp-gsc`). Set `FLYBALL_GSC_AUDIT_DIR` to search a dedicated cache directory or pass `--gsc <file>` to select a file. Use an audit with `gsc_query_page_rows` or a GSC export with `rows`, each containing `keys: [query, page]` and `impressions`. If Search Console query/page rows are unavailable, `overlap` reports `OVERLAP_GSC_UNAVAILABLE` without issuing a receipt. Run `audit` to populate the cache, then rerun the check.
- `overlap --site` uses cached queries and the current sitemap. It ranks live pairs by the sum of the smaller page impression count for each shared query. Site mode makes no Jev calls.

## Refresh example

```yaml
---
target_slug: best-dog-gps-trackers-uk
sanity_revision: "revision-from-reviewed-read"
fields: [seoTitle]
seoTitle: "Reviewed replacement title"
---
```

Editorial metadata such as `slug`, `image_candidates`, `sponsor_card`, `draft_review` and `sources` can remain in the frontmatter; unselected content fields are rejected. `validate` checks the selected fields for refreshes and change specs. It lints selected `seoTitle` and `seoDescription` values. When `richText` is selected, validation checks for an H2, the 1,500-word minimum for guides, affiliate disclosure, broken internal links and image alt text. The ordinary 600-word warning and new-post hero and author checks apply to full drafts. Select `richText` only when the body contains the complete reviewed replacement. If the spec supplies a `slug`, `refresh` checks it against the published document. Protected custom blocks, affiliate annotations and references must remain unchanged. The original targeted workflow additionally uses targeted operations and backups.

## Gotchas

- The static site has no draft preview URL; `preview` reports this and the draft must be reviewed in Studio.
- Markdown images need Sanity asset references; plain Markdown images are rejected. Tables are supported, and custom blocks and affiliate annotations use `flyball:block` comments. Review the result in Studio.
- `validate` errors block publishing. Its warnings come from the squirrelscan rules that fire on live posts, checked on the draft instead: `SEO_TITLE_LENGTH` and `SEO_TITLE_BRAND` (the title plus " | Flyball Hub" fits 75 characters), `META_DESCRIPTION_LENGTH` (70 to 160), `ANSWER_FIRST` (a question heading opens with a short answer that names its subject), `KEYWORD_DENSITY` (no word over 3%), `UK_SPELLING`, `MIXED_QUOTES`, `ANCHOR_CONFLICT`, `INTERNAL_LINK_REPEAT`, `BROKEN_ANCHOR` and `IMAGE_ALT_REDUNDANT`. The publish operator judges each warning: fix it or record why it stays. The rules live in `src/lint.ts`.
- Amazon search-result URLs fail. A 403 or 503 and unverified affiliate stock remain invalid unless supported by current matching evidence.
- Image search checks the tagged Sanity library first, then Unsplash (`UNSPLASH_ACCESS_KEY` or `~/.config/unsplash/access-key`) and Pexels (`PEXELS_API_KEY` or `~/.config/flyball-hub/.pexels-api-key`). All requested tags must match. Missing keys and provider errors are reported. If none returns a result, the final fallback generates an original 1200×630 branded PNG under `~/.cache/flyball-pipeline/covers/`.
- The deploy workflow checks Sanity for published changes every 30 minutes, which catches Studio edits; there is no Sanity webhook. CLI publication sends its own uniquely identified dispatch and waits for that named run. The production concurrency group cancels a stale run.

## Planning and audit

Set `FLYBALL_CONTENT_DIR` to the content vault if it differs from `~/Documents/vaults/flyball-content`. `plan show` prints the saved plan. `plan add "Title" "Notes"` records a candidate needing research. `plan bump 2027-01-05 "Timely title" "Official event date, source and duplicate-check evidence"` evaluates the bump truth table and replaces an eligible evergreen slot and marks it `needs-dalton-ok`; the former draft and its review remain only in `previous`. Tier 1 slots cannot be bumped. These local changes do not publish. `plan score [candidate-json]` retrieves live and planned rivals for the existing duplicate question, then scores the candidate array with Jev; the API key comes from `TYPESAFE_API_KEY` or `~/.config/typesafe/api-key`. Supply each candidate with comparable, sourced SERP gaps, relevant site-query and neighbouring-page evidence; missing target-page rows mean unknown demand. Review the answers, uncertain bump signals and evidence before planning. `plan generate` rebuilds the December 2026–February 2027 proposal from the saved scores and audit; it refuses plans containing manual additions or non-proposed slots. Its schedule and sprint dates are specific to that window.

`audit` fetches the sitemap, published Sanity documents and 90-day Search Console page and query/page rows (using the local GSC service), combining URL variants with impression-weighted position; it writes JSON and Markdown into the vault. It reports missing or ambiguous Sanity sources instead of inventing scores. The refresh priority is `impressions × max(0, average position − 3) × (1 − quality / 10)`: high impressions, distance from the top three and low page quality increase priority. This is a triage heuristic, not predicted traffic. Missing GSC rows remain unranked. Pages assembled from dynamic content may have incomplete Sanity fields; inspect their rendered content before relying on a low score. The Jev usage ledger is in `~/.cache/flyball-pipeline/l7/jev-usage.json`; the default estimated spend cap is $1.50. Set `FLYBALL_JEV_LEDGER` and `FLYBALL_JEV_SPEND_CAP` to isolate and cap a new run. Check the current model price before reuse.


## Measure outcomes and demand

Run these commands from the repo root.

```sh
node packages/content-cli/bin/flyball.js outcomes --due --json
node packages/content-cli/bin/flyball.js outcomes collect --json
node packages/content-cli/bin/flyball.js outcomes report --since YYYY-MM-DD
node packages/content-cli/bin/flyball.js demand --plan /path/to/plan.json --json
```

### Outcomes ledger

- `outcomes --due` lists uncollected windows whose last day is at least three Pacific calendar days ago. `outcomes collect` also checks the latest final date Search Console returns for the site and leaves later windows pending.
- `publish` registers new posts and refreshes after Sanity accepts the write. On `OUTCOMES_REGISTRATION_FAILED`, check the ledger location. Collection can discover new posts from published Sanity documents and refreshes from plan slots marked `published`. Keep the exact `published_at` timestamp and a target URL or slug on the slot or its candidate. An unresolved target or revision date produces `OUTCOMES_REFRESH_UNMATCHED`. Use `--plan <file>` to override `<content dir>/pipeline/plan.json`.
- Discovery starts on the ledger's `startedOn` date, which is the Pacific day of the first publish registration or collection. Run `outcomes collect --backfill YYYY-MM-DD` to discover older publications from that date onward.
- The ledger uses the first 7, 28 and 90 full Pacific days after publication. A refresh baseline covers the same number of days immediately before publication. Ranges outside Search Console retention and paths missing from published Sanity documents are saved with missing metrics.
- Point publishing and reporting at the same ledger directory with `FLYBALL_OUTCOMES_DIR`. It defaults to `<content dir>/pipeline/outcomes/`. `--dir <directory>` overrides it for outcomes commands. Collection saves completed batches in `ledger.json` and skips saved windows on retries. Locks are recovered automatically if the owning process has exited or the lock is over two hours old.
- `outcomes report --since YYYY-MM-DD` selects windows collected strictly after that Pacific date. Refreshes with another publication on the same path before the window closed appear under overlapping publications. Add `--json` for the table in `data.markdown` and the underlying result arrays.

### Sources and demand estimates

- Both commands read final Web Search data through `FLYBALL_GSC_DIR` (default `~/mcp-gsc`) using its existing Python environment and credentials. Read `next` on `GSC_UNAVAILABLE` before retrying. [Search Console Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
- For optional GA4 counts, set `FLYBALL_GA4_PROPERTY_ID` and use an existing credential with Viewer access to that property and the `analytics.readonly` scope. Supply its file path through `FLYBALL_GA4_CREDENTIALS`, `GOOGLE_APPLICATION_CREDENTIALS`, or the local gcloud application-default credentials file. Collection counts `app_cta_click` and `affiliate_click` by session landing page. With `GA4_UNAVAILABLE`, Search Console results are still saved and GA4 metrics are null. GA4 interprets request dates in the property's time zone. Adding GA4 metrics to saved windows requires a separate GA4 backfill. An ordinary collect run skips those windows. [GA4 Data API dimensions and metrics](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema)
- `demand` compares two consecutive 28-day page periods and uses 90 days of query evidence. It returns near-page-one and declining pages, the same competing pairs as `overlap --site` for equivalent query/page data, and query demand that needs editorial review. `--plan` adds `alreadyPlanned` and the matching active slots to each refresh candidate. Check `unmatchedPlanSlots` for active slots without a matching URL or slug. `unknownDemand` lists up to 50 queries with at least 20 impressions, and `unknownDemandCount` includes all unmatched queries with impressions.
- `recoverableClicksEstimate` multiplies recent impressions by the positive CTR gap at the target position. The reference curve and thresholds live in `src/measurement/constants.ts`. `lostClicks` measures the drop from the previous 28 days. Candidates are ranked by the greater of the two values. Check seasonal pages against their comparable season.
