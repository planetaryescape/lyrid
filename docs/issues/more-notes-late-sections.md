# More margin notes does not reach the late sections of a very long article

Status: done, 2026-12-14. The reader page now sends how far through the text the reader is (`progress`) with `actions/moreNotes:add`. `openMore` in `sharedCommentary.ts` turns a place past the first 120,000 characters into the section at that place (`sectionPastImportAt` in `lib/readingSections.ts`). The text below describes the limit before the fix.

## What happens

**More margin notes** in the reader menu adds notes to the shared reading of an article. That reading covers the first 120,000 characters (about 20,000 words). The text after that is read in sections, one at a time, as the reader gets near each one (`actions/readAlongside.ts`, scope `section`).

A request for more notes adds to the first part only. A reader who is deep in a longer article gets no new notes where they are.

## Why it was left

The request has no section number. The reader page does not know the sections, which `sectionRanges` in `packages/backend/convex/lib/readingSections.ts` cuts on the server.

## Fix

1. Send the reader's place (a character offset, or a share of the text) with `actions/moreNotes.add`.
2. On the server, find the section that holds that place. If it ends after 120,000 characters, use the part `{ scope: "section", index }`.
3. `openMore` and `publishMore` in `sharedCommentary.ts` already take a part. Check that `placeMargin` keeps section notes at their own offset, as the test "place a late section at its own position" does.

## Related

The iPhone app has no **More margin notes** control. See [ios-more-margin-notes](ios-more-margin-notes.md).
