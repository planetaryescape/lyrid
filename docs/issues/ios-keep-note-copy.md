# The iPhone app can lose a margin note kept offline

Status: open. Found 2026-12-14 while adding offline Keep to the website (D-DES-073).

The iPhone app's Keep queues a kept note without a connection, but sends only `annotationId` and `paragraphIndex`. If the margin is written again before the app reconnects, the server no longer has that note and refuses the change. The kept note is then lost.

`companionThreads:keepAnnotation` now accepts an optional `copy` with the note's own words: `articleId`, `unitIndex`, `type`, `fallacyName`, `selection` (the passage) and `content` (the note). The website sends it with each Keep that it queues offline. The app should send it from `ThreadSync.swift`.

Send `copy` only to a backend that has this change, because an older backend refuses an argument it does not know.

This comes from reading the Swift code of commit `56f976ab`. It was not run on a device.
