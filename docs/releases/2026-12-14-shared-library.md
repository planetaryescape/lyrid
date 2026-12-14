# Readers share one copy of a text, and a margin note can be copied

Released 2026-12-14 to https://reader.bhekani.com through [PR #142](https://github.com/planetaryescape/marginalia/pull/142) and [PR #140](https://github.com/planetaryescape/marginalia/pull/140). The backend `stoic-hare-718` (updated 15:36:15 UTC) and the Vercel production deployment `dpl_CSASJzZ8QtZujQ6eonhF2oTieimc` (live from 15:36:51 UTC) run `99205fbf`. The website was built from `f95375f7`, the head of #142, whose file tree is equal to `99205fbf`.

## What changed for readers

- When two readers add the same article, PDF or book, Marginalia stores the text once and serves it to both. The first reading (margin notes, summary and idea map) is written once and both readers get it. Notes, highlights, replies and kept answers stay private. [The plan](../shared-library-plan.md) has the rules.
- The reader menu has **More margin notes**. It adds notes on passages that have none, and every reader of that text gets them. It covers the first 120,000 characters of a text ([open issue](../issues/more-notes-late-sections.md)).
- An open margin note has **Copy**. It copies the passage, the note and a link to the article, as Markdown and as formatted text.
- An open margin note has arrows for the previous and the next note, with a count such as "3 of 12". `m` and `Shift+m` do the same from the keyboard.
- The iPhone app has none of these three controls. See the open issues for [More margin notes](../issues/ios-more-margin-notes.md) and for [Copy and stepping](../issues/ios-copy-and-step-margin-notes.md).

## The one-time backfill ran

`sharedTextBackfill:run` ran once on the live library, from 15:39:10 to 15:40:09 UTC. It made 599 article batches and 26 book-part batches. None failed.

| | Before | After |
|---|---|---|
| Articles with text, no text hash and no shared text (Bible readings left out) | 2,358 | 0 |
| Book parts in that state | 102 | 0 |
| Stored shared texts | 0 | 16 |
| Articles that read their text from a shared text | 0 | 41 |

Of the 16 shared texts, 10 are held by two readers and 6 by one reader who has the same text under different addresses. Each of the 41 articles has the hash of its shared text, no text of its own and its search words. The live library has no book pictures, so the picture step had nothing to do.

## Rollback

- The snapshot before the backend update is `marginalia-before-shared-library.zip` in `~/.local/share/marginalia-backups/` on Hume, taken at 15:35 UTC with file storage, owner-only and ZIP-tested.
- The previous website is `dpl_34FSDmZKQkRa33GmZGdP6LwjQ49r`. It works with the new backend, because the backend puts a shared text into each answer before it sends it. It has no More margin notes, Copy or note arrows.
- Do not put the previous backend back. Its schema does not have `sharedTexts`, `textHash` or `bodyId`, so Convex refuses the update while those rows and fields exist. The 41 articles above also have their text only in `sharedTexts`. Roll back the website only, and fix the backend forward.
- A restore of the snapshot loses everything written after 15:35 UTC. Use it only for data loss.

## Live checks

- The backend update added 12 indexes and deleted no table, index or data.
- `convex function-spec` went from 555 to 576 functions. It gained 22, among them the public `actions/moreNotes:add`. It lost the internal `annotations:replaceForUnit`, and the internal `summaries:save` gained one argument. No public function was removed or changed.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]`. Its only Convex addresses were the two for `stoic-hare-718` and the library example.
- On the reader domain `/`, `/library`, `/notes`, `/privacy`, `/sw.js`, the manifest and the auth route return 200. The served script contains More margin notes, Copy and the note arrows.
- A signed-out call to `actions/moreNotes:add` with a real article was refused with "Sign in to your private reader." and wrote nothing.
- From 15:36:15 to 15:40:27 UTC the backend log held no errors apart from the release checks themselves. No scheduled job failed after 15:35 UTC.
- Not checked live: a signed-in reader who uses More margin notes, Copy or the arrows. A second reader who adds an article that another reader has. Any physical phone. No real model has run the More margin notes prompt on the live site.
