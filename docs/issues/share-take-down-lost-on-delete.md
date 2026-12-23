# A reader can share a taken-down article again after deleting it

Status: done 2026-12-22. The take-down now stays with the title and hashes of the feed ID, address and stored text. The text below describes the backend before the change. **Undo** in Lyrid Capture on a book lost the take-down until 23 December 2026: see [the issue](share-links-on-other-deletion-paths.md).
Priority: high

## What happens

The owner takes a shared page down under **Settings → Readers**. The reader cannot share that article again, because `shares.create` refuses while a row in `articleShares` has `takenDownAt`.

The reader then deletes the article. `deleteArticle` in `packages/backend/convex/lib/feedRemoval.ts` calls `discardArticleShares`, which removes every share row and its reports, including the row that was taken down. If the reader adds the same address again, the article gets a new ID with no share rows, and `shares.create` makes a new link.

This was checked on 22 December 2026 at `4085787e` with a temporary backend test: take down, `articles.remove`, insert the same article again, `shares.create`. The last call succeeded.

Until this is fixed, the owner can disable the reader's account.

## Done when

- A take-down still blocks sharing after the reader deletes the article and adds the same address again.
- The owner still sees the take-down and can put it back.
- Deleting an account still removes its share data.
- A backend test covers take-down, delete, add again and share.
