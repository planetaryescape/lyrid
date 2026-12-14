# The offline copy can be incomplete or up to seven days old

Status: open. Raised 2026-12-14 from the review of [PR #127](https://github.com/planetaryescape/marginalia/pull/127).

## What is true now

1. The sync downloads an item again when its manifest version changes, or after seven days. The version covers the reading place, the margin-note status and the finished state. It does not cover notes, highlights or kept answers. A change to those on another device can stay out of the offline copy for seven days. Opening the item online on this device refreshes it at once.
2. `convex/offlineSync.ts` limits each article or book part to 200 highlights, 200 margin notes, 100 notes and 50 kept answers, and each book to 200 images. It counts rows, not bytes. Only the 50 newest unfinished books are kept offline. When a reader has more, the sync removes the oldest from the device, not from the account. An item past the byte limit of one Convex query does not download, and the sync reports it as failed.
3. Only book images are downloaded. Images inside web articles load from the publisher, so they are usually missing offline.
4. The offline resume place comes from the last sync. It can be up to 15 minutes behind a place that this device already sent.
5. The reading queue in `lib/checkpoint-queue.ts` does not record which reader wrote an entry. If two readers share a device, one reader's unsent reading time fails to send for the other and stays in the queue. This was true before offline reading.

## What would fix it

1. Keep a change counter on each article that every note, highlight and answer write moves, and add it to the manifest version.
2. Page the bundle by bytes and join the pages on the device.
3. Store web-article images through the server, with a size limit. This needs a decision about storage cost.
4. Write the sent place into the stored article when the tracker's checkpoint succeeds.
5. Add the reader id to each queue entry, as the outbox does.
