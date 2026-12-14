# No section of a long text is longer than one reading

Released 2026-12-14 to https://reader.bhekani.com through [PR #151](https://github.com/planetaryescape/marginalia/pull/151). The backend `stoic-hare-718` (updated 19:26:13 UTC) and the Vercel production deployment `dpl_BdA7AffkjbxmzyAkWzcqiDfSwtQq` (live from 19:26:56 UTC) run `59363eaf`. The website was built from `18d51ee3`, the head of #151, whose file tree is equal to `59363eaf`.

## What changed for readers

- A reading shows the model 120,000 characters. A long text was cut into at most 12 sections, and the end of a section longer than that got no margin notes. Now no section is longer than 120,000 characters, so a very long text gets more than 12 sections. This holds for the notes written as you read and for **More margin notes**.
- A text whose 12th section fits is cut exactly as before.
- No text in the live library changes. On the day of the release 8 articles had more than 120,000 characters, their longest section was 28,877 characters, and the old and the new cut gave the same sections for each. The fix is for texts that are added later.
- The iPhone app cuts a text in the same way from its next build. [The closed issue](../issues/long-section-tail-has-no-notes.md) says what an earlier build does.

## Stored data

Nothing was moved. The live library held 27 pass rows for 9 articles, none past section 7, and no shared reading of a section. [The closed issue](../issues/long-section-tail-has-no-notes.md) says what happens to the stored rows of a text whose cut does change, and what a deployment with a text of more than 1,440,000 characters must do.

## Rollback

- The snapshot before the backend update is `marginalia-before-long-sections.zip` in `~/.local/share/marginalia-backups/` on Hume, taken at 19:25 UTC with file storage, owner-only and ZIP-tested.
- The previous website is `dpl_Gm7C5htqes3ngMzSA1YPywjNxCuP`. Promote it and leave the backend as it is. The website and the backend each cut a text themselves, and the old and the new cut are equal for every text in the library.
- The backend update changed no schema and wrote no data. The backend at `5eecb2c9` can go back with `bunx convex dev --once` from that commit.
- A restore of the snapshot loses everything written after 19:25 UTC. Use it only for data loss.

## Live checks

- The backend update added and deleted no table and no index.
- `convex function-spec` stayed at 598 functions. None was added, removed or changed.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]`. Its only Convex addresses were the two for `stoic-hare-718` and the library example.
- On the reader domain `/`, `/library`, `/notes`, `/privacy`, `/sw.js`, the manifest and the auth route return 200. The served script contains the new cut.
- A signed-out call to `actions/moreNotes:add` with a real article was refused and wrote nothing.
- The backend log to 19:27:23 UTC held no errors apart from that check. No scheduled job failed after 19:25 UTC.
- The iPhone test `testSectionsMatchTheServer` passed on a simulator with the changed cut.
- Not checked live: a text long enough to get more than 12 sections, because the library has none. A signed-in reader. Any physical phone.
