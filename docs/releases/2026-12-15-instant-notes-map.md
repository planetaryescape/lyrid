# Instant Notes map and list navigation

Released 2026-12-15 to https://reader.bhekani.com, Convex `stoic-hare-718`, and iOS TestFlight Build 23 through [PR #173](https://github.com/planetaryescape/marginalia/pull/173) (`6d5b1d17`). Vercel production deployment `dpl_DUWZH2ZsRUJ8Leox8mkCQ7srNCTV` and Convex `stoic-hare-718` both serve `6d5b1d17`. The pre-deploy Convex snapshot is `marginalia-before-6d5b1d1.zip`.

## What changed

- `packages/backend/convex/ideaGraph.ts`, `ideaLinks.ts`, `lib/ideaGraph.ts`, and `lib/ideaSignals.ts` parallelise `linkedKeys`, `ideasOnArticle`, `search`, `node`, and `vaultFiles` under `ReadBudget` caps (`MAX_IDEA_KEY_LENGTH = 1024`, `IDEA_LINK_MAX_BYTES = 8192`).
- `apps/web/src/lib/ios-reader.ts` runs read-only iOS WebView `query` calls in parallel while keeping `readerBootstrap:readerKey` identity checks and account-change rejection.
- `apps/ios/Desk/IdeaMapModel.swift`, `IdeaMap.swift`, `IdeaMapCanvas.swift`, and `AccountNotes.swift` add a per-owner 32-entry LRU cache (120 s TTL), Low Power Mode-aware ring-1 background prefetch (top four neighbours), parallel graph and detail loading, optimistic in-place recentring with separate committed state for safe rollback and history, Back and Forward navigation, warm Map and List switching with background refresh and delete invalidation, rim-trimmed curved edges, opaque cards, and the selected idea card above the fold.
- `apps/web/src/app/(desk)/notes/page.tsx`, `notes-graph.tsx`, `idea-panel.tsx`, `notes-list.tsx`, `idea-graph-view.tsx`, and `globals.css` keep Map and List warm with `content-visibility: hidden`, `inert`, `aria-hidden`, and `@supports` fallbacks, guard `document.startViewTransition` on `prefers-reduced-motion: reduce` with `updateCallbackDone` focus routing, gate list shortcuts on the active view, add `SessionCache` detail caching and TTL-bounded `prewarmQuery`, add Back and Forward idea history (`Previous idea` and `Next idea`), and apply `content-visibility: auto` on list groups from the fourth group onward.

## Rollback

- Promote Vercel production deployment `dpl_krBWC4sRBrcoTTxjcmWgc1Kngtik` (`8d73675c`) to roll back `https://reader.bhekani.com`.
- The Convex changes keep existing query arguments and return shapes, so the backend can stay on `6d5b1d17` if only the website rolls back. Restore `marginalia-before-6d5b1d1.zip` only if the backend itself must revert.

## Verification

Run these checks against the repo and `https://reader.bhekani.com`:

```bash
bun run check
bun run build
curl -sI https://reader.bhekani.com/notes | grep -iE '^(HTTP/|content-security-policy:|strict-transport-security:|x-content-type-options:|x-frame-options:|referrer-policy:|permissions-policy:|cross-origin-opener-policy:|cross-origin-resource-policy:)'
curl -s -o /dev/null -w '%{http_code}\n' https://reader.bhekani.com/api/auth/get-session
```

Observed results on `6d5b1d17` (`dpl_DUWZH2ZsRUJ8Leox8mkCQ7srNCTV`):

- `bun run check` passed lint (0 errors, 0 warnings across 1,203 files), typecheck (5/5 packages), and tests (214 web test files / 2,157 tests and 47 backend tests including `iosReplies.test.ts`). `bun run build` built all 23 routes.
- On macOS Xcode 27.2 (`iPhone 18 Pro`, iOS 27.0), 54 of 54 targeted `ReaderTests` (`IdeaMapTests`, `IdeaMapLegendTests`, `RealRepliesTests`) passed with zero warnings in the five touched Swift files.
- App Store Connect marked iOS TestFlight [Build 23](https://appstoreconnect.apple.com/apps/6846271739/testflight/ios/924ffb0b-064a-4bd0-a468-427f1566818b) (`924ffb0b-064a-4bd0-a468-427f1566818b`) `VALID` and `IN_BETA_TESTING` in both `Personal` and `Invited readers` with `en-GB` release notes updated.
- Live `https://reader.bhekani.com/notes` returned `HTTP/2 200` with security headers, and `GET https://reader.bhekani.com/api/auth/get-session` returned `200`.
- Physical iPhone TestFlight feel remains to be checked on device after installing Build 23.
