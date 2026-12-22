# Changing a password reloads the app and clears saved articles

Status: open
Priority: medium

## What happens

When a reader changes their password on the website, the screen shows "No access right now", then "Opening your reader…", then the settings page again. This was seen on a local copy on 22 December 2026. The change itself works.

A password change ends every session and starts a new one. For a moment the page still uses the old session, so `currentReader` returns `null`. `ReaderAccessGate` in `apps/web/src/components/auth-gate.tsx` treats that as "the owner turned this account off". It replaces the whole page and calls `idbOfflineStore.clearLibrary()`, which removes the articles saved on that device.

The clearing comes from reading the code. It was not tested with saved articles.

Turning authenticator codes on also starts a new session, so it is likely to do the same.

## Done when

- A password change keeps the page in place.
- Articles saved on the device stay there.
- An account that the owner turned off still loses access and its saved articles.
