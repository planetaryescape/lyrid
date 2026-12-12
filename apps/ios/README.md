# Read one piece at a time

Install Marginalia Reading Desk from the Personal group in TestFlight on iOS or iPadOS 26 or later.

The account view opens reader.bhekani.com in WebKit. Sign in to use your usual desk, notes, reading history and listening settings. Choose how much time you have or continue where you left off.

## Take an article offline

Open an account article and tap Download after the text loads. Device voice downloads the text and starts listening. These actions copy the visible article or book section. They do not download an entire book.

In Safari, share a link with Marginalia and tap **Save for later**. Open Marginalia online to download the text. Check **On this device → Library** before going offline. If a site needs a subscription or JavaScript, use **Add link or text → Text**. To send a downloaded link to your account, hold the article in Library, choose **Add to account…** and confirm in the finder.

Under **On this device**, use the plus menu to download up to 100 of your newest readable unread articles. This excludes books and Bible passages. Sign in again with your password and, if prompted, your authenticator or recovery code. The importer uses HTML when it contains at least 90% of the plain text by character count, ignoring spaces and decoding entities. It keeps the plain text otherwise. It skips existing copies to preserve your notes.

## Read a download

- Choose 5, 10, 20 or 30+ minutes. The desk offers one piece at a time. You can search by topic or ask for another.
- Tap a paragraph to highlight it, keep a thought or ask a question. Hold it to copy, share or listen from there.
- Tap **Listen** to resume. The player remembers its place separately from the page. Use its menu to change speed or stop.
- Use the type controls to adjust size, switch fonts or use warm paper.
- The local companion needs a compatible device with Apple Intelligence enabled and its model downloaded. Kept answers stay separate from your writing. You can reflect and rate a piece without the model.

The account view and the SwiftUI reader for downloads have separate notes and progress. Edits to downloads stay on this device and can appear in device backups. All accounts share one local library. Signing out leaves it in place. Deleting the app can lose your notes. Deleting a download leaves the account copy alone.

## Check an upgrade and release

Run `xcodegen generate` from this directory. Open the Marginalia scheme and run the tests on an iPhone simulator with signing enabled. The share extension and app need the same Keychain access group. If you change teams, update the prefix in Shared/Inbox.swift and the web domain association file too. The first upgrade from build 1 copies the old JSON library into SQLite, verifies the rows and keeps the original file.

Increment the build number in the project specification, regenerate and archive for a generic iOS device. Distribute to internal TestFlight. Check [Personal](https://appstoreconnect.apple.com/apps/6846271739/testflight/ios) for the correct build, tester, VALID processing state and IN_BETA_TESTING status.

On iPhone, check sign-in, choose a time and download an article. Share a second link twice and check that it appears once. In airplane mode, reopen a download, add a note and start narration. Lock the screen, pause, resume and skip a paragraph. Reopen Notes and check the passage. With the model downloaded, ask a question offline and keep the answer. Check that your note remains separate.
