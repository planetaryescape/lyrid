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

To download the library again from nothing, press **Clear local copy** on the same page. Downloads stay on, changes that were not sent are kept, and the next sync fetches everything again. **Sync now** starts that sync without waiting.

While offline, you can launch the installed app, browse the reading desk and Library Up next, search synced titles locally, open synced articles and book parts, record reading progress, mark items done or unread, archive an Up next row and undo that, create, recolour, edit, or delete highlights, pen marks, and notes, keep a margin note or a new answer, add a follow-up, save a definition and delete a kept note or answer. These changes queue in IndexedDB and go out when your connection returns. Reading time for articles waits in a separate queue in the browser's local storage, which keeps the newest 64 entries.

Licensed Bible editions stay online-only and are never cached for offline reading. [Offline answers](reader-guide.md#get-answers-on-a-flight) can handle Ask, Explain, Simplify and Define using excerpts from your open article or chapter. The English dictionary and the four English voices work after their first download. Installed device voices can also work offline. Web search, Deep study and account voices need a connection. The Notes and account pages, answers to the reflection questions, loving or rating an article, hiding a margin note on the web, More margin notes and writing the margin again also need a connection. A picture in a web article is missing offline when its publisher refuses both the browser and Marginalia's server, or when it is larger than 8 MiB.

On a connection that doesn’t respond, such as plane Wi-Fi, Marginalia can take up to four seconds to open the cached page and another six seconds to open the saved library. You can read while it tries to reconnect.

The saved copy opens without asking for a passkey or password, and it has no age limit. Anyone who holds the unlocked device can read it until the device reaches the server and the server answers that you are signed out. Sign out before you hand a device to someone else. See [limitations](limitations.md#reliability-and-scale).

A short notice appears when you go offline and each time the number of waiting changes changes. Then it clears, so it does not cover the text.

Signing out removes the downloaded library and its pictures from the device. Changes that were not sent stay on the device, and are sent the next time you sign in to the same account there. If the server refuses a new or edited note, for example because its article was deleted, the note stays in **Your account → Offline reading** until you discard it.

### Messages you can see

| Message | Where | What it means and what to do |
| --- | --- | --- |
| "N items didn't download. They'll be retried." | Your account → Offline reading | Some articles or book parts failed. The next sync tries them again; **Sync now** tries at once. |
| "Your library didn't finish downloading." | Your account → Offline reading | The sync stopped part-way. Press **Sync now** with a connection. |
| "Some changes haven't synced yet. They'll be retried." | Your account → Offline reading | At least one queued change failed without a final refusal. It stays queued and goes out on a later sync. |
| "Downloads are off, but the copy on this device is not removed yet." | Your account → Offline reading | The setting is saved but the removal failed. Press **Clear local copy**. |
| "Couldn't clear the copy on this device. Try again." | Your account → Offline reading | The browser refused the removal. Press **Clear local copy** again. |
| "Couldn't save this setting on this device. Try again." | Your account → Offline reading | The browser refused to store the setting. Change it again. |
| "Couldn't remove the downloaded library from this device. Clear this site's data in your browser settings." | On sign-out | You are signed out, but the copy is still on the device. Clear the site's data in the browser. |
| "This reading is not available offline on this device. Licensed Bible editions and items not yet synced require a connection." | Reader | The item was never downloaded. Open it once with a connection, or wait for a sync to finish. |

## Verify a deployed PWA

Service-worker registration runs in production builds, not `next dev`. Set the web environment variables as described in [development](development.md), then run:

```sh
bun run check
bun run build
bun run --cwd apps/web start
```

Use HTTPS for a deployed app; browsers also allow service workers on localhost. Check `/manifest.webmanifest`, `/sw.js`, `/offline.html` and the manifest's PNG icons on that same origin. In DevTools → Application, confirm the worker controls the page and caches the app shell, static assets, and `/offline.html`.

For an offline test, first visit online while signed in and wait for the unread library sync in **Your account → Offline reading** to finish. Disconnect or stop the local frontend, then reload `/` or an article URL. The synced desk and unread articles open from local storage; highlights, notes, and Done actions queue and sync back once the connection returns. The worker saves a page for `/`, `/library` and article addresses only, and fetches all three after a finished sync, so they need no earlier visit. Every other address, such as `/account` or `/notes`, shows `/offline.html` on a load without a connection.

Pictures that the publisher refuses to the browser come through the backend route `POST /api/offline/image`. It answers only the origins in the backend's `READER_ORIGINS`, so on a website address outside that list those pictures are not saved. Check the route from a terminal, signed out:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$NEXT_PUBLIC_CONVEX_SITE_URL/api/offline/image" \
  -H 'content-type: application/json' -H "Origin: https://<READER_DOMAIN>" -d '{}'
```

`401` means the origin is allowed and the route wants a signed-in reader. `403` means the origin is missing from `READER_ORIGINS`; see [operations](operations.md#cloudflare-deployment).

| Answer | Meaning | What the device does |
| --- | --- | --- |
| `200` | The picture, at most 8 MiB, fetched within 20 seconds and at most 3 redirects. Nothing is stored on the backend. | Saves it. |
| `400` | The request body is not a valid article and picture address. | Tries again after seven days. |
| `401` | No signed-in reader. | Stops saving pictures for this sync. |
| `403` | The `Origin` is not in `READER_ORIGINS`. | Stops saving pictures for this sync. |
| `404` | That article's text does not show that picture, or the publisher has no picture there. | Tries again after seven days. |
| `413` | The picture is larger than 8 MiB. | Tries again after seven days. |
| `429` | More than 600 requests in a minute for one reader. | Stops saving pictures for this sync. |
| `502` | The publisher failed or timed out. | Tries again after an hour. |

The worker uses network-first with Navigation Preload enabled for app-shell HTML navigations so online visits receive fresh deploys without waiting on worker startup. If the network does not answer in 4 seconds, it serves the saved page. It is cache-first for immutable assets (`/_next/static/*`, `/phonon/*`, `/offline-answers/*`, and `/dictionary/english-2026.tsv.gz`), and stale-while-revalidate for `/icons/*` and `/manifest.webmanifest`. API routes (`/api/*`) and Next RSC requests are never cached in the service worker. All article addresses share one cached page, so the reader takes the article id from the address. Signing out clears the downloaded library and `marginalia-offline-images-v1`, and keeps the outbox. To retire the worker, ship a replacement at `/sw.js` that deletes its caches and unregisters itself.

## What was tested

These checks are from 12 October 2026, before the app kept a library on the device. They show that the worker installs and serves `/offline.html`. They do not test offline reading; [the release record](releases/2026-12-14-offline-reading.md) says what was checked for that.

Chromium checks covered all six desk destinations at **320×568, 390×844, 430×932** and a **1440×900** desktop viewport, plus reader controls, settings, rating panels, search-to-article navigation, untouched note-editor focus, selection tools and question inputs. The inspected desk routes had no horizontal page overflow. The browser exposed the native install prompt; the production worker activated, cached the offline screen and served it with the local frontend stopped. Restarting the frontend restored the desk.

The iOS-style keyboard test simulated a VisualViewport height change; it was not a real Safari keyboard. These checks do not certify long-press selection, speech playback, installation, safe-area rendering or background/resume behaviour on physical iOS or Android devices. After deployment, repeat **Desk → search → read → select text → new note → Saved → close → relaunch** on your own phone. Use a disposable record or a separate deployment for write tests; no real notes or ratings were changed during this pass.
