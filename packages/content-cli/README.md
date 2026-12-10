# Flyball content CLI

From the repo root, run `node packages/content-cli/bin/flyball.js <command>`. Add `--json` for the `{ok, command, data, error}` envelope. Failures exit non-zero. Tokens come from `SANITY_API_READ_TOKEN`, `SANITY_API_WRITE_TOKEN`, or `~/.config/sanity/token`; keep tokens and real drafts outside this public repo.

## Ordered recipe

1. Check the run's authorisation for each Sanity write and production deploy. **Done:** the exact approval is recorded. Otherwise use dry runs only.
2. Run `search <query>` and `get <slug|id> --markdown` for possible duplicates. **Done:** a new topic is distinct, or the existing page is identified for refresh. Preserve `flyball:block` comments: they carry Studio-only data.
3. Run `images pick --query "<brief>" [--tags moment-box-turn,breed-border-collie]`. **Done:** a suitable image has reviewed alt text, credit, licence and permission; never use a held child-face asset. The result can report missing or unverified information and does not itself approve the image.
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
- The Sanity webhook handles Studio edits. CLI publication also sends its own uniquely identified dispatch, so a webhook can trigger a second, harmless build; the production concurrency group cancels the stale run. The CLI waits for its own named run and reports cancellation or failure instead of accepting an unrelated success. The workflow and webhook must first be configured and merged under separate approval.
