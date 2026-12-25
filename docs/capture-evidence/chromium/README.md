# Chromium release evidence

> Historical v0.2.0 capture run (2026-12-14). Later releases of Lyrid Capture
> (live on the [Chrome Web Store](https://chromewebstore.google.com/detail/lyrid-capture/okmmpgjpgjlpbogiaghamjhbickfpoib))
> superseded item 5. The extension now imports HTTP(S) PDF tabs (up to 60 MB
> and 1,500 pages; upload local `file:` PDFs through the reader's add menu) and
> refuses scanned PDFs honestly, highlights selected passages, writes notes on
> the original page, and saves links without opening them. To run the current
> verification suite, build the extension first with
> `bun run --cwd apps/chromium-extension build` and then run
> `bun apps/chromium-extension/scripts/e2e.ts`.

Run on 2026-12-14 with Chromium 155.0.8059.84 on Linux, the built unpacked
extension, a disposable profile and the reader on `http://localhost:3107`
(a loopback Convex backend and the website from this branch). No production
reader, live backend, owner's library or personal article was touched. The
account was a local throwaway reader.

The script is [`scripts/e2e.ts`](../../../apps/chromium-extension/scripts/e2e.ts).
It is the same script that runs against a fully disposable reader in the
default mode.

Observed, in order:

1. Connect through the reader's own sign-in: the setup page asked the reader for
   a token and stored no pasted one. [`connected.png`](connected.png)
2. One toolbar action saved the article. The card said **Saved** and the API
   reported the URL in the reader's library. [`saved.png`](saved.png)
3. **Undo** on the card removed that article; the API then reported it absent.
   [`undone.png`](undone.png)
4. Saving again and clicking once more said **In your library**, with the note
   and mark counts. The toolbar badge showed a tick for that tab.
   [`already.png`](already.png)
5. A PDF was refused with the reader's add menu named as the way to keep it.
   [`pdf.png`](pdf.png)

The same script's disposable mode additionally proved an offline save stays on
the device, survives a browser restart with the same profile, and is sent after
reconnecting. It printed one `ok` line per check; the run ended with **All
checks passed**.

## What the automation does not cover

- Chromium's native optional-permission prompt cannot be completed in headless
  Chromium. The test build grants the reader origin in its manifest; a person
  must confirm the **Connect** prompt once.
- The test build also grants the reader origin, so a real toolbar click's
  temporary `activeTab` grant on a page from another site is checked by hand:
  click the icon on an article on another site and confirm the card appears.
- Chrome Web Store listing, signing and review need the owner's account.
