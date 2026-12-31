# Read and mark an article on its original page

Click Lyrid in Chromium or press `Alt+Shift+S`. Lyrid saves the article to your
library and turns on the reading tools in this tab. If you already saved it,
the card says **In your library**. Select a passage to try the tools or open
the tab on the right edge for the summary.

## Install and connect

Install **Lyrid** from the [Chrome Web Store](https://chromewebstore.google.com/detail/lyrid-capture/okmmpgjpgjlpbogiaghamjhbickfpoib).

To load a local build, run these commands from the project root.

```sh
bun install --frozen-lockfile
bun run --cwd apps/chromium-extension build
```

Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `apps/chromium-extension/dist`. After a rebuild, reload the extension there. Restarting the browser alone is not a rebuild.

1. Pin **Lyrid** and click its icon once to open setup.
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

Under **Browser saves**, choose **Change server**. Finish pending saves first. A failed connection leaves your current reader in place. A successful switch hides earlier titles and links. Switching servers leaves pending articles with their original connection.

## Work on a saved page

Select words in the article. The shortcuts work while the toolbar is open.
Press Escape to close it.

| To do this | Choose | Key |
| --- | --- | --- |
| Highlight with the last colour you used | Highlight | H |
| Highlight and write a note | Note | N |
| Look up a word in context | Define | D |
| Explain the passage | Explain | E |
| Ask about the passage | Ask | A |
| Put it in simpler words | More → Simplify | S |
| Mark with a pen | More → Underline, then a colour | |
| Copy a link that includes the selected words | More → Copy link to this passage | |

Open the arrow beside **Highlight** for five colours. With the button focused,
press Down Arrow to open the same list. Click an existing mark to change its
colour, add a note, ask a question or remove it. After **Remove** you have six
seconds to choose **Undo**. If a new mark disappears and you see an error,
choose **Try again**.

On a wide page, notes sit beside their passages. If the site uses that space,
click the dot beside a line to read its note. A number means several notes
share the line. Click again to cycle through them. Open a note to edit or
delete it. Wait for the reader to confirm the save before closing the tab.

Use the tab on the right edge to read the summary, browse notes or ask about
the whole article. Drag it up or down to move it. You can follow up on an
answer and keep the conversation in Lyrid. If a site blocks the reading tools,
choose **Open in Lyrid**. You can still highlight on the page.

A reload in the same tab restores marks while Chromium grants access. On
another visit, click Lyrid again. If the publisher changed the text and a
mark is missing, open the saved copy. Page tools skip editable fields and PDF
tabs.

## Save, undo or retry

- **Save the page.** Lyrid checks the address against your library. For a new
  article, Readability extracts the text in your browser, including text you
  signed in to read. The extension sends it to `POST /api/v1/articles`. If
  extraction fails, the extension leaves the queue alone.
- **Save a passage first.** Select words and press `Alt+Shift+H` or use the
  right-click menu. Lyrid saves the article before it highlights the passage.
- **Undo a save.** Choose **Undo** on the card. Lyrid keeps articles with
  notes, marks, impressions, saved answers, answered reflections or active
  share links. The card tells you why an article stayed in your library.
  **Close** only hides the card.
- **Wait when offline.** A pending save says **Waiting to send**. The
  extension retries after a restart or when you reconnect. You can also
  choose **Try again**. Notes and answers need a connection.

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
## Privacy and storage

The extension asks for `activeTab`, `scripting`, `storage`, `alarms` and
`contextMenus`. Connecting adds access to the reader address you approve.
You can revoke that access in Chromium’s extension settings. To update the
toolbar tick, the extension checks addresses that Chromium makes available.
A click or shortcut grants access to the current page. Chromium can keep
that grant on the same site. The reading tools stop when you leave the
article or switch servers.

Your reader sends the extension your marks, notes, summary and kept answers.
The publisher can see your selection and may detect the marks. Notes and
answers stay in separate extension frames. See the [privacy policy](capture-privacy.md)
for details about private text, questions, drafts and deletion.

Pending articles and receipts share a limit of **20 items and 6 MB**. When
the queue fills, clear a receipt or finish a pending save. Removing the
extension, clearing its data or losing the profile can lose pending saves.

## Recovery and failure

`chrome.storage.local` owns the versioned outbox. One service-worker operation
at a time serializes changes; the extension stores intent before saying a save
was accepted, and checkpoints an attempt before sending it. Chromium alarms
wake the worker once a minute, and startup and installation recreate the alarm.

Each save gets one `marginalia:chromium:{UUID}` external ID. Every retry sends
the same payload and ID, so a lost response cannot create a second article.
Removing and recapturing creates a new ID; the server still deduplicates by URL.

The outbox sends one request at a time with a 20-second timeout. Network
failures, HTTP 408 and 5xx retry with exponential delay, up to six automatic
attempts. HTTP 429 respects `Retry-After`. HTTP 401 and 403 pause the outbox
until you reconnect. A SHA-256 fingerprint ties each capture to the server
and token that accepted it.

## Connect and restore access

The setup page calls `POST /api/reader/extension-token` using the reader’s
sign-in cookie. If you are signed out, setup opens the sign-in page and waits
for you to finish. If you have reached the reader’s token limit, revoke an
unused token under **Sources → Sending from other apps** and connect again.

An older token can save pages but may lack access to notes and answers. When
you allow access, Lyrid uses the same sign-in to request a replacement. It
checks that the new token can read this saved article, updates the connection
and its pending items together, then requests revocation of the old token.
If you are signed out, open your account, sign in and try again.

**Disconnect this browser** forgets the local token and requests revocation
with `DELETE /api/v1/token`. If the server was unreachable, revoke **Chrome
extension** in the reader too.

## The shared contract and the queue

`@lyrid/capture` owns article and receipt parsing, request size checks,
delivery classification, the identity-preserving outbox and JSON fixtures in
`packages/capture/fixtures`. The extension consumes it directly; browser
storage, permissions and UI stay in `apps/chromium-extension`.

## Check the extension in a disposable browser

Build first. From the root, run all checks or choose one group.

```sh
bun run --cwd apps/chromium-extension build
bun apps/chromium-extension/scripts/e2e.ts
bun apps/chromium-extension/scripts/e2e.ts --group=pages --article-port=4722 --reader-port=4723 --shots=apps/chromium-extension/node_modules/shots
```

The [browser test](../apps/chromium-extension/scripts/e2e.ts) starts a local
article server and a disposable reader. Use distinct port pairs for parallel
runs. The defaults are `ARTICLE_PORT=4597` and `READER_PORT=4599`. Flags
override the environment.

- `save` covers setup, articles, duplicates, badges, undo, PDFs, links,
  restart, offline delivery and switching servers.
- `marks` covers selecting, highlighting, notes, recovery and reload.
- `reading` covers frame access, privacy, toolbar actions, mark changes and
  restoring permissions.
- `pages` checks placement, page movement and matching on synthetic sites.
  Pass `--shots` to save a screenshot of each layout.

The last two groups need the disposable reader. For page-engine development,
`bun run --cwd apps/chromium-extension build --stub` substitutes a test frame.
Rebuild without that flag before testing the complete reader or packaging it.

To test saves and marks on a development reader, use a disposable account.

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
by hand. Click the icon on an article on another site and confirm the card
appears. Chrome Web Store publishing needs the owner's account and stays a
manual release step.
