# Flyball content CLI

Run from the repository root with `node packages/content-cli/bin/flyball.js <command>`. Add `--json` for the stable `{ok, command, data, error}` envelope; failures return a non-zero exit status. `SANITY_API_READ_TOKEN` or `SANITY_API_WRITE_TOKEN` overrides the token read at runtime from `~/.config/sanity/token`. Keep tokens and real content drafts in the vault, outside this public repository.

## Commands

- `search <query>` finds published blog, breed, page and organisation documents. `get <slug|id> [--markdown]` reads one published document and optionally renders its rich text as Markdown. Unrepresentable Studio blocks are retained as `flyball:block` JSON comments; keep these intact.
- `validate <file.md>` checks the frontmatter, headings, word count, image alt text, affiliate disclosure and published internal slugs. A warning is not a completed quality gate: review it.
- `stage <file.md> --dry-run` prints a prospective draft. Without `--dry-run` it creates or revision-guards a deterministic Sanity draft. It refuses an existing published ID or slug: use the approved targeted-refresh workflow for existing content.
- `diff <file.md>` compares supplied fields and the body against a published document. This is a review aid, not permission to overwrite existing content.
- `preview <slug>` reports that the static production site has no draft preview URL. Review the draft in Studio.
- `links verify <file.md|slug>` follows outbound links and checks Amazon tags, Amazon search URLs and Awin IDs. A 503 from Amazon is unverified, not a pass; check stock manually. A failed or unverified link makes the command fail.
- `publish <slug> --dry-run` prints guarded promotion mutations for an existing draft. `publish <slug> --dry-run --file <file.md>` prints a hypothetical fixture promotion without fetching or writing a draft. Without `--dry-run`, it promotes a Sanity draft, waits for a later deploy run and checks the live site. A reported deployment failure after mutation means Sanity was already published.
- `deploy-status [--wait] [--timeout <seconds>]` reads the latest `deploy-static.yml` run using authenticated `gh`; wait defaults to 600 seconds. It reports a missing workflow cleanly.
- `verify <slug>` checks the published post's HTTP status and H1, a link on the blog index, and its sitemap entry.

## Ordered publish recipe

1. Confirm the current run's authorisation covers the exact Sanity write and production deploy. Done when approval is recorded; otherwise stop at dry runs.
2. Search for the topic and read potential duplicates. Done when the post is distinct or an existing page is selected for the approved refresh workflow.
3. Finish the vault draft, source ledger, SEO and humanizer passes, licensed hero image with alt text, and active sponsor placement. Done when each required quality pass is recorded independently; the CLI does not establish these editorial facts.
4. Run `validate <file.md> --json` and `links verify <file.md> --json`. Done when there are no errors, warnings have been reviewed and every affiliate product and its stock has been checked manually. Amazon bot blocks need manual verification.
5. Run `stage <file.md> --dry-run --json`; inspect the full document, including image references and sponsor blocks. Done when it matches the reviewed draft. After Sanity draft writes are authorised, run `stage <file.md> --json`, then review the resulting draft in Studio.
6. Run `publish <slug> --dry-run --json` and inspect both revision guards and the resulting changes. Done when the reviewed draft and current published revision are the intended versions. Once publishing and deployment are authorised, run `publish <slug> --json`.
7. Done only when the deploy succeeds and `verify <slug> --json` passes. Sanity publishes do not update the static site on their own. If the deploy workflow or webhook is not configured, stop and report the already-published Sanity state rather than retrying publication blindly.

## Markdown and limits

Use YAML frontmatter with `title`, `description`, `slug`, `publishedAt`, and a reviewed `image` object containing `asset._ref` and `alt`. The default author is the existing site author; pass `authors` to select another. Tables become Sanity table blocks. Use a `<!-- flyball:block {JSON} -->` line for an existing Sanity image, sponsor placement or other custom block. Plain Markdown images are rejected because a URL is not a Sanity asset reference. Review each block in Studio.

The converter retains nonstandard blocks and affiliate-annotated text in JSON comments, which makes their details inspectable but less convenient to edit as Markdown. Deep comparison of rich-text annotations and preserving their metadata through free-form edits need further work. Link checks cannot establish product stock. Deployment waiting checks run creation time and outcome, not which Sanity event triggered the run; independently confirm the run corresponds to the publish before relying on it.

## Planning and audit

Set `FLYBALL_CONTENT_DIR` to the content vault if it differs from `~/Documents/vaults/flyball-content`. `plan show` prints the saved plan. `plan add "Title" "Notes"` records a candidate needing research. `plan bump 2027-01-05 "Timely title" "Official event date, source and duplicate-check evidence"` evaluates the bump truth table and replaces an eligible evergreen slot and marks it `needs-dalton-ok`; Tier 1 slots cannot be bumped. These local changes do not publish. `plan score [candidate-json]` scores the candidate array with Jev; the API key comes from `TYPESAFE_API_KEY` or `~/.config/typesafe/api-key`. Supply each candidate with comparable, sourced SERP gaps, relevant site-query and neighbouring-page evidence; missing target-page rows mean unknown demand. Review the answers, uncertain bump signals and evidence before planning. `plan generate` rebuilds the December 2026–February 2027 proposal from the saved scores and audit; it refuses plans containing manual additions or non-proposed slots. Its schedule and sprint dates are specific to that window.

`audit` fetches the sitemap, published Sanity documents and 90-day Search Console page rows (using the local GSC service), combining URL variants with impression-weighted position; it writes JSON and Markdown into the vault. It reports missing or ambiguous Sanity sources instead of inventing scores. The refresh priority is `impressions × max(0, average position − 3) × (1 − quality / 10)`: high impressions, distance from the top three and low page quality increase priority. This is a triage heuristic, not predicted traffic. Missing GSC rows remain unranked. Pages assembled from dynamic content may have incomplete Sanity fields; inspect their rendered content before relying on a low score. The Jev usage ledger is in `~/.cache/flyball-pipeline/l7/jev-usage.json`; the default estimated spend cap is $1.50. Set `FLYBALL_JEV_LEDGER` and `FLYBALL_JEV_SPEND_CAP` to isolate and cap a new run. Check the current model price before reuse.
