# The iPhone and iPad app cannot delete an article

Status: done 2026-12-22. Apple approved it in version 1.4 (build 34), which replaced 1.3 (build 33) before review. Found the same day while the website got **Delete article…**. The text below describes the app before the change.

The website deletes an article through `articles.remove` and shows what goes with it from `articles.deletionPreview`. The app has no control for this. A reader who uses only the app must open the website to delete an article.

The app must also remove its own copy. `OfflineLibrary.swift` removes only the copies that it downloaded on its own. A copy that the reader saved by hand stays on the device after the article is deleted elsewhere.

## Done when

- The article menu in the reader has **Delete article…**, or **Delete book…** for a book. Bible passages do not have it.
- The confirmation shows the counts from `articles.deletionPreview` and the same facts about Readwise Reader as the website.
- Without a connection, the app says that the reader must reconnect.
- After the deletion, the app removes the local copy and the unsent changes for that article.
- A test covers a copy that the reader saved by hand.

The backend needs no change. The website needs one: the app can call only the functions in `ios-reader-paths.ts`. This needs an App Store release.
