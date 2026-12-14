# The privacy page says the app does not download the library

Status: open. Found 2026-12-14 in a docs audit at `1c31f28`. Offline reading made these sentences false the same day.

| Where | What it says |
| --- | --- |
| `apps/web/src/app/privacy/page.tsx`, "Cookies and your device" | "Browser storage remembers reading and interface preferences and may temporarily queue reading progress. The installed web app caches a fallback page for offline use. It does not download your library." |
| `apps/web/src/components/install-app.tsx` | "Reading, notes and AI still need a connection. Installing doesn't download your library." |

While a reader is signed in, the website keeps unread articles and unfinished books on the device, with their pictures, highlights, notes and kept answers (`apps/web/src/lib/offline/`). It asks publishers for the pictures from the reader's device. It also queues changes made without a connection, and keeps unsent ones after sign-out.

Fix the privacy page first, because readers rely on it. The iPhone and iPad app shows the same page. Suggested text:

- Privacy: "While you are signed in, the website keeps your unread articles and unfinished books on your device, with their pictures, highlights, notes and kept answers. It asks each publisher for the pictures. Changes you make without a connection wait on the device until they are sent, also after you sign out. Signing out removes the downloaded library. If it can't, the website tells you to clear its data in your browser settings. To turn downloads off, open Your account, then Offline reading."
- Install: "AI tools need a connection. Unread articles and unfinished books open without one after they sync to this device."

This needs a website deploy. Check the date at the top of the privacy page at the same time.
