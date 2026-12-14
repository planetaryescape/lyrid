# The iPhone app has no More margin notes control

Status: open

## What happens

The website reader has **More margin notes** in its menu. It calls the action `actions/moreNotes:add` with the article id and, for a book, the part number. The action returns the number of notes that it added for this reader, or refuses with a sentence to show.

The iPhone app cannot ask for more notes. It does show notes that a request from the website added, because they are ordinary margin notes.

## Fix

1. Add `actions/moreNotes:add` to the `action` list in `apps/web/src/lib/ios-reader-paths.ts`.
2. Add a menu item beside the app's re-annotate control (`apps/ios/Desk/Alongside.swift` names `articles:requestReannotate`).
3. Show progress while the action runs, which can take a minute. Then show the count, or the refusal sentence.
4. Hide the item for a Bible reading and for an article with no margin notes yet.
