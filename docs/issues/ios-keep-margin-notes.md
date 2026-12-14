# The iPhone app can't keep a margin note

Status: open. Found 2026-12-14 while adding Keep to margin notes on the website (D-DES-073).

- **No Keep.** The margin note sheet (`AnnotationSheet` in `apps/ios/Desk/Annotation.swift`) has no Keep button. The app also needs `companionThreads:keepAnnotation` in the allowed paths in `apps/web/src/lib/ios-reader-paths.ts`.
- **Wrong label.** A note kept on the website appears in the app's Notes and beside its paragraph as "Explain". The app does not read the `annotation` field of a kept answer (`AccountAnswer` in `ReaderSync.swift`, `Notebook.Answer` in `AccountNotes.swift`).
- **Shown twice.** The app shows both the margin note and its kept copy beside the same paragraph. The website hides the copy while the note is there (`annotationInMargin` in `apps/web/src/lib/reader-previews.ts`).

The app still opens and syncs these rows, because `explain` is a mode it knows. This comes from reading the Swift code; it was not run on a device.
