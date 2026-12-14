# A selected passage cannot become a highlight from the browser

Status: open. Raised on 2026-12-14 while building the Chromium extension.

## What is missing

The extension saves the whole page. A reader who selects a sentence and wants
that sentence kept has to open the article in Marginalia and mark it there.
The toolbar and the card offer no way to keep a selection.

## Why it was not added with the save rewrite

A highlight is anchored to the reader's own paragraph model, not to the page's
DOM. The browser selection has to be mapped to the stored article's paragraph
index, and that mapping has to survive the server's HTML cleaning. Getting it
wrong puts the mark on the wrong sentence, which is worse than not offering it.

## What would settle it

- A server-side lookup that finds a quoted passage in the stored article and
  returns its paragraph index, or a create-highlight API that accepts the
  quoted text and does the anchoring itself.
- A decision for text the server cannot find: refuse it, or keep it as a note
  with no anchor.
- A check on the same article saved from the browser and from the iPhone share
  sheet, since both now save the page as the reader sees it.
