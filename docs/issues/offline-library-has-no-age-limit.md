# The saved library opens without a sign-in check and never expires

Status: open, needs a decision. Found on 2026-12-14 in the documentation audit of offline reading, against `main` at `d456039e`.

## What happens

A device that has signed in once keeps a saved session in local storage. When the device is offline, or the server does not answer in six seconds, the app opens the saved library for that session (`apps/web/src/components/auth-gate.tsx`, `canUnlockOffline`). It asks for no passkey or password.

The saved session records when the server last confirmed it (`lastVerifiedAt` in `apps/web/src/lib/offline/types.ts`). `auth-gate.tsx` writes that time and `lib/offline/db.ts` checks its type, but no code compares it with the clock. So the copy has no age limit.

The copy is removed when the device is online and the server answers that the reader is signed out (`explicitlySignedOut` in `auth-gate.tsx`), on sign-out, and when downloads are turned off.

## Who this affects

- Anyone who holds the unlocked device can read the saved library while it is offline. While the session is still valid that person is signed in anyway, so this matters once the session has ended or been revoked: flight mode then still opens the copy.
- A reader the owner disabled under **Readers** keeps the copy until that device next reaches the server.

## Decision needed

Choose one:

1. Accept it. A reading app that works offline has to open without the server, and the device's own lock is the protection. [limitations](../limitations.md#reliability-and-scale) and [the phone guide](../mobile-and-pwa.md#read-and-write-offline) now say so.
2. Add a maximum age. Compare `lastVerifiedAt` with the clock and stop opening the saved library after a set number of days without a confirmed session. This breaks long offline trips unless the limit is generous.
3. Ask the device to confirm its owner before it opens the saved copy. The server checks a passkey, so a check that works offline needs its own design.

## Check the current behaviour

Sign in at the website, wait for **Your account → Offline reading** to finish, turn the network off, and reload `/`. The library opens after the service worker and the gate time out, with no sign-in screen.
