# Save what you read from Chromium

The extension sends the article you are on to your Lyrid library. One
action saves it. The page says so, with **Open** and **Undo**. It works on
pages you are signed in to, because the article is taken from the page in your
browser, the same way the iPhone share sheet does it.

## What happens when you save

The [browser test](../apps/chromium-extension/scripts/e2e.ts) runs against a disposable reader. It last passed on 23 December 2026, for version 0.5.1. The [earlier screenshots](capture-evidence/chromium/README.md) show the December 14 build.

1. **A fresh install reaches its first saved article in four actions:** install
   the extension, click its icon, connect, click its icon on an article.
   No token is copied and no settings form is filled in by hand.
2. **A save is one action.** The toolbar icon or `Alt+Shift+S` saves the active
   page and shows a card in the page. There is no popup and no second step.
3. **A page already in the library says so.** The card says **In your library**
   with your note and mark counts, and the toolbar icon shows a tick for the tab
   you saved. On a newly opened page from another site Chromium does not let the
   extension read the address until you click, so the card, not the icon, is the
   confirmation there.
4. **Undo takes it back.** The card's **Undo** removes the article the
   extension just saved. Once you have written on it, it stays. It also stays
   while any share link to it works. Turn off every link to it in Lyrid, then
   choose **Undo** again.
5. **Offline saves wait and then send.** The card says **Waiting to send**. The
   article is sent after reconnecting, including after a browser restart.
6. **Connecting uses the reader's own sign-in.** The extension asks your reader
   for a token for the account already signed in there; you never see it.
7. **The tick checks addresses Chrome makes available.** When you switch
   tabs or load a page, the extension can send its address to your reader
   to check whether you saved it. After a save it can also look up your marks.
   See the [extension privacy policy](capture-privacy.md).

## Install and connect

Install **Lyrid Capture** from the [Chrome Web Store](https://chromewebstore.google.com/detail/lyrid-capture/okmmpgjpgjlpbogiaghamjhbickfpoib).

For local development from a checkout:

```sh
bun install --frozen-lockfile
bun run --cwd apps/chromium-extension build
```

Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `apps/chromium-extension/dist`. After a rebuild, reload the extension there. Restarting the browser alone is not a rebuild.

1. Pin **Lyrid Capture** and click its icon once to open setup.
2. Keep `https://reader.bhekani.com` or enter your self-hosted reader address,
   then choose **Connect**. Chromium asks for access to that one origin. If you
   are not signed in to the reader, its sign-in page opens and the setup page
   connects by itself when you finish signing in. If a self-hosted reader
   answers `404` or `405` on `/api/reader/extension-token`, setup tells you to
   update its web app.
3. Open a web article or an HTTP(S) PDF tab and click the icon, or press
   `Alt+Shift+S`. The card confirms the save. Upload local PDF files (`file:`
   URLs) through the reader's add menu instead.

Use the address where you read Lyrid, such as `read.example.org` or `https://read.example.org:8443`. Omit any page path, query, fragment or credentials. Use HTTPS. A local development reader on localhost or 127.0.0.1 can use HTTP.

Under **Browser saves**, choose **Change server**. Finish pending saves first. A failed connection leaves your current reader in place. A successful switch hides earlier titles and links. Each pending article stays with the token and server that accepted it.

## What it does

- **Save the page.** Readability extracts the article text and the extension
  sends it to `POST /api/v1/articles`. If the page refuses extraction, nothing
  is invented and nothing is queued.
- **Know it is there.** Before saving, the extension asks
  `GET /api/v1/saved?url=` whether the page is already in your library, and
  shows your note and mark counts. The note text stays in the reader; only
  counts reach the page.
- **Undo.** `DELETE /api/v1/articles/{id}` removes an article this extension
  saved, if it has no notes, highlights, impressions, saved answers or answered
  reflections. It also keeps an article with an open share link. A refusal
  says why the article stays. Version 0.5.0 and earlier give the notes reason
  for a share link too.
- **Wait when offline.** A failed send stays in the extension's outbox with the
  same article and identity and is retried with backoff. The card offers
  **Try again**.
- **Highlight on the original page.** After saving, select text and choose **Highlight** or **Add note**. You can also select text before saving and use the actions on the receipt. The context menu and `Alt+Shift+H` save the article first if needed. **Undo** removes the new highlight.
- **Write a note.** Choose **Add note** on a selection or click a mark. Choose **Save note** and then **Open note** to see it beside the passage in Lyrid. A failed send keeps the draft open for retry. Press Escape twice to discard a draft. Notes need a connection. Leaving the page loses an unsaved draft.
- **Return to the page.** A reload in the same tab restores marks while Chrome still grants access. On another visit, click Lyrid again to activate the tools. The extension checks the surrounding text for repeated passages. If it cannot place a mark, open the saved copy in your reader. The tools work in the main article on a web page. They leave editable fields and PDFs alone.
- **Save a PDF.** Open a PDF in Chromium and click the toolbar icon or press
  `Alt+Shift+S`. The extension reads the PDF bytes from the tab with your page
  cookies, uploads them to Lyrid's PDF pipeline (up to 60 MB and 1,500
  pages), and shows **Open** and **Undo** once ready. Scanned PDFs without a
  text layer are refused honestly with the same rule as the reader's add menu.
- **Save a link without opening it.** Right-click any public web link and
  choose **Save link to Lyrid**. The server fetches and extracts the
  linked page (`POST /api/v1/links`), deduplicating against tab saves. If a
  site blocks server extraction, Lyrid keeps the link and upgrades it in
  place when you later open and save the page from its tab.
- **Refuse honestly.** Pages without article text, scanned PDFs, and passages
  outside the saved article body are refused in plain words. Nothing is saved
  as a fabricated article or attached to the wrong sentence.

## What it does not do

- It is Chromium only. Firefox and Safari need their own packaging.
- **Open** takes you to the saved article. Lyrid may still be preparing it.

## Privacy and storage

- Permissions are `activeTab`, `scripting`, `storage`, `alarms` and
  `contextMenus`. There is no history, tabs, cookie, background content script
  or `<all_urls>` permission. Reading a page's text or PDF bytes is allowed by
  your click or shortcut. Chrome can keep that access on the same origin. The extension stops the tools when you leave the article or switch servers. Revoke server access in Chromium’s extension settings.
- The token is created on your reader for the signed-in account, named
  **Chrome extension**, and appears under **Sources → Sending from other apps**. Revoke
  it there and the extension stops working. It is kept in extension-local
  storage, never sync storage, page messages, URLs or logs. Local storage is
  not encrypted; someone with your browser profile or extension debugging can
  read it.
- The page can see a selection and may detect highlights. A separate extension frame keeps the note editor out of the site’s document. The [privacy policy](capture-privacy.md) covers drafts, surrounding text, storage and deletion.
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

`@lyrid/capture` owns article and receipt parsing, request size checks,
delivery classification, the identity-preserving outbox and JSON fixtures in
`packages/capture/fixtures`. The extension consumes it directly; browser
storage, permissions and UI stay in `apps/chromium-extension`.

The delivery layer still uses Effect 4.1.5, as the original contribution chose. It
was kept on evidence: the code is small, tested through real HTTP and storage
seams, and its typed failure handling is the part of the extension least worth
rewriting. The built extension ships about 288 KB of JavaScript (`background.js`
204 KB, `extract.js` 44 KB, `card.js` 30 KB, `options.js` 9 KB, `note.js` 2 KB),
which loads locally on a click without visible delay. Removing Effect would
rewrite the durable core without changing the product.

## Disposable end-to-end check

```sh
bun apps/chromium-extension/scripts/e2e.ts
```

The script builds nothing; run the build first. It starts a loopback article
server and a disposable reader, loads the built extension in Chromium, and
checks connect, save, duplicate, badge, undo, selected-passage highlighting and
undo, authenticated PDF upload and undo, scanned PDF refusal, link-only saving
and in-place upgrade, the offline queue, a browser restart and the later send.
It also checks the note editor, recovery after a lost response, a tab reload and switching servers. It prints one line per check.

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
