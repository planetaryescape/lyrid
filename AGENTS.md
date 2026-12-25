# Working on Lyrid

[Development setup](docs/development.md) lists the commands. [Operations](docs/operations.md) covers deployment. `apps/web/AGENTS.md` and `packages/backend/AGENTS.md` hold the rules for each package.

## Test the change first, then run the full check once

1. While you edit, run only the test files that cover the change: `bun run test <file>` in `apps/web`, `packages/backend` or `packages/vault-indexer`, and `bun test <file>` in `packages/capture`, `apps/chromium-extension` or `scripts`.
2. When you finish the change, run `bun run check` from the root once. Turbo stores each result and shares it between worktrees. A full `vitest run` inside a package stores nothing, so the next run repeats all the work.
3. After you push, read the `check` result on GitHub. It runs the same commands.

If a backend test times out in the full run, run that file alone. If it passes alone, use the `check` result on GitHub as the full run. The change is ready only when a full run passes. Keep the timeouts as they are.

## Build the iOS app once for each change

Hume runs one simulator job at a time, so each `xcodebuild test` holds up every other project.

1. Use one `-derivedDataPath` for the whole life of a worktree. The first build in a new folder is a cold build and copies 4.6 GB of packages.
2. After a change to Swift, a test fixture or another build input, run `xcodebuild build-for-testing -xcconfig apps/ios/CompileCache.xcconfig` once. The file lets a new folder reuse compiled packages. Pass it to every test build in that folder.
3. Run the tests with `xcodebuild test-without-building -only-testing:ReaderTests/<Class>`. Repeat only this step to rerun a test, change its environment variables or use another simulator with the same runtime.
4. Run `JourneyTests` in one theme and one text size while you work. Run the other themes, text sizes and iPad once, on the commit that you will release.
5. When you finish, shut down the simulators that you started and delete your derived data folder.
