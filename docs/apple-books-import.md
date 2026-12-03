# Bounded Apple Books import

This administrative path imports one privately staged, DRM-free publication and its source annotations. It is not whole-library sync, the planned token upload API, or MCP. Export needs local access to Apple Books on macOS. Live import requires existing Convex administrator access and an existing live owner session. It never creates a session, reads session bearer tokens, changes grants, or writes to Apple Books.

## Export directly from Apple Books

Marginalia owns its exporter in `packages/backend/scripts/apple-books-export.ts` and `apple-books-export-source.ts`. It is a Bun/TypeScript port of [Leaf's read-only exporter](https://github.com/planetaryescape/epub/blob/main/scripts/import-annotations.py). Leaf is not a runtime dependency. No Python, Leaf checkout, or Leaf server is required.

Let Books finish iCloud syncing first. Find the original DRM-free `.epub` file for the exact edition you annotated. Finder's display name can differ from the actual filesystem name. This command accepts a ZIP EPUB, not an unpacked Apple Books directory, and does not remove DRM.

From `packages/backend` on the Mac:

```sh
mkdir -p -m 700 "$HOME/.local/share/marginalia/imports"
bun scripts/apple-books-export.ts \
  --book "/absolute/path/to/book.epub" \
  --output "$HOME/.local/share/marginalia/imports/book-YYYYMMDD"
```

The output directory must not already exist, and its parent must exist. An export never overwrites a previous snapshot or import journal. Its files are private (`0700` directories, `0600` files), outside Git:

```text
book-YYYYMMDD/
  .local/books/current.epub
  .local/books/current.annotations.json
  manifest.json
```

The exporter reads the publication's unique OPF identifier and requires exactly one matching Apple Books asset. It opens the Apple databases with SQLite read-only mode and `query_only=ON`. It exports only undeleted type-2 annotations for that asset, retaining the newest row per source UUID. Highlight text, attached notes, raw location, CFI where available, colour, underline kind and both Apple timestamps are retained. Apple dates are converted from the UTC 2001 epoch. Unknown styles, missing required fields and ambiguous editions fail instead of inventing values.

Default databases are discovered under:

```text
~/Library/Containers/com.apple.iBooksX/Data/Documents/BKLibrary/*.sqlite
~/Library/Containers/com.apple.iBooksX/Data/Documents/AEAnnotation/*.sqlite
```

If discovery finds zero or multiple databases, supply `--library-db PATH` and `--annotations-db PATH`. Source databases are never created or modified. Do not copy just a live `.sqlite` file while ignoring its WAL: run the exporter on the Mac, or make a consistent SQLite backup using a read-only source connection.

If the working checkout is on another machine, create a standalone Bun bundle, securely copy it to the Mac and run the same arguments there:

```sh
bun build packages/backend/scripts/apple-books-export.ts \
  --target=bun --outfile=/absolute/private/apple-books-export.js
bun /absolute/private/apple-books-export.js --book "/path/book.epub" \
  --output "/new/private/staging"
```

Only the private staging directory needs transferring back for preparation and import. Preserve its exact bytes and permissions. The bundle is generated output, not a tracked script. Never commit EPUBs, annotations, note bodies, target owner information or import logs.

Attached annotation notes are included automatically. Bookmarks, reading progress and independently authored Markdown documents are not automatically exported. To include a separate Markdown note, copy it into staging and add a `markdownSources` entry with its `file` relative to staging, SHA-256 `sha256`, and original absolute `sources` paths. Deduplicate byte-identical copies into one entry. Leave the generated empty array alone when no independent documents are requested.

## Prepare without writes to Marginalia

Use the exporter above and keep its staged EPUB bytes fixed. Previously staged Leaf exports remain supported. Leaf's unpacked-EPUB packer timestamps its generated mimetype entry, so repacking is not byte-idempotent.

The private directory contains `.local/books/current.epub`, `.local/books/current.annotations.json`, and `manifest.json`. The manifest supplies the source asset ID, matching book checksum, and deduplicated Markdown files with SHA-256 and every original source path.

From `packages/backend`:

```sh
bun scripts/apple-books-prepare.ts /absolute/private/staging
```

Preparation checks checksums and resource limits, validates source records, and places each quote uniquely in a book part. Source-spine evidence disambiguates repeated quotes across parts; ambiguous or missing quotes stop preparation. It does not guess a placement.

The current bounded import accepts at most 100 annotations and 10 independent Markdown documents per book. The exporter does not truncate larger source collections; preparation refuses them. Do not split batches or raise live limits without reviewing validation, mutation bounds and replay verification together.

The reader discards publisher font styling, but a large embedded font can exceed its archive-entry ceiling. Preparation creates a separate deterministic `marginalia-import.epub` without font resources and their manifest entries. It retains publication identity, spine content and images. The original EPUB remains unchanged. Both checksums and omitted resource paths stay in the private `prepared.json`; no global parser limit is relaxed.

For an unchanged-byte import, use `bun scripts/apple-books-prepare.ts /absolute/private/staging --original`. This copies the original archive bytes without removing fonts, editing the OPF or repacking. All engine/archive safety checks still apply. Preparation must report `uploadMatchesOriginal: true`; import verifies the upload digest equals the staged source digest. New journals bind the prepared upload digest, and a changed upload or an uncertain legacy upload must be reconciled before retrying.

The backend pins engine `0.0.3` and selects finite per-operation reading budgets: 2,000,000 visits, 200,000 retained records, 8 MiB complete output and 64 Mi UTF-16 text-work units. The existing 4,000-word and 400,000-byte combined-content unit thresholds remain unchanged. Library defaults, sanitization and source-correspondence rules are not relaxed.

## Import the book using existing functions

```sh
bun scripts/apple-books-import.ts /absolute/private/staging DEPLOYMENT https://personal-reader.example book --apply
```

The script verifies the deployment's actual origin and owner, then uses the existing upload grant and EPUB action. The ordinary book importer may schedule its normal indexing and annotation work using configured providers. This script does not deploy code.

The private journal records upload and start boundaries. An uncertain upload or start is not blindly replayed. A source-checksum filename and a same-title check prevent accidental duplicate books. Run the book or verification phase again after the normal import action publishes.

## Import annotations and documents

The backend must already provide the internal mutation `appleBooksImport:importAnnotations`. Check the selected deployment before use. The scripts do not deploy code; a missing function is not permission for a generic production deployment.

```sh
bun scripts/apple-books-import.ts /absolute/private/staging DEPLOYMENT https://personal-reader.example annotations --apply
bun scripts/apple-books-import.ts /absolute/private/staging DEPLOYMENT https://personal-reader.example verify
```

The mutation checks the origin, claimed owner, readable owner-owned book, source IDs, document checksums and actual quote text in each selected part. It atomically inserts native highlights and user notes.

- Optional `highlights.appleBooks` retains the original annotation ID, asset, original book digest, CFI/location, raw style, colour, attached note and timestamps. Native creation time comes from the source.
- Optional `userNotes.importedDocument` retains document checksum, import key and all source paths. Original Markdown remains the searchable plain body; its displayed text is escaped.
- Existing `articleImportKeys` receipts provide source-ID deduplication and article-scoped deletion tombstones. Replays do not overwrite edits or resurrect deleted marks or notes. Existing article/account cleanup already owns receipt removal. No new table, index, backfill or historical rewrite is needed.
- Native purple highlights retain their kind and colour. The existing four-dot picker is unchanged; painting supports the extra imported colour. Default Apple underlines (raw style zero) become graphite underlines while retaining their original raw style. Other underline mappings are refused rather than guessed.
- Attached source notes become user notes on the same quote. Separately authored documents remain separate book-level notes, not fabricated passage annotations.
- Readwise-export quote copies must not be submitted as a second annotation batch. Byte-identical Markdown copies are staged once with all provenance paths.

Annotation import schedules no model work and exposes no public write endpoint. Unknown fields, unsupported mappings, missing dates, unplaced quotes, cross-library targets and source conflicts fail without partial inserts.

## Validation and rollout

Synthetic Convex tests cover provenance, safe note display, colour/kind retention, replay, deletions, owner edits, wrong origins, other libraries, quote mismatches and document checksums.

Validate backend and frontend together before rollout because purple painting needs matching CSS and the widened mark validator. The additive provenance fields do not change existing rows. Do not run a generic production deploy: explicitly review and approve the intended personal target, preserve its owner/library and compare the candidate with its deployed baseline. No deployment to another reader is implied.

Verify the published book, actual unit text, original annotation IDs, mark/note counts and a zero-create replay. The `verify` phase also checks attached notes one-to-one against their original passage, unit, plain body, escaped display body and creation/modification times. It reports `verifiedAttachedNotes`, `attachedNotesMatch` and `annotationsComplete`; all expected notes must match. Source note bodies and source timestamps are checked in mark provenance too. Signed-in browser reading and Notes remain a separate runtime check; a successful CLI response alone is not browser evidence.

## Operator checklist and recovery

1. Review the staged title, author, publication identifier, asset match, total marks, underlines, attached notes and unlinked locations. Confirm the exact book, not just a similar title.
2. Run preparation without any live writes. Check the original checksum is unchanged and every quote has a unique placement.
3. Explicitly confirm the intended live deployment and reader origin before `--apply`. Book import writes to that library and may trigger its normal configured model work. Annotation import writes native highlights and notes. Prefer these existing internal functions over code deployment or manual database edits.
4. Run the `book --apply` phase. If it returns `started` or `reading`, let the existing action complete, then run `verify` to reconcile its journal. Do not start another upload.
5. Run `annotations --apply`, then `verify`. Run the annotation phase again to prove zero-create replay, then verify again. Retain the private journal as recovery evidence.
6. Open the returned `/read/ARTICLE_ID` in the signed-in reader. Inspect representative coloured marks, an underline if present and attached notes if present. Report CLI evidence separately if browser access is unavailable.

On an uncertain network result, inspect `import-journal.json`, the recorded import and destination library before retrying. Never delete a journal to bypass an uncertainty guard. A same-title existing book needs manual reconciliation, not a second import. Source identity conflicts, mismatched checksums and unplaced quotes are stop conditions. Replays preserve owner edits and deletion tombstones; they are not a way to refresh or overwrite changed source annotations.

Run the exporter seam tests from the repository root with `bun test scripts/apple-books`. They use real temporary SQLite databases and synthetic EPUBs, not private reading data. Run script typechecking from `packages/backend` with `bun x tsc --project scripts/tsconfig.json --noEmit`. The standard root test command includes exporter tests.
