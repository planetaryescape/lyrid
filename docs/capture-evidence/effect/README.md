# Effect capture migration smoke evidence

The popup screenshots from before this migration were removed when the extension's interface was replaced; this directory records only the queue migration.
The migration was checked on Linux with Chromium 157.0.8103.78 and Effect 4.1.5,
using the built unpacked extension, a disposable profile and the loopback
fixture API. No production reader, real token or personal article was used.

The browser and fixture ran in named Rex tabs. Bounded Bun CDP commands
inspected the popup as a full page without starting a hidden browser daemon.
The HTTP fixture origin was pregranted in the stopped disposable profile.
Chromium's native permission request still waited in headless mode, so settings
were submitted through the popup's ordinary background-message interface.
This does not verify the native permission prompt.

Observed after the Effect migration:

- The actual capture button injected Readability into the active fixture
  article. HTTP 503 left the article queued, with zero unique server articles:
  [`queued.png`](queued.png).
- Repeating capture on the same active tab queued a second distinct capture,
  proving that successful extraction released its in-flight slot:
  [`repeated.png`](repeated.png). The second local capture was removed before
  the replay check. The final run used a fresh disposable profile after the
  bundle rebuild so the worker could not reuse an earlier cached script.
- Chromium was stopped and restarted with the same profile. The retained
  external ID stayed
  `marginalia:chromium:0246556e-9883-4a04-a103-04ce4e82dcb3`:
  [`restarted.png`](restarted.png).
- Restoring the fixture and clicking **Retry** saved that same identity. The
  fixture reported exactly one unique article:
  [`saved.png`](saved.png).
- **Open saved article** opened only the loopback `/read/fixture1` destination:
  [`opened.png`](opened.png).
- An active `chrome://version/` page was refused without adding a capture.
  **Remove local item** removed the receipt while the fixture still reported
  one server article: [`removed.png`](removed.png).

The native permission prompt, real toolbar `activeTab` gesture on an unrelated
origin, and automatic alarm dispatch after a browser restart remain manual
gaps. Restart retention plus manual retry is not proof of automatic alarms.

## Automated checks

The capture suite has 19 passing scenarios across three files. Existing
real-file/loopback-HTTP scenarios now use the Effect service interfaces.
TestClock controls persisted retry eligibility and the delivery timeout.
Additional checks exercise stalled-body cancellation at the deadline, caller
interruption releasing serialization, oversized/absent receipt parking,
unmodified v1 storage codec round trips, redacted inspection, strict command
fields and tampered credential binding.
The non-abortable-write scenario also holds a real file commit behind an
explicit barrier, cancels its caller and queues a clear command. Cancellation
cannot finish and release serialization until that commit finishes, and the
subsequent clear remains authoritative.

A deliberate mutation removed the pre-dispatch checkpoint. The existing
storage-failure scenario failed because one HTTP request escaped instead of
zero. Restoring the write returned the full capture suite to green.
A second mutation removed the uninterruptible storage-commit boundary. The
new cancellation scenario failed because cancellation completed while the
write was still pending. Restoring the boundary returned all 19 scenarios
(100 assertions) to green.

The final root `bun run check` used `TURBO_FORCE=true` (no task cache hits).
Lint and all five workspace typechecks passed. The full backend test run had
2,430 passes and three 5-second test timeouts in unchanged files:
`importPdf.test.ts`, `libraryLifecycleBudgets.test.ts` and
`readingRoomSources.test.ts`. This full check is not reported as green.
No backend code or test timeout was changed.
Running those three files separately with
`bun run --cwd packages/backend test convex/importPdf.test.ts convex/libraryLifecycleBudgets.test.ts convex/readingRoomSources.test.ts --maxWorkers=1`
passed all 33 tests. That isolated diagnostic does not erase the full-suite
timeout result.

Root `bun run build` passed uncached with the CI placeholder Convex URLs and
`NEXT_TELEMETRY_DISABLED=1`, not a deployment.
`bun install --frozen-lockfile` also passed. Verification used the installed
Bun 1.4.4; the repository's package-manager declaration remains Bun 1.3.4.

## Browser bundle cost

Minified IIFE output, browser target, built with the same Bun version:

| Bundle | PR baseline `fbe8adc` | Effect migration |
| --- | ---: | ---: |
| Background | 79,261 bytes | 165,232 bytes |
| Popup | 79,322 bytes | 119,441 bytes |
| Readability extraction | 35,735 bytes | 35,735 bytes |
| Total JavaScript | 194,318 bytes | 320,408 bytes |

The baseline was rebuilt from its Git source in memory, not restored over
the checkout. Effect adds 126,090 bytes, about 65% total, while replacing the
validator and supplying the service/runtime/HTTP/stream machinery. There are
no Node runtime imports in these browser entrypoints and no dynamic code
generation/JIT opt-in. Both background execution and popup decoding ran under
the unchanged extension CSP. Extraction stays unchanged and does not load
Effect. This is an explicit footprint tradeoff, not a bundle-size improvement.
