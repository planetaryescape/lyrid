# Time-window picks mishandle articles with no reading-time estimate

Status: closed 2026-10-28, can't happen. Every path that creates or fills an article requires a number for `estimatedReadMinutes`: feed extraction and imports (`articles.ts`, both validators), PDF and book records (`books.ts`, `actions/importPdf.ts`) and Bible readings (`bible.ts`, computed from the word count). Read at `ea675dd`. Reopen this if a new source stores articles without one; the backfill below is still the fix then.

Found by an independent review of `b4174ba` on 2026-10-16. Both cases need an unread, annotated article with no `estimatedReadMinutes`. None exist today: ingest always sets the estimate (`packages/backend/convex/lib/ingest.ts#L92`). Fix these if a source ever stores articles without an estimate.

- **Ordering:** `suggestions.moreForWindow` pages by the stored estimate, and Convex sorts a missing value below every number. An unestimated article whose word count makes it an exact fit comes after every estimated article, however short.
- **Shortest:** `suggestions.shortestUnread` reads at most 100 unestimated articles (`UNESTIMATED_SCAN`), so a shorter one past the first 100 is missed.

A fix that covers both is to backfill `estimatedReadMinutes` from `wordCount` for any article missing it, so the index order is the effective order.
