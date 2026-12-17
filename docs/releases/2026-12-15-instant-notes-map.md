# Instant Notes map and list navigation

Released 2026-12-15 to https://reader.bhekani.com, Convex `stoic-hare-718`, and iOS TestFlight Build 23 through [PR #173](https://github.com/planetaryescape/marginalia/pull/173) (`6d5b1d17`). Vercel production deployment `dpl_DUWZH2ZsRUJ8Leox8mkCQ7srNCTV` and Convex `stoic-hare-718` both served `6d5b1d17` (superseded by the 2026-12-16 releases below). The pre-deploy Convex snapshot is `marginalia-before-6d5b1d1.zip`.

## What changed

- `packages/backend/convex/ideaGraph.ts`, `ideaLinks.ts`, `lib/ideaGraph.ts`, and `lib/ideaSignals.ts` parallelise `linkedKeys`, `ideasOnArticle`, `search`, `node`, and `vaultFiles` under `ReadBudget` caps (`MAX_IDEA_KEY_LENGTH = 1024`, `IDEA_LINK_MAX_BYTES = 8192`).
- `apps/web/src/lib/ios-reader.ts` runs read-only iOS WebView `query` calls in parallel while keeping `readerBootstrap:readerKey` identity checks and account-change rejection.
- `apps/ios/Desk/IdeaMapModel.swift`, `IdeaMap.swift`, `IdeaMapCanvas.swift`, and `AccountNotes.swift` add a per-owner 32-entry cache (120 s TTL, evicting the oldest stored entry when full), Low Power Mode-aware ring-1 background prefetch (top four neighbours), parallel graph and detail loading, optimistic in-place recentring with separate committed state for safe rollback and history, Back and Forward navigation, hoisted `Notebook` and `IdeaMapModel` state across Map and List toggles (cancelling in-flight map background work while the list is open, reloading the list on appear, and marking the map dirty on deletion), rim-trimmed curved edges, opaque cards, and the selected idea card above the fold.
- `apps/web/src/app/(desk)/notes/page.tsx`, `notes-graph.tsx`, `idea-panel.tsx`, `notes-list.tsx`, `idea-graph-view.tsx`, and `globals.css` mount `NotesList` on first switch to List and keep both sibling views warm afterward with `content-visibility: hidden`, `inert`, `aria-hidden`, and `@supports` fallbacks, call `document.startViewTransition` with `updateCallbackDone` focus routing (while `globals.css` sets `::view-transition-*` duration and delay to `0s` under `prefers-reduced-motion: reduce`), gate list shortcuts on the active view, add `SessionCache` detail caching and TTL-bounded `prewarmQuery`, add Back and Forward idea history (`Previous idea` and `Next idea`), and apply `content-visibility: auto` from the fifth list group onward (`offset + index >= 4`).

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
- On-device iPhone TestFlight verification on Build 26 surfaced a single-node vault collapse and detail overlap that were fixed in [PR #180](https://github.com/planetaryescape/marginalia/pull/180) and shipped in Build 27.

## Follow-on releases (2026-12-16 to 2026-12-17)

- **Armed Notes tree and zero layout shift** ([PR #177](https://github.com/planetaryescape/marginalia/pull/177), `a48e2567`): added `ideaGraph.bundle` and `actions/ideaNeighbours:warm` on Convex `stoic-hare-718`, armed up to 14 visible ring-1 and ring-2 leaves on web and iOS, and eliminated layout shift with reserved heights (`reservedRows` on iOS; reserved stage, legend, and persistent history buttons on web). Shipped to Vercel (`dpl_Ay7Bz7QCfYrX6xwJtyt72ogT2P4d`) and iOS TestFlight Build 24 (`0288901f-d601-4ff7-abbf-cfd018f21d1b`, `VALID`, `IN_BETA_TESTING`).
- **Directional node travel animation** ([PR #178](https://github.com/planetaryescape/marginalia/pull/178), `ad4aa3c9`): added clamped pan-vector travel, smooth mark scaling, departing leaf ghosts, traversed-link highlight, and reduced-motion-safe panel arrival on web (`IdeaGraphView`, `NotesGraph`, `globals.css`) and iOS (`IdeaMapCanvas`, `IdeaMap`). Shipped to Vercel (`dpl_6Li8wgme1KSFq2bh8obcT8T3AyfK`, `HTTP/2 200`) and iOS TestFlight Build 25 (`ac46329b-7bc3-457d-a8af-167e1b515804`, `VALID`, `IN_BETA_TESTING`).
- **Review hardening** ([PR #179](https://github.com/planetaryescape/marginalia/pull/179), `989e015e`): rolls back cancelled optimistic iOS loads to committed state, keeps uncached iOS taps off the blocking `warm` action path, renders deleted-idea notices as plain text while pruning deleted leaves and clearing empty forced refreshes (keeping fallback detail failures retryable on the replacement centre), adds post-await abort checking in `apps/web/src/lib/ios-reader.ts`, and measures initial web map width before paint with a stage-matched skeleton floor. Shipped to Vercel (`dpl_75iiX3HdxFJk4WhxwStBDzTWJDGc`, `HTTP/2 200` with all eight security headers) and iOS TestFlight Build 26 (`945a2956-bc57-4158-ae7b-66c8b8d81eef`, `VALID`, `IN_BETA_TESTING`).
- **Vault non-collapse and detail overlap fix** ([PR #180](https://github.com/planetaryescape/marginalia/pull/180), `5b714496`): keeps the promoted multi-node map mounted on iOS and web while semantic neighbours hydrate for uncached vault notes whose base graph returns one node, removes the overlapping `ZStack` detail cross-fade on iOS, and tunes the iOS map glide to `.spring(duration: 0.44, bounce: 0.06)` with a 520 ms traversed-link hold. Shipped to Vercel (`dpl_AXJxsQxGb6zUBjaPaYGiTWYRmv3T`, `HTTP/2 200`) and iOS TestFlight Build 27 (`ca2c85a5-25da-4883-9eb6-126f074255fa`, `VALID`, `IN_BETA_TESTING`).
- **Gap-routed iOS detours, `writeConnected` key validation, and iOS 1.1 train** ([PR #186](https://github.com/planetaryescape/marginalia/pull/186) `c95bea12`, [PR #187](https://github.com/planetaryescape/marginalia/pull/187) `4c44095c`): replaces single quadratic detour bows in `IdeaMapCanvas` with orthogonal gap-channel polylines and 6 pt rounded corners tested against all 15 occupied card rectangles, validates `from` key length in `ideaLinks.writeConnected` before inserting `userNotes`, documents `maxDocBytes` on `ReadBudget.allow`, and encodes web `detailCacheKey` with `JSON.stringify`. Shipped to Convex `stoic-hare-718` (pre-deploy snapshot `marginalia-before-c95bea1.zip`), Vercel (`dpl_Ap5p1aryhSa54FfPVQcxV63YmgQY`, `HTTP/2 200` with all eight security headers), and iOS TestFlight `1.1` Build 28 (`51ad0fbc-ade4-4487-903d-a10f30b88696`, `VALID`, `IN_BETA_TESTING` in `Personal`, `WAITING_FOR_REVIEW` for external `Invited readers`).
