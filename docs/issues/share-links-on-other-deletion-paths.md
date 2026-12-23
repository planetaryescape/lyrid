# Other ways to delete an article handled share links badly

Status: done 2026-12-23.
Priority: medium

An article can be deleted in more than one way. This table shows what each one does with its share links.

| How the article is deleted | An open link | Keeps a take-down |
| --- | --- | --- |
| **Delete article…** or **Delete book…** | Stops, and the question says so | Yes |
| Remove a feed and its articles | Stops, and the question says so (in the app from version 1.4.2) | Yes |
| **Undo** in Lyrid Capture, on an article or a book | The article stays, and the card says why | Yes |

## What was wrong

- **Undo** on a book lost a take-down, because `books.discardBook` deletes the article row itself and did not call `closeArticleShares`. It calls it now.
- Removing a feed did not say that links stop. `feeds.removalPreview` now returns `unreadShared` and `allShared`: the number of articles with an open link that each choice removes. The website and the app show that number.
- **Undo** stopped an open link without a warning. `deleteExternalArticle` now refuses with `has_share_link`, as it does with `has_notes` for an article that the reader wrote on. The reader can turn the link off and undo again.

Lyrid Capture 0.5.0 and earlier show the notes reason for every refusal. They keep the article too, but say that the reader has written on it. Version 0.5.1 gives the right reason.
