# Capture an article from Chromium

This first capture client sends extracted HTML to the existing [personal API](api.md).
It changes no backend schema, authentication, CORS policy or deployment.
There is no automatic browsing capture, URL-only ingestion, native iOS client,
or promise that AI processing has completed when an article is saved.

## Install and connect

1. At the repository root, run `bun install --frozen-lockfile`, then
   `bun run --cwd apps/chromium-extension build`.
2. In Chromium, open `chrome://extensions`, enable Developer mode, choose
   **Load unpacked**, and select `apps/chromium-extension/dist`.
   After rebuilding an installed unpacked extension, reload it there. Restarting
   a browser alone is not proof that it loaded the rebuilt worker script.
3. Pin **Marginalia Capture**. Open it, expand **Reader settings**, and enter
   your reader's HTTPS origin, for example `https://reader.example.com`.
   A path, query, fragment, username or password is not accepted.
4. Create a token in that reader's **Account → Connected apps**. Paste the
   `mrg_` token into the extension and choose **Allow reader and save settings**.
   Approve access only to the intended reader origin.
5. On an article page, open the extension and choose **Save this article**.
   The extension extracts that active page using Mozilla Readability 0.6.0.
   Browser-internal pages and failed or very short extractions are refused
   rather than replaced with fabricated HTML. PDFs, feeds and interactive
   applications may not produce useful article text.
6. **Queued locally** means only that the extension's storage accepted the
   capture. **Saved to reader** means a validated API acknowledgement was
   persisted. Use **Open saved article** to read it. AI work can still be pending.

The canonical `readUrl` returned by the API must belong to the configured
reader origin and match `/read/{articleId}`. Configure the canonical reader,
not a redirecting alias. Redirects are refused and never followed with a token.

## Privacy, storage and removal

- Required permissions are `activeTab`, `scripting`, `storage` and `alarms`.
  There is no history, tabs-list, cookie, automatic content script, or
  `<all_urls>` permission. Opening the popup grants temporary active-tab access;
  extraction runs only after the explicit capture button.
- Arbitrary HTTPS reader origins are declared as **optional** permissions,
  not granted at installation. Settings request only the chosen origin.
  HTTP is permitted only on `localhost` and `127.0.0.1` for disposable testing.
  Chromium host permission patterns are origin-wide, not API-path-limited;
  Chrome may also treat host grants as covering all ports on that host.
- HTML, source URL, title and optional byline are private local data. They are
  sent only to the configured reader through its unchanged API. Authenticated
  pages can contain sensitive material: capture only what you intend to send.
  No extension page renders the extracted HTML.
- The token is kept in extension-local storage, never sync storage, content
  scripts, page messages, URLs or logs. Storage access is restricted to trusted
  extension contexts before capture. Local storage is not encrypted. Someone
  with access to your browser profile or extension debugging can read it.
- The outbox holds at most **20 items and 6 MB of serialized records**. Each
  article request must fit the API's **2,000,000-byte JSON limit**, including
  escaping and UTF-8 encoding. A full queue refuses new captures without eviction.
  Saved receipts count toward 20 items; their HTML and source URL are discarded.
- Pending captures have **no automatic expiry**. A browser restart does not
  intentionally delete them. Browser-profile loss, storage corruption, removing
  the extension, or clearing extension data can lose them. This is not a backup.
- **Remove local item** and **Clear all local captures** delete local private
  captures/receipts only, not server articles. A request already in progress
  can have reached the server before removal is handled.
- **Remove stored token** leaves pending captures local. Revoke the token in
  the reader too if you no longer want it to work. Old optional origin grants
  can be revoked in Chromium's extension settings.

## Recovery and failures

`chrome.storage.local` owns the versioned outbox record. One service worker
serializes all state changes; it stores intent before reporting acceptance,
and checkpoints an attempt before sending HTTP. Chromium alarms wake it once
a minute, and browser startup/extension installation recreate the alarm.
The browser must be running; alarms are not exact deadlines.

Each capture gets one `marginalia:chromium:{UUID}` external ID. Every automatic
or manual retry sends the same article payload and ID. The existing server
deduplicates by external ID and URL. A lost response or interrupted local
acknowledgement can therefore be replayed without creating another logical
article. Removing and recapturing creates a fresh ID; server URL deduplication
still applies.

There is one in-flight request, bounded to 20 seconds. Network failures, HTTP
408 and 5xx retry with exponential delay, at most six automatic attempts.
An interrupted attempt consumes its recorded attempt budget. Exhausted items
remain visible for explicit **Retry** or removal. HTTP 429 respects numeric
seconds or an HTTP-date `Retry-After`; a persisted cooldown applies to the
whole outbox, including manual retry. Other refusals and invalid receipts are
parked, not repeatedly sent.

401/403 pauses the entire outbox. Check the reader and token, save the original
valid credentials, then retry. A capture is bound to a SHA-256 fingerprint of
the exact origin and token. Saving a different token or origin never rebinds
old captures, even if the new token is for the same account. Restore the
original credentials to resume them, or remove and deliberately recapture.
This conservative boundary avoids accidental account-switch uploads.

Storage failures never report queued/saved success. Unrecognized persisted
data is left untouched with a visible refusal, not silently reset.

## Effect implementation and lifecycle

The capture responsibility uses the repository's existing **Effect 4.1.5**,
not a beta API or a new stack. Zod is no longer a dependency of either capture
workspace. The reader, backend, database schema and personal API are unchanged.

- Effect Schema owns article/receipt contracts, extraction messages, popup
  replies, commands and the persisted state codec. Decoders reject excess
  object keys. `Schema.Trim`, `optionalKey`, safe-integer checks and UTF-8 JSON
  admission preserve the previous wire shapes and bounds.
- Storage, reader permissions, capture identity and delivery are explicit
  `Context.Service` capabilities supplied by Layers. The controller captures
  them once, while `Clock` supplies operation time. A single `Semaphore`
  permit replaces the Promise-tail serializer and releases on interruption.
  Non-abortable storage commits run uninterruptibly before that permit is
  released, so a late Chrome write cannot overwrite the next command. This
  means cancellation can wait for storage; it is not a hard storage deadline.
  Storage, permission, identity, network, invalid-receipt and expected command
  refusal failures are typed. Defects are not converted into delivery refusals.
- Tokens become `Redacted` at command/storage decode boundaries. Ordinary
  inspection and JSON serialization of domain state redact them. Only the
  storage codec, the credential-fingerprint adapter and the HTTP bearer-token
  adapter obtain raw credentials. The stored v1 token is still plaintext in
  trusted-context Chrome storage, not encryption or a changed storage format.
- `FetchHttpClient` is the browser transport. Its captured request options keep
  redirects forbidden, cookies omitted and referrers disabled. Trace-header
  propagation is disabled. `HttpClient.withScope` owns the request and response
  body; `Effect.timeout` interrupts the whole exchange after 20 seconds.
  Receipt streaming retains at most 8,192 bytes and is cancelled on oversize,
  timeout or caller interruption. No transport retry loop is installed.
- The background composition root owns one `ManagedRuntime` per live service
  worker. Runtime calls occur only at Chrome event integration boundaries.
  Extraction callbacks have Effect-owned timeout/cleanup; Chrome script
  injection itself has no cancellation API. Interruption removes the callback
  waiter but cannot stop execution already running in the tab.

This runtime does **not** keep an MV3 worker alive indefinitely. Message
handlers retain the response channel with `return true`. Alarm/startup handlers
start bounded work, but Chrome can still terminate the worker, and shutdown
finalizers are not guaranteed. There is no background fiber claiming to
survive that event. The persisted attempt checkpoint, original payload/ID,
credential binding, retry budget, per-item deadline and global cooldown remain
the recovery authority. Alarms discover retained work on a later wake.

The **v1** record is unchanged. A retained pre-Effect fixture round trips through
the new codec without resetting attempts, deadlines or credentials. Retries
deliberately remain persisted decisions, not an in-memory Effect `Schedule`
that would disappear with the worker. The browser smoke and automated evidence
for this migration are recorded in
[`capture-evidence/effect`](capture-evidence/effect/README.md); the older parent
screenshots are not evidence of rerunning the migrated code.

### Patterns learned and checked

The implementation follows the practical parts of Ratstack's
[durability](https://ratstack.sh/skills/durability),
[uncomplect](https://ratstack.sh/skills/uncomplect) and
[test-behaviour](https://ratstack.sh/skills/test-behaviour) guidance:
answer only after local commit, keep one durable recovery owner, separate
browser adapters from delivery/state policy, and prove the commit/acknowledgement
gap through real storage and HTTP seams. Its
[service construction](https://ratstack.sh/lore/services-capture-dependencies)
and [contract example](https://github.com/joelhooks/rat-stack/blob/main/packages/core/src/contracts.ts)
informed the dependency capture and Schema boundaries, without importing its stack.

Version-sensitive APIs were checked in installed `effect@4.1.5` source and
`node_modules/effect/AGENTS.md`:

- `Schema.TaggedError`, `Schema.RedactedFromValue` and `Schema.fromJsonString`;
- `Context.Service`, `Layer.effect` and `ManagedRuntime`;
- `Semaphore.make(1)` / `withPermit`;
- `Effect.callback` cleanup only runs on interruption. Extraction therefore
  uses `Effect.ensuring` to remove its waiter on success and failure too, and
  waits for successful script injection before accepting the extracted reply;
- `effect/http`, `FetchHttpClient.RequestInit`, captured client context,
  `HttpClient.withScope` and `TracerPropagationEnabled`;
- `effect/testing`'s `TestClock.layer` / `setTime`, which also control timeout
  scheduling and survive as a supplied test service across operation calls.

The existing Bun test runner is retained for file-storage/real-HTTP integration
scenarios, with Effect Layers and TestClock rather than a second test runner,
module mocks, spies or real sleeps.

## Shared contract and future iOS

`@marginalia/capture` owns platform-independent article/receipt parsing, request
size checks, delivery classification, identity-preserving outbox transitions,
and JSON fixtures in `packages/capture/fixtures`. The extension consumes these
contracts directly; its Chromium storage, permissions and UI stay outside the
shared package. Root workspace typecheck/test/build discover both packages
through Turbo. Future Swift clients can use the JSON fixtures without a
JavaScript dependency.

The current API **requires extracted HTML**. A Share Extension that receives
only a URL cannot use it honestly by inventing HTML. URL-only iOS intake needs
separate, explicitly approved additive ingestion work. A native share intake,
App Group durable outbox and Keychain credentials are a provisional direction,
not an implemented or validated design.

Effect SwiftUI is an optional small **main-app spike**, not the chosen share
runtime: it runs TypeScript view/state in JavaScriptCore and renders SwiftUI.
The evaluated 0.6.2 line uses Swift 5.10 / iOS 17; main uses Swift 6 / iOS 18.
No documented Share Extension support was established. Do not add it to the
capture dependency chain without checking extension lifecycle, App Group
persistence and background delivery constraints on a real device.

## Disposable smoke test

Use no production reader or real token. Run this loopback-only fixture API in a named
visible terminal:

```sh
bun apps/chromium-extension/scripts/smoke-server.ts
```

It binds only `127.0.0.1:19348`, serves `/article`, accepts only the public
fixture string `mrg_smokeFixture`, and stores fake articles in memory. Configure
`http://127.0.0.1:19348` in a disposable browser profile. Capture `/article`,
verify local queue then saved state, and open the returned fixture article.
`POST /mode?value=offline` switches to HTTP 503; `value=rate` returns 429;
`value=ok` restores success. `/evidence` reports only unique article count.
Stop the fixture and disposable browser after the check.

Also verify permission denial, a browser-internal page, extraction failure,
keyboard operation, closing the popup while queued, browser restart recovery,
credential switching and local removal. Headless Chromium cannot establish
that the native optional-permission prompt or real toolbar action works;
record that limitation rather than treating lower-level tests as proof.
