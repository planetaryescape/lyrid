# Two other ways to delete an article handle share links badly

Status: open. Found 2026-12-23 at `623871f6`, with a temporary backend test.
Priority: medium

**Delete article…** warns about share links and keeps a take-down. An article can also be deleted in two other ways, and they do not do both.

| How the article is deleted | Warns that links stop | Keeps a take-down |
| --- | --- | --- |
| **Delete article…** or **Delete book…** | Yes | Yes |
| Remove a feed and its articles | No | Yes |
| **Undo** in Lyrid Capture, on an article | No | Yes |
| **Undo** in Lyrid Capture, on a book | No | **No** |

## A take-down is lost when a book is undone

`deleteExternalArticle` in `packages/backend/convex/externalApi.ts` sends a book to `books.discardBook`. That function deletes the article row itself. It does not call `deleteArticle`, so `closeArticleShares` does not run.

The share rows stay, and they point at an article that is gone. Their links show nothing. A row that was taken down does not get `deletedArticle`, so `takenDownBefore` cannot match it. In the test, the reader saved the same book again and `shares.create` made a new link.

Until this is fixed, the owner can disable the reader's account.

## Links stop without a warning

`articleUse` does not count a share link as use. An article that has a link but no highlights, notes, saved answers, rating or answered reflections goes with its feed. `feeds.removalPreview` does not say that links will stop, so the dialog on the website and the sheet in the app cannot say it. **Undo** in the extension does not ask at all.

## Done when

- A take-down blocks sharing after **Undo** on a book, when the same book is saved again.
- **Undo** on a book leaves no share row for a link that was open.
- The feed dialog and the app's sheet say how many shared articles will go, or articles with an open link stay.
- Someone decides if **Undo** refuses an article with an open link, as it does for one with notes.
- Backend tests cover each path in the table.
