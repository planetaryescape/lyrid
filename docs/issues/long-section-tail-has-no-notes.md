# The end of a section longer than 120,000 characters gets no margin notes

Status: open. Found 2026-12-14 in the review of [PR #144](https://github.com/planetaryescape/marginalia/pull/144).

## What happens

A long article is cut into at most 12 sections (`sectionRanges` in `packages/backend/convex/lib/readingSections.ts`). The last section takes all the text that is left. A reading shows the model only the first 120,000 characters of its part (`material` in `packages/backend/convex/lib/sharedCommentary.ts`).

When a section is longer than 120,000 characters, the text after that point in the section gets no notes. This holds for the notes written as the reader gets near the section, and for **More margin notes** asked from that place.

It needs an article of about 1,440,000 characters (240,000 words) or more, where each of the 12 sections passes the limit. A shorter text can reach it in its last section when the earlier cuts all fall early. A text of 400,000 characters can then have a last section of about 143,000.

A book is not affected, because a book is read by the part.

## Why it was left

Both fixes change stored data:

- More than 12 sections, or a second cut of a long section, moves the section numbers. Each section's pass row and shared reading is kept by number.
- A window of the section that follows the reader has the same source hash as the section, so two readers could not share one reading.

## Fix

Decide between the two. Then move the existing pass rows and section readings to the new numbers, or key a section reading by its text and its window.
