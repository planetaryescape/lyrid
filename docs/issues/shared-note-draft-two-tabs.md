# Two tabs that share a draft can overwrite a note after a lost reply

Status: open, 2026-12-31. Found in review of the reading tools on the original page.

## What a reader meets

1. The reader types a note on the whole article in one tab, then opens the same article in a second tab. Both tabs hold the same draft and the same save key.
2. The reader saves different words in each tab. The first save makes a note. The second save finds that note and makes its own note with a new key.
3. The reply to the second save is lost, and the reader selects **Save note** again.

The second tab did not store the new key. The retry finds the first note and replaces its words.

This needs two tabs with one draft and a lost reply at the same time. One of them alone gives two correct notes.

## What would settle it

Store the new key in the draft before the second request (`addReadingNote` and `saveNewPassageNote` in `apps/chromium-extension/src/reading/frame/use-reading-session.ts`).
