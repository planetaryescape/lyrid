# Saved text joins two words at a line break

Status: open, 2026-12-31.

## What is wrong

When a paragraph has a `<br>` between two words, the paragraph text that the server uses for notes joins them. A margin note's passage then reads `riverwhere` for `river<br>where`. The reader sees the joined word in the name of a dot on the original page and in the note's quote.

`extractParagraphs` in `packages/backend/convex/lib/paragraphAnchor.ts` collects text and adds nothing for a void tag. The page tools still find the passage, because the match ignores the missing space. A backend test, `a line break inside the passage` in `apiTokens.test.ts`, fixes the current text.

## Why it stays for now

Stored notes and marks keep their positions as character offsets in this text. A space at each `<br>` moves every later offset in that paragraph, so old notes can land on the wrong words.

## What would settle it

- Add the space only to the text that a person sees, and keep the stored offsets.
- Or add it to the stored text and move the offsets of the existing notes and marks in the same change.
