# Undo in Lyrid Capture stops share links without a warning

Status: open, needs a decision. Found 2026-12-23. The two other problems that this issue described are fixed: see "Fixed on 23 December 2026" below.
Priority: low

An article can be deleted in four ways. This table shows what each one does with its share links.

| How the article is deleted | Says that links stop | Keeps a take-down |
| --- | --- | --- |
| **Delete article…** or **Delete book…** | Yes | Yes |
| Remove a feed and its articles | Yes, in the app from version 1.4.2 | Yes |
| **Undo** in Lyrid Capture, on an article | No | Yes |
| **Undo** in Lyrid Capture, on a book | No | Yes |

## What is left

**Undo** removes an article that the extension saved, if the reader has not used it. `articleUse` does not count a share link as use, so an article with an open link is removed and its links stop. **Undo** does not ask a question first, so the reader does not learn this.

## Done when

- Someone decides if **Undo** refuses an article with an open link, as it does for one with notes.
- If it refuses, a backend test covers an article and a book, and the extension says why the article stays.

## Fixed on 23 December 2026

- **Undo** on a book lost a take-down, because `books.discardBook` deletes the article row itself and did not call `closeArticleShares`. It calls it now. Open links are removed, and a take-down stays when the reader saves the same book again.
- Removing a feed did not say that links stop. `feeds.removalPreview` now returns `unreadShared` and `allShared`: the number of articles with an open link that each choice removes. The website and the app show that number.
