# Save what you read from Chromium

The extension sends the article you are on to your Marginalia library. One
action saves it. The page says so, with **Open** and **Undo**. It works on
pages you are signed in to, because the article is taken from the page in your
browser, the same way the iPhone share sheet does it.

## What this promises, and how it was checked

These are the outcomes the extension is built to. Version 0.2.0 was proven in
Chromium on 2026-12-14 ([v0.2.0 evidence](capture-evidence/chromium/README.md)),
and version 0.3.0 (live on the [Chrome Web Store](https://chromewebstore.google.com/detail/marginalia-capture/okmmpgjpgjlpbogiaghamjhbickfpoib))
adds highlights, PDF import, link saving, and self-hosted endpoint checks
verified by `bun apps/chromium-extension/scripts/e2e.ts`:

1. **A fresh install reaches its first saved article in four actions:** load the
   unpacked extension, click its icon, connect, click its icon on an article.
   No token is copied and no settings form is filled in by hand.
2. **A save is one action.** The toolbar icon or `Alt+Shift+S` saves the active
   page and shows a card in the page. There is no popup and no second step.
3. **A page already in the library says so.** The card says **In your library**
   with your note and mark counts, and the toolbar icon shows a tick for the tab
   you saved. On a newly opened page from another site Chromium does not let the
   extension read the address until you click, so the card, not the icon, is the
   confirmation there.
4. **Undo takes it back.** The card's **Undo** removes the article the
   extension just saved. Once you have written on it, it stays.
5. **Offline saves wait and then send.** The card says **Saved for later**; the
   article is sent after reconnecting, including after a browser restart.
6. **Connecting uses the reader's own sign-in.** The extension asks your reader
   for a token for the account already signed in there; you never see it.
7. **The tick checks addresses Chrome makes available.** When you switch
   tabs or load a page, the extension can send its address to your reader
   to check whether you saved it. It extracts article text only on a save.
   See the [extension privacy policy](capture-privacy.md).

## Install and connect

Install **Marginalia Capture** (version `0.3.0`) from the [Chrome Web Store](https://chromewebstore.google.com/detail/marginalia-capture/okmmpgjpgjlpbogiaghamjhbickfpoib).

For local development from a checkout:

```sh
bun install --frozen-lockfile
bun run --cwd apps/chromium-extension build
```

1. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**,
   and select `apps/chromium-extension/dist`. After a rebuild, reload the
   extension there; restarting the browser alone is not a rebuild.
2. Pin **Marginalia Capture** and click its icon once to open setup.
3. Keep `https://reader.bhekani.com` or replace it with your self-hosted reader
   address, then choose **Connect**. Chromium asks for access to that one
   origin. If you are signed out, the reader sign-in page opens and setup
   connects automatically once you finish signing in. If a self-hosted reader
   answers `404` or `405` on `/api/reader/extension-token`, setup tells you to
   update its web app.
4. Open an article or PDF and click the icon, or press `Alt+Shift+S`. The card
   confirms the save.

The address is one HTTPS origin. Loopback HTTP is accepted for a local reader.
Paths, queries, fragments and credentials in the address are refused, so a
token can only go to the reader itself.

## What it does

- **Save the page.** Readability extracts the article text and the extension
  sends it to `POST /api/v1/articles`. If the page refuses extraction, nothing
  is invented and nothing is queued.
- **Know it is there.** Before saving, the extension asks
  `GET /api/v1/saved?url=` whether the page is already in your library, and
  shows your note and mark counts. The note text stays in the reader; only
  counts reach the page.
- **Undo.** `DELETE /api/v1/articles/{id}` removes an article this extension
  saved, if it has no notes, highlights, impressions or saved mark. A refusal
  says the article stays.
- **Wait when offline.** A failed send stays in the extension's outbox with the
  same article and identity and is retried with backoff. The card offers
  **Try again**.
- **Highlight a passage.** Select text in an article and choose **Highlight in
  Marginalia** from the context menu, press `Alt+Shift+H`, or click **Highlight
  selection** on the card for an already-saved page. If the article is not in
  your library yet, the extension saves it first. The server anchors the quote
  to the stored article's paragraph model (`POST /api/v1/articles/{id}/highlights`)
  and refuses honestly if the text is outside the saved article body. **Undo**
  removes a highlight the extension just added.
- **Save a PDF.** Open a PDF in Chromium and click the toolbar icon or press
  `Alt+Shift+S`. The extension reads the PDF bytes from the tab with your page
  cookies, uploads them to Marginalia's PDF pipeline (up to 60 MB and 1,500
  pages), and shows **Open** and **Undo** once ready. Scanned PDFs without a
  text layer are refused honestly with the same rule as the reader's add menu.
- **Save a link without opening it.** Right-click any public web link and
  choose **Save link to Marginalia**. The server fetches and extracts the
  linked page (`POST /api/v1/links`), deduplicating against tab saves. If a
  site blocks server extraction, Marginalia keeps the link and upgrades it in
  place when you later open and save the page from its tab.
- **Refuse honestly.** Pages without article text, scanned PDFs, and passages
  outside the saved article body are refused in plain words. Nothing is saved
  as a fabricated article or attached to the wrong sentence.

## What it does not do

- It is Chromium only. Firefox and Safari need their own packaging.
- It does not prove AI processing finished; **Open** shows the reader's page,
  where that work continues.

## Privacy and storage

- Permissions are `activeTab`, `scripting`, `storage`, `alarms` and
  `contextMenus`. There is no history, tabs, cookie, background content script
  or `<all_urls>` permission. Reading a page's text or PDF bytes is allowed by
  your click or shortcut on that page and ends when the page is left. The
  reader origin is requested at connect and can be revoked in Chromium's
  extension settings.
- The token is created on your reader for the signed-in account, named
  **Chrome extension**, and appears under **Sources → Sending from other apps**. Revoke
  it there and the extension stops working. It is kept in extension-local
  storage, never sync storage, page messages, URLs or logs. Local storage is
  not encrypted; someone with your browser profile or extension debugging can
  read it.
- Article HTML, title, author and source URL are private local data, sent only
  to your reader through its API. The extension never renders the extracted
  HTML.
- Pending articles and saved receipts share the outbox limit of **20 items and 6 MB**. A full queue refuses a new
  save without evicting an older one. Pending saves have no automatic expiry,
  and removing the extension, clearing its data or losing the profile can lose
  them. This is not a backup.
- **Undo** deletes the article on the server. The card's **Close** does not.

## Recovery and failure

`chrome.storage.local` owns the versioned outbox. One service-worker operation
at a time serializes changes; the extension stores intent before saying a save
was accepted, and checkpoints an attempt before sending it. Chromium alarms
wake the worker once a minute, and startup and installation recreate the alarm.

Each save gets one `marginalia:chromium:{UUID}` external ID. Every retry sends
the same payload and ID, so a lost response cannot create a second article.
Removing and recapturing creates a new ID; the server still deduplicates by URL.

There is one request in flight, bounded to 20 seconds. Network failures, HTTP
408 and 5xx retry with exponential delay, at most six automatic attempts. HTTP
429 respects `Retry-After`. A refusal that can only repeat is parked, not
retried. 401/403 pauses the outbox until you connect again. A capture is bound
to a SHA-256 fingerprint of its origin and token, so saving different
credentials never sends an old capture to a new account.

## Connecting without a pasted token

The setup page calls `POST /api/reader/extension-token` on your reader with the
session cookie the reader already set, and a header a web page cannot send
without CORS. The route, in `apps/web/src/app/api/reader/extension-token`, asks
Convex to create an ordinary personal API token for the signed-in reader. No
new backend function, schema or auth flow is involved; the token is the same
kind you can create by hand under **Sources → Sending from other apps**, and the
extension then uses only the documented [API](api.md).

A signed-out reader gets a 401; the setup page opens the reader's sign-in and
polls until the account answers. If the account already holds ten tokens the
reader's error is shown as it is, rather than as a network failure.

## The shared contract and the queue

`@marginalia/capture` owns article and receipt parsing, request size checks,
delivery classification, the identity-preserving outbox and JSON fixtures in
`packages/capture/fixtures`. The extension consumes it directly; browser
storage, permissions and UI stay in `apps/chromium-extension`.

The delivery layer still uses Effect 4.1.5, as Guide's contribution chose. It
was kept on evidence: the code is small, tested through real HTTP and storage
seams, and its typed failure handling is the part of the extension least worth
rewriting. The built extension ships about 251 KB of JavaScript (`background.js`
199 KB, `extract.js` 40 KB, `card.js` 8 KB, `options.js` 4 KB), which loads
locally on a click without visible delay. Removing Effect would rewrite the
durable core without changing the product.

## Disposable end-to-end check

```sh
bun apps/chromium-extension/scripts/e2e.ts
```

The script builds nothing; run the build first. It starts a loopback article
server and a disposable reader, loads the built extension in Chromium, and
checks connect, save, duplicate, badge, undo, selected-passage highlighting and
undo, authenticated PDF upload and undo, scanned PDF refusal, link-only saving
and in-place upgrade, the offline queue, a browser restart and the later send.
It prints one line per check.

To run the same checks against a reader you can sign in to, without touching
your own library:

```sh
bun apps/chromium-extension/scripts/e2e.ts \
  --reader=http://localhost:3107 \
  --email=reader@example.com --password='…' \
  --shots=docs/capture-evidence/chromium
```

Use a local or disposable reader. `--token=` skips the sign-in step by
configuring a token you already hold.

## What still needs a person

Automation cannot show Chromium's native permission prompt, so the click on
**Connect** that grants the reader origin is checked by a person. The test
harness also grants the reader origin itself, which means the toolbar click's
temporary `activeTab` grant on a page from an unrelated site should be checked
by hand: click the icon on an article on another site and confirm the card
appears. Chrome Web Store publishing needs the owner's account and stays a
manual release step.
