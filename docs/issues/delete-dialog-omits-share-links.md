# The delete confirmation does not say that share links stop

Status: open
Priority: medium

## What happens

Deleting an article closes all its share links (`discardArticleShares`, tested in `shares.test.ts`, "closes every link when the article is deleted"). The website dialog and the sheet in the iPhone and iPad app list highlights, notes, saved answers and reflections, but not the links. `articles.deletionPreview` does not return them.

A link that the reader sent to someone, or put on a website, stops without a warning. Adding the article again does not restore the old address.

Article deletion and share links were built on the same day, in separate pull requests.

## Done when

- `articles.deletionPreview` returns whether the article has open share links.
- The dialog and the sheet say that the links stop working.
- An installed app that does not know the new field still works.
