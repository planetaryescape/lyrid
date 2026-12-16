# A PDF cannot be saved from the browser

Status: done, 2026-12-16. Added `POST /api/v1/pdfs/upload-url`, `POST /api/v1/pdfs`, and `GET /api/v1/pdfs/{importId}` backed by the existing 60 MB / 1,500-page `documentImports` + `actions/importPdf` pipeline, preserving source URL and extension external ID for deduplication and undo. In Chromium, `extract.ts` reads the open PDF tab with `credentials: "include"` so PDFs behind sign-in work; scanned PDFs are refused honestly with the same rule as the reader's add menu. The text below describes the gap before the fix.

## What is missing

A PDF opened in Chromium is refused with a card that points at the reader's add
menu. The reader has to download or find the file again to keep it.

## Why it was not added with the save rewrite

The browser has the PDF bytes, but the extension has no PDF text extractor and
the personal API accepts only extracted HTML. Sending the file needs a new
upload route, a size limit and the server's existing PDF pipeline, or a bundled
parser in the extension. Both are larger than this change.

## What would settle it

- A size and page-count limit, and the same text and page-number result the
  reader's add menu produces.
- A decision on scanned PDFs, which need a text layer in the reader today.
- A check against a PDF behind a sign-in, to prove the bytes are fetched with
  the page's cookies rather than anonymously.
