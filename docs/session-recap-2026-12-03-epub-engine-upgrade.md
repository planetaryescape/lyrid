# Session recap: EPUB engine 0.0.3 and original-byte Apple Books import

Date: 2026-12-03
Workspace: Marginalia, with upstream work in `planetaryescape/epub`

## In brief

Published EPUB engine `0.0.3`, upgraded Marginalia, and deployed the backend serving `https://read.guidefari.com`. Imported the unchanged *Writing an Interpreter in Go* EPUB and verified all 21 reader parts, 7 highlights and 1 attached note.

Annotation replay created no duplicate highlights or notes. The implementation is committed and pushed as `db7581440829b77843ba7521c022dc0a1e8154ed`; local checks, the build and GitHub CI passed.

## Narrative

The import needed larger, explicitly consumer-owned EPUB processing budgets rather than altered book bytes or relaxed global defaults. The upstream release added configurable budgets, transitive limits, instrumentation and an optional OpenTelemetry adapter owned by the consumer.

Marginalia's existing Apple Books preparation always removed fonts, edited package metadata and repacked the archive. The new `--original` mode bypasses those transformations while still validating through the real import adapter. Prepared uploads and import journals are bound to their digest so a retry cannot silently substitute different bytes or adopt an uncertain legacy upload.

The first original-byte preparation regression failed with `not_epub`. The fixture compressed the EPUB mimetype entry; storing the generated archive uncompressed fixed the fixture without changing production parsing rules.

Before deployment, a private Convex export was taken with file storage. ZIP integrity, auth-component inclusion, storage inclusion and private permissions were verified. Deployment explicitly targeted the existing live `diligent-owl-394` backend, which is a Convex development deployment despite serving the live reader.

After deployment, the book was imported once, followed by its source annotations. Verification compared every published reader part with the local projection and checked attached-note preservation. A second annotation import skipped all seven existing highlights and created nothing.

## Decisions and lessons

- Keep engine defaults safe. Marginalia explicitly selects `visitedNodes: 2_000_000`, `outputNodes: 200_000`, `outputBytes: 8 * 1024 * 1024` and `textWorkLimit: 64 * 1024 * 1024`.
- Preserve the existing per-unit caps of 4,000 words and 400,000 combined content bytes.
- Preserve the original archive instead of rewriting it to bypass parser limits.
- Reject changed upload digests and uncertain original-byte adoption before remote operations.
- Deploy only the backend for this change. No schema or frontend source changes were needed.
- A completed import normally deletes its temporary uploaded archive. Verify the consumed upload grant's fingerprint and the published projection rather than expecting the original file to remain in storage.
- JSR's generated npm metadata installs `@opentelemetry/api` as a regular dependency. No telemetry SDK or exporter is installed, and provider ownership remains with the consumer.

## Work and references

- Changed: `packages/backend/package.json` and `bun.lock`, pinned engine `0.0.3`.
- Changed: `packages/backend/convex/lib/epub/engineAdapter.ts`, explicit consumer budgets.
- Changed: `packages/backend/scripts/apple-books-prepare.ts`, original-byte preparation.
- Changed: `packages/backend/scripts/apple-books-import.ts`, digest-bound retry safeguards.
- Created: `packages/backend/convex/lib/epub/engineBudgets.test.ts`, large-content regression preserving unit caps.
- Created: `scripts/apple-books/prepare.test.ts`, original-byte and existing default-mode preparation regressions.
- Changed: [Apple Books import guide](apple-books-import.md), preparation and retry documentation.
- Upstream: [EPUB PR #3](https://github.com/planetaryescape/epub/pull/3).
- Upstream design and release evidence: `planetaryescape/epub`, `docs/consumer-owned-resource-budgets.md`.
- CI: [Marginalia upgrade checks](https://github.com/planetaryescape/lyrid/actions/runs/47155481117).

Private source archives, annotation snapshots, import journals, backups and verification logs remain outside Git under `~/.local/share/marginalia/`. This recap deliberately excludes annotation text and live record identifiers.

## Commands and verification

Commands below were run from the repository root unless a different directory is stated.

- `bun test scripts/apple-books`: 7 passed.
- `bun run --cwd packages/backend test convex/lib/epub --maxWorkers=2`: focused backend EPUB checks passed.
- `bun x tsc --project packages/backend/scripts/tsconfig.json --noEmit`: administrative scripts typechecked.
- `bun run check && bun run build`: passed; existing lint warnings remained.
- `git diff --check`: passed.
- From `packages/backend`: `CONVEX_DEPLOYMENT=dev:diligent-owl-394 bun x convex dev --once --typecheck enable --codegen disable --tail-logs disable`: live backend update completed.
- From `packages/backend`, the administrative importer ran `book --apply`, `annotations --apply`, `verify`, a second `annotations --apply`, and another `verify`, using the private staging directory and verified live target.

Observed live results:

| Check | Result |
| --- | --- |
| Published reader parts | 21, all matched the verified projection |
| First part readable | Verified by backend checks |
| Source archive unchanged | Verified |
| Original upload fingerprint | Verified against the consumed upload grant |
| Time from queued to readable | 41.559 seconds |
| Imported highlights | 7 |
| Verified attached notes | 1, content matched |
| Unplaced source annotations | 0 |
| Replay | 0 highlights created, 0 notes created, 7 skipped |
| Temporary archive cleanup | Removed after publication, as designed |
| GitHub CI | Passed |

## Commits

- Upstream `16d8095f9040d73e2b6c927c5da85178d429a7d7`: merged EPUB PR #3.
- Upstream `a7cb62c`: corrected relay handling for trusted startup URLs with nondefault HTTPS ports.
- Upstream `14c44ee`: fixed JSR publishing resolution; engine `0.0.3` was published and verified from the registry.
- Upstream `c71556f`: recorded release verification and the JSR dependency caveat.
- Marginalia `db7581440829b77843ba7521c022dc0a1e8154ed`: `feat(import): adopt EPUB engine 0.0.3 for original-byte imports`.

## Open threads

- Signed-in visual verification of the reader and Notes was not completed. Backend projection and annotation verification passed.
- AI annotation work is separate from imported source annotations: the final status check showed 20 deferred parts and 1 skipped part.
- An earlier Leaf interactive smoke still refused at spine index 2; its cause remains unclassified. Library and all-chapter Chromium checks passed, and this did not block the verified Marginalia import.
- Retained local Tempo verification was unavailable. HTTPS export to a test receiver was verified earlier, not delivery into that retained Tempo instance.
