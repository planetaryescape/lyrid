# Use Marginalia on your phone

Open [reader.bhekani.com](https://reader.bhekani.com) in your phone's browser before signing in with a passkey. The established `marginalia-drab.vercel.app` page alias redirects to this canonical host and keeps the requested path, query and browser fragment. Use the desk to choose a reading time or search for an article, then tap the pick or a result to read it. You can use the main reading flows on a phone with a connection; installation is optional.

## Install on your home screen

Open the avatar at the right of the header and choose **Install app** for installation instructions.

- **iPhone or iPad:** open in Safari, tap **Share → Add to Home Screen**, then **Add**. Keep **Open as Web App** enabled if Safari offers it.
- **Android:** tap **Install app** in Marginalia when offered, or use **Install app / Add to Home screen** in Chrome's menu.
- **Desktop:** use the install control in a supporting browser's address bar or menu.

Launch the new home-screen icon. A supporting browser opens Marginalia in a standalone window without its normal address bar. Installation availability depends on the browser; iOS does not expose Chrome's in-page install prompt.

## Read and write with touch

The bottom bar has four slots: **Desk**, **Library**, **Notes** and **Search**. Search opens the article picker; from another room it opens on the desk. **Your reading** is not on the bar: it's the first item in the avatar menu at the top right on phones (or press `g w`). Sources, Readers and Account sit in the same menu, which also shows a red dot when a source fails. Open **Your account** there to manage credentials and interaction feedback.

While reading:

- Tap **Notes** in the reader's bottom controls, then **+ New** to write an article note. The editor focuses immediately. Wait for **Saved** before leaving it.
- Select a passage using your phone's text selection. Phone passage actions form a labelled two-column context menu beside the selection, rather than a desktop pill at the bottom of the screen. Ask, Explain, Simplify, Define, Highlight, Underline, Note and Copy remain available. Native selection handles and menus vary by browser and still need physical-phone verification.
- Tap **Ask about this article** for a whole-article question. The question field has its own row on phones; **×** closes it without requiring an Escape key.
- Use **More actions** (the three dots in the header) to rate or love the article, and for Summary, Copy link and the rest. Reading settings remain in the header; panels scroll on short screens. The bottom bar reads **Ask**, **Notes**, **Listen** and **Done**; on a finished article, Done becomes **Mark unread**. Listen's lock-screen controls, AirPods taps and playback with the screen locked are built (the player switches clips in the `ended` handler) but not yet verified on an iPhone: that check, spike S4, is pending.

The desk is one column: the date, the question, the time choices, the slot for your pick and the search. Under 700 px of height the date is hidden. Up next is a shelf in Library; the search picker reaches any article. Library and the other desk pages scroll within the shared navigation.

After the auth rollout, use a passkey or fallback password to sign in. Enrollment happens in **Your account**. Sessions persist between visits, though browser and installed-PWA storage can differ and may require separate initial sign-ins. No magic links or email setup are required.

In **Your account → Touch feedback**, choose haptics and optional quiet sounds. Sounds default to off. **Test feedback** uses a best-effort iPhone fallback: Safari's native switch control can produce a brief tap during a touch action. This is not a general vibration API, and installing the PWA does not provide one. Older browsers and device settings may prevent the tap. Reduced-motion preferences disable feedback. See [follow-up verification](verification.md#search-rejections-and-iphone-feedback) for deployment status and device-test limits.

Tap **Test feedback** on your iPhone with haptics enabled, then try navigation and a reader action. Test Safari and the installed PWA separately. The tap should not move focus, change reader settings, vibrate continuously or play sounds unless you enabled them. If silent, check Reduce Motion and device haptic settings; soft tap sounds remain optional. Safari's [switch control](https://webkit.org/blog/15054/an-html-switch-control/) arrived in 17.4, but its use for haptics is a workaround, not a platform guarantee.

## Read and write offline

Marginalia automatically syncs your full unread library (unread articles, unfinished PDF and EPUB books, their pictures, existing annotations, highlights, notes, kept answers, summaries, and reading places) to your device when you are signed in online. Text comes first and pictures follow; **Your account → Offline reading** shows "Downloading pictures…" while they arrive. A change made on another device arrives at the next sync, and only the changed article or book part is downloaded again.

To keep nothing on a device, clear **Keep unread items on this device** under **Your account → Offline reading**. That removes the downloaded library and its pictures from this device only, and other open tabs follow. Changes that were not sent are kept and still go out.

While offline, you can launch the installed app, browse the reading desk and Library Up next, search synced titles locally, open synced articles and book parts, record reading progress, mark items done or unread, and create, recolour, edit, or delete highlights, pen marks, and notes. Changes queue locally in IndexedDB and sync back automatically when your connection returns.

Licensed Bible editions stay online-only and are never cached for offline reading. Live AI tools (Ask, Explain, Simplify, Define, Deep study, and natural Listen voices) require a connection; device speech remains available offline. The Notes and account pages, and answers to the reflection questions, also need a connection. A picture in a web article is missing offline when its publisher refuses both the browser and Marginalia's server, or when it is larger than 8 MiB.

If the device has a connection that does not answer, for example plane Wi-Fi, the saved copy opens after about ten seconds.

A short notice appears when you go offline and each time the number of waiting changes changes. Then it clears, so it does not cover the text.

Signing out removes the downloaded library and its pictures from the device. Changes that were not sent stay on the device, and are sent the next time you sign in to the same account there. If the server refuses a new or edited note, for example because its article was deleted, the note stays in **Your account → Offline reading** until you discard it.

## Verify a deployed PWA

Service-worker registration runs in production builds, not `next dev`. Set the web environment variables as described in [development](development.md), then run:

```sh
bun run check
bun run build
bun run --cwd apps/web start
```

Use HTTPS for a deployed app; browsers also allow service workers on localhost. Check `/manifest.webmanifest`, `/sw.js`, `/offline.html` and the manifest's PNG icons on that same origin. In DevTools → Application, confirm the worker controls the page and caches the app shell, static assets, and `/offline.html`.

For an offline test, first visit online while signed in and wait for the unread library sync in **Your account → Offline reading** to finish. Disconnect or stop the local frontend, then reload `/` or an article URL. The synced desk and unread articles open from local storage; highlights, notes, and Done actions queue and sync back once the connection returns. Uncached routes that have never been visited still show `/offline.html`.

The worker uses network-first for app-shell HTML navigations so online visits receive fresh deploys. If the network does not answer in 4 seconds, it serves the saved page. It is cache-first for content-hashed `/_next/static/*` assets. API routes (`/api/*`) and Next RSC requests are never cached in the service worker. All article addresses share one cached page, so the reader takes the article id from the address. Signing out clears the downloaded library and `marginalia-offline-images-v1`, and keeps the outbox. To retire the worker, ship a replacement at `/sw.js` that deletes its caches and unregisters itself.

## What was tested

Chromium checks covered all six desk destinations at **320×568, 390×844, 430×932** and a **1440×900** desktop viewport, plus reader controls, settings, rating panels, search-to-article navigation, untouched note-editor focus, selection tools and question inputs. The inspected desk routes had no horizontal page overflow. The browser exposed the native install prompt; the production worker activated, cached the offline screen and served it with the local frontend stopped. Restarting the frontend restored the desk.

The iOS-style keyboard test simulated a VisualViewport height change; it was not a real Safari keyboard. These checks do not certify long-press selection, speech playback, installation, safe-area rendering or background/resume behaviour on physical iOS or Android devices. After deployment, repeat **Desk → search → read → select text → new note → Saved → close → relaunch** on your own phone. Use a disposable record or a separate deployment for write tests; no real notes or ratings were changed during this pass.
