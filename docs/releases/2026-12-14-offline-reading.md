# Read and write without a connection

Released 2026-12-14 to https://reader.bhekani.com through [PR #127](https://github.com/planetaryescape/marginalia/pull/127). The backend `stoic-hare-718` (deployed 06:44:21 UTC) and the Vercel production deployment `dpl_2ddNBsvrVqhvwiNFLh7fgN6Qkise` (live from 06:47:14 UTC) run `4fd4eed5`.

## What changed for readers

The website downloads unread articles and unfinished books while the reader is online. They then open without a connection. Licensed Bible editions are not downloaded and still need one. Highlights, pen marks, notes, book progress and Done also work offline, and the app sends them when the connection returns. See [the phone guide](../mobile-and-pwa.md#read-and-write-offline) and [the known gaps](../issues/offline-copy-gaps.md).

## Rollback

- The snapshot before the backend update is `marginalia-before-offline-reading.zip` in `~/.local/share/marginalia-backups/`, with file storage, owner-only and ZIP-tested. Its timestamp is `1797229520383302246`.
- The previous website is `dpl_AC3S1PY73mLkPpqTB29SQiUqcHhQ`. It works with the new backend, which only adds three queries, the optional `userNotes.clientKey` and the index `userNotes.by_user_client_key`.
- Promoting the previous website restores its service worker, but it does not delete the downloaded library from a device. Signing out on the new version does.

## Live checks

- `convex function-spec` gained `offlineSync:manifest`, `articleBundle` and `bookUnitBundle`, and lost nothing.
- The main pages return 200 and the auth routes answer. `/sw.js` is the new worker.
- A signed-out Chromium session opened the site without page errors, and the worker took control. Offline, it showed the offline page and no private content.
- Not checked live: a signed-in download of the real library, and any physical phone. The signed-in journey passed on the production build against a separate local backend with four items.

## Sign-in failed for 24 seconds, 06:44:55–06:45:19 UTC

The first website build contained the text `[SENSITIVE]` in place of the Convex site address, so every auth request returned 500. Vercel hides the value of a sensitive variable from `vercel pull`, and `NEXT_PUBLIC_CONVEX_SITE_URL` is marked sensitive. The build passed, because any text is accepted there. The previous deployment was promoted back, then the site was built again with the real address, tested on its own URL and promoted. [The deploy steps](../operations.md#deploy) now include that check.
