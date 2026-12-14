# The offline copy was incomplete or up to seven days old

Status: done on 2026-12-14. Raised the same day from the review of [PR #127](https://github.com/planetaryescape/marginalia/pull/127).

## What was wrong, and what fixed it

1. **A change from another device could take seven days to arrive.** The server now keeps a change counter for each article and each book part in `offlineRevisions`. Every write to a note, highlight, margin note, kept answer, summary, reflection, loved mark or the text itself moves it (`convex/lib/offlineRevisionTriggers.ts`). The counter is part of the manifest's `contentVersion`, so the next sync downloads that article, or only that part of a book. The seven-day refresh stays as a safety net.
2. **Row limits cut off large items.** A bundle now holds up to 4 MiB of marks. When there are more, it says so and the device reads the rest through `offlineSync:marginaliaPage`. Book images page through `offlineSync:bookImagePage`. The manifest pages through every unfinished book before the articles, so the limit of 50 books is gone.
3. **Pictures in web articles were missing.** The device now saves them (`lib/offline/images.ts`). It asks the publisher first, without cookies or a referrer. When the publisher does not allow that, it asks `POST /api/offline/image` on the backend, which fetches the picture and stores nothing.
4. **The resume place was behind.** The reading page writes its newest place into the stored copy each time it saves it, for articles and books. The manifest carries the place separately from `contentVersion`, so a place from another device arrives without a download.
5. **The reading queue had no reader.** Each queued entry now carries its reader's id and is sent only for that reader. An entry for a deleted article is dropped and no longer blocks the rest.

A setting to turn downloads off was added at the same time: **Your account → Offline reading → Keep unread items on this device**.

## What is still true

- A change from another device arrives at the next sync, which runs when the app opens or becomes visible, at most once in 15 minutes, and on **Sync now**.
- Pictures: at most 80 for one article, 8 MiB for one picture, and 500 MiB of article pictures on one device. A picture is skipped when both the publisher and the backend fail to fetch it. The device tries a missing picture again after seven days and a failed one after an hour.
- Licensed Bible editions are not downloaded. Their licence allows display only, so this is a rule and not a gap.
- Entries queued by a version before this one have no reader id. The signed-in reader sends them. One that the server refuses stays for 30 days in case it belongs to another reader of the device.
