# The background fan-out test fails now and then

`convex/background.test.ts > background fan-out > pages through many readers and staggers their jobs` failed once in a full backend run on 2026-10-16 at `22f03cd`. It then passed in three full runs and three runs on its own, with no code change in between. The failing assertion was never captured.

## What has been tried at 329aa1c

Checked against `origin/main` 329aa1c (branch `fix/flaky-fanout`). No failure reproduced, so no code changed.

- 300 sequential runs of `bunx vitest run convex/background.test.ts`, no other load: 300 pass, 0 fail.
- Six full backend suites (`bunx vitest run`) in parallel, each in a loop, with the machine at load average about 600: at least 197 full-suite runs failed. The failures were 5s timeouts in `account`, `isolation`, `access`, `catchUp`, `importPdf` and others. None was in `background.test.ts`, and the exact pass count was not recorded before the loop was stopped.
- 100 sequential runs through `bunx vitest run convex/background.test.ts --maxWorkers=4`: 100 pass, 0 fail.

## What the test depends on

The test calls `t.finishAllScheduledFunctions(vi.runAllTimers)` with fake timers. convex-test's `finishAllScheduledFunctions` (`node_modules/convex-test/dist/index.js`, around line 1828) pumps timers through at most 10000 `MessageChannel` yields and throws if a scheduled action has not settled by then. That budget is real time, so a slow first import of `pollFeeds` on a loaded machine could in principle exhaust it. This is a theory. No run has shown that error, and no run has captured one.

## Not seen again, 2026-10-28

Three full backend runs on 2026-10-28, under load, failed only in large-data tests that time out at 5 s (`tagVocabulary`, `currentReportingMetadata`, `reportingTags` and others). `background.test.ts` passed in all of them.

## A speech retry test timed out at 5 s and 15 s (fixed 2026-12-24)

The `check` job on `main` at `5fe7241` failed in `convex/speech.test.ts:373` ("gives up on rate limits after two retries") at 5 s. Raising the timeout of the three retry tests to 15 s did not stop the flake: the same test timed out again at 15 s on `2c96109` (2026-12-23).

The cause was the `settled` helper in `packages/backend/convex/speech.test.ts`. It ran `vi.advanceTimersByTimeAsync(100)` in a 1,000-step loop even when no fake timer was registered. While the action waited on async setup (`ctx.runQuery` and `crypto.subtle` decryption in `decryptProviderKey`), the loop could burn all 1,000 steps (observed directly as `setupMs: 100000` on cold start) and exit before `synthesize` called `setTimeout` for its 1 s retry delay. Once the loop exited, nothing advanced the fake clock and the retry promise deadlocked until Vitest's test timeout fired.

`settled` now yields real macrotasks over `MessageChannel` while `vi.getTimerCount() === 0`, and calls `vi.advanceTimersToNextTimerAsync()` only when a fake timer is scheduled. The 15 s timeout overrides on the three retry tests were removed.

## Next step

If it fails again, keep the full output. The file is `packages/backend/convex/background.test.ts` at lines 104-126. Record the exact assertion or thrown error, the commit, and the machine load. Check whether the error mentions the 10000 pump limit before changing anything.
