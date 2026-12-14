# The offline copy is complete and current

Released 2026-12-14 to https://reader.bhekani.com through [PR #129](https://github.com/planetaryescape/marginalia/pull/129). The backend `stoic-hare-718` (deployed 09:17:43 UTC) and the Vercel production deployment `dpl_8rUL6SNcvMBTaouRGugW4uFuuYKd` (live from 09:20:00 UTC) run `d33b649e`.

## What changed for readers

- A note, highlight or other change made on another device arrives at the next sync, not after up to seven days. Only the changed article or book part downloads again.
- Every unfinished book downloads, with all its marks and pictures. The earlier limits of 50 books and a fixed number of marks are gone. A licensed Bible edition is the exception: it [stays online-only](../mobile-and-pwa.md#read-and-write-offline).
- Pictures in web articles show offline. See [the limits](../limitations.md).
- The device records the reading place as you read, for articles and books, so the offline copy no longer opens at the place from the last download. A later place from another device arrives at the next sync. A place is the furthest point read, as it is online.
- A reading place that waits to be sent belongs to its reader and is never sent for another reader of the same device.
- **Your account → Offline reading → Keep unread items on this device** turns downloads off for one device and removes its copy.

[The closed issue](../issues/offline-copy-gaps.md) describes each fix. The first sync after this release downloads every item once more, because the version of each item has a new form.

## Rollback

- The snapshot before the backend update is `marginalia-before-offline-gaps.zip` in `~/.local/share/marginalia-backups/`, with file storage, owner-only and ZIP-tested. Its timestamp is `1797239815632086448`.
- The previous website is `dpl_2ddNBsvrVqhvwiNFLh7fgN6Qkise`. It works with the new backend as it did before: the manifest still carries `version`, and a bundle asked for without `paged: true` has the earlier row limits (200 annotations, 200 highlights, 100 notes and 50 kept answers for one article or book part). On that website, marks past those limits are missing offline again, although the bundle's `marginaliaComplete` is `true`.
- The new backend adds the table `offlineRevisions` and changes no existing table. No data was migrated.

## Live checks

- `convex function-spec` gained `offlineSync:marginaliaPage`, `bookImagePage`, `showsImage` and `POST /api/offline/image`, and lost nothing. `articleBundle` and `bookUnitBundle` gained the optional `paged`.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]` and only the two `stoic-hare-718` addresses.
- On the reader domain the main pages, `/sw.js` and the auth route return 200. `/api/offline/image` answers 401 without a token and 204 to a preflight from the reader's origin.
- A signed-out Chromium session opened the site without page errors, and the worker took control. Offline, it showed the offline page and no private content.
- The backend log held no errors in the minutes after the release.
- Not checked live: a signed-in download of the real library, and any physical phone or iOS simulator. The signed-in journeys passed on the production build against a separate local backend, in Chromium and in WebKit with an iPhone profile.

## The website variable is readable again

`NEXT_PUBLIC_CONVEX_SITE_URL` was marked sensitive in Vercel, which caused the failed sign-in in [the previous release](2026-12-14-offline-reading.md). It is public by design, so it was saved again as a readable variable with the same value. `vercel pull` now returns the address, and [the deploy steps](../operations.md#deploy) keep the check.
