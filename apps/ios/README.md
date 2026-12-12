# Read one piece at a time

Install Marginalia Reading Desk from the Personal group in TestFlight on iOS or iPadOS 26 or later.

The desk opens with a choice of 5, 10, 20 or 30+ minutes. It offers one piece at a time. Sign in to use your usual desk, notes, reading history and listening settings. Choose how much time you have or continue where you left off.

## Take an article offline

From build 3, opening an account article in the native reader saves a copy. In Library, open a book to download one chapter or the whole book. Leave the app open until the download finishes. If it stops, start it again to fetch the remaining chapters. Licensed Bible passages need a connection.

In Safari, share a link with Marginalia and tap **Save for later**. Open Marginalia online to download the text. Check **Account → Downloads** before going offline. If a site needs a subscription or JavaScript, use **Add link or text → Text**. To send a downloaded link to your account, hold the article in Library, choose **Add to account…** and confirm in the finder.

Use the add menu to download up to 100 of your newest readable unread articles. This excludes books and Bible passages. If you use the separate importer while signed out, sign in with your password and, if prompted, your authenticator or recovery code. The importer uses HTML when it contains at least 90% of the plain text by character count, ignoring spaces and decoding entities. It keeps the plain text otherwise. It skips existing copies to preserve your notes.

## Read a download

- Choose 5, 10, 20 or 30+ minutes. The desk offers one piece at a time. You can search by topic or ask for another.
- Tap a paragraph to highlight it, keep a thought or ask a question. Hold it to copy, share or listen from there.
- Tap **Listen** to resume. The player remembers its place separately from the page. Use its menu to change speed or stop.
- Use the type controls to adjust size, switch fonts or use warm paper.
- The local companion needs a compatible device with Apple Intelligence enabled and its model downloaded. Kept answers stay separate from your writing. You can reflect and rate a piece without the model.

When you reconnect, the app syncs account reading positions, highlights, notes, kept answers, reflections, ratings and saved items. Signing out hides account downloads. If you reopen the app offline, choose **Unlock offline downloads** and confirm with Face ID, Touch ID or your device passcode. The app uses WebKit for sign-in, licensed Bible reading and account tools such as provider keys.

## Explore your account in build 4

Open the Account menu on the desk to manage sources, choose a Bible translation or visit the reading room. The reading room shows your habits, dictionary and page goal. Page estimates count visible text once. Open an account article online first so the app can match its paragraphs to the web copy. Books, listening and unmatched copies do not add pages.

Open Notes for the idea map. Switch to the list to search your notes, highlights and kept answers.

For account articles, Listen offers device voice or natural narration. Natural narration needs a connection and uses your account provider credits. Use device voice when you plan to go offline.

Earlier downloads, pasted text and links saved only on this device remain visible after sign-out. Device backups may include all copies. Deleting the app can lose local notes and edits waiting to sync. Deleting a download leaves the account copy alone.

## Check an upgrade and release

Run `xcodegen generate` from this directory. Open the Marginalia scheme and run the tests on an iPhone simulator with signing enabled. The share extension and app need the same Keychain access group. If you change teams, update the prefix in Shared/Inbox.swift and the web domain association file too. The first upgrade from build 1 copies the old JSON library into SQLite, verifies the rows and keeps the original file.

Increment the build number in the project specification, regenerate and archive for a generic iOS device. Distribute to internal TestFlight. Check [Personal](https://appstoreconnect.apple.com/apps/6846271739/testflight/ios) for the correct build, tester, VALID processing state and IN_BETA_TESTING status.

On iPhone, check sign-in, choose a time and download an article. Share a second link twice and check that it appears once. In airplane mode, reopen a download, add a note and start narration. Lock the screen, pause, resume and skip a paragraph. Reopen Notes and check the passage. With the model downloaded, ask a question offline and keep the answer. Check that your note remains separate.
