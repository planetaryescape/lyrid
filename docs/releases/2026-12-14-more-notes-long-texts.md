# More margin notes reaches the late sections of a long text

Released 2026-12-14 to https://reader.bhekani.com through [PR #144](https://github.com/planetaryescape/marginalia/pull/144). The backend `stoic-hare-718` (updated 16:55:51 UTC) and the Vercel production deployment `dpl_4MbYTAjBYKCxd636benqMrAr8Km3` (live from 16:56:24 UTC) run `73d706c1`. The website was built from `386c8af`, the head of #144, whose file tree is equal to `73d706c1`.

## What changed for readers

- **More margin notes** now works past the first 120,000 characters of a text (about 20,000 words). There it adds notes to the section you are reading. Before, it only added notes to the part that the first reading covered.
- The website finds your place from the paragraph at the reading line. It looks for the opening words of that paragraph in the text and sends that position. It does not use the scroll position, because pictures and note cards change the height of the page.
- The first request in a late section that has no notes writes the usual reading of that section. Later requests add notes on passages that have none. Every reader of that text gets them, as before.
- The end of a section that is longer than 120,000 characters still gets no notes. See the [open issue](../issues/long-section-tail-has-no-notes.md).
- The iPhone app does not have More margin notes yet. `actions/moreNotes:add` is now in the list of functions that the iPhone reader may call.

## Rollback

- The snapshot before the backend update is `marginalia-before-more-notes-long-texts.zip` in `~/.local/share/marginalia-backups/` on Hume, taken at 16:55 UTC with file storage, owner-only and ZIP-tested.
- The previous website is `dpl_CSASJzZ8QtZujQ6eonhF2oTieimc`. It works with the new backend, because the new argument `progress` is optional. Without it, More margin notes covers only the first 120,000 characters again.
- The backend update changed no schema and wrote no data. The backend at `99205fbf` can go back with `bunx convex dev --once` from that commit. The section readings that readers added in the meantime stay and stay correct.
- A restore of the snapshot loses everything written after 16:55 UTC. Use it only for data loss.

## Live checks

- Before the update, `convex function-spec` was equal to the end of the [shared library release](2026-12-14-shared-library.md), so no other release came between.
- The backend update added and deleted no table and no index.
- `convex function-spec` stayed at 576 functions. None was added or removed. The public `actions/moreNotes:add` and the internal `sharedCommentary:openMore` each gained the optional argument `progress`.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]`. Its only Convex addresses were the two for `stoic-hare-718` and the library example.
- On the reader domain `/`, `/library`, `/notes`, `/privacy`, `/sw.js`, the manifest and the auth route return 200. The served script contains the code that finds the reader's place in the text.
- A signed-out call to `actions/moreNotes:add` with a real article and `progress: 0.9` was refused and wrote nothing.
- From 16:55:15 to 16:57:09 UTC the backend log held no errors apart from that check. No scheduled job failed after 16:55 UTC.
- Not checked live: a signed-in reader who uses More margin notes late in a long text. Any physical phone. No real model has run this path on the live site.
