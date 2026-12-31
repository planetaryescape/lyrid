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
