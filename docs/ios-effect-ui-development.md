# Effect UI development

The Effect app is an independent development product, not yet a replacement for the Swift app. Authentication, persisted libraries and the remaining parity ledger are still implementation gates in [the specification](ios-effect-ui-spec.md).

## Static checks

`bun run check` runs Oxfmt (`oxfmt --check`), zero-warning Oxlint on `apps/ios` and clean script workspaces (`bun run lint:strict`), repo-wide type-aware Oxlint (`bun run lint`), workspace typechecking and tests. CI calls the same command. Typechecks use `effect-tsgo tsrs --noEmit --fast`, with `@effect/tsgo` pinned to `0.81.1`, `tsrs` to `7.1.0` and `oxlint` to `1.100.0` (versions listed in the language service's supported-version table), alongside `oxfmt` pinned to `0.85.0`. The `effect-tsgo` wrapper supplies Effect diagnostics for both `tsrs` and `oxlint` without patching `node_modules`. Existing TypeScript dependencies remain available to framework tooling.

The iOS workspace enables strictness, exact optional properties, unchecked-index protection, implicit-return checks, switch fallthrough protection and explicit override checks. Effect errors and warnings fail its typecheck. The approved experimental UI/native APIs and unstable HTTP, observability and Effect test APIs have explicit allowlists, not a blanket diagnostic opt-out.

Root `.oxlintrc.json` extends `@effect/tsgo/oxlint-presets/recommended.json` with `options.typeAware: true` and strict type-aware safety rules. Its `apps/ios/**/*.ts` override adds strict TypeScript checks (unused variables, no explicit `any`, no non-null assertions, no nested ternaries, `no-unsafe-*` and `prefer-nullish-coalescing`) plus opt-in Effect safety errors, while `bun run lint:strict` fails on any warning in `apps/ios`. Existing type-aware lint debt in older workspaces (`apps/web`, `packages/backend`, `apps/chromium-extension`, `apps/site`, `packages/vault-indexer` and `scripts/deep-study` tests) is narrowly scoped to `warn` in `.oxlintrc.json` so diagnostics stay visible for incremental burn-down without weakening `apps/ios` or clean workspaces. Root `.oxfmtrc.json` keeps the prior 80-column style and skips generated Convex directories, `apps/ios/Tests/Fixtures/**/*.json` and non-JS/TS/JSON files. Traits adds source-level architecture and privacy review through the agent workflow; it is not a deterministic CI compiler or a substitute for typechecking or Oxlint.

While editing:

```sh
bunx effect-tsgo oxlint --report-unused-disable-directives --deny-warnings apps/ios
bunx oxfmt --check apps/ios
bun run --cwd apps/ios typecheck
bun run --cwd apps/ios test test/RuntimeScreen.test.ts test/AppRoot.test.ts test/Telemetry.test.ts
```

The native Vitest adapter requires `flow-remove-types` and `sucrase` to load React Native's Flow-annotated JavaScript. These are development dependencies, not app runtime code.

## Independent native host

`EffectHost/project.yml` generates `LyridEffect.xcodeproj`; its Podfile and workspace are confined to `EffectHost/`. React Native's post-install hooks search the native project directory for plists, so the dedicated directory matters. Do not point CocoaPods at the Swift reference project.

The Effect target compiles only `Effect/`. It has bundle identifier `xyz.planetaryescape.lyrid.effectui`, URL scheme `lyrid-effect` and its own app sandbox. It does not link the legacy SwiftUI screens, storage, credentials or model resources.

From `apps/ios`, in a named Rex tab on the Mac:

```sh
xcodegen generate --spec EffectHost/project.yml
pod install --project-directory=EffectHost
xcodebuild build-for-testing \
  -workspace EffectHost/LyridEffect.xcworkspace \
  -scheme LyridEffect -configuration Release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build/DerivedData \
  -xcconfig CompileCache.xcconfig CODE_SIGNING_ALLOWED=NO
```

Use the same derived-data path throughout a worktree's development. The build packages the Vite-tree-shaken Metro bundle as Hermes bytecode. A Release launch needs no Metro server.

After inspecting simulator availability, run the dedicated journey on an exact simulator ID:

```sh
xcodebuild test-without-building \
  -workspace EffectHost/LyridEffect.xcworkspace \
  -scheme LyridEffect -configuration Release \
  -destination 'platform=iOS Simulator,id=SIMULATOR_ID' \
  -derivedDataPath .build/DerivedData \
  -only-testing:EffectJourneyTests/RuntimeJourneys \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO
```

Hosted native buttons expose their visible accessibility labels. The native journey selects those labels; Play tests use the wrapper test IDs.

### Native cookie tests

`PrivateSessionCookieStore` exposes its native Swift interface, like `DiscoveryTransportEngine`. Its tests use ordinary `import LyridEffect`, not `@testable`. Release builds do not need `ENABLE_TESTABILITY=YES`. This does not register a React Native module or expose credentials to UI or MCP clients.

This requires the `EffectNativeTests` target from #274. When verifying a branch based before that merge, first use its merged project/Podfile/lockfile as a temporary local overlay. Do not commit the sibling changes.

These tests write synthetic credentials to the app's real Keychain. Run them only after obtaining the exclusive QA simulator lease, in an isolated checkout with a disposable app identifier. The following temporary project specification changes all Effect bundle identifiers, including the test bundles, without changing the tracked specification:

```sh
QA_APP_ID=xyz.planetaryescape.lyrid.effectui.qa.cookies
sed "s/xyz.planetaryescape.lyrid.effectui/$QA_APP_ID/g" \
  EffectHost/project.yml > EffectHost/project.cookie-qa.yml
xcodegen generate --spec EffectHost/project.cookie-qa.yml
pod install --deployment --project-directory=EffectHost
xcodebuild build-for-testing \
  -workspace EffectHost/LyridEffect.xcworkspace \
  -scheme LyridEffect -configuration Release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build/DerivedData \
  -xcconfig CompileCache.xcconfig \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
```

The signing flags above are **simulator-only ad hoc signing**, not device or production signing. Let Xcode embed the simulated app identity used by Keychain. An unsigned host can return `errSecMissingEntitlement` (`-34018`). Do not fix this by adding shared Keychain groups, changing production signing, or manually signing the simulator app with device entitlements.

After opening the leased QA simulator through the approved device tool, use its exact identifier:

```sh
QA_SIMULATOR_ID=BF5CADDF-AC7E-4F3C-8658-D57214013975
xcodebuild test-without-building \
  -workspace EffectHost/LyridEffect.xcworkspace \
  -scheme LyridEffect -configuration Release \
  -destination "platform=iOS Simulator,id=$QA_SIMULATOR_ID" \
  -derivedDataPath .build/DerivedData \
  -only-testing:EffectNativeTests/PrivateSessionCookieStoreTests \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO
```

The restart case skips without explicit inputs. Run it twice against the same built app and a unique synthetic handle. The seed leaves its fixture in Keychain. Restore checks that the process ID changed, verifies the saved cookie and clears that fixture:

```sh
export TEST_RUNNER_LYRID_COOKIE_RESTART_HANDLE="synthetic-cookie-restart-$(uuidgen)"
TEST_RUNNER_LYRID_COOKIE_RESTART_PHASE=seed xcodebuild test-without-building \
  -workspace EffectHost/LyridEffect.xcworkspace \
  -scheme LyridEffect -configuration Release \
  -destination "platform=iOS Simulator,id=$QA_SIMULATOR_ID" \
  -derivedDataPath .build/DerivedData \
  -only-testing:EffectNativeTests/PrivateSessionCookieStoreTests/testRestartAcrossProcesses \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO
TEST_RUNNER_LYRID_COOKIE_RESTART_PHASE=restore xcodebuild test-without-building \
  -workspace EffectHost/LyridEffect.xcworkspace \
  -scheme LyridEffect -configuration Release \
  -destination "platform=iOS Simulator,id=$QA_SIMULATOR_ID" \
  -derivedDataPath .build/DerivedData \
  -only-testing:EffectNativeTests/PrivateSessionCookieStoreTests/testRestartAcrossProcesses \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO
```

Do not rebuild between those invocations. If seed succeeds and restore is interrupted, finish restore before cleanup so the Keychain fixture is removed. Preserve app installations and unrelated fixtures unless removal is explicitly authorized. Close the device session with shutdown when the lease ends. Remove the temporary specification, generated QA project/workspace/Pods and derived data. XcodeGen also writes `Effect/Info.plist`; preserve any pre-existing edits and restore only the QA identifier changes from this run.

### Cookie issuer prerequisite

The native store requires HTTPS and both `Secure` and `HttpOnly`. It never adds missing flags to a server cookie or admits a non-Secure cookie because the request used HTTPS.

Synthetic offline probes of the installed Better Auth **1.6.33** used the repository's `createAuthOptions`, dynamic `baseURL`, trusted proxy headers and plugins. Only persistence, password verification and the admission hook were replaced with disposable in-process fixtures. The actual installed Next.js proxy forwarded `x-forwarded-proto: https` and `x-better-auth-forwarded-proto: https`, and returned the upstream response unchanged. Per-request Better Auth context resolved `https://reader.example.test/api/auth` in both the direct and proxied cases.

| Synthetic configuration | Observed session and two-factor cookies |
| --- | --- |
| Repository options, runtime `NODE_ENV` unset | `better-auth.session_token` and `better-auth.two_factor`, `HttpOnly` but no `Secure` |
| Same options, runtime `NODE_ENV=production` | `__Secure-better-auth.*`, `Secure` and `HttpOnly` |
| Runtime unset, explicit `advanced.useSecureCookies: true` | `__Secure-better-auth.*`, `Secure` and `HttpOnly` |
| Runtime unset, explicit dynamic `baseURL.protocol: "https"` | `__Secure-better-auth.*`, `Secure` and `HttpOnly` |

The installed Convex bundler defines the literal `process.env.NODE_ENV` as `"production"`. An offline browser bundle using its installed esbuild and `innerEsbuild` settings included Better Auth's `env-impl.mjs`: the literal became `"production"`, but `isProduction` remained false with the runtime variable unset. That module reads `env.NODE_ENV` through a proxy over `globalThis.process?.env`, which the literal define does not replace. The Convex wrapper itself could not be imported locally because its Chalk dependency lacked `chalkStderr`; this probe reproduced its esbuild settings without running a Convex command. It is not evidence about the environment supplied by a deployed Convex runtime.

The native wire fixtures retain the observed header attributes, replacing only synthetic cookie values. The session lifetime is `Max-Age=2592000`, the challenge lifetime is `Max-Age=600`, and both session clearing and exhausted-challenge clearing use an empty value with `Max-Age=0`. All have `Path=/; HttpOnly; SameSite=Lax`; supported fixtures also have `Secure`. The challenge response clears `session_token` and `session_data` before setting `two_factor`. The native tests feed those headers through Foundation's cookie parser, rather than constructing equivalent cookie properties.

An issuer that produces the first row is **unsupported**, including over HTTPS. Do not infer a production defect or production compatibility from these offline probes. Before a native sign-in check, the owner must provide a disposable HTTPS issuer whose actual session, two-factor and deletion responses have the required flags. A separately approved explicit secure-cookie setting on that disposable issuer is a suitable prerequisite. No backend/web configuration or trust setting is changed by this storage work.

## Mobile server discovery

`apps/web/src/app/api/mobile/config/route.ts` serves read-only `GET /api/mobile/config` version 1 from public app configuration only (`NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CONVEX_SITE_URL`, deriving `.convex.site` from `.convex.cloud` when `NEXT_PUBLIC_CONVEX_SITE_URL` is omitted). It ignores request `Host`, forwarded, cookie and authorization headers, sets `Cache-Control: no-store`, and returns `503` without leaking environment values when configuration is missing or violates the HTTPS/loopback origin policy.

The payload advertises the authentication methods unconditionally mounted by this app (`password`, `passkey`, `twoFactor`, `convexJwt`) and `mobileProtocolVersions: [1]`. It reports `browserPasskeySignIn: false` because `IOS_BROWSER_PASSKEY_HANDOFF` is a Convex runtime setting; clients probe `GET <authBaseUrl>/ios-handoff/capabilities` as the authoritative check.

## Local telemetry

The native host enables export only when `LYRID_EFFECT_TELEMETRY=1`. The journey sets this explicitly. The selected local destinations are:

| Signal | Endpoint |
| --- | --- |
| Traces | `http://127.0.0.1:14318/v1/traces` |
| Logs | `http://127.0.0.1:14320/v1/logs` |
| Metrics | `http://127.0.0.1:9090/api/v1/otlp/v1/metrics` |

Loopback addresses apply to the Mac simulator, not a physical phone or container. No shared secret, hosted exporter, Sentry SDK, replay or profiling is installed.

Development uses parent-aware 100% tracing for this low-volume checkpoint. Each signal has a 256-item pending queue, batches of 64 and one in-flight export. The exporter interval is two seconds; background/lifecycle flush and scoped shutdown have a 500 ms budget. Suspension or process termination can still lose telemetry.

The runtime check records a logical check count, native state-read duration and a success event. The UI Command owns its operation span; its internal handler does not create a duplicate span. Privacy serialization projects reviewed names and finite attributes, strips exception events and arbitrary causes, and preserves trace/log correlation. The captured-request test injects synthetic private text and nested provider failures to verify they do not leave the process.

On 31 December 2026, the packaged Release journey passed navigation and background/foreground restoration. Its `runtime.checked` log and single `App.checkRuntime` span were retrieved from Loki and Tempo with matching trace ID `bb3c8d050cdfd295d4bc8ce6c9fdfcf0` and span ID `b38d5128d4b2aa58`; Prometheus returned `lyrid_runtime_checks=1` and one duration observation. This verifies the local native transport path, not every future feature's telemetry.

## Size evidence

Report native executable/framework bytes, Hermes bytecode, other bundled resources and downloaded models separately. Simulator artifacts include simulator architectures and are not App Store download-size estimates. This scaffold bundles no dictionaries, voices or models; that is not feature parity or a final app-size result. A physical-device Release archive and the feature-complete resource budget remain gates.

## Tooling references

- [Effect language service supported versions and non-patching execution](https://github.com/Effect-TS/tsgo).
- [Mattia Manzati's explanation of invoking patched `tsrs` without modifying package stores](https://github.com/Effect-TS/tsgo/issues/883).
- [TSRS usage and conformance](https://github.com/oxc-project/tsrs).
- [Oxlint](https://oxc.rs/docs/guide/usage/linter) and [Oxfmt](https://oxc.rs/docs/guide/usage/formatter).
