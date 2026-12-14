# Recorded decisions

Use this record to preserve decisions that would otherwise be rediscovered during the next cleanup. Attribution matters: **user-requested** means explicitly available in the development conversation; **implementation** means observed in code or selected while implementing those requests. An implementation is not automatically a permanent product commitment.

## User-requested decisions

| Decision | Reason visible in the requests | Current implementation / verification |
| --- | --- | --- |
| A wide, attractive, no-scroll Home | The reading desk should make the next read immediately available | `(desk)/page.tsx`; check desktop and mobile viewport fit |
| Floating search rather than a page of search results | Search is a quick way to choose the next article | `article-finder.tsx`; click or `/`, arrows/Enter/Escape |
| Search explanations and pasted URLs | Results should explain their fit, and importing a link belongs in the same entry point | Validated `/api/library/search`; URL import through `addArticleByUrl` |
| Keyboard access throughout | All functionality should work without a mouse | Shared dispatcher, native controls, modal focus tests and shortcut sheet |
| Quiet visible focus | Loud blue highlights distracted from the reading design | `--reader-focus` and global focus styles |
| Visible stars and rating labels | Shortcut hints alone did not make rating understandable | `impression-panel.tsx` |
| Autosaving, immediately focused note editors | Writing a note should not require manual save bookkeeping | `note-editor.tsx`; 700ms debounce, close/blur flush and retry state |
| Stable layout across every main navigation item | Notes and other legacy routes removed navigation and changed the layout | Persistent `(desk)/layout.tsx`; route regression tests |
| Preserve existing notes during improvements | Polish must not replace personal reading history with test or demo data | No data migration in this pass; test fixtures stay isolated |
| Commit and ship finished work to the reader domain | Completed work should be usable, not only local | Vercel production deployment plus live transition checks |
| Assess phone usability and make the app a PWA | The reader should be usable from a phone and launch from its home screen | Mobile controls, manifest, install instructions and offline fallback; see [phone guide](mobile-and-pwa.md) |
| Import the remaining eligible Reader library | The 100-item first sync left older unchanged documents permanently unimported | Resumable full backfill, then paginated incremental sync; no total cap |
| Define terms in their sentence, not just in a dictionary | The reader needs the contextual sense, useful origins and substitutes that fit | Define passage action and `d`; persisted companion mode and prompt tests |
| Three models read each piece for the margin, and one writes it | Gemini 4 Neon, Opus 5.5 and GPT-6.3 Astra find different things. Gemini 4 Neon then checks their findings and writes the final notes | `lib/readingPanel.ts`, `READING_PANEL` in `lib/providers.ts`. It is off by default and a choice under Marginalia in reading settings, because it makes four calls on the reader's own OpenRouter key. Articles, book chapters and reading alongside use it; summaries use Gemini 4 Neon alone |
| The phone asks account models first and answers on the device when they fail | The app should always answer, and the stronger models answer better. A reader can choose the device only | `Companion.swift` |
| Sharing saves at once | Choosing Marginalia in the share sheet is already the decision to save; the card offers undo instead of a confirmation | `ShareController.swift`, `ShareCard.swift` |
| A refused download opens in a hidden browser on the reader's device | A site that refuses a plain request often serves its readers' browsers. The app sends no false identity and solves no challenge: a page that needs a person waits for one | `ArticlePage.swift` |

Replay these paths with [the reader guide](reader-guide.md) before changing them.

## Implementation decisions to preserve unless requirements change

| Choice | Trade-off | Source |
| --- | --- | --- |
| Bun workspaces, Turbo, Next.js and Convex | One repo with a live query client and scheduled backend work; separate deployments still need care | Package manifests, `turbo.json`, `vercel.json` |
| Native modal search and shared dialog helper | Browser focus semantics without separate focus-trap implementations | `use-modal-dialog.ts`, `article-finder.tsx` |
| One shortcut dispatcher | Prevent `g h` from also firing the reader's `h` action; ignore editable targets and overlays | `shortcuts.ts` and its tests |
| Theme tokens on `<html>` | Panels, portals and desk routes share the selected palette | `use-reader-theme.ts`, `globals.css` |
| Browser-local reading appearance | Immediate preferences without a network round trip; not synchronized across devices | `reader-settings.ts` |
| Server-side model allowlist and role-specific fallbacks | Prevent arbitrary provider model IDs; recover from provider failures | `lib/providers.ts`, `userSettings.ts` |
| Keep personal activity in retrieval context | Notes and conversations need the passage/question they respond to | `marginaliaContext.ts`, note embedding action |
| Keep reflection prompt text with a note | Re-annotation may delete an annotation; the saved reflection still needs to make sense | `userNotes` schema and context builder |
| Validate search IDs and embedding responses | Provider output is not trusted merely because it is valid JSON | Search and embedding parser tests |
| Whole-file atomic vault replacement | A failed upload must not destroy the previous complete index | `noteChunks.replaceFile` and mutation tests |
| Retain failed note drafts in the editor | Closing should wait for an acknowledged save. Superseded in part on 14 December 2026: without a connection the note goes to the offline outbox and counts as saved (see "Offline-capable PWA with automatic unread sync") | Autosave queue tests and reader panel |
| Keep unfinished notes with the article on the phone | Closing the app or the editor cannot lose words; quotes from a licensed Bible edition are left out of the saved draft | `KeptDraft.swift`, `KeptWordsTests.swift`, `RejoiningTests.swift` |
| Name each new note and highlight before sending it | A save that arrives late is found again instead of duplicated | `ReadingChanges.swift`, `NoteEditor.swift`, `userNotes.create` |
| Reader sync imports unread text queues only | Avoid importing the entire Reader archive or unsupported document formats | `actions/readwiseSync.ts` |
| Leased, paced Reader pages and durable checkpoints | Avoid overlapping syncs, silent page truncation and uncontrolled annotation bursts; five documents per minute trades speed for predictable load | `readwiseSyncState.ts`, Reader action regression tests |
| Transactional whole-library Home counts | Separate accurate totals from bounded suggestions; initialize old articles/finishes in small idempotent pages | `readingQueue.ts`, queue count regression tests |
| Loved-article revisit intervals | Current schedule grows through 3, 5, 8, 13, 21, 34 and 55 days, with jitter | `spacedRepetition.ts`; implementation choice, not a recovered user request |
| Offline-capable PWA with automatic unread sync | Keep the unread library in IndexedDB for the signed-in reader, cache the app shell and static assets in `public/sw.js`, and queue highlights, notes, book progress and finish, archive and restore writes in an outbox. Never cache licensed Bible text | `public/sw.js`, `lib/offline/`, `convex/offlineSync.ts`, `auth-gate.tsx` |
| Unsent offline changes outlive the session | Signing out or an expired session removes the downloaded library but keeps queued changes, because they exist nowhere else. Each change carries its reader's id and is sent only after that reader signs in again. Deleting the account removes them | `lib/offline/db.ts`, `lib/offline/sync.ts` and `sync.test.ts` |
| An offline Done carries its own reading place | The reading queue in localStorage holds 64 entries and can drop one. The Done in the outbox therefore keeps the finished place itself, and the reading queue keeps the same place without the finish. Marking the article unread before the next sync cancels the Done | `lib/use-engagement-tracker.ts`, `lib/offline/sync.ts` and `sync.test.ts` |
| Edits never merge into a change the server may already hold | A lost answer does not prove that the save failed. After one attempt, a later edit or delete stays a separate change and is sent after the create | `lib/offline/overlay.ts` and `sync.test.ts` |
| Download again only what changed | Each item has a `contentVersion` in the manifest, built from a change counter the server moves on every write to the item's text or marks. An unchanged item is downloaded again only after seven days or when a part is missing. A book downloads only the parts whose own counter moved. The reading place travels in the manifest outside the version, so a new place costs no download | `lib/offline/sync.ts`, `convex/offlineSync.ts`, `convex/lib/offlineRevisionTriggers.ts` |
| The newest place wins by time, not by distance | The device writes its own place into the stored copy as it reads. At a sync the server's place replaces it unless the device's is strictly newer, so a place from another device arrives and an unsent one is not lost | `lib/offline/overlay.ts` `withReadPlace`, `lib/offline/sync.ts` `newerPlace` |
| Ask the publisher for a picture first, the backend second | Most publishers refuse a cross-site script fetch. The backend then fetches the picture for the signed-in reader, only when that article's text shows it, with a size limit, a rate limit and no storage. Storing pictures on the backend was rejected for its cost | `lib/offline/images.ts`, `convex/lib/offlineImage.ts`, `convex/http.ts` |
| Offline downloads can be turned off for one device | The choice is kept in the browser, not the account, because it is about one device's storage. Turning it off removes the downloaded copy and keeps unsent changes | `lib/offline/preference.ts`, `lib/offline/context.tsx` |
| Queued reading belongs to a reader | Each entry in the reading queue carries its reader's id, as the outbox does, and is sent only for that reader | `lib/checkpoint-queue.ts` and its test |
| A download asks for paged marks by name | `articleBundle` and `bookUnitBundle` cut the marks at 4 MiB only when the caller sends `paged: true`. A website version from before paging, still open in a tab or held by the service worker, sends no such argument and gets the earlier fixed row limits, so it never stores a list cut at 4 MiB as if it were whole. It behaves as it did before: marks past those row limits are missing offline on that version, and the bundle still says `marginaliaComplete: true` | `convex/offlineSync.ts` `loadMarginalia`, `lib/offline/convex-adapter.ts` |
| A refusal that can never succeed is marked, not worded | The outbox drops a queued change only when the server's refusal is in `FINAL_REFUSALS`: a `ConvexError` with `{ code, message }`, or one of three fixed sentences. A Convex production deployment hides error text but still sends `ConvexError` data. The three sentences stay plain strings because the website and the iPhone app show a string refusal to the reader as it is. A coded refusal is an object, so those screens show their own fallback, as they did for the plain error it replaces. A failure with no mark is retried | `convex/lib/refusals.ts`, `lib/offline/sync.ts` `refusalOf`, `lib/checkpoint-queue.ts` and their tests |
| Open the saved copy when nothing answers | A device can report a connection that does not work, for example plane Wi-Fi. The worker serves the saved page after 4 seconds, and the gate opens the saved library after 6 more. A server answer of "signed out" still closes it | `public/sw.js`, `auth-gate.tsx` and their tests |
| One cached page serves every article | The worker stores one `/read/*` page, so the reader takes the article id from the address and not from the page's route data | `lib/use-article-id.ts` and its test |
| Render articles through the shared `@planetaryescape/reader` package | One reading surface maintained once for more than one app; Marginalia keeps its own sanitizer, settings storage key and prose classes, and upgrades by bumping a git tag | `article-renderer.tsx`, `lib/reader-settings.ts`, `apps/web/package.json` |
| Mobile question inputs and bottom passage tools | Give typing space without fighting native selection handles; VisualViewport positions panels above the keyboard | `article-ask.tsx`, `selection-toolbar.tsx`, `pwa-runtime.tsx` |

## Decisions still needed

1. **Deployment separation:** migrate the live reader off its currently shared Convex development deployment without losing the library.
2. **Cost controls:** per-reader request budgets exist (`limits.ts`), but there is no spending quota. Decide one, and whether vault content may be sent to external models.
3. **Large-library behaviour:** decide pagination/retention before replacing bounded recent collections or unbounded analytics scans.

Access control is settled: readers sign in, each library is isolated by session, and signup goes through the owner-approved waitlist in the [multi-user plan](multi-user-plan.md). The code is dual-licensed MIT or Apache-2.0.

These are not silently resolved by a polish pass. Follow [operations](operations.md) and [limitations](limitations.md) when planning the next change.
