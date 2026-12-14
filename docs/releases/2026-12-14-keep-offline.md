# A margin note can be kept without a connection

Released 2026-12-14 to https://reader.bhekani.com through [PR #145](https://github.com/planetaryescape/marginalia/pull/145). The backend `stoic-hare-718` (updated 17:12:15 UTC) and the Vercel production deployment `dpl_Gm7C5htqes3ngMzSA1YPywjNxCuP` (live from 17:13:36 UTC) run `5eecb2c9`.

## What changed for readers

- **Keep** on a margin note works without a connection. The note appears in Notes at once and is sent when the connection returns.
- The kept note is saved even if the margin was written again before the connection returned.
- A kept note or a kept answer can be deleted without a connection. A kept note that is deleted before it was sent is never sent.
- Keep on an answer still needs a connection.
- The server now accepts `companionThreads:keepAnnotation` from the iPhone app. The app's own Keep comes with build 13 ([PR #147](https://github.com/planetaryescape/marginalia/pull/147)) and is not part of this release.

## Rollback

- The snapshot before the backend update is `marginalia-before-keep-offline.zip` in `~/.local/share/marginalia-backups/` on Hume, taken at 17:11 UTC with file storage, owner-only and ZIP-tested.
- The previous website is `dpl_4MbYTAjBYKCxd636benqMrAr8Km3`. It works with the new backend, because the new argument `copy` is optional.
- Roll back the website only. The backend before this one refuses `copy`, so a browser that still holds this website could not send a note it kept offline.
- The backend update changed no schema and wrote no data.

## Live checks

- `convex function-spec` stayed at 576 functions and 22 routes. The only difference is the optional `copy` on `companionThreads:keepAnnotation`. No table or index changed.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]`. Its only Convex addresses were the two for `stoic-hare-718` and the library example.
- On the reader domain `/`, `/library`, `/notes`, `/privacy`, `/sw.js`, the manifest and the auth route return 200. The served script contains the queued Keep.
- A signed-out call to `companionThreads:keepAnnotation` with a `copy` was refused and wrote nothing.
- The backend log held no errors from 17:12 to 17:15 UTC, apart from that check.
- Not checked live: a signed-in reader who keeps or deletes a note without a connection, and any physical phone.
