# Bounded Apple Books import

This administrative path imports one privately staged, DRM-free publication and its source annotations. It is not whole-library sync, the planned token upload API, or MCP. It requires existing Convex administrator access and an existing live owner session. It never creates a session, reads session bearer tokens, changes grants, or writes to Apple Books.

## Prepare without writes to Marginalia

Reuse Leaf's read-only annotation exporter and privately staged EPUB. Keep the original ZIP bytes fixed: Leaf's unpacked-EPUB packer timestamps its generated mimetype entry, so repacking is not byte-idempotent.

The private directory contains `.local/books/current.epub`, `.local/books/current.annotations.json`, and `manifest.json`. The manifest supplies the source asset ID, matching book checksum, and deduplicated Markdown files with SHA-256 and every original source path.

From `packages/backend`:

```sh
bun scripts/apple-books-prepare.ts /absolute/private/staging
```

Preparation checks checksums and resource limits, validates source records, and places each quote uniquely in a book part. Source-spine evidence disambiguates repeated quotes across parts; ambiguous or missing quotes stop preparation. It does not guess a placement.

The reader discards publisher font styling, but a large embedded font can exceed its archive-entry ceiling. Preparation creates a separate deterministic `marginalia-import.epub` without font resources and their manifest entries. It retains publication identity, spine content and images. The original EPUB remains unchanged. Both checksums and omitted resource paths stay in the private `prepared.json`; no global parser limit is relaxed.

## Import the book using existing functions

```sh
bun scripts/apple-books-import.ts /absolute/private/staging DEPLOYMENT https://personal-reader.example book --apply
```

The script verifies the deployment's actual origin and owner, then uses the existing upload grant and EPUB action. The ordinary book importer may schedule its normal indexing and annotation work using configured providers. This script does not deploy code.

The private journal records upload and start boundaries. An uncertain upload or start is not blindly replayed. A source-checksum filename and a same-title check prevent accidental duplicate books. Run the book or verification phase again after the normal import action publishes.

## Import annotations and documents

The local candidate adds one internal mutation, `appleBooksImport:importAnnotations`. Its rollout requires approval for the specific personal target before use.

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

Verify the published book, actual unit text, original annotation IDs, mark/note counts and a zero-create replay. Signed-in browser reading and Notes remain a separate runtime check; a successful CLI response alone is not browser evidence.
