# Flyball content CLI

From the repo root, run `node packages/content-cli/bin/flyball.js <command>`. Add `--json` for the `{ok, command, data, error}` envelope. Failures exit non-zero. Tokens come from `SANITY_API_READ_TOKEN`, `SANITY_API_WRITE_TOKEN`, or `~/.config/sanity/token`; keep tokens and real drafts outside this public repo.

## Ordered recipe

1. Check the run's authorisation for each Sanity write and production deploy. **Done:** the exact approval is recorded. Otherwise use dry runs only.
2. Run `search <query>` and `get <slug|id> --markdown` for possible duplicates. **Done:** a new topic is distinct, or the existing page is identified for refresh. Preserve `flyball:block` comments: they carry Studio-only data.
3. Run `images pick --query "<brief>" [--tags moment-box-turn,breed-border-collie]`. **Done:** a suitable image has reviewed alt text, credit, licence and permission; never use a held child-face asset. The result can report missing or unverified information and does not itself approve the image. Then run `images use <file.md> <source> --alt "<what the image shows>" [--credit "<credit>"] [--dry-run]`. The source is a Sanity asset ID, a Pexels photo page, an https image URL or a local file. It uploads the image to Sanity, records alt text, credit and source on the asset, and sets the draft's `image` frontmatter. Pexels pages fill in the credit; other outside images need `--credit`.
4. Finish the vault draft, source ledger, SEO and humanizer passes, disclosure and sponsor placement. Run `validate <file.md>` and `links verify <file.md>`. **Done:** there are no validation errors, warnings are reviewed, links pass, and affiliate stock is manually checked.
5. For a new page, run `stage <file.md> --dry-run` and review the full candidate. **Done:** it matches the reviewed draft; after draft writes are authorised, run `stage <file.md>` and inspect it in Studio. `stage` refuses existing published IDs and slugs.
6. For an existing page, create a Markdown file with `sanity_id` or `target_slug` and an explicit `fields` list. Fields currently supported are `title`, `description`, `seoTitle`, `seoDescription`, and `richText`. Run `refresh <file.md> --dry-run`. **Done:** the field-by-field diff, protected content, published revision and proposed draft creation match the intended change. Once draft creation is authorised, run `refresh <file.md>`: it creates a draft only if none exists and records the published revision, field diff and draft hash in `flyball-content/pipeline/receipts/<slug>.json` (override the root with `FLYBALL_CONTENT_DIR`). Keep and sync this receipt to the machine used for publication: publication uses it to guard the published revision atomically. Without it, publish follows the ordinary draft promotion path. If creation fails or its outcome is uncertain, inspect Sanity before removing the retained receipt.
7. Run `publish <slug> --dry-run`, inspect the draft status and published revision guard, and review in Studio. A changed draft hash means it has changed since the receipt; changes outside selected fields are refused. If the published revision moved, the transaction fails without deleting the draft. **Done:** the intended versions and changes are confirmed. Once publication and deploy are authorised, run `publish <slug>`.
8. **Done:** the specifically correlated deploy succeeds and live verification passes. `deploy-status [--wait] [--timeout <seconds>]` checks the latest run independently; `verify <slug>` checks the post, blog index and sitemap. If publish reports a later dispatch or deploy error, Sanity may already be published: inspect state before retrying.

## Refresh example

```yaml
---
target_slug: best-dog-gps-trackers-uk
sanity_revision: "revision-from-reviewed-read"
fields: [seoTitle]
seoTitle: "Reviewed replacement title"
---
```

Select `richText` only when the body contains the complete reviewed replacement. Protected custom blocks, affiliate annotations and references must remain unchanged. The original targeted workflow additionally uses targeted operations and backups.

## Gotchas

- The static site has no draft preview URL; `preview` reports this and the draft must be reviewed in Studio.
- Markdown images need Sanity asset references; plain Markdown images are rejected. Tables are supported, and custom blocks and affiliate annotations use `flyball:block` comments. Review the result in Studio.
- `validate` errors block publishing. Its warnings come from the squirrelscan rules that fire on live posts, checked on the draft instead: `SEO_TITLE_LENGTH` and `SEO_TITLE_BRAND` (the title plus " | Flyball Hub" fits 75 characters), `META_DESCRIPTION_LENGTH` (70 to 160), `ANSWER_FIRST` (a question heading opens with a short answer that names its subject), `KEYWORD_DENSITY` (no word over 3%), `UK_SPELLING`, `MIXED_QUOTES`, `ANCHOR_CONFLICT`, `INTERNAL_LINK_REPEAT`, `BROKEN_ANCHOR` and `IMAGE_ALT_REDUNDANT`. The publish operator judges each warning: fix it or record why it stays. The rules live in `src/lint.ts`.
- Amazon 503 responses and affiliate stock are unverified; Amazon search-result URLs fail. A successful link check does not prove stock.
- Image search checks the tagged Sanity library first, then Unsplash (`UNSPLASH_ACCESS_KEY` or `~/.config/unsplash/access-key`) and Pexels (`PEXELS_API_KEY` or `~/.config/flyball-hub/.pexels-api-key`). All requested tags must match. Missing keys and provider errors are reported. If none returns a result, the final fallback generates an original 1200×630 branded PNG under `~/.cache/flyball-pipeline/covers/`.
- The deploy workflow checks Sanity for published changes every 30 minutes, which catches Studio edits; there is no Sanity webhook. CLI publication sends its own uniquely identified dispatch and waits for that named run. The production concurrency group cancels a stale run.

## Planning and audit

Set `FLYBALL_CONTENT_DIR` to the content vault if it differs from `~/Documents/vaults/flyball-content`. `plan show` prints the saved plan. `plan add "Title" "Notes"` records a candidate needing research. `plan bump 2027-01-05 "Timely title" "Official event date, source and duplicate-check evidence"` evaluates the bump truth table and replaces an eligible evergreen slot and marks it `needs-dalton-ok`; Tier 1 slots cannot be bumped. These local changes do not publish. `plan score [candidate-json]` scores the candidate array with Jev; the API key comes from `TYPESAFE_API_KEY` or `~/.config/typesafe/api-key`. Supply each candidate with comparable, sourced SERP gaps, relevant site-query and neighbouring-page evidence; missing target-page rows mean unknown demand. Review the answers, uncertain bump signals and evidence before planning. `plan generate` rebuilds the December 2026–February 2027 proposal from the saved scores and audit; it refuses plans containing manual additions or non-proposed slots. Its schedule and sprint dates are specific to that window.

`audit` fetches the sitemap, published Sanity documents and 90-day Search Console page rows (using the local GSC service), combining URL variants with impression-weighted position; it writes JSON and Markdown into the vault. It reports missing or ambiguous Sanity sources instead of inventing scores. The refresh priority is `impressions × max(0, average position − 3) × (1 − quality / 10)`: high impressions, distance from the top three and low page quality increase priority. This is a triage heuristic, not predicted traffic. Missing GSC rows remain unranked. Pages assembled from dynamic content may have incomplete Sanity fields; inspect their rendered content before relying on a low score. The Jev usage ledger is in `~/.cache/flyball-pipeline/l7/jev-usage.json`; the default estimated spend cap is $1.50. Set `FLYBALL_JEV_LEDGER` and `FLYBALL_JEV_SPEND_CAP` to isolate and cap a new run. Check the current model price before reuse.
