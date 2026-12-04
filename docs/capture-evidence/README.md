# Chromium smoke evidence

Run on Linux with Chromium 157.0.8103.78, an isolated disposable profile,
the built unpacked extension and the loopback-only fixture API. No production
reader, backend deployment, real token or personal article was used.

The screenshots show the extension popup opened as a full page for inspection.
Capture still runs the ordinary background message, Readability content script,
local Chrome storage and HTTP delivery code.

Observed sequence:

1. Configure `http://127.0.0.1:19348` with the public fixture token.
2. Activate the served article and click the actual capture button. Readability
   extracts its content. HTTP 503 leaves the article visibly queued:
   [`queued.png`](queued.png), with zero unique server articles.
3. Stop Chromium and start it again with the same profile and outbox.
   [`restarted.png`](restarted.png) shows the retained capture. Its namespaced
   external ID is unchanged.
4. Restore fixture success and click **Retry**. [`saved.png`](saved.png)
   shows acknowledgement with the same external ID; the fixture reports one
   unique server article.
5. Click **Open saved article**. [`opened.png`](opened.png) shows the validated
   loopback `/read/fixture1` destination, not a production reader.
6. A browser-internal page is refused without adding an item. Removing the
   saved local receipt produces [`removed.png`](removed.png); the fixture still
   reports one server article.

Separate file-storage/real-HTTP tests prove response-loss replay/deduplication,
an interrupted local success write, auth rejection, account/token-switch
isolation, numeric and HTTP-date cooldowns, redirect refusal, finite automatic
retry, admission limits, missing permissions, failed persistence and removal.

The headless browser's native optional-permission dialog could not be completed.
The fixture origin was pregranted in the stopped disposable profile, then the
browser was restarted. This verifies the granted-origin path, not the native
permission prompt or a real toolbar gesture granting access to an unrelated
article origin. Those checks remain manual.
