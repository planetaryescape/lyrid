# Shared library hardening, shared caches, and margin discussions

Released 2026-12-15 to https://reader.bhekani.com through [PR #163](https://github.com/planetaryescape/marginalia/pull/163). The backend `stoic-hare-718` (updated 16:28:57 UTC) and the Vercel production deployment `dpl_Ah6hbmuiAuMqZEuLGAp5zQyR95un` (live from 16:37:04 UTC) both run `1ec6b70`.

## What changed for readers

- Two readers who add the same text now reuse cached search vectors (`sharedEmbeddings`) and prepared read-aloud text (`sharedNarrations`) keyed by exact text hash. The privacy page names both in the shared-texts paragraph.
- Margin note cards on the web have a Hide button and a Discuss button. Discuss opens or reuses a conversation thread seeded with that margin note and preserves its annotation link when kept.
- Sidenotes show reply counts, with a plus sign when more notes remain unloaded.
- Readers with a weaker model who click More margin notes now receive private notes in their own margin instead of a refusal, while the stronger shared commentary stays untouched.
- Personal notes and in-window read-alongside passes run on one model instead of the four-call council.
- When a stronger reader adds a text that already has a weaker shared reading, Marginalia places the cached reading immediately and upgrades it in the background. Both readers see the stronger reading at their next visit.

## Stored data

Added two empty cache tables (`sharedEmbeddings` and `sharedNarrations`) with indexes `by_key_and_model` and `by_key_and_version`. No existing rows moved.

## Rollback

- The snapshot before the backend update is `marginalia-before-shared-upgrades-2026-12-15.zip` in `~/.local/share/marginalia-backups/` on Hume, taken at 16:28 UTC with file storage, owner-only, and ZIP-tested (49,338,322 bytes).
- The previous website is `dpl_DSZvnHvYeUNbT88kE1HEcvej2JAQ`. Promote it to roll back the website.
- The backend changes are additive (two new cache tables and optional arguments). If needed, deploy `ed038f9` with `bunx convex dev --once` from that commit.
- A restore of the snapshot loses everything written after 16:28 UTC. Use it only for data loss.

## Live checks

- On `https://reader.bhekani.com`, `/`, `/library`, `/notes`, `/privacy`, `/sw.js`, `/manifest.webmanifest`, and `/api/auth/get-session` returned 200.
- `/privacy` serves the updated shared-texts paragraph naming search vectors and prepared read-aloud text.
- A signed-out query to `home:overview` on `stoic-hare-718` returned `Sign in to your private reader.`
- Not checked live: a signed-in reader clicking Discuss or Hide in a browser, a second reader hitting the new caches live, and any phone.
