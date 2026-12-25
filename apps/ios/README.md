# Read one piece at a time

This branch targets iOS and iPadOS 26 or later. Run it from Xcode. Check the [release review](../../docs/app-store-review.md) before distributing a build.

The desk opens with a choice of 5, 10, 20 or 30+ minutes. It offers one piece at a time. Use **Add an article** or **Open a PDF** to read without an account. Sign in to sync your library, notes and reading history. Choose how much time you have or continue where you left off.

## Import a reading list

Open **Settings → Sources → Import a reading list**. Safari opens the selected server’s import page. Check which account you’re using, then choose an export or connect Instapaper if the server offers it. Review the links before saving.

## Connect to your own reader

Choose **Sign in → Use your own server**. Enter a hostname like `read.example.com` or the full HTTPS address, including a port if needed (`https://read.example.com:8443`). Leave off page paths and use the web address of the reader. Lyrid checks the address in a private session before saving it. Check which server you’re signing in to before entering a password. Your reader needs the `/ios` page and its matching Convex backend. Use your existing account. A new installation needs [first owner setup](../../docs/operations.md#first-owner-setup) on the web first.

The app remembers the server on this device. Sign out before switching servers. If a server is unreachable, choose **Sign out on this device** under Settings. This clears the sign-in on this device. The old session can stay active on the server. Downloads and unsent edits stay locked until you sign in to the same account on that server again. Domains listed in the build's associated domains use native passkeys directly; other self-hosted servers use an ephemeral `ASWebAuthenticationSession` at `/ios/sign-in` with a PKCE-bound single-use handoff back to `lyrid://auth-callback`, and manage new passkeys in Safari.

## Take an article offline

Opening an account article in the native reader saves a copy. In Library, open a book to download one chapter or the whole book. Leave the app open until the download finishes. If it stops, start it again to fetch the remaining chapters. Licensed Bible passages need a connection.

Share a page with Lyrid from any app. It saves as soon as the share card opens. From Safari, the card keeps the page you are looking at, so the article is ready offline, including pages you are signed in to. Other apps share only the link, so Lyrid downloads the text the next time it opens or iOS gives it time in the background. Choose **Read now** to open the article, or **Don’t keep this** to undo. To send a downloaded link to your account, hold the article in **Downloads** and choose **Add to my account**.

Lyrid also keeps your unread library on the device for you. While the app is open and online, it downloads all unread articles and unfinished books, pictures included, and checks again every 15 minutes. A later check downloads only the articles and book parts that changed. When you finish or archive an item, its automatic copy leaves the device. An article you downloaded yourself, a copy you are reading and anything with unsent changes stay.

The controls are at the top of **Downloads** and in **Settings → This device**. They show how much is on the device, the last sync and anything that did not download. **Sync now** checks at once. **Clear local copy** removes your account’s copies after it asks, but keeps articles that exist only on this device and anything with unsent changes. Turn off **Keep unread items on this device** to stop the downloads and remove the automatic copies. The choice applies to this device only.

If a download stops, the app goes on from the missing items the next time you open it. After a failure it waits longer before each new try, up to 15 minutes. In Low Data Mode it waits until you turn the mode off. Licensed Bible editions are never downloaded this way. If you delete a download, it stays away until you open it again. **Sync now** does not bring it back. For a book, turn the switch off and on again.

## Read a download

- Choose 5, 10, 20 or 30+ minutes. The desk offers one piece at a time. You can search by topic or ask for another.
- Tap a paragraph for a note, a definition or playback. Select words to highlight, underline, define, copy, share or ask about them. Tap the paragraph to change the colour or remove your mark.
- Choose **Map and search** or press Command-F to search the text and your notes. After exploring, use **Back to ¶13**, which shows the number of the paragraph you left. Reading style includes focus, paragraph numbers, spacing, width and alignment.
- Tap **Listen** to resume. The player remembers its place separately from the page. Use its menu to change speed or stop.
- Use the type controls to adjust size, switch fonts or use warm paper.
- Ask, Explain, Summarize and Define use the connection you choose, then try a downloaded model. Kept answers stay separate from your writing. You can reflect and rate a piece offline.

## Before a flight, check the voice and ask a question

Open **Settings → Voices → Device voice**. Search by name, language or region. Tap a speaker to hear a sample at your reading speed. Tap a name to choose it. **Automatic** reads English with Maeve. Hugh, Zoey and Miles also come with the app. For other languages, Automatic looks for an installed voice that speaks the language. If you have a connected voice, open **Account voice** to try the same sentences. Each account preview can cost money. For more choices on iPhone, open **Settings → Accessibility → Read & Speak → Voices** and [download a voice](https://support.apple.com/en-mide/guide/iphone/iph96b214f0/27/ios/27) before leaving Wi-Fi.

In **On this device**, tap **Check built-in answers** if it’s available. This asks Apple’s model a short question even if Gemma is installed. Look for **Ready for offline reading**. For Gemma 4 E2B, choose **Download for offline reading**. The model file takes 2.59 GB plus space for its cache. Keep the app open while it downloads and runs a short question. If the download stops, choose **Resume download**. If the saved link expires, start again. After a low-memory warning, run **Check offline reading** to enable downloaded answers again. If you enable margin suggestions, the app considers nearby passages locally. It can leave a question in the margin without turning the page.

Try a downloaded article in airplane mode. Define a word and ask which part of the sentence supports the definition. Offline answers use Gemma first, then Apple Intelligence if available. If neither can run, the English dictionary, local reading, notes, highlights and installed voices still work. For an account article, choose **On device** to keep a question local even when connected.

When you reconnect, the app syncs account reading positions, highlights, notes, kept answers, reflections, ratings and saved items. Signing out hides account downloads. If you reopen the app offline, choose **Unlock offline downloads** and confirm with Face ID, Touch ID or your device passcode. The app uses WebKit for account sign-in and licensed Bible reading. Open **Settings → Voices → Account voice** to connect a paid voice. Turn on **Count reading time and pages** in **Settings → Reading** if you want to track totals. That choice applies to this account on this device. You can still resume at your last paragraph with counting off.

## Explore your account

Open the Account menu on the desk to manage sources, choose a Bible translation or visit the reading room. The reading room shows your habits, dictionary and page goal. Page estimates count visible text once. Open an account article online first so the app can match its paragraphs to the web copy. Books, listening and unmatched copies do not add pages.

Open Notes for the idea map. Tap a connected idea to recentre the map straight away from local cache and background prefetch, or use Back and Forward to retrace your path. Switching to the list keeps the map's loaded graph and history ready when you return (cancelling in-flight map background work while the list is open, and revalidating the map on return when a deletion marks it dirty), while the list refreshes its loaded notes on appear and clears its search field when closed.

For account articles, choose between device speech and an account voice. Account voices need a connection. Speech and text preparation can both incur charges. See [reading services](../../docs/reading-services.md) for model choices, prices and service access.

Earlier downloads, pasted text and links saved only on this device remain visible after sign-out. Device backups may include all copies. Deleting the app can lose local notes and edits waiting to sync. Deleting a download leaves the account copy alone.

## Open a PDF or look up a word

Choose **Open PDF or EPUB** in the add menu, drop a PDF on the desk or share one from Files. If you keep the PDF on this device, Lyrid saves its selectable text and page numbers. It leaves the original file in place. A scan needs a text layer. The file limit is 60 MiB and the extracted text limit is 6 MiB. If the compressed text exceeds 1.5 MiB, use Open PDF instead of Share.

Select a word and choose **Define**. You can also tap the paragraph, choose **Define**, then tap a word. For a phrase, select the words and choose **Define in context**. The underline shows the occurrence you picked. The sheet uses your paper, type size, spacing and font.

[Open English Wordnet](https://en-word.net/downloads) supplies English meanings offline. An online question can send text from a local article to your chosen service. In **Settings → AI services → Ask and Define**, choose **This device only** to keep these requests local. **Ask a follow-up** keeps the word and earlier answer in the margin.

Definitions from local articles stay in **Device dictionary**. Online definitions for account articles can sync to the reading room. Browsing dictionary entries alone adds nothing to your history.

In Library, open an article’s actions to save, love, archive or restore it. Saved includes Bible passages. Topic search needs a connection.

## Return from a widget, Siri or search

Add the **Continue reading** widget to your Home or Lock Screen to return to your place. On the Home Screen, tap the headphones to hear the article. The **How much time?** widget opens the desk with one piece that fits. Add **Read aloud** and **Reading desk** to Control Center.

Ask Siri to “Read to me with Lyrid” or “Find something to read in Lyrid”. Shortcuts can also open, play or save an article. Hold the app icon to continue, listen or open a file. Articles on your device appear in iPhone search. Signing out removes account articles from search and the widgets.

Choose **Open PDF or EPUB** in the add menu. For an EPUB of up to 32 MiB, check the filename and choose **Add to account** to upload it. You need to be signed in and connected. Choose **Close** to leave it in Files without uploading it. When you are signed in and open, drop or share a PDF, Lyrid asks where it should go. Choose your account to get margin notes and read it anywhere. Choose this device and the file isn’t uploaded. A shared PDF reaches your account as text, without page numbers. When you are signed out, a PDF stays on your device.

In Library, choose **Ask your library** and tap a citation to open its source. With **This device only**, the app looks in your downloads. Using a ChatGPT plan also limits the search to downloads and sends matching passages to OpenAI. Account search uses your connected providers.

## The English dictionary ships with the app

**Council of readers** in **Settings → AI services** is off by default. When you turn it on, three models read each new piece and Gemini writes the margin, the summary and the idea map from their findings. It costs several times more than one model.
Xcode uses macOS SQLite to index the [dictionary shared with the web reader](../web/public/dictionary/english-2026.tsv.gz) inside the app bundle. The [licence and attribution](../web/public/dictionary/OpenEnglishWordnet.txt) appear under **Open source licenses**. To rebuild the dictionary from the pinned 2026 edition, run these commands from the repository root after installing the workspace dependencies.

```sh
curl --fail --location https://en-word.net/downloads/english-wordnet-2026-json.zip --output "$HOME/Downloads/english-wordnet-2026-json.zip"
agent-work run -- bun scripts/wordnet/compile.ts "$HOME/Downloads/english-wordnet-2026-json.zip"
```

The [builder](../../scripts/wordnet/compile.ts) checks the source digest. If the output changes, update the [web cache key](../web/src/lib/english-dictionary.ts) with the first 12 characters of the new file’s SHA-256 digest. The [test](../web/src/lib/english-dictionary.test.ts) checks it against the file. This edition has 131,147 searchable forms and 107,535 meanings. The iOS tests open the bundled file and check different uses of “bass” and the verb “caught”.

## Use your ChatGPT plan on this device

Open **Settings → AI services** and choose **Continue with ChatGPT**. Read what goes to OpenAI and connect in the system browser. The [connection](../../docs/operations.md#chatgpt-plan) stays in this device’s Keychain. Repeat on each device. **Auto** prefers GPT-6.3 Astra if your plan lists it. Choose **Reading model** to change it.

**Use plan for margin suggestions** is a separate choice. The app can send nearby paragraphs and relevant notes as you read. Turn off **Suggest thoughts in the margin** to stop suggestions altogether.

If you reach your limit, choose **Manage usage** in **Settings → AI services**. Lyrid pauses the plan and can answer on the device. Choose **Try again** to resume or **Other reading services** to switch to a provider that may charge for each answer.

## Do everything in the app in build 10

Sign-in, provider keys, sources, readers and Bible reading are all in the app now.

- The summary at the top of an article gives its one point, a short version and a map of its ideas. Tap a paragraph number to go to that passage.
- Lyrid’s notes sit beside the text, and a coloured underline shows the words each one is about. Tap a note to reply, hide it or open the article it mentions.
- Answers appear as they are written. Ask follow-up questions, stop an answer or ask again. Choose **Keep** to send one to your account. The reader keeps your last 20 other answers on this device.
- Notes keep their links, lists, quotes, code and other formatting, the same as on the website. Choose **Notes** in the article menu to write one about the whole article.
- Tap a link in an article to read it here, save it for later or open the original page.
- In a Bible passage, choose **Study this passage** or **Word study**. Both need a connection.
- At the end, answer the closing question, choose words for your impression, or go to the next part of a book.
- If you write offline and also change the same impression or answer on the website, the app keeps both texts.

[Six other editions](../../docs/bible-reading.md#which-editions-open-on-iphone-and-ipad) need a connection. On iPhone and iPad, listening and whole-verse highlights use the World English Bible. If you saved a web edition that the app can’t display, it opens the same passage in the World English Bible and keeps your original choice on the web.

## Find your way out of every problem in build 11

- When something fails, the message says what happened and shows the button that fixes it. For a missing service, **Connect a service** opens the page where you connect one.
- If your session ends, your downloads stay. Sign in again to send what you wrote.
- Links, pasted text and PDFs go to your account when you are signed in. Choose **This device only** or **Open on this device only** to keep one private to the phone.
- If a waiting link isn’t a web page, or the page is too large, choose **Paste the text** beside it.
- The app asks before it discards an article or a note you started.
- The share sheet and widgets use your theme.
- If your account voice stops, the device voice reads on from the same place.

## Keep every word in build 12

- If you leave a note before you save it, your words stay with the article. Choose **Finish your note** beside the passage, or find them under **Not saved yet** in the article’s Notes. They are not in your account until you save them.
- If you change a note here while the website’s version changes too, the app keeps both.
- If you delete a download that has another copy with unsent notes, Lyrid keeps that copy and tells you.

## Work with margin notes in build 13

- Tap one of Lyrid’s notes beside the text and choose **Keep in your notes**. You can do this offline. The app sends it when you reconnect.
- A kept note appears in Notes under its own name, such as Crux. The article still shows it once.
- Choose **Copy this note** to copy the passage, the note and a link to the article. The arrows at the bottom open the previous and the next note.
- Choose **More margin notes** in the article menu to add notes to the article. It needs a connection and can take a minute.

## Keep your place in build 13

- A part-read article opens at your place. After a jump, **Back to ¶13** at the bottom of the page takes you back to where you were, and shows that paragraph’s number.
- The article’s title stays at the top while you scroll.
- Every prompt uses your theme and has a way to cancel.
- Privacy policy and Terms of service open inside the app. They need a connection.

## Use the whole screen in build 15

On an iPad, when the app’s window is at least 800 points wide:

- Your notes, answers and Lyrid’s remarks sit in a column beside the paragraph they belong to. If they don’t fit, choose **more here** to open the rest.
- When there is room on the left, a map shows every paragraph, your marks and the part on screen. Tap it or drag along it to move through the article.

With a keyboard:

- Press ⌘1 to ⌘4 for the Desk, Library, Notes and, when you are signed in, the reading room. Press ⌘/ for the full list of shortcuts, or open it from **Settings → Help and about**.
- In an article, press J and K to move between paragraphs and M to go to the next margin note. One key explains, simplifies, defines or highlights the paragraph.
- Press Return to open the paragraph. Then one key explains it, underlines it, copies it or starts a note. Press Esc to close it.
- To turn off single-key shortcuts, use the switch at the end of the list. Those with ⌘ still work.

## Keep your notes open in build 16

- On an iPad, choose **Notes** in the article menu or press N. Your notes stay open beside the article while you read. On an iPhone they cover the lower half of the screen, and you can scroll the article above them.
- **Replace margin notes…** writes a new set. It asks first, because it removes the notes that you have not answered or kept. **Hide this note** also asks, because you can’t bring a hidden note back.
- After a jump, the way back to your place is in a strip under the text.
- In Library, Notes, Sources and the dictionary, press J and K to move through the list, Return to open an item, `/` to search and `[` or `]` to change shelf or tab.
- In a Bible passage, the edition and the comparison now sit under the passage name, so the first verse is closer. The edition picker marks the one you are reading.

## Ask about a definition and move between notes in build 19

On iPhone, choose **Ask a follow-up** after a definition. The question field stays above the keyboard, even at large text sizes.

On an iPad with a keyboard, tap a paragraph and write a note. Press **Command-Period** to close the margin. Press **M** to open the next note or **Shift-M** to go back. While you type, the letters go into your note.

## Queue replies and hides offline in build 21

- Replying to a margin note or choosing **Hide this note** works without a connection. Replies stay queued with a **Waiting to sync** label inside the margin-note sheet. With automatic offline downloads on, they send when you reconnect. With automatic offline downloads off, they send after you open the app again, make another change, or choose **Sync changes**. Hidden notes leave the article at once and follow the same rule.
- Replies to margin notes stay inside their margin-note sheet instead of repeating as standalone notes beside the paragraph.
- When you scroll past the title while Lyrid is polling for new margin notes, the bottom bar keeps showing **Reading alongside you** (up to 45 polls, about six minutes; if the margin is still pending after that, the bottom bar clears while the title still shows it).

## Design and accessibility polish in build 22

Build 22 ([PR #164](https://github.com/planetaryescape/lyrid/pull/164), `4bcd5950`, archive `0b04abfa`) addressed Round 5 design, accessibility, and parity findings across iPhone and iPad, including unclipped iPad drop-cap previews and Define sheet hit-area compliance. Apple marked build 22 `VALID` and `IN_BETA_TESTING` in both TestFlight groups (`Personal` and `Invited readers`), with 587 `ReaderTests` passing and visual/accessibility sweeps across iPhone Paper, Ink, Sepia (at AccessibilityExtraLarge) and iPad Paper and Ink.

## Instant Notes map and list navigation in build 23

Build 23 ([PR #173](https://github.com/planetaryescape/lyrid/pull/173), `ce0d6407`) removed the full-screen loader during Notes map navigation by parallelising read-only bridge queries, adding a per-owner 32-entry cache (120 s TTL, evicting the oldest stored entry when full) with Low Power Mode-aware neighbour prefetch, separating committed state from optimistic recentring for safe history and rollback, hoisting `Notebook` and `IdeaMapModel` state across view toggles (reloading the list on appear and marking the map dirty on deletion), trimming and detouring map edges around intermediate cards, and keeping the selected idea card above the fold. Apple marked build 23 (`924ffb0b-064a-4bd0-a468-427f1566818b`) `VALID` and `IN_BETA_TESTING` in both TestFlight groups (`Personal` and `Invited readers`), with 54 targeted `ReaderTests` (`IdeaMapTests`, `IdeaMapLegendTests`, `RealRepliesTests`) passing and zero compiler warnings in the touched Swift files.

## Armed Notes tree, directional travel, and gap-routed detours in builds 24–28

- Build 24 ([PR #177](https://github.com/planetaryescape/lyrid/pull/177), `0bc80628`) added `ideaGraph.bundle` and `actions/ideaNeighbours:warm` so background prefetch arms up to 14 visible ring-1 and ring-2 leaves with complete graphs, details, and semantic hints (180 s TTL) while `reservedRows` keeps the canvas height stable across selections. Apple marked build 24 (`0288901f-d601-4ff7-abbf-cfd018f21d1b`) `VALID` and `IN_BETA_TESTING` in `Personal` and `Invited readers`.
- Build 25 ([PR #178](https://github.com/planetaryescape/lyrid/pull/178), `e9b02e2e`) replaced the conflicting 0.22 s `easeOut` animation modifier in `IdeaMapCanvas` with a unified spring glide, added slot-based directional card arrival and departure transitions (`IdeaMapCanvas.travelOffset(from:to:)`), and briefly highlighted the traversed link. Apple marked build 25 (`ac46329b-7bc3-457d-a8af-167e1b515804`) `VALID` and `IN_BETA_TESTING` in `Personal` and `Invited readers`.
- Build 26 ([PR #179](https://github.com/planetaryescape/lyrid/pull/179), `5ebe89a5`) restored `committedGraph` and `committedDetail` when an uncached optimistic load is cancelled mid-flight, removed the blocking `warm` wait from uncached taps so `ideaGraph:graph` and `ideaGraph:node` start in parallel, rendered deleted-idea notices as plain text while pruning deleted leaves, cleared the map if a forced refresh returns empty, and kept fallback detail failures retryable on the replacement centre. Apple marked build 26 (`945a2956-bc57-4158-ae7b-66c8b8d81eef`) `VALID` and `IN_BETA_TESTING` in `Personal` and `Invited readers`.
- Build 27 ([PR #180](https://github.com/planetaryescape/lyrid/pull/180), `494df3bd`) keeps the promoted multi-node map mounted while semantic neighbours load for uncached vault notes (preventing a 1-node canvas unmount and layout jump), removes the overlapping `ZStack` detail transition that blurred text and overlapped the Connections heading, and tunes the map glide to `.spring(duration: 0.44, bounce: 0.06)` with a 520 ms traversed-link hold. Apple marked build 27 (`ca2c85a5-25da-4883-9eb6-126f074255fa`) `VALID` and `IN_BETA_TESTING` in `Personal` and `Invited readers` with 61 targeted `ReaderTests` passing and zero compiler warnings in touched Swift files.
- Build 28 (`1.1`, [PR #186](https://github.com/planetaryescape/lyrid/pull/186) `ab7fe8e3` and [PR #187](https://github.com/planetaryescape/lyrid/pull/187) `8d1ceed8`) replaces single quadratic map detour curves with orthogonal gap-channel polylines and 6 pt rounded corners in `IdeaMapCanvas` so blocked edges clear all 15 occupied card rectangles, and opens the `1.1` TestFlight train after App Store `1.0` (Build 20) went live. Apple marked build 28 (`51ad0fbc-ade4-4487-903d-a10f30b88696`) `VALID` and `IN_BETA_TESTING` in `Personal`, with `Invited readers` attached and submitted for external Beta App Review (`WAITING_FOR_REVIEW`), after 61 targeted `ReaderTests` passed with zero compiler warnings in touched Swift files.

## Open sign-up, safer sharing, and grouped Settings in 1.4 (build 34)

Apple approved version 1.4 (build 34, `a59a3546`) on 22 December 2026. It replaced 1.3 (build 33) before review and has four updates:

- **Open sign-up** ([PR #218](https://github.com/planetaryescape/lyrid/pull/218)): choose **Create an account** directly from **Sign in** without an invitation, or follow the link to self-host from GitHub. In **Settings → Readers**, the owner enables or disables reader accounts instead of approving access requests.
- **Share a link** ([PR #221](https://github.com/planetaryescape/lyrid/pull/221)): open an article, book, or Bible passage and choose **Article options → Share**. Article links show only the opening unless you confirm permission to share the full text, Bible links show the full World English Bible passage with no permission toggle, and book links show notes and short quotes, never the book text. You choose which notes to include, and you read older margin notes before the link shows them. The code is in `ArticleSharing.swift`.
- **Grouped Settings and missing-service links** ([PR #230](https://github.com/planetaryescape/lyrid/pull/230)): **Settings** opens into **Account**, **Reading**, **AI services**, **Voices**, **Sources**, **This device**, and **Help and about**. When an action needs a reading or voice service that is not connected yet, the message includes a **Connect a service** button that opens **AI services** or **Voices** directly.
- **Delete an article or a book** ([PR #212](https://github.com/planetaryescape/lyrid/pull/212), originally staged in build 33): open the article and choose **Article options → Delete article…** (or **Delete book…** for a book). The sheet counts the highlights, notes, saved answers and reflections that go with it. It sends waiting reading time and looked-up words first, and says so if any of them would be lost. Words found by an answer on this device, or through your ChatGPT plan, are saved only in the device dictionary, so the sheet counts them too. If the counts change before you confirm, it asks again. You need a connection. After the deletion, the app also removes every copy on this device, including one you downloaded yourself. Bible passages do not have this control. Share links to the article stop working. The sheet says so from 1.4.1. An article saved only on this device is deleted in **Downloads**. If the article was already deleted on the website, the same control removes the copy on this device.

## Share links in the delete sheet in 1.4.1 (build 35)

Apple approved version 1.4.1 (build 35, `7ff567a6`) on 23 December 2026. When the article has an open share link, the delete sheet says that its links stop working and that adding the article again does not bring them back. The server sends this in `shared` from `articles.deletionPreview`. The field is optional in the app, so the sheet also works with an older self-hosted server.

## Share links in the feed removal question in 1.4.2 (build 36)

Version 1.4.2 (build 36, `7d84c3ec`) is live in the App Store since 24 December 2026. When a feed's articles have open share links, the question says how many of the articles that go have links that stop working. The server sends this in `unreadShared` and `allShared` from `feeds.removalPreview`. The fields are optional in the app, so the question also works with an older self-hosted server.

## Check an upgrade and release

Run `xcodegen generate` from this directory. Open the `Marginalia` scheme (the Xcode project, target and scheme keep that name so bundle identifiers and Keychain access groups stay stable after the Lyrid rebrand) and run the tests on an iPhone simulator with signing enabled. `JourneyTests` opens every screen with recorded replies. Its share sheet test opens example.com in Safari, so it needs a connection. On iPad the journeys leave out the two audits that change the text size, because they freeze Apple’s tab bar on iPadOS 26.1. Changing the text size in Settings does not freeze it. Set `TEST_RUNNER_JOURNEY_THEME` to `paper`, `sepia` or `ink` to choose the theme, `TEST_RUNNER_JOURNEY_TEXT` to a content size category for large text, and `TEST_RUNNER_JOURNEY_AUDIT=1` for an accessibility audit. To check the hidden browser against a real site, set `TEST_RUNNER_MARGINALIA_ARTICLE_URL` to an article that refuses downloads. The app, share extension and widgets need the same Keychain access group. If you change teams, update the prefix in Shared/Inbox.swift and the web domain association file too. The first upgrade from build 1 copies the old JSON library into SQLite, verifies the rows and keeps the original file.

`Tests/Fixtures/account.json` holds replies from the real Convex handlers, and `RealRepliesTests` reads them through the app's own code. The backend tests fail when the file is out of date. To write it again, run `bunx vitest run convex/iosReplies.test.ts --update=all` in `packages/backend`, then run the iOS tests.

To repeat the guest reading checks, use a dedicated simulator. They add local articles and notes. Replace `$SIMULATOR_ID` with its UUID. Checks that ask real questions need the Gemma download in that simulator. Leave out both model flags to skip them.

```bash
TEST_RUNNER_MARGINALIA_READING_SESSION=1 MARGINALIA_READING_SESSION=1 TEST_RUNNER_MARGINALIA_MODEL_CHECK=1 MARGINALIA_MODEL_CHECK=1 agent-work run -- xcodebuild test -jobs 5 -xcconfig CompileCache.xcconfig -scheme ReadingSession -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -parallel-testing-enabled NO
```

To run the app tests, use the `Marginalia` scheme. The optional live check opens the public sign-in page in a fresh WebKit session. It also checks that the page follows a silent recording and stops moving when you pause. The model check uses the installed Gemma weights. To test Apple Intelligence separately, add `TEST_RUNNER_MARGINALIA_APPLE_CHECK=1 MARGINALIA_APPLE_CHECK=1` before `agent-work` on a device with Apple Intelligence enabled. That test calls Apple’s model directly, even when Gemma is installed.

```bash
TEST_RUNNER_MARGINALIA_LIVE_CHECK=1 MARGINALIA_LIVE_CHECK=1 TEST_RUNNER_MARGINALIA_MODEL_CHECK=1 MARGINALIA_MODEL_CHECK=1 agent-work run -- xcodebuild test -jobs 5 -xcconfig CompileCache.xcconfig -scheme Marginalia -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -parallel-testing-enabled NO
```

`CompileCache.xcconfig` shares compiled Swift packages between worktrees. The cache is in `~/Library/Caches/lyrid-compile-cache` and has a 20 GB limit. Pass the file to every test build in a derived data folder, and leave it out of archives. The app’s own targets do not use the cache, because one edit would then compile the whole app again.

Use a separate simulator or test phone for the longer checks. Set each flag with and without the `TEST_RUNNER_` prefix, as above.

| Flag | What the test does |
| --- | --- |
| `MARGINALIA_DOWNLOAD_CHECK=1` | Downloads the pinned 2.59 GB file, pauses after the first 1%, resumes the partial transfer and verifies the digest. It leaves the installed model alone. |
| `MARGINALIA_PLAYBACK_CHECK=1` | The `Marginalia` scheme plays 45 paragraphs at double speed with the output muted. Lock the phone after playback resumes. The log counts paragraphs that start in the background. The `ReadingSession` scheme returns to the Home Screen for 18 seconds and checks that the voice kept reading. |
| `MARGINALIA_PUBLISHER_URL` | Saves the long article at this address and reopens it from local storage. |

The [offline tests](Tests/OfflineReadingTests.swift) also cover damaged files, low disk space, expired links and cancelling a retry after a memory warning. The optional model run checks both a neutral explanation and a harmful draft. Test actual interruptions, storage and memory pressure on a phone before relying on simulator results.

Check the last uploaded build first. Increment the build number in the project specification, regenerate and archive for a generic iOS device. When running `xcodebuild -exportArchive` on a Mac with Homebrew `rsync` installed, set `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` so Xcode uses macOS `/usr/bin/rsync` during the IPA copy step. Distribute to internal TestFlight. Check [Personal](https://appstoreconnect.apple.com/apps/6846271739/testflight/ios) for the correct build, tester, VALID processing state and IN_BETA_TESTING status.

On iPhone, check sign-in, choose a time and download an article. Share a second link twice and check that it appears once. In airplane mode, reopen a download, add a note and start narration. Lock the screen, pause, resume and skip a paragraph. Reopen Notes and check the passage. With the model downloaded, ask a question offline and keep the answer. Check that your note remains separate.
