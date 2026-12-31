# iOS Effect UI rewrite: technical specification

Status: approved in Plannotator round two, with full telemetry required. The owner selected the local stack for development.

Inspected: 31 December 2026. Implementation worktree: `~/source/oss/worktrees/lyrid/effect-ui`, branch `feat/ios-effect-ui`, created from freshly fetched `origin/main` at `66b4ce393f85bec3b171c28dffdc2d65d7dea9b6`. Earlier source exploration used `45b18d29` on `feat/ios-reader-diagnostics`; verify its findings against the new baseline before each implementation slice. Effect source: `979c8d24160dbdd64ec33bcb7a384866bbb92bbb`. This is not a review of the latest PR #263 head.

### Review guide

- **Scope:** complete foreground Effect UI rewrite, no legacy screen fallback.
- **Native boundary:** Apple capabilities and a TextKit paragraph primitive, not the old application behind a bridge.
- **Transport:** direct authenticated Effect-owned networking, no hidden `/ios` account page.
- **Data:** preserve the SQLite/Story contracts and unsent writing. Development uses a separate binary, sandbox and credentials from the Swift reference app.
- **Acceptance:** all twenty parity groups, explicit routes, device checks and measured reader performance.
- **Delivery:** approval first, then release-capable host, durable guest reader, account sync and complete feature slices with atomic commits.

Owner-confirmed choices: full Effect UI application, thin native capabilities, TextKit paragraph primitive, direct authenticated transport, a clean worktree from origin's default branch, atomic commits, separate reference/rewrite binaries and Mac iOS simulator testing. The revised specification as a whole is awaiting Plannotator approval.

## 1. Decision and approval boundary

**Owner-confirmed objective: rewrite the whole iPhone and iPad application as an Effect UI app, with feature parity.** A permanent hybrid UI, a read-only demonstration, or an Effect wrapper around the existing SwiftUI application does not meet the objective.

The owner also requested atomic implementation commits and approval of this specification in Plannotator before implementation.

This document supersedes the earlier exploratory HTML's hybrid-app recommendation. The architecture and implementation sequence are approved; unverified compatibility and feature acceptance remain evidence gates. Spec approval permits local implementation and its tests, not production database changes, backend deployment, TestFlight distribution or an App Store release.

### Definition of a full rewrite

- Effect UI owns every foreground screen, navigation, screen state and application workflow.
- Effect services own local library changes, synchronization, download policy, account/session lifecycle, authenticated transport, reading activity and answer routing.
- Swift remains where it implements an Apple runtime capability: TextKit, AVFoundation, native authentication presentation, secure storage, local model inference, file access, background execution, WidgetKit and App Intents.
- Account traffic does not depend on a hidden WKWebView, the `/ios` page or `window.marginaliaReader`. WebKit can remain for publisher extraction or system sign-in presentation where the existing feature requires it, not as the account RPC runtime.
- Existing SwiftUI `Workspace`, `Reader`, feature screens and app-level observable controllers are not the shipped foreground UI or a hidden second application state owner.
- A native paragraph view is a rendering primitive. Hosting the existing whole `Reader` or `Workspace` as the replacement screen is not an acceptable shortcut.
- Share-extension and widget entrypoints remain native OS targets. Their existing features are in scope for parity; requiring a foreground JavaScript runtime for them is forbidden.

**Confirmed in the first Plannotator feedback:** full Effect UI application with thin native capability adapters, including native OS extension targets. No complete legacy SwiftUI feature screen remains in the final foreground application.

**Confirmed subsequently:** use direct authenticated transport and make the app Effect-first. The Swift reference app and Effect UI app are separate binaries during development. Retaining the reference product does not permit legacy feature screens inside the Effect product.

### Goals

1. Deliver the same useful app for guest, hosted-account and self-hosted-account readers, including iPad.
2. Preserve all notes, drafts, marks, local files, downloaded models, reading activity and unsent changes.
3. Make workflow ownership, typed failures, cancellation, recovery and account isolation explicit.
4. Keep the reading-first design, typography, colors, keyboard access and accessibility.
5. Delete replaced app behavior rather than maintaining two implementations indefinitely.

### Non-goals

- Android, a web rewrite, new product features, a visual redesign or a backend/Convex rewrite.
- Inventing a new authentication/cryptographic system, using personal API tokens instead of reader sessions, or expanding account permissions. The direct client reuses established Better Auth/Convex authentication.
- Replacing TextKit, Apple speech, model SDKs or SQLite merely to eliminate Swift.
- New database schemas, new telemetry infrastructure, personal-content imports or changes to licensing/consent. A narrowly scoped, read-only mobile server-configuration endpoint may be required for direct self-hosted discovery; its deployment is not authorized here.
- Shipping a reduced-feature application while calling parity complete.

## 2. Current system and constraints

| Concern | Current implementation | Consequence for the rewrite |
| --- | --- | --- |
| App composition | [`Marginalia.swift`](../apps/ios/Desk/Marginalia.swift), [`Workspace.swift`](../apps/ios/Desk/Workspace.swift) | Replace navigation and orchestration, not just the view declarations |
| Reader | [`Reader.swift`](../apps/ios/Desk/Reader.swift), [`PassageLine.swift`](../apps/ios/Desk/PassageLine.swift), [`PassageText.swift`](../apps/ios/Desk/PassageText.swift) | Native paragraphs, UTF-16 selection, pooled text views and scrolling are material behavior |
| Account transport | [`AccountReader.swift`](../apps/ios/Desk/AccountReader.swift), [`AccountConnection.swift`](../apps/ios/Desk/AccountConnection.swift) | Replace hidden, server-isolated WKWebView account RPC with direct authenticated Effect adapters |
| Server bridge | [`ios-reader.ts`](../apps/web/src/lib/ios-reader.ts), [`ios-reader-paths.ts`](../apps/web/src/lib/ios-reader-paths.ts) | Port the required identity checks, typed operation catalogue, streaming semantics and transformations into the client; do not preserve the page dependency |
| Durable library | [`Library.swift`](../apps/ios/Desk/Library.swift), [`StoryStore.swift`](../apps/ios/Desk/StoryStore.swift) | SQLite Story blobs contain user data and pending work, not disposable query cache |
| Sync | [`ReaderSync.swift`](../apps/ios/Desk/ReaderSync.swift), [`ReadingChanges.swift`](../apps/ios/Desk/ReadingChanges.swift), [`Rejoining.swift`](../apps/ios/Desk/Rejoining.swift) | Acknowledged baselines, stable client keys and merge rules cannot become last-write-wins |
| Downloads | [`OfflineLibrary.swift`](../apps/ios/Desk/OfflineLibrary.swift) | Automatic copies and user-created copies have different retention semantics |
| Playback | [`Narrator.swift`](../apps/ios/Desk/Narrator.swift) | Lock Screen commands, interruptions, audio-session ownership and separate audio position outlive a screen |
| System entrypoints | `Share/`, `Glance/`, `Widgets/`, `Shared/` | Cross-process handoff cannot depend on a foreground React Native surface |
| Identity and build | [`project.yml`](../apps/ios/project.yml) | Leave Swift reference identities intact; give the Effect development app distinct IDs/groups/schemes while preserving required fonts, resources and OS capabilities |
| Diagnostics | [`ReaderDiagnostics.swift`](../apps/ios/Desk/ReaderDiagnostics.swift) | Preserve privacy-safe local performance diagnostics; do not add remote reporting by default |

The current deployment target is iOS 26 with iPhone and iPad support. Preserve it unless a separate decision changes it.

The existing [design blueprint](design/blueprint/README.md), [product boundaries](../PRODUCT.md) and [recorded decisions](decisions.md) remain the product reference. The old design-only prohibition on functional rewrites does not prohibit this newly requested iOS rewrite; its visual and data-preservation decisions still apply. Web implementation choices are not automatically native requirements.

### Library compatibility is a feature requirement

`Library.sqlite` currently uses `stories(id TEXT PRIMARY KEY, rank INTEGER, body BLOB)` and `user_version = 1`. The blob is Swift `Codable` JSON, with its own Date, UUID, dictionary, Set, default-value and optional-field representations.

The replacement must read and preserve the full format, not a convenient subset of `Story`. Before it may write:

1. Fixtures cover every current stored field and nested sync type.
2. Old Swift decoding and new TypeScript decoding agree semantically on the same synthetic blobs.
3. New output reopens through the old decoder where the same storage contract applies.
4. Empty, corrupt, unsupported-newer and legacy-JSON cases retain the existing safe behavior.
5. A copied fixture library retains drafts, duplicate reconciliation candidates, account-hidden stories, model paths and pending operation identities across relaunch.

Do not reinterpret Swift dates as Unix milliseconds or UUID-keyed dictionaries as ordinary JSON records without proving the encoding. Do not replace a failed decode with an empty library. No schema or `user_version` change is proposed.

## 3. Target architecture

### Effect-first responsibility rule

Effect UI is the presentation architecture. Effect Schema owns app boundary codecs and refined values; Services/Layers own dependency-bearing capabilities; typed errors, Streams, scoped fibers, Schedule and Effect-aware tests own their respective responsibilities.

Use Effect's existing HTTP, concurrency, time and resource primitives rather than hand-rolled promise coordinators, retry loops or dependency bags. Wrap established SDKs only at real protocol/native seams. Do not replace Convex with custom Effect RPC or reinvent authentication merely to increase the number of Effect APIs. Pure domain calculations stay pure.

```text
Native app lifecycle / URL / document / intent
    -> parsed entrypoint event
    -> Effect application runtime
        -> AppRoot + NativeRouter
        -> small Native.component feature trees
        -> schema Model + Message + exhaustive update
        -> Queries / named Commands / keyed Subscriptions
        -> cohesive workflow services
            -> AuthSession + direct Convex / streaming HTTP adapters
                -> existing authenticated backend capabilities
            -> library persistence adapter -> existing SQLite format
            -> native capability adapters -> Apple APIs / model engines
    <- typed outcome / semantic event
    <- rendered state / truthful save or failure status
```

No global `AppModel` containing the whole library, every screen and playback internals. No service per noun or method. Modules group behavior by feature and capability; packages are introduced only for actual shared ownership.

### Ownership map

| Owner | Owns | Must not own |
| --- | --- | --- |
| `AppRoot` | Navigation, current account scope, entrypoint dispatch, root failures | Sync algorithms, SQL, raw bridge calls |
| Feature component | Ephemeral interaction, panels, focused input, typed messages and views | SDK calls, hidden singleton state, durable-save claims |
| Query cache | Shared server read results, freshness and invalidation | The only copy of notes or accepted writes |
| Library workflow | Ordered local changes, canonical working library, committed revisions, data-safe acknowledgements | Native layout or provider SDK internals |
| Reading sync | Baseline reconciliation, operation identity, uncertain acknowledgements, merge decisions | Screen state or a second local database |
| Offline library | Manifest/version scheduling, ownership, retry eligibility and retention | Deleting a manual copy or unsent writing as cache eviction |
| AuthSession | Auth state, renewal/expiry/revocation, server/account fencing and credential-access policy | UI state, hidden browser runtime, custom authentication scheme |
| Account adapters | Direct typed Convex/HTTP operations, response decoding and transport mechanics | Product navigation, provider fallback, arbitrary endpoint escape hatch |
| Native capabilities | OS resources and execution that genuinely require native lifetime | A hidden Swift copy of the app's business state |
| Native extensions | Independent system UI and durable handoff through existing shared storage | Running the app's foreground Effect runtime |

### State and lifetime

- **Process scope:** native playback/model/file/secure-storage resources, local library executor, entrypoint inbox and app lifecycle.
- **Account scope:** server + account + connection epoch. Account requests, queries, background sync and account-only playback are fenced by this scope.
- **Reader scope:** article/book-unit identity, visual activity, answer runs and reader-local UI.
- **Component scope:** focus, input and transient panels.
- **Native playback scope:** accepted playback execution, OS callbacks and persisted playback checkpoints; it is independent of reader component lifetime.

Switching accounts invalidates the old epoch before accepting new results, closes old account work, stops account-bound playback, clears licensed panes and changes cache/storage visibility. It does not discard unsent writing belonging to the old account. Guest stories remain guest stories.

Effect UI stacks keep covered screens mounted and their Subscriptions running. Gate foreground-only work on active route and app state, not mount status alone.

### Library and query state are deliberately different

The local library workflow is the sole foreground writer of durable reading state. A screen sends an operation and observes a projection. It never edits a second cached Story and hopes synchronization discovers it.

`QueryPersistence` may be used for nonsensitive, account-namespaced remote read snapshots. It is not the library store, a mutation outbox or a replacement for reconciliation. Sign-out cleanup is explicit; upstream does not clear signed-out users' persisted query entries automatically.

Licensed display text, credentials and transient provider connection material must never enter persisted Queries, saved UI Models, message logs or diagnostic exports.

### Direct authenticated transport: selected end state

Current path:

```text
Swift feature -> native bridge -> hidden WKWebView /ios page
    -> web JavaScript -> authenticated Convex / HTTP endpoints
```

Direct target:

```text
Effect feature -> typed Effect transport adapter
    -> authenticated Convex / HTTP endpoints
```

Direct means moving ordinary account traffic out of the hidden browser, not removing native passkey/system-browser authentication presentation or moving server authorization into the client.

| Potential benefit of direct transport | What it would actually remove or improve | Qualification |
| --- | --- | --- |
| Fewer runtime dependencies | No `/ios` document load, web bridge readiness polling or WebKit web-content-process recovery for ordinary requests | React Native/native runtime and ordinary network failure still exist |
| Cleaner Effect ownership | Request cancellation, streaming, decoding, account fencing and diagnostics can be traced through the app's own transport adapters | WebKit can also sit behind an Effect service; direct removes the extra runtime hop |
| Less coupling to the website | A website asset/deployment problem would not by itself prevent booting the mobile account transport | The app still depends on supported auth/backend contracts and server discovery |
| Potential startup/memory/latency benefit | Remove the hidden browser document and bridge marshalling from the account path | No benchmark proves the size of the benefit; other browser-backed extraction features may still need WebKit |
| More direct protocol tests | Exercise request/response/stream behavior without booting a web page | Native authentication, Keychain, lifecycle and device checks remain mandatory |

The cost is explicit native session management: secure session storage, renewal/expiry/revocation, sign-out and account/server isolation; password/passkey/TOTP/recovery continuity; backend endpoint discovery on self-hosted servers; and porting the bridge's nontrivial transformations, refusal handling, streaming and paragraph matching. A native HTTP cookie store does not automatically share WKWebView's authenticated cookies. Direct transport is not inherently more secure, does not bypass server authorization, and does not make background execution guaranteed.

There is already a useful starting point: [`convex-token.ts`](../apps/web/src/lib/convex-token.ts) obtains and refreshes session-scoped Convex JWTs, and [`reader-transport.ts`](../apps/web/src/lib/reader-transport.ts) sends authenticated requests directly to Convex HTTP endpoints for supported reader operations. This is evidence that direct authenticated paths exist, not proof of complete native feature/auth parity. The existing no-replay rule for ambiguously dispatched paid work must survive.

**Owner decision:** direct authenticated transport. The reduced runtime dependency is worth treating authentication/session lifecycle as a core rewrite responsibility. Headless WebKit was considered as a lower-risk reuse option and rejected as the account-transport end state. There is no silent `/ios` fallback when direct networking fails.

### Authentication and direct-protocol contract

1. `AuthSession` is an Effect service with explicit signed-out, authenticating, authenticated, renewal-needed and locally-unlocked-offline outcomes. Local unlock permits protected downloads only; it is not a network authorization principal.
2. Reuse the existing Better Auth password/sign-up/passkey/TOTP/recovery endpoints and Convex JWT mechanism through a non-React client/adapter. The current `auth-client.ts` imports React-specific bindings and is reference material, not an import for the native app.
3. Native secure-storage/cookie mechanics are scoped to the selected server and session container. Effect owns lifecycle decisions, single-flight renewal, expiry and account fencing. Credentials/JWTs are Redacted inside private adapters and never enter UI Models, query keys, route props, diagnostics or serializable messages.
4. Authenticated Convex operations use the established non-React Convex client with the session's current JWT, adapted to Effect. Streaming reader HTTP operations use `NativeHttpClient.layer` and the supported bearer-token endpoints. Do not write a new Convex/WebSocket protocol.
5. Fetch/renew JWTs through the same authenticated reader session, never a personal capture/API token. Server authorization remains authoritative. Parse identity/session results and bind them to server + reader + epoch before exposing account services.
6. Passkeys and self-hosted browser sign-in use native AuthenticationServices/system-browser presentation and the existing supported handoff protocol where applicable. They must not bootstrap a permanent hidden account page.
7. A sign-out fences current work and clears that session's credentials/JWTs/cache visibility. Revocation or expired sessions stop authenticated work. Network unavailability is distinguishable and preserves local data and unsent intent. Do not repeatedly retry an explicit auth refusal or replay a possibly executed mutation after token renewal.
8. Preserve the old bridge's provider metadata, binary-speech conversion, paragraph/page mapping, consent gates, explicit refusal taxonomy, streaming completion and paid-work no-replay behavior as typed client operations. Raw `invoke(path, args)` is not a feature API.
9. Use existing response fixtures to prove protocol compatibility. Add native-session integration tests for credential storage, restart, renewal, sign-out, server switching, stale renewal completion, redirects and expired/revoked sessions.
10. Securely transferring an existing session into the new container, if later required for a production upgrade, must use supported native/session APIs and server validation. Do not scrape a web page, copy arbitrary cookie state between accounts or silently discard the old account's unsent writing. Development uses independent sign-in and synthetic fixture data in the new sandbox.

### Self-hosted server discovery

Current `ServerCheck` verifies a server by loading `/ios`; this is not the direct client's discovery mechanism. First establish whether an existing supported metadata endpoint can supply the configured auth/Convex origins and protocol capabilities without loading or scraping website assets.

If none exists, propose the narrow read-only `GET /api/mobile/config` contract:

```text
version: literal 1
authBaseUrl: configured authentication origin/base path
convexUrl: configured Convex client endpoint
convexSiteUrl: configured streaming HTTP origin
capabilities: supported authentication and mobile protocol versions
```

The response contains no secrets or user data. The selected server's validated configuration establishes its endpoint set; arbitrary per-response redirects cannot send credentials to a new origin. Keep the current explicit local-network server policy without weakening TLS checks elsewhere. Scope credentials to the server even if two servers name the same backend host.

Unsupported protocol/configuration yields `UnsupportedServer` with a clear update/retry action, not a fallback hidden account page. Prove discovery against a disposable self-hosted server before claiming parity. Any required web/backend route addition follows repository endpoint guidance and integration/E2E checks, with no schema or authorization expansion and no production deployment without approval.

## 4. Runtime and build choice

Use `effect/ui` and `@effect/ui-native`, not React hooks, React Navigation or Expo Router as the application architecture.

Observed versions:

- Lyrid resolves Effect `4.1.5`, which has no `effect/ui` export.
- Published `@effect/ui-native@4.2.3` requires `effect ^4.2.3`.
- Native UI requires Fabric/New Architecture and Hermes with React Native `>=0.83`; upstream's inspected native example uses `0.88.1`.
- The UI modules are explicitly experimental.

Proposed first build checkpoint: verify and pin a mutually compatible Effect/UI/native/toolchain set, using upstream's inspected versions as the starting candidate. Align Effect-dependent workspace packages only after checking their actual peer ranges. Do not force an incompatible override, mix nominal Effect service types across two runtimes, or silently upgrade Alchemy/backend dependencies to make the mobile app compile. A peer conflict is a checkpoint failure to resolve explicitly.

Retain the XcodeGen-managed project and the unmodified Swift reference target/scheme. Add a separate XcodeGen-managed Effect project and app target/scheme, `LyridEffect`, with display name `Lyrid Effect`. Separate projects keep CocoaPods' React Native metadata and privacy aggregation hooks away from the Swift reference targets. Integrate the Fabric/Hermes host, native UI pod and Metro/Vite release bundle into the Effect target. Do not regenerate the project with Expo prebuild as the default.

The two apps must install side by side on one simulator/device:

| Product | Identity and storage policy |
| --- | --- |
| Swift reference | Existing `Marginalia` target/scheme, bundle/extension IDs, Keychain groups, URL schemes and sandbox stay unchanged |
| Effect development app | Proposed bundle ID `xyz.planetaryescape.lyrid.effectui`, distinct extension IDs, Keychain/inbox groups and a distinct callback/deep-link scheme; separate sandbox, fixtures, sessions and model-download ownership |

Each executable has one root and one application state owner. The Effect target does not compile or mount the old foreground feature screens. The Swift target remains usable as a reference until the owner decides to retire it. Native primitives may be reused with explicit source membership, without linking the old application controllers into the rewrite.

New associated-domain/passkey entitlement registration must be validated for the new bundle ID on an authorized test setup; the current server association for the Swift app does not automatically authorize the Effect binary. Do not change production associations/signing records or share live Keychain groups to work around missing registration.

Use synthetic/copied test fixtures for storage-format compatibility, not direct access to the reference app's live sandbox. Test results must name the actual target/bundle ID. A later production identity/upgrade/distribution decision is separate from this side-by-side development arrangement.

The release bundle must be built and tested without Metro, with the app, extensions and bundled dictionaries/models/resources packaged correctly. A Metro-only demo does not pass the build checkpoint.

**Confirmed in the first Plannotator feedback:** use a native TextKit paragraph primitive inside the Effect UI reader. The reader shell, panels and workflow remain Effect UI; this does not authorize retaining the whole SwiftUI reader.

## 5. Domain contracts and typed seams

The following are proposed contract sketches, not compiled application code. Implementation uses Effect Schema for boundary values and tagged errors, `Context.Service`/`Layer` for dependency-bearing capabilities, and exhaustive matching for closed variants.

### Core values

| Value | Invariant |
| --- | --- |
| `ServerOrigin` | Parsed allowed server origin; existing self-hosted/local-network behavior preserved |
| `AccountScope` | Server-qualified reader identity plus connection epoch; never an authorization substitute on the server |
| `SessionHandle` | Opaque server/session-container identity for credential mechanics; not a serialized bearer credential |
| `MobileServerConfig` | Parsed supported protocol version and selected server's permitted auth/Convex endpoints |
| `LocalStoryId` | Existing local UUID; never confused with a Convex article ID |
| `ReadingTarget` | Guest local story, owned article, or owned book unit with its stable unit identity |
| `ParagraphAnchor` | Text identity/version, paragraph identity and half-open UTF-16 range; quote context where current matching requires it |
| `OperationId` | Existing durable client-key identity, allocated before first delivery and reused after uncertain results |
| `StoreRevision` | Ordering token owned by the single local persistence executor, not a network timestamp |
| `LicensedDisplay` | In-memory authorized passage tied to its display grant and account scope; not a persistable Story field |
| `AnswerRunId` / `PlaybackId` | Generation identities preventing stale callbacks from changing a replacement run |

Do not introduce new backend identity formats. Reuse `@lyrid/capture` contracts only where their semantics actually match. Reader, sync, account and persistence contracts are not all capture contracts.

### Caller-facing operations

```ts
type LocalSave =
  | { readonly _tag: "SavedOnDevice"; readonly revision: StoreRevision }
  | { readonly _tag: "SavedAndAcknowledged"; readonly revision: StoreRevision }

type NoteWriteState =
  | { readonly _tag: "Editing"; readonly draft: NoteDraft }
  | { readonly _tag: "SavingOnDevice"; readonly draft: NoteDraft }
  | { readonly _tag: "PendingSync"; readonly draft: NoteDraft; readonly operationId: OperationId }
  | { readonly _tag: "Synced"; readonly note: StoredNote }
  | { readonly _tag: "SaveFailed"; readonly draft: NoteDraft; readonly failure: NoteSaveFailure }

type ReadingLibrary = {
  readonly open: (target: ReadingTarget) =>
    Effect.Effect<ReadingSnapshot, LibraryOpenFailure>
  readonly saveNote: (input: SaveNoteInput) =>
    Effect.Effect<LocalSave, NoteSaveFailure>
  readonly recordPlace: (input: ReadingCheckpoint) =>
    Effect.Effect<LocalSave, CheckpointFailure>
  readonly changes: Stream.Stream<LibraryEvent>
}

type AccountReading = {
  readonly download: (target: AccountReadingTarget) =>
    Effect.Effect<AccountReadingBundle, AccountReadFailure>
  readonly writeNote: (input: AccountNoteWrite) =>
    Effect.Effect<NoteAcknowledgement, AccountNoteWriteFailure>
}

type AuthSession = {
  readonly signIn: (input: SignInInput) =>
    Effect.Effect<SessionOutcome, SignInFailure>
  readonly currentScope: Effect.Effect<AccountScope, SessionRequired>
  readonly signOut: Effect.Effect<SignOutOutcome, SignOutFailure>
  readonly changes: Stream.Stream<SessionEvent>
}

type ReadingSync = {
  readonly reconcile: (scope: AccountScope) =>
    Effect.Effect<SyncReport, SyncFailure>
}

type Playback = {
  readonly start: (plan: PlaybackPlan) =>
    Effect.Effect<PlaybackId, PlaybackStartFailure>
  readonly control: (command: PlaybackControl) =>
    Effect.Effect<PlaybackSnapshot, PlaybackControlFailure>
  readonly events: Stream.Stream<PlaybackEvent>
}
```

Every capitalized input/output/failure above belongs to its feature module and gets a concrete Schema or closed domain variant during that slice. They are not invitations to implement untyped bags. `SaveNoteInput` carries target, draft identity, expected local edit generation and parsed text; it does not accept a whole mutable Story. Account writes carry their durable client key and the captured account scope.

`LibraryEvent` and native event streams encode recoverable runtime failures as events where the stream must continue. Typed operation failures remain in Effect's error channel. Effect interruption remains interruption, not a provider refusal or a reason to switch models.

### Failure contract

| Failure family | Variants callers must distinguish | Owner response |
| --- | --- | --- |
| Account | Unsupported server, sign-in required, session expired/revoked, owner/epoch changed, unreachable, timeout, explicit refusal, malformed reply | Keep local work; fence stale results; show the correct recovery action |
| Persistence | Unavailable, full storage, corrupt record, unsupported format, stale commit | Do not say Saved or clear the draft |
| Remote writes | Confirmed acknowledgement, confirmed refusal, uncertain remote outcome | Reconcile with the same operation identity; never infer failure from timeout alone |
| Models | Unavailable, download incomplete, thermal/memory limitation, refusal, interrupted output, provider failure | Preserve existing routing/consent rules and incomplete text |
| Platform | Permission denied, unavailable capability, interrupted execution | Render actionable feature-specific outcomes |
| Licensed content | Grant expired/revoked, wrong owner, app no longer foreground | Clear display immediately; no fallback persistence |

Do not expose one catch-all `AppError` from every service. Each operation declares only reachable expected failures. Unknown SDK/native thrown values are classified at the adapter, not cast or blindly serialized.

### Native protocol

Native boundary owner: `src/native/` TypeScript adapters plus native capability modules. Feature code sees the typed operations above, not a generic `invoke(path, args)` escape hatch.

Use generated React Native binding types for native method access and a versioned, schema-decoded envelope for structured commands/events:

```text
request:  version + requestId + scopeEpoch + tagged capability command
response: version + requestId + scopeEpoch + tagged success/failure
event:    version + source identity + scopeEpoch + tagged semantic payload
```

Both sides validate version, identity, ranges and capability-specific data. Swift Codable fixtures and Effect Schema fixtures exercise the same wire values. An event for an old account, answer run, playback run or document is ignored by its owner.

Native resources cross as opaque scoped handles or file references, not arbitrary file paths from UI, provider tokens, huge audio arrays or per-frame layout payloads. Bound native payload bytes and in-flight requests at each capability, keeping existing endpoint/file size limits. Establish measured bridge budgets in the build checkpoint rather than inventing a universal arbitrary maximum.

### Native capability dispositions

| Capability | Final native responsibility | TypeScript responsibility |
| --- | --- | --- |
| Paragraph renderer | TextKit layout, intrinsic sizing, UTF-16 selection, links, menu positioning, speech-range decoration | Reader composition, tools, annotation state, note/answer workflow |
| Authentication mechanics | AuthenticationServices/system-browser presentation, protected credential storage and scoped native cookie/session mechanics where required | Effect-owned sign-in/session lifecycle, JWT renewal, direct Convex/HTTP operations, cancellation and account fencing |
| Store/files | Protected SQLite transactions, sandbox/document access, resumable transfer mechanics | Storage codecs/projections, local change policy, reconciliation and retention |
| Narration | Audio session, synthesis/playback execution, native queue continuation, interruptions and Lock Screen controls | Reading/voice selection policy, foreground controls, library projections |
| Local models | FoundationModels/LiteRT-LM actor, serialized inference, cancellation/unload, thermal and memory controls | Answer routing, provider eligibility, consent and conversation ownership |
| Widgets/intents | WidgetKit/App Intents and shared Keychain handoff when no JS runtime exists | Publishing the same semantic desk/playback projection from the app |
| Share extension | Native immediate-save card, undo and durable inbox write | Foreground intake reconciliation and library/account behavior |

Native executors must function for the lifetimes they promise. JavaScript component unmount must not terminate narration; JavaScript suspension must not be assumed to run download timers or complete a finalizer. Keep required background continuation inside the native executor and reconcile its durable checkpoint on foreground return.

## 6. End-to-end execution flows

### A. Launch, sign-in and server/account switch

Current: native app -> Workspace -> AccountReader -> hidden server `/ios` page -> signed-in identity -> library visibility and offline watch.

Target:

1. Native launch initializes OS capabilities and supplies parsed launch URL/document/intent data.
2. Effect runtime opens the local store through the compatibility codec. Corruption is visible, never an empty successful library.
3. Account workflow obtains the selected server's supported configuration, opens its independent session container and authenticates through the existing auth protocol without loading `/ios`.
4. `AuthSession` validates the reader identity, obtains a session-scoped Convex JWT, then exposes `AccountScope`; account-specific direct transport Layers and Queries are created under that epoch.
5. Library exposes guest and authorized account projections; downloads and reconciliation start only for that scope.
6. A switch closes/fences old account work before displaying the new account. Late responses cannot write into it. Unsent old-account work remains hidden and recoverable.
7. Offline account unlock follows current LocalAuthentication policy. A network timeout is not evidence of sign-out.

Passkey, password, sign-up, TOTP, recovery, owner setup and account deletion remain separate typed operations. Account deletion is not ordinary sign-out and follows the existing data-removal contract.

### B. Read, select, save and reopen offline

1. Route target is parsed and resolved to a local or account-owned reading snapshot.
2. Effect UI composes the reader from small components and native paragraph elements.
3. A native selection event includes target/text version, paragraph and UTF-16 range. The boundary checks it against current text before opening Effect UI tools.
4. Note input changes update the draft generation. Autosave/blur/close issues a named save Command.
5. Library workflow applies the local transition and commits words plus existing sync baseline/client identity in one protected SQLite transaction.
6. Only that commit permits Saved-on-device/Pending-sync status. Disk failure keeps the editor/draft intact.
7. Account sync reads committed pending work. A successful reply advances only the acknowledged edit generation, preserving edits made while the request ran.
8. Reopening after process death reconstructs the same note, draft and pending identity from the store.

Licensed quotations follow existing `holdingOnlyItsOwnWords` behavior: a saved personal draft cannot accidentally persist restricted source text.

### C. Retry after an uncertain remote write

1. Persist the existing logical client key and attempted payload before sending.
2. A timeout leaves the remote outcome uncertain. Do not allocate a new identity or overwrite attempted content with a later draft.
3. A later local edit remains distinguishable from the attempted generation.
4. Retry/reconcile using the same receiver-supported identity and current account fence.
5. Apply server IDs/baselines only to the acknowledged generation, then process newer edits in order.
6. Explicit refusals remain visible according to the existing operation-specific policy; they are not silently acknowledged.

Port the existing merge behavior in `ReadingChanges` and `Rejoining`, including twin copies, deleted threads, queued annotation replies and book-unit identity. Generic cache invalidation does not implement this flow.

### D. Automatic downloads and imports

Account manifest -> bounded/version-aware selection -> account-fenced download -> exact parsing/text normalization -> local commit -> publish available offline.

Preserve the current 15-minute eligibility policy, seven-day refresh policy and bounded worker concurrency, without promising iOS executes a task every 15 minutes. Release only automatic copies allowed by existing policy; active reading, unsent work and manual copies remain protected.

Link, PDF, EPUB, pasted-text, Safari share and document-open inputs converge through typed intake. Keep current size/type limits, cancellation, duplicate identity, extraction behavior, refusal-browser fallback and undo semantics. Local OS file/parser mechanics may remain native; the app decides what to import and how to present the result. EPUB parity is account upload/import and downloadable chapters, not a newly invented standalone offline EPUB-file reader.

### E. Ask, stream, cancel and keep an answer

Reader/library/word-study input -> parsed context -> answer workflow -> current allowed provider route -> authenticated direct transport or native model -> scoped answer events -> Effect UI result -> explicit Keep -> local durable commit -> account sync if eligible.

Preserve device-only preferences, ChatGPT-plan handling, provider consent and routing distinctions. Refusals and interrupted answers must not silently restart with another provider. An answer run is fenced by scope, target and run identity.

Use `NativeHttpClient.layer` for authenticated incremental HTTP text paths. React Native fetch does not provide the response body stream assumed by ordinary browser code. Replacing cookie-authenticated bridge calls requires the session/JWT contract above and operation-by-operation parity, not changing a URL and assuming the session transfers.

### F. Listen, lock the phone and return

Effect UI Listen -> selected playback plan -> native playback executor -> accepted playback identity -> audio/session/Lock Screen events -> native durable progress checkpoint -> app/library reconciliation on return.

The native executor owns audio-session and interruption mechanics, source execution, queue continuation and media commands independent of the route. Selection and product policy must not be duplicated in an unrelated Swift observable app controller. Preserve device/installed/account voices, rate controls, follow-reading behavior, separate audio place, interruptions and account-switch stop behavior.

A physical-device run must prove background paragraph transitions and pause/resume/seek. A test that merely plays one prefetched clip while locked is insufficient.

### G. Licensed Bible display and reading activity

- Display grants bind server, account, passage and lifetime. Preserve current periodic authorization checks and immediate background/sign-out clearing.
- Restricted text never enters durable reading snapshots, logs, query persistence, share payloads or saved draft quotations.
- Keep source/paragraph mapping, UTF-16 offsets, page-exposure cells, timezone/day boundaries and operation identities for reading credit.
- Visual reading and audio position remain distinct. Do not replace page-credit rules with scroll percentage or elapsed audio time.

### H. System entrypoints with no app surface

Share save -> native immediate acknowledgement only after existing durable inbox handoff -> undo or URL open -> Effect intake on next app activation.

Widget/Spotlight/URL/shortcut/Listen intent -> parsed semantic action -> native capability execution when background-only behavior requires it, otherwise existing foreground continuation -> Effect route/workflow. Publishing updated glance data and widget timeline reloads remains part of committing relevant app state.

## 7. Feature-parity acceptance inventory

Each row is a release requirement, not an optional later enhancement. Source and tests describe the baseline; their existence does not mean the rewrite passes them.

| ID | Feature group and required parity | Baseline owner / evidence |
| --- | --- | --- |
| P01 | Guest use, hosted/self-hosted sign-in, sign-up, TOTP/recovery, passkeys, server selection, offline unlock, sign-out and account deletion | `AccountDoor`, `SignIn`, `ReaderServer`, `Workspace`, account/reply tests |
| P02 | Desk time windows, continue, suggestions, another/save choices, search and topic discovery, empty/error states | `Workspace`, Desk feature sources and recorded journeys |
| P03 | Account shelves and device downloads, filtering/search, book/part navigation, saved/loved/archive/restore, due revisits | `AccountShelf`, `Library`, account bridge and library journeys |
| P04 | Native reading appearance, themes/fonts/Dynamic Type, focus/scroll restoration, selection/links, keyboard and iPad behavior | `Reader`, `PassageLine`, `PassageText`, reader diagnostics and journeys |
| P05 | Highlights, colored/freeform marks, notes/autosave/drafts, reflections, impressions/rating, kept/deleted conversations | `ReaderSync`, `ReadingChanges`, `Rejoining`, note/mark/draft tests |
| P06 | Margin notes, viewed/hidden state, summaries, alongside/reannotation and more notes | `Reader`, `Alongside`, account endpoint allowlist and fixture replies |
| P07 | Passage/article/library questions, Explain/Simplify/Define, streamed failures, follow-ups, Keep, device-only and fallback behavior | `Companion`, `Insights`, `PlanSession`, `GemmaModel` and model tests |
| P08 | Offline model/voice installation, pause/resume, integrity/readiness, cancellation, storage/thermal/memory failure | `OfflineModels`, native voice/model sources and optional download checks |
| P09 | Device, bundled/installed and account narration, speed, paragraph following, background/Lock Screen/audio interruptions | `Narrator`, speech sources, playback/session tests and device checks |
| P10 | Link/text/PDF/EPUB intake, document opening, hidden-browser extraction fallback, offline local import and duplicate handling | `Library`, import sources, Share and import tests |
| P11 | Automatic offline manifests, content versions, images/book parts, retries, manual-copy protection, clear local copy and unsent-work protection | `OfflineLibrary`, `StoryStore`, `OfflineLibraryTests`, `OfflineReadingTests` |
| P12 | Notes list/search/details, connected writing, idea-map traversal/history/prefetch/optimistic cancellation and details | `AccountNotes`, `IdeaMapModel`, `IdeaMapCanvas`, graph tests/journeys |
| P13 | Bible catalogue/preferences/reading, public and licensed editions, comparison, original-word/English study, findings/follow-ups/keeps | Bible/Scripture sources, `EditionDisplay`, bridge fixtures and licensing tests |
| P14 | Reading room/week/topics/habits, dictionary and saved word lookups, page goals/credit and resume places | `PageCredit`, reading-room/dictionary sources and page-credit tests |
| P15 | RSS/OPML/source management, feed status/retry/pause/removal, Readwise connection/sync and first-owner setup | Sources/settings sources, `ios-reader-paths`, recorded reply tests |
| P16 | Grouped Account/Reading/AI/Voices/Sources/This device/Help settings, provider consent/connect/remove, diagnostics and owner Readers administration | `ReaderSettings`, `SettingsPages`, `WayOn`, owner/settings journeys |
| P17 | Share-link level/rights/notes approval/revocation, article/book deletion preview, pending-work flush and changed-count reconfirmation | `ArticleSharing`, `ArticleDeletion`, feed removal and reply tests |
| P18 | Share immediate-save/undo, PDF/Safari preprocessing, shared inbox; widgets, controls, Siri/App Intents, Spotlight and quick actions | `Share/`, `Shared/`, `Widgets/`, `Glance/`, `DeskEntrance` |
| P19 | Existing privacy/consent/licensing behavior, local data protection, account boundaries and deletion semantics | Privacy manifests, app-store review notes, isolation/licensing tests |
| P20 | Story/storage-format compatibility, independent guest/account copies, pending work, models/resources and legacy-link behavior; side-by-side binaries with independent development identities and storage | `StoryStore`, `ReaderServer`, `project.yml`, upgrade/relaunch fixtures and separate-product install checks |

Before implementation removes a legacy feature, expand its row to named journeys and assertions using its actual source/test inventory. An untested or inaccessible baseline remains an explicit evidence gap, not an exemption.

### Explicit route and less-visible feature coverage

| Existing route or descendant | Effect UI replacement requirement |
| --- | --- |
| Desk / Library / Notes | Preserve the three-room structure, source scope, local/account distinction and per-room state |
| `.room` | Reading-room reports, dictionary, goals, habits, topics/topic merges and the quiet-display entry |
| `.feeds` | Feed/OPML management, removal previews, Readwise, reading-list/Instapaper entry and Sending from other apps |
| `.settings` | Account, Reading, AI services, Voices, Sources, This device, Help and about |
| `.bible` | Passage/edition selection and reading progression, including licensed display |
| `.dictionary` | Device dictionary distinct from the account dictionary in Reading room |
| `.readers` / `.setup` | Reader access administration and owner setup/security/initial-library continuation |
| `.display` | Quiet reading-progress display and keep-awake control |
| `.help` | Deep-study explanation, limits, costs, sources and attribution |
| Full-screen article / book part | Complete Effect UI reader, all panels, chapter transitions, selection tools and playback integration |

Specific features included within P01-P20, not left to an unspecified “settings” pass:

- API-token list/create/one-time reveal/copy/revoke, confirmation and scope explanation.
- Account password change, passkey management, authenticator setup and recovery-code sharing.
- Reading-room month/30/90-day views, goal scheduling/celebration and separate local/account looked-up-word behavior.
- Notes-map map/list state, back/forward, recentering, connected writing, optimistic cancellation, semantic prefetch and per-owner cache invalidation.
- Deep-study start/cancel/retry/refresh/delete, findings/evidence/citations, follow-ups, source coverage and stale-text recovery.
- AI-service processing permissions, suggestion consent, model roles, Council of readers, ChatGPT-plan connection/usage-limit recovery/disconnect.
- Voice connection/provider choice, searchable device voices, samples and existing provider/cost disclosure. Current providers include Grok Voice/xAI, Deepgram and configured OpenAI-compatible endpoints.
- Share original/local text, copy passage/note, recovery-code sharing, diagnostic JSON export/reset, support/report-answer, privacy/terms/licenses and build information.
- Existing server-hosted reading-list import remains an explicitly presented external server flow. Do not silently replace it with an unimplemented native import destination.

There is no new reading-plan feature or full-library/PDF/EPUB export screen in this scope. Current reading progression means time windows, continuation, books and daily page goals. `PlanSession` is the ChatGPT connection, not a reading schedule.

MCP assessment: this work reuses existing authoritative backend capabilities; it does not create a second MCP or RPC business implementation. The iOS bridge allowlist is not evidence of MCP parity. Native-only controls, audio execution and licensed display remain platform capabilities, not newly exposed agent tools. If an application capability actually changes during implementation, check existing MCP discovery/scope coverage separately; do not expand permissions to obtain parity.

## 8. Proposed file ownership

Paths below are proposed. Existing files remain the reference until the owning replacement passes its checks.

```text
apps/ios/
  package.json
  metro.config.ts
  vitest.config.ts
  src/
    main.ts
    app/
      AppRoot.ts
      AppRoutes.ts
      AppLayers.ts
      Entrypoints.ts
    features/
      account/
      desk/
      library/
      reading/
      notes/
      ideas/
      bible/
      dictionary/
      activity/
      settings/
    services/
      AuthSession.ts
      Library.ts
      ReadingSync.ts
      OfflineLibrary.ts
      Answers.ts
    transport/
      ServerDiscovery.ts
      AuthClient.ts
      AccountReading.ts
      ReaderStreaming.ts
    native/
      Authentication.ts
      SecureSessionStore.ts
      LibraryStore.ts
      ParagraphView.ts
      Playback.ts
      DeviceModels.ts
      Documents.ts
      SystemEntrypoints.ts
      Diagnostics.ts
    persistence/
      StoryCodec.ts
      ReaderSyncCodec.ts
    test/
      fixtures/
      parity/
  Native/
    AppHost/
    Capabilities/
    Views/
  Share/
  Shared/
  Glance/
  Widgets/
  Tests/
  Journeys/
  ReaderFlowTests/
  EffectNativeTests/
  EffectJourneyTests/
  project.yml
```

Features colocate their domain values, schemas, operations, queries, commands, component definitions, view fragments and tests. Split by responsibility when a file becomes hard to navigate; do not grow a new giant `Workspace.ts` or `useReadingSession`.

Dependency direction: pure domain/contracts <- workflow services <- feature commands/components <- app composition. Native SDK and raw protocol imports stay in native/transport/persistence adapters. `main.ts`/`AppLayers.ts` select live Layers; ordinary operations do not construct production runtimes.

No new generic `packages/core`, UI package or server package is necessary initially. Existing `packages/capture` remains the capture contract owner; backend remains server authority. If a second real client needs the rewritten domain/workflows, extract that shared owner through explicit workspace exports rather than importing app internals.

Expected configuration changes: iOS becomes a Bun workspace; root Turbo/check includes its TypeScript/tests; XcodeGen includes the new native host/pods/release bundle, independent Effect target/scheme, extension identities and dedicated native/UI test targets. Preserve existing Biome/TypeScript/Turbo choices rather than coupling the rewrite to a formatter/toolchain migration.

The Effect target excludes legacy foreground SwiftUI screens, account-page RPC and application-only observable workflow controllers. Preserve those sources in the reference target while it is needed; the rewrite must not include them as runtime fallbacks. Remove temporary rewrite stubs and duplicate policy as each capability lands. Retiring the reference product or deleting its source is a separate owner decision, not automatic cleanup.

## 9. Verification and instrumentation

### Evidence ladder

1. **Domain and workflow:** `@effect/vitest`, controlled clocks/IDs, real service seams and deterministic failure injection. No module mocks or method spies.
2. **Persistence:** real protected SQLite adapter over synthetic fixture files; round-trip through both codecs, commit ordering/failure, full storage, corrupt data and process-relaunch recovery.
3. **Protocol:** existing real-backend response fixtures plus malformed/stale-owner/refusal/timeout cases through the new direct authenticated adapter. Prove session renewal, revocation, server discovery, password/passkey/TOTP/recovery and paid-work no-replay semantics. Fixture refreshes do not silently bless changed API behavior.
4. **UI transitions:** `effect/ui/testing` Scene verifies messages and declared Commands; Play with TestDevice exercises running services and subscriptions. These are not proof of Fabric/TextKit/audio/permission behavior.
5. **Native journeys:** same visible flows and accessibility identifiers where meaningful, with the new root. New UI tests assert behavior, not the old view hierarchy.
6. **Release runtime:** physical iPhone and iPad, packaged bundle without Metro, both binaries installed side by side, fixture-library compatibility, independent extension/inbox/widgets/intents, VoiceOver, keyboard, text sizes, audio, models and licensed-content lifecycle.

Each implementation slice follows a vertical loop: one failing caller-visible assertion, smallest passing implementation through its real seam, refactor, then the next behavior. A compiling scaffold is not evidence for a feature row.

Keep `RealRepliesTests`, backend `iosReplies` fixture-drift checks, durable `ReadingSessionTests` and relevant merge/draft/page-credit regressions as compatibility evidence. Rewrite test harnesses only where framework coupling requires it, preserving their user-visible assertions.

### Existing acceptance cases to carry forward

| Behavior | Existing test/journey reference |
| --- | --- |
| Resume and jump-back | `ReaderJourneys.testAPartReadArticleOpensAtItsPlaceAndJumpsCanBeUndone` |
| Reader panels, themes and iPad | `ReaderJourneys.testEveryArticlePanelIsInTheme`, `testNotesStayOpenBesideTheArticle`, `testAWideScreenKeepsNotesBesideTheTextAndFollowsTheKeyboard` |
| Topic and map | `ReaderJourneys.testTheDeskFindsATopicAndTheMapOpens`, `IdeaMapTests`, `IdeaMapLegendTests` |
| Note survives editor exit | `EdgeJourneys.testANoteSurvivesLeavingItsEditor`, `AccountNotesTests`, `RejoiningTests` |
| Definition and dictionaries | `ReaderJourneys.testAWordIsDefinedInsideTheApp`, `DefinitionTests`, `ReadingWordsTests`, `ReadingRoomTests` |
| Bible/studies and licensed persistence | `DeeperJourneys.testPassagesEditionsAndStudiesOpen`, `ScriptureTests.testLicensedTextNeverEntersTheSavedCopy`, `StudyTests`, `StudyQuestionTests` |
| Import and source management | `BookUploadTests`, `PDFUploadTests`, `PDFImportTests`, `IntakeTests`, `FeedTests`, `SourceHealthTests`, `DeeperJourneys.testAFeedCanBeLeftWithoutLosingArticles` |
| Guest/account shelves and auth | `DeskTests`, `AccountLibraryTests`, `ShelfWorkflowTests`, `SignInTests`, `OwnerToolsTests` |
| Offline durability and reconciliation | `StoreTests`, `OfflineLibraryTests`, `OfflineReadingTests`, `ReadingSyncTests`, `ReaderFlowTests/ReadingSessionTests` |
| AI, ChatGPT and audio | `CompanionTests`, `ReaderParityTests`, `ChatGPTPlanTests`, `VoiceSampleTests`, `AccountSpeechTests`, `NarrationKindTests` |
| Sharing/deletion/system entrypoints | `ArticleSharingTests`, `ArticleDeletionTests`, `ShareCardTests`, `EntranceTests`, `ThemeSharingTests` |
| Goals/display/diagnostics | `PageCreditTests`, `ReadingRoomTests`, `ReadingDisplayTests`, `ReaderSettingsTests`, `ReaderDiagnosticsTests` |

References identify existing coverage to port or retain, not results from this task. Some journeys only prove navigation or presentation; complete backend/device outcomes require the higher evidence levels above.

### Build discipline

- Targeted TypeScript tests while editing, then root `bun run check` once at a completed validation checkpoint; reuse successful Turbo results.
- After changing Swift, native fixtures or build inputs, one `xcodebuild build-for-testing` with `apps/ios/CompileCache.xcconfig` and a single derived-data path for this worktree.
- Repeat targeted tests using `test-without-building -only-testing:ReaderTests/<Class>` or the actual relevant UI target.
- The rewrite's hosted/UI tests target `LyridEffect` through its dedicated test targets. Running tests only against the Swift reference binary does not verify the rewrite.
- Use the Mac iOS simulator for iterative development, inspecting installed apps and running jobs first. Never overwrite/uninstall the reference binary or clear its data to reset a rewrite test. Physical-device-only claims remain explicitly unverified until tested.
- Run one theme/text size during development; run the release matrix once on the candidate release commit. Follow the documented iPad text-size audit limitation rather than hanging the simulator.
- Hume simulator jobs stay serialized. Shut down only simulators created for this work and remove only its derived-data directory after completion.
- Metro, build/test jobs that need a persistent terminal, and Plannotator run in named visible Rex tabs on the Mac. Reuse existing services, preserve focus and close completed temporary tabs.

### Performance gate

Capture a reproducible release-build baseline on the same devices, fixture corpus and interactions before replacing the reader: launch-to-usable, long-article scroll hitch rate/worst frame, memory, note-save latency, stream responsiveness and background playback continuity.

Use existing numeric-only local diagnostics/signposts/MetricKit. No invented benchmark result or unsupported claim that Fabric is faster. The reader slice must publish measured before/after evidence; a material regression blocks its acceptance until fixed or explicitly accepted by the owner. Set numerical budgets from that baseline before implementing the replacement reader.

### Diagnostic contract

- Named operations such as `Library.saveNote`, `ReadingSync.reconcile`, `AuthSession.renew`, `AccountReading.request`, `Answers.run` and `Playback.start`.
- Distinguish local commit, remote acknowledgement, uncertain outcome, explicit refusal, retry exhaustion, cancellation and defect.
- Allowlist operation names, finite outcome/error tags, timing/size/count measurements and lifecycle events only, following the current local diagnostics policy.
- Do not export titles, URLs, selected passages, notes, credentials, licensed text or arbitrary error causes. Diagnostic message/replay logs are disabled or explicitly sanitized for sensitive features.
- Keep final-failure reporting at the workflow boundary; do not log every retry as a separate incident.
- Approval requires full structured tracing, logs and metrics through Effect-native instrumentation. For development, export to the selected local stack only: Tempo traces, Loki logs and Prometheus metrics. Export is explicitly enabled by the host, with allowlisted serialized payloads, bounded queues and a bounded lifecycle flush. This does not authorize hosted reporting, analytics, replay, profiling or production activation.
- Retrieve a known operation from each enabled backend. Captured request bytes and healthy collectors alone are not delivery proof. Verify correlation, failure/privacy behavior and exporter unavailability through real Effect seams.
- Measure release artifact contributions separately: native executable/frameworks, Hermes bytecode, bundled resources and optional downloaded models. A development Metro bundle is not release-size evidence.

## 10. Implementation milestones and atomic commits

Milestones order behavior delivery; atomic commits remain smaller than milestones. Each commit includes the implementation, directly relevant tests and documentation. Do not land a passing typecheck with runtime stubs and call the feature delivered.

| Milestone | Delivered checkpoint | Suggested atomic boundaries | Gate |
| --- | --- | --- | --- |
| M0 | Approved spec, complete parity ledger, measured baseline and pinned dependency decision | `docs(ios): specify the Effect UI parity rewrite`; baseline fixtures/checks with their owning behavior | Plannotator approval before application changes |
| M1 | Separate release-built Effect UI binary in the existing native project, plus a direct-auth feasibility checkpoint | Compatible Effect upgrade with workspace checks; independent native host/bundle/target setup; routing/lifecycle/entrypoints with tests; discovery/session/JWT protocol proof | Both apps coexist; Effect app starts offline without Metro; direct sign-in/renewal/identity and one authenticated operation work on disposable setup |
| M2 | Guest library opens existing fixture data, renders and saves/reopens a note | Story/sync codec with round-trip tests; protected-store adapter and local-library workflow; native paragraph primitive and guest reader vertical slice | No data loss, correct anchors, durable-save failure behavior |
| M3 | Full direct-auth/account parity and account library/reading/sync are complete | Auth/session/transport adapters; self-hosted/passkey/TOTP/recovery/sign-out parity; account library/shelves; one note reconciliation slice; remaining marks/threads/activity sync slices; automatic downloads/retention | Account/server fencing, expiry/revocation, uncertain writes, reconnect and relaunch checks; no `/ios` fallback |
| M4 | Main product UI reaches parity | Desk/search; reader tools/margins/sharing/deletion; Notes/idea map; dictionary/activity; Bible/study/keeps; grouped Settings/Sources/owner pages, each with tests | Every P01-P17 journey covered, no placeholder destinations |
| M5 | Native-dependent capabilities reach parity | Answer routing and native-model integration; model/voice downloads; narration controls/background executor; imports; system-extension/intents integration | Device/model/audio/extension checks, not simulator claims alone |
| M6 | Complete standalone Effect UI app reaches parity beside the preserved Swift reference | Remove rewrite stubs/duplicate policy; verify Effect target excludes legacy screens and account-page RPC; update architecture/product/dev docs and evidence | All P01-P20 rows accepted; full checks/release build; side-by-side install; no legacy screen or account-transport fallback |

M4/M5 work may be interleaved by feature dependencies, but must not leave a partial foreground app as the release end state. For example, a Listen control is not marked complete before the playback executor and device check pass.

Atomic commits are made only from owned changes after their validation checkpoint. No co-author trailers. Work in the owner-requested clean worktree on `feat/ios-effect-ui`, based on freshly fetched origin's actual default branch. Do not pull unrelated diagnostics/PR commits, push unrelated history, rebase, discard concurrent work or switch the canonical checkout. Inspect branch/remote/outgoing history before any authorized push.

No distribution is included in these commits. Production-impacting activation requires explicit approval and the release evidence above.

### First implementation slice after approval

Start with M1's release-capable independent binary and dependency decision, not twenty feature directories or a broad file move. Prove native registration, a schema-defined interactive screen, navigation/back/lifecycle, a testable native event, and an offline release launch beside the reference app. Resolve the direct discovery/session/JWT feasibility checkpoint before large-scale feature porting. Then proceed to the existing-library guest reader/save/reopen path in M2.

If the pinned runtime cannot satisfy release packaging or the native paragraph/device seam, report the concrete blocker and resolve the architecture before porting the rest of the app. This is a sequencing gate, not permission to reduce the final feature scope.

## 11. Remaining decisions and evidence limits

- Full Effect-first ownership, native capability boundary, TextKit paragraph rendering, direct authenticated transport, clean origin-default worktree, atomic commits, separate binaries and Mac simulator use are owner-confirmed. Plannotator round two approved the revised specification with full telemetry; the owner subsequently selected the local development stack.
- The worktree baseline is freshly fetched `origin/main` at the commit recorded above. Earlier source findings must be checked against it. Reconcile later product changes into the parity ledger rather than silently missing them or importing unrelated branch history.
- Direct session/renewal/discovery and all self-hosted/passkey cases are unproven until the authenticated feasibility checkpoint. If minimal server support is needed, present the exact change; no hidden-browser fallback, new auth system, schema migration or production deployment is implied.
- Separate binary identities do not automatically inherit associated-domain/passkey authorization or signing registration. Stop for the owner if an authorized test setup cannot provide them; do not bypass the platform's checks.
- A future production identity/upgrade decision is separate. During development the Swift reference remains installed and its live sandbox/credentials remain untouched.
- Exact React Native/Effect/pod/toolchain compatibility is unproven until M1. Do not promise the current Swift package graph can coexist with Hermes without a build.
- Every reachable feature row needs named acceptance cases, including features with no adequate test today. Missing tests are work, not a feature exemption.
- Physical-device background audio, native permission/passkey behavior, memory/thermal model limits, iPad accessibility and App Store packaging are not established by this read-only assessment.
- This is a whole-application rewrite with substantial local-data and native-runtime risk. No credible completion date follows from this exploration; estimate only after M1/M2 evidence.
- No app source, dependencies, database, release version or production service has been changed for this specification.

## Sources

- [iOS development and current feature/release notes](../apps/ios/README.md)
- [Lyrid architecture](../ARCHITECTURE.md), [product](../PRODUCT.md), [decisions](decisions.md), [App Store review](app-store-review.md)
- [Effect native README at inspected commit](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/ui/native/README.md)
- [Native app host](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/ui/native/src/NativeApp.ts)
- [Commands](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/effect/src/ui/Command.ts), [Queries](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/effect/src/ui/Query.ts), [Subscriptions](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/effect/src/ui/Subscription.ts)
- [Query persistence guarantees and limits](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/effect/src/ui/QueryPersistence.ts)
- [Native stack lifetime](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/ui/native/src/kit/Stack.ts), [incremental native HTTP](https://github.com/Effect-TS/effect/blob/979c8d24160dbdd64ec33bcb7a384866bbb92bbb/packages/ui/native/src/NativeHttpClient.ts)
- [Ratstack responsibility separation reference](https://ratstack.sh/skills/uncomplect): supporting guidance only, not adoption of its stack
