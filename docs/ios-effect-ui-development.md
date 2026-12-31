# Effect UI development

The Effect app is an independent development product, not yet a replacement for the Swift app. Authentication, persisted libraries and the remaining parity ledger are still implementation gates in [the specification](ios-effect-ui-spec.md).

## Static checks

`bun run check` runs Biome, workspace typechecking and tests. CI calls the same command. Typechecks use `effect-tsgo tsrs --noEmit --fast`, with `@effect/tsgo` pinned to `0.81.1` and `tsrs` to `7.1.0`, a pair listed in the language service's supported-version table. The wrapper supplies Effect diagnostics without patching `node_modules`. Existing TypeScript dependencies remain available to framework tooling.

The iOS workspace enables strictness, exact optional properties, unchecked-index protection, implicit-return checks, switch fallthrough protection and explicit override checks. Effect errors and warnings fail its typecheck. The approved experimental UI/native APIs and unstable HTTP, observability and Effect test APIs have explicit allowlists, not a blanket diagnostic opt-out.

Biome remains the existing formatter/linter. Its iOS override rejects explicit `any`, non-null assertions, unused variables and unused imports. Traits adds source-level architecture and privacy review through the agent workflow; it is not a deterministic CI compiler or a substitute for typechecking.

While editing:

```sh
bun run --cwd apps/ios typecheck
bun run --cwd apps/ios test test/RuntimeScreen.test.ts test/AppRoot.test.ts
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
