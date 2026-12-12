# Read and listen offline on iPhone and iPad

Install Marginalia Reading Desk from your internal TestFlight group on iOS or iPadOS 26 or later.

In Safari, share a link with Marginalia and tap **Save for later**. Open Marginalia while online to download the text. Wait for the article to appear in **To read** before going offline. If a site needs JavaScript or a subscription, use **Add article → Text** to paste the text you can access.

To copy up to 100 unread articles from reader.bhekani.com, tap the account button and enter your email and password. Import again to pick up new articles. The app keeps a single library on the device. Imports from different accounts go into that same library. Deleting a local copy leaves the original on the web.

- Tap a paragraph to highlight it or add a note. Hold it to copy, share or listen from there.
- Tap **Listen** to resume narration. Use the player menu to change speed or stop. The reader and narrator remember their places separately.
- Use the type controls to adjust text size, switch fonts or use warm paper.
- To ask about a passage, tap it and enter a question. For an article summary, use the article menu. Both features need a compatible device with Apple Intelligence enabled and its model downloaded.

Notes, highlights, summaries, favorites and progress stay on the device. Deleting the app can lose them.

## Build and check a release

From this directory, run `xcodegen generate` and open `Marginalia.xcodeproj`. Select the Marginalia scheme. Run the ReaderTests suite on an iPhone simulator. The share extension and host need the same Keychain access group. Keep signing on for simulator tests.

For a release, increment the build number in the project settings, regenerate the project and archive for a generic iOS device. In Organizer, distribute to TestFlight for internal testing. Check [Personal](https://appstoreconnect.apple.com/apps/6846271739/testflight/ios) for the build and tester. Verify that processing reached `VALID` and internal testing reached `IN_BETA_TESTING`.

On an iPhone, share a Safari article twice. Check that only one copy appears. In airplane mode, reopen it, add a note, start narration and lock the phone. Pause, resume and skip a paragraph from the Lock Screen. Reopen the app and check the note. With the model downloaded, ask about a paragraph while still offline.
