# Text search can miss a shared article when other readers' shared texts rank higher

Status: done, 2026-12-14. An article entry that points at a shared text now keeps a list of its different words (`searchWords`), with a search index that filters by reader. `matchText` no longer searches `sharedTexts`, and that table has no search index. The text below describes the search before the fix.

## What happens

`matchText` in `packages/backend/convex/titleSearch.ts` finds an article by words in its text. A text that two or more entries have is stored once in `sharedTexts`, which has no reader field. The search of `sharedTexts` therefore returns matches for every reader. The query reads at most six of them (`MAX_SHARED_TEXTS_READ`) and keeps those that the reader has an entry for, up to three (`MAX_SHARED_TEXTS`).

If six shared texts of other readers rank above the reader's own for the typed words, the reader's article is not found by its text. The title search still finds it.

A shared match and a match in the reader's own entries come from two searches, so their order is merged by position, not by one score.

## Why the cap exists

A search returns whole rows, and a text can be close to 1 MiB. Five article rows and six shared texts stay below the 16 MiB read limit of a query.

## The fix

Each reader has something of their own to search: the word list on their entry. A copy of the whole text for each reader was rejected, because it removes the saving. The word list holds each different word once, so it is much smaller than the text, and the check that every typed word is present needs nothing more. The order of matches in shared texts no longer uses how often a word occurs.
