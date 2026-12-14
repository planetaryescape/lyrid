# The end of a section longer than 120,000 characters gets no margin notes

Status: done, 2026-12-14. Found the same day in the review of [PR #144](https://github.com/planetaryescape/marginalia/pull/144). No section is now longer than 120,000 characters (`sectionRanges` in `packages/backend/convex/lib/readingSections.ts`, and `ReadingSections` in `apps/ios/Desk/Alongside.swift`). The text below "What happened" describes the limit before the fix.

## What the fix does

- A text is cut into 12 sections as before when each section fits in one reading.
- When the text that is left after 11 sections is longer than 120,000 characters, it is cut again at the usual size. The last section takes the rest only when the rest fits.
- A text of more than 1,440,000 characters gets sections of at most 120,000 characters, so it has more than 12.

## What it does to stored data

A text whose 12th section fits is cut exactly as before, so its stored rows do not change. On 2026-12-14 that was every text in the live library: 8 articles had more than 120,000 characters, the longest section was 28,877 characters, and the old and the new cut gave the same sections for each. The library held 27 pass rows for 9 articles and no shared reading of a section.

For a text whose cut does change, nothing is moved:

- When only the text after 11 sections is cut again, sections 1 to 11 keep their numbers and their text. Section 12 becomes shorter and keeps its start, and the earlier reading of it covered all of its new text. Its pass row stays correct.
- A shared reading is kept by a hash of the section text and of the list of sections. That hash changes, so the next request for that section writes a new reading. Notes that are in the margin stay, and a new note on the same passage is not added.
- A text of more than 1,440,000 characters gets new section numbers. Its pass rows then name other text. No such text is in the live library. A deployment that has one must delete the `marginaliaPasses` rows of that article, and the sections are then read again as the reader gets near them.

## Old iPhone builds

An iPhone build from before this fix cuts a text into at most 12 sections. For a text whose cut changes, such a build does not ask for a section after the 12th as the reader gets near it. **More margin notes** still reaches those sections, because the server finds the section from the reader's place.

## What happened

A long article is cut into at most 12 sections (`sectionRanges` in `packages/backend/convex/lib/readingSections.ts`). The last section takes all the text that is left. A reading shows the model only the first 120,000 characters of its part (`material` in `packages/backend/convex/lib/sharedCommentary.ts`).

When a section is longer than 120,000 characters, the text after that point in the section gets no notes. This holds for the notes written as the reader gets near the section, and for **More margin notes** asked from that place.

It needs an article of about 1,440,000 characters (240,000 words) or more, where each of the 12 sections passes the limit. A shorter text can reach it in its last section when the earlier cuts all fall early. A text of 400,000 characters can then have a last section of about 143,000.

A book is not affected, because a book is read by the part.

## Why it was left

Both fixes change stored data:

- More than 12 sections, or a second cut of a long section, moves the section numbers. Each section's pass row and shared reading is kept by number.
- A window of the section that follows the reader has the same source hash as the section, so two readers could not share one reading.

## The fix that was chosen

More sections. A window inside a section needs a second address for every stored reading, pass row and request, on the website and in the iPhone app. More sections keeps one address. It moves no numbers for a text of up to 1,440,000 characters.
