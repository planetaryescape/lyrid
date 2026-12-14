# The outbox knows a final refusal without reading error text

Released 2026-12-14 to https://reader.bhekani.com through [PR #132](https://github.com/planetaryescape/marginalia/pull/132). The backend `stoic-hare-718` (deployed 10:51:17 UTC) and the Vercel production deployment `dpl_6y96LBdkER58rZMqMyg6WjuQjMqZ` (live from 10:52:39 UTC) run `a471db79`.

## What changed

Readers see no change on the current backend. The change removes a fault that would appear when the backend moves to a Convex production deployment.

- The offline outbox dropped a queued change when the server's error text read like a refusal. A Convex production deployment replaces that text with "Server Error" and keeps only the data of a `ConvexError`. The outbox would then have retried such a change on every sync.
- The server now marks each refusal that can never succeed. `convex/lib/refusals.ts` holds the list, `FINAL_REFUSALS`:
  - A missing article, book, highlight, note, annotation or session carries a code, as `ConvexError({ code, message })`.
  - Three sentences stay plain strings: "That part isn't in this book.", "This part has changed. Reopen it to save your place." and "The reading status changed. Refresh your library before restoring." The website and the iPhone app show a string refusal to the reader as it is.
- The outbox reads that data. A failure without a mark is retried. The signed-out stop reads the same data.

[The decision](../decisions.md) records why the three sentences did not become codes.

## Rollback

- The snapshot before the backend update is `marginalia-before-outbox-refusal-codes.zip` in `~/.local/share/marginalia-backups/`, with file storage, owner-only and ZIP-tested. The release changes no table and no data.
- The previous website is `dpl_8rUL6SNcvMBTaouRGugW4uFuuYKd`. It works with the new backend: the error text is unchanged, so it still drops a refused change while the backend shows that text.
- Do not put the new website on the previous backend. That backend sends a missing row as a plain error, so the new website would retry that change on every sync. Roll the website back first.

## Live checks

- `convex function-spec` is identical before and after the backend update.
- A signed-out call to the live backend returned a `ConvexError` whose data is the sign-in sentence, which is how the outbox knows to stop.
- Before the reader domain moved, the new deployment answered 200 on `/api/auth/get-session` at its own address. The build output contained no `[SENSITIVE]` and only the two `stoic-hare-718` addresses.
- On the reader domain the main pages, `/sw.js`, the manifest and the auth route return 200, and the served script contains the new codes.
- The backend log held no errors after the release, apart from the signed-out check.
- Not checked live: a coded refusal for a signed-in reader. On a local backend, the real Convex clients over HTTP and WebSocket received the code and the sentences as data, and the error text still contained the words an older website matches.
