# A margin note can be kept in Notes

Released 2026-12-14 to https://reader.bhekani.com through [PR #139](https://github.com/planetaryescape/marginalia/pull/139). The backend `stoic-hare-718` (deployed 12:45:17 UTC) and the Vercel production deployment `dpl_34FSDmZKQkRa33GmZGdP6LwjQ49r` (live from 12:50:08 UTC) run `d98b22a1`.

## What changed for readers

- An open margin note has **Keep**. On a phone, Keep is also in the row under the unfolded note.
- Notes lists the kept note with its passage, for example as "Marginalia's note · Fallacy · straw man". You delete it from Notes.
- The kept copy stays if the margin is written again. While the original note is in the margin, the margin shows only the original.
- Keep needs a connection. Without one, it shows an error with Retry.
- The iPhone app has no Keep on margin notes. See [the open issue](../issues/ios-keep-margin-notes.md).

A kept margin note is a kept answer with an added `annotation` field. [D-DES-073](../design/blueprint/08-decisions.md) records why it is not one of the reader's own notes.

## Rollback

- The snapshot before the backend update is `marginalia-before-keep-margin-note.zip` in `~/.local/share/marginalia-backups/` on Hume, with file storage, owner-only and ZIP-tested. Its timestamp is `1797252248864756837`.
- The previous website is `dpl_7j9dEyWKXqjahbQmUsLBSFa34L58`. It works with the new backend, and it shows a kept margin note as a kept "Explain" answer.
- Do not put the previous backend back after a reader has kept a margin note. Its schema does not have `annotation`, so Convex refuses the update while those rows exist. Roll back the website only.

## Live checks

- `convex function-spec` gained `companionThreads:keepAnnotation` and lost nothing. The backend update deleted no table, index or data.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]`. Its only Convex addresses were the two for `stoic-hare-718` and the library example.
- On the reader domain the main pages, `/sw.js`, the manifest and the auth route return 200, and the served script contains the Keep button.
- A signed-out call to `companionThreads:keepAnnotation` with a real annotation was refused and wrote nothing.
- The backend log held no errors from 12:45:17 to 12:50:53 UTC, apart from the signed-out check.
- Not checked live: a signed-in reader who presses Keep, and any physical phone.
