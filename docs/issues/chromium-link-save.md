# A link cannot be saved without opening it

Status: done, 2026-12-16. Added `POST /api/v1/links` (`packages/backend/convex/actions/ingestExternalLink.ts`) with `readingListUrl` SSRF checks, server-side extraction, link-only placeholder fallback (`needsText: true`), and in-place upgrade when saved later from an open tab. Added right-click **Save link to Marginalia** (`contextMenus`, zero extra host permissions) with live saving status and undo. The text below describes the gap before the fix.

## What is missing

Saving a link from the context menu, or queueing several links from a page, is
not offered. The extension saves the page that is open.

## Why it was not added with the save rewrite

Reading a link's article means fetching another origin. With `activeTab` the
extension may read the page the reader clicked on, not an arbitrary address.
Fetching the link needs a host permission for that site, or URL-only ingestion
on the server, which the API deliberately does not have: it accepts extracted
HTML and would otherwise have to invent the article.

## What would settle it

- Either a documented URL-only ingest route with the server's own extractor, or
  an explicit, reader-approved permission per site.
- A check that a link saved this way and the same page saved from its tab do
  not become two articles.
- A decision on what the card says while the server fetches the text.
