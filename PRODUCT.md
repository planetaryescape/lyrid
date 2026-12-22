# Lyrid product boundaries

<!-- impeccable:product-schema 1 -->

Lyrid is a personal reading app: find something worth reading, read it with context, and keep the marks and thoughts that make the article useful later. This document records the product visible in the current implementation and the requests available from the development conversation. It is not a claim to recover decisions from conversations that are no longer available.

## Platform

web

The iPhone and iPad app in `apps/ios` is native SwiftUI.

## Users

People who save more articles than they read, and who have a short time to read one. A second group runs Lyrid on their own server.

## Positioning

A read-later app starts with the list of saved articles. Lyrid starts with a question, "How much time do you have?", and gives one article that fits. It then writes notes in the margin that test the argument and link it to the reader's own notes.

## Intended use

Use Home as a reading desk rather than a scrolling feed. Choose a time window, resume a piece, revisit a loved article, or search the library in natural language. Open an article to read, not to manage a queue.

The implemented inputs are RSS/Atom feeds, OPML subscriptions, pasted article URLs, PDF and EPUB files, text pasted in the iPhone and iPad app, optional Readwise Reader sync, pages saved from a Chromium browser with the [extension](docs/capture.md) and articles other apps send through the [API](docs/api.md). The optional vault indexer adds Markdown notes to the contextual retrieval corpus; it does not edit the original vault.

Try the core path: **Home → search or time window → article → highlight or note → Notes/Library**.

## Operating context

- Readers use the website, the iPhone and iPad app, or the Chromium extension. The hosted reader and a self-hosted server run the same code.
- Margin notes, summaries and answers need an AI service that the reader connects and pays for. Reading, highlights, notes, feeds and device voices work without one.
- The website and the app keep unread articles for reading offline.

## User-requested constraints

- Home stays wide, attractive and no-scroll at the representative desktop and mobile sizes tested during development.
- Search opens as a floating picker on click or `/`, explains its matches, accepts URLs and works with arrows, Enter and Escape.
- All main navigation destinations preserve the same header, theme and mobile navigation. Longer collections scroll inside that frame.
- Every task must remain keyboard accessible. Focus should be visible without a loud blue highlight.
- Ratings show stars and meaningful labels rather than relying on keyboard hints alone.
- Notes autosave and new note editors immediately focus.
- Preserve existing notes and reading activity while improving the app.

Verify these through [the reader guide](docs/reader-guide.md), the desk-layout tests and a desktop/mobile browser pass before changing their implementation.

## Implemented capabilities

- Reading: extracted article content, adjustable typography, themes, focus mode, paragraph navigation and Listen with free voices on the device. Readers can also choose an installed voice or connect a speech service.
- Context: margin notes of ten kinds, from cross-references and questions to fallacies and the crux of an argument; passage Explain/Simplify/Define/Ask; whole-article questions; summaries and idea maps.
- Memory: highlights, pen marks, notes, annotation reflections, saved companion conversations, loved articles and revisit scheduling.
- Library: semantic retrieval, conversational answers and explained search results.
- Impressions: a 1–5 rating, quick tags and a short personal note.
- Activity: reading sessions, engagement metrics and a weekly overview.

Use `?` in the app to discover the current keyboard map. AI output is assistance, not a verified factual source; inspect linked material and the original article.

## Evidence on hand

- The [website](https://lyrid.planetaryescape.xyz) shows real notes, a summary and a map that Lyrid made for one public essay. Its source is `apps/site`.
- There are no testimonials, user counts, press quotes or benchmarks. Do not invent them.

## Product principles

1. Offer one article that fits the time, not a list to manage.
2. A margin note is a reason to look again. It can be wrong, and the product says so.
3. The reader decides what to keep, and their notes and history are never replaced.
4. Lyrid stays useful without an AI service, and says plainly when a feature needs one.

## Boundaries, not silent commitments

Readers sign in and each has their own library; the owner's keeps the original `default_user` ID. Anyone can create an account, unless the operator closes sign-up. Separating production from development data still needs an explicit decision.

Do not turn a polish pass into a multi-user rewrite, replace the reading-first design, discard older saved content, or bulk-import a personal vault. See [decisions](docs/decisions.md) before making those changes.
