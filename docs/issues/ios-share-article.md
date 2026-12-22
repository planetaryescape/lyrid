# The iPhone and iPad app cannot share an article

Status: open. Found 2026-12-22 while the website got **Share article…**.

The website makes, copies and turns off share links through `shares.mine`, `shares.create` and `shares.stop`. The app has no control for this. A reader who uses only the app must open the website to share an article.

## Done when

- **Article options** has **Share article…** with the same three choices as the website. Books and Bible passages do not have it.
- The app shows which links are on, opens the system share sheet with the chosen link, and can turn a link off.
- Without a connection, the app says that the reader must reconnect.

The backend needs no change. The app can call only the functions in `ios-reader-paths.ts`, so that list needs the three functions. This needs an App Store release.
