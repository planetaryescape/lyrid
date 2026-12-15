# Shared library plan

Status on 2026-12-15: all three original steps merged in #142 (2026-12-14) and were extended in #163 (`1ec6b70`, live 2026-12-15, [release](releases/2026-12-15-shared-library-upgrades.md)) with shared embedding and prepared-narration caches, single-model personal notes and read-alongside passes, private fallback for weaker More margin notes, and instant placement of weaker cached commentary with background upgrade of the shared reading. The one-time text backfill ran once on 2026-12-14 ([release](releases/2026-12-14-shared-library.md)). Facts about the code before sharing are from `4fd4eed`.

When two readers add the same article, PDF or book, Marginalia stores one copy and serves it to both. The companion reads that copy once and writes one set of margin notes for both. Nothing else is shared.

Nobody receives an article that they did not bring. A reader reaches the shared copy only by adding the same content themselves.

This plan replaces one decision in the [multi-user plan](multi-user-plan.md): "Duplicate URLs are deduplicated within a library, not across readers."

## Only the text and AI reading that no reader shaped are shared

| Shared | Private to each reader |
| --- | --- |
| Article text, HTML, book parts, images | Highlights, pen marks, notes |
| The margin notes written ahead of reading | Replies to margin notes |
| The main point, short summary and "Before you go" prompts from the same reading | Answers to those prompts |
| The full summary and idea map | Definitions, explanations and questions, because the reader picks the passage or writes the question |
| Search vectors (`sharedEmbeddings`) and prepared read-aloud text (`sharedNarrations`), keyed by exact text hash | Ratings, tags, shelves, progress, search |
| | Margin notes that use the reader's own notes or library |

The test is whether a reader shaped the result. A full summary starts when a reader clicks a button, but the reader gives it no direction, so it is shared. A definition starts from text that the reader selected, so it is private, even though the AI writes it.

## Terms

| Term | Meaning |
| --- | --- |
| Shared text | One stored copy of one exact text and page, in `sharedTexts`. It belongs to no reader. It never changes. It exists while at least two entries point at it, or one entry after the others left. |
| Library entry | One reader's `articles` row, or one `bookUnits` row of their book: when they added it, progress, rating, shelf, tags. It holds the text itself while no other entry has the same text. |
| Commentary | The AI reading of one text, written from that text alone. Every reader who has the text gets the same one. |
| Personal notes | Margin notes that link the article to one reader's own notes and library. Only that reader sees them. |
| Reply | What a reader writes under a margin note. Only that reader sees it. |

## Before this change, two readers of one article shared nothing

- `articles` has a `userId`. Two readers who add one URL cause two fetches, two texts and two annotation runs, each on their own key.
- About 106 call lines check that the reader owns the article. A further 35 or so places compare `userId` inline.
- Readers can already reply to a margin note. The reply is a `userNotes` row with an `annotationId`.
- The margin notes cannot be shared as they are. The prompt includes the reader's vault notes, highlights and questions. It tells the model to write from "a tension with the user's notes". `noteExcerpt` stores note text, and no field says which rows used private material.

## Margin notes from before this change must never become commentary

A shared note made from those rows could show one reader's private writing to another. The commentary has its own prompt, which receives only the article text. Old rows stay with the reader who has them.

## Each reader gets their own rows, filled from one shared reading

| Table | Holds |
| --- | --- |
| `sharedCommentaries` | One reading of one text: key, version, rank, model, the current run, the margin notes, main point, short summary, closing prompts and topic names, or the full summary and idea map |
| `commentaryReaders` | Which reader holds which reading, the version they have, whether they are waiting, and the upgrade they last tried |
| `sharedTexts` | The text and page that two or more entries have in common, with the hash of both |
| `sharedEmbeddings` | Deterministic search vectors keyed by exact text hash and embedding model |
| `sharedNarrations` | Prepared read-aloud text keyed by exact passage hash, kind, language and prompt version |

Publishing a reading copies its notes into each reader's own `annotations`, `reflections` and `summaries` rows. A copied note has a `commentaryId`. The model runs once. The copies are small.

Reasons for this shape:

- Replies, seen and hidden marks, the idea map, offline copies and the iOS app already work on those rows. They needed no change.
- The ownership checks stay correct, because every row a reader can open still belongs to that reader. Readers cannot call anything that returns a shared reading.
- Web links, the iOS app and offline copies hold article IDs. Those IDs do not change.
- New tables and optional fields need no Convex migration.

The reading is kept per article, per book part, and per section for text past the first 120,000 characters. A book part that only one reader has reached is not written for the other.

## The text moves to one row when a second entry has it

An entry keeps its text while no other entry has the same text. When a second entry writes the same text and the same page, a trigger moves both to one `sharedTexts` row. Each entry then has a `bodyId` and no text of its own. Articles match articles and book parts match book parts. Scripture and empty texts never move.

- **Reading:** code that needs the text calls `withText`, or loads the article with `ownedArticle`, which does it. A raw row can have no `content`.
- **Writing:** a writer gives the text and the page together. A write of one without the other to an entry with a `bodyId` throws.
- **Changing:** when a reader's text changes, that entry gets its own text again. The shared text stays for the others.
- **Leaving:** when the last entry that points at a shared text is deleted, the text is deleted.
- **Search:** an article entry that points at a shared text keeps `searchWords`, a list of each different word of that text. Text search of "my library" reads two indexes of the reader's own entries: one on the text and one on the word list. Both have the reader as a filter, so the texts of other readers never count against the limit. A word list ranks by which words are present, not by how often. The list is about a third of the plain text of a typical article, and less for a long one.
- **Book pictures:** `bookImages` has the SHA-256 that storage computed. A second book with the same picture uses the stored file of the first, so the page of each part is equal and the parts share one text. The file is deleted with the last book that uses it.
- **Clients:** queries that return an entry add the text and remove `bodyId`, `textHash` and `searchWords`.

Only texts that overlap move, so a text that one reader has is stored as before. This shape was chosen over a move of every text because it changes little live data, and search of unshared text stays exact.

The rejected alternative is an `articles` row with no owner and a membership table. It changes about 140 public functions, every index that starts with `userId`, account deletion, the queue counters and the offline copies. Four queries (`userNotes`, `highlights`, `companionThreads`, `impressions`, each by article) return every row for an article after one ownership check, so without an owner they would show one reader's notes to another.

## Two readers share a copy only when both brought the same content

The stored text matches on the text and the page together. The commentary matches on the text alone, whatever the source.

| Source | Proof that it is the same |
| --- | --- |
| PDF, EPUB | Each part that the server extracted has the same text and page. Pictures match by the SHA-256 that storage computed from the stored file. |
| URL, feed item | The server fetches the page for each reader. The text and HTML have the same hash, and the server then compares them in full. |
| Pasted text, browser HTML, Readwise, API | The same |
| Bible passages | Never shared |

Rules:

- **The server compares content that it holds.** It never accepts a hash from the browser as proof. [Dropbox accepted one in 2011](https://www.usenix.org/legacy/event/sec11/tech/full_papers/Mulazzani6-24-11.pdf), and people could reach files that they never had.
- **A URL is an address, not proof.** Two readers of one URL can get different pages, for example a full article and a paywall. So each add fetches the page again. A fetch is cheap. The AI run is the cost that sharing saves.
- **Only an exact match counts.** A newsletter that greets a reader by name has a different hash, so it stays separate without a special rule.
- **Nearly equal copies share margin notes.** The cleaned URL must be the same and at least 95% of five-word runs must be shared. Each reader keeps their own text, and sees only the notes whose quoted passage is in that text. The summary and idea map still need equal text, because they have no quote to check.
- **The commentary matches on the text alone.** Two copies with the same words and different links can share commentary and keep separate HTML.
- **There is no list of shared articles to browse.**
- **The last reader out removes the copy.** When no entry holds a reading, it is deleted. The same is true of a shared text and of a book picture.

Two limits remain. A page that changes between two fetches gets two copies. Commentary that appears at once tells a reader that somebody else has the same document, but not who.

## Commentary is written once, then improved in versions

- **Key:** a hash of everything that the prompt contains: the text and, for a book part or a late section, the outline around it. One reader therefore cannot change what another sees. The prompt has no title, author, link or tag list, because those belong to the entry. The strongest finished run is the one that readers see. Only margin notes can also come from a nearly equal copy of the same URL.
- **One run:** a mutation claims the run before the model call. A second reader waits for the run in progress and gets its result. A claim ends after 20 minutes, so a run that stops cannot block the text.
- **Who pays:** the reader whose action starts a run pays for it, with their own key and their own model choice. Readers share the result, never the key. The multi-user plan's rule does not change: Marginalia never uses one reader's key for another reader's request.
- **No key:** a reader without a key still gets commentary that exists. If none exists, the first reader with a key who has the article starts the run. If a run fails, the next reader with a key can start it again.
- **Read ahead:** a short article gets its commentary when the first reader adds it. A long article gets each section as the first reader approaches it. Later readers get all of it at once.
- **Full summary and idea map:** the first reader who clicks the button starts the run. Later readers get the saved result without a key. The web client sends the paragraphs. The key is their hash and the prompt has no title, so different paragraphs give a different reading.
- **Personal notes:** a second, smaller call gets the commentary plus the reader's own notes, and writes only links that the commentary cannot know. The privacy rule makes this a separate call: the shared prompt must not see a reader's notes. One model writes it even when the reader chose the council. It does not run for a reader who has no related notes. It can write three kinds: a link to the library, a tension and a question. In-window read-alongside passes use this same personal-notes path.
- **Tags:** the shared reading names its topics, and never sees a reader's tags. When a topic is not one of the reader's tags, a small private call on the reader's quick model matches the topics to that reader's own tags. It does not run for a reader who has no tags. If it fails, the topics are used as given.
- **Book summaries:** the summary of a book part and the overview of a book are shared when the prompt is equal, so the book title and the text must be equal. The first reader to ask claims the run for five minutes. A second reader's job asks again every three seconds and takes the result. If the first run fails, or the claim ends, the second reader's key writes it.
- **New version:** it replaces the old margin notes. If a reader replied to an old note, that reader keeps it.
- **Re-annotate:** a stronger model replaces the commentary. An equal one replaces it only for the owner, or when no other reader has the text. A weaker one never replaces it, for the owner too. In each case the reader's personal notes are rewritten.
- **Correction:** a reader can hide a note for themselves.
- **Safety:** an article can contain hidden instructions to the model. Its commentary reaches only readers who brought the same text. The output stays a fixed set of fields, and each note must quote the article exactly. A nearly equal copy is the weak point: a reader could bring a copy with up to 5% of other words and the same link, and its notes could reach another reader. A note still appears only where its quoted passage is in that reader's own text.

## The strongest reading wins

| Rank | Written by |
| --- | --- |
| 4 | The council: the three-model panel in `lib/readingPanel.ts` |
| 3 | Gemini 4 Neon, Claude Opus 5.5, GPT-6.3 Astra |
| 2 | Claude Sonnet 5.5, GPT Terra, GPT-6.1 Sol |
| 1 | Claude Haiku 5.5, GPT-6 Luna, DeepSeek V4.1 Flash, and any model that is not in this table |

The order is a judgement, not a measurement. It is `modelRank` in `lib/providers.ts`. The same model has the same rank through every provider.

- **Upgrade:** when a reader whose setting has a higher rank adds or opens the article, Marginalia places the existing reading right away so they do not wait, and schedules a background upgrade on their key. The result replaces the weaker commentary for everyone at their next visit. If the rank is equal or lower, no run starts and the reader pays nothing.
- **Equal rank:** the first result stays, except for the re-annotate rule above. A newer prompt version replaces an older one only at an equal or higher rank.
- **Rank what wrote it, not what the reader chose.** A failed model falls back to another model, so store the rank of the model that answered. A panel run counts as the council only if at least two of its readers answered.
- **No gap:** the old commentary stays until the new run succeeds. A failed upgrade changes nothing and is not tried again on every visit. A reader who has the article open sees the new commentary the next time they open it.
- **Each output has its own rank.** One reader can start the margin notes and another can start the summary, so the two can have different ranks. The council can write both.

## A reader can ask for more notes, and every reader of the text gets them

The reader menu has **More margin notes**, for an article and for a book part. The request adds notes to the shared reading that the reader holds. It does not rewrite it.

- The model gets the text and the notes that the reading has, and writes notes on passages that have none. A new note that overlaps an old one is dropped.
- A model at least as strong as the one that wrote the reading adds to the shared reading. A reader with a weaker model still gets new notes, written privately to their own margin without weakening the shared reading.
- One request adds at most half the usual number of notes for a text of that length, and at least two. A margin holds at most twice its usual ceiling. After that, the request is refused.
- The request takes the same claim as a rewrite, so one writer works on a reading at a time. A reader who asks during a run is told to try again.
- The reader who asked gets the new notes at once. Other readers get them at their next visit. Notes that did not change keep their rows, so a note that a reader hid stays hidden.
- The reading keeps the rank and the model name of its first writer. A stronger model can still rewrite it, and that replaces the added notes too.
- An old article with no shared reading gets the usual shared reading written first. Its old notes stay, and new notes on the same passages are dropped. A second request then adds to that reading.

The first 120,000 characters of a long article are one reading, and each section past them is a reading of its own. The reader page sends how far through the text the reader is. A request from the first 120,000 characters adds to the first reading. The page finds the opening words of the paragraph at the reading line in the text, and falls back to the scroll position when it cannot find them. A request from past the first 120,000 characters adds to the reading of the section at that place. No section is longer than 120,000 characters, so a reading sees all of its section: a very long text gets more than 12 sections ([closed issue](issues/long-section-tail-has-no-notes.md)). If that section has no shared reading yet, the request writes the usual one first, and a second request adds to it.

## Other products support shared commentary, with limits

The research found no product that does all of this. [alphaXiv](https://www.alphaxiv.org/overview/1706.03762) is closest: one AI overview per paper, with an edit history and a report control. It has no visible way to comment on one AI statement.

| Finding | Effect on this plan |
| --- | --- |
| One AI interpretation of a poem helped readers more than three did ([400 readers, 2026](https://arxiv.org/html/2603.06855v1)) | Keep commentary sparse. Let a reader hide it until they finish. |
| Hypothesis keeps highlights private [to avoid clutter](https://web.hypothes.is/help/why-are-highlights-private-by-default/) | Highlights stay private, as they are today. |

## Build order

1. **Shared commentary.** Written. A text that matches opens with its notes already there. Web, iOS and offline read both kinds of margin note through the existing queries.
2. **Personal notes.** Written. Release this with step 1. Otherwise new articles lose the links to the reader's own notes.
3. **One stored text, existing entries and search.** Written. New writes share at once. `sharedTextBackfill.run` records the SHA-256 of old book pictures, then hashes the text that each old entry has and links equal ones, four entries in each transaction. No new fetch is necessary. It is safe to run twice.

`sharedCommentary.test.ts` tests what two readers share and what they do not. `sharedText.test.ts` tests the stored text. `isolation.test.ts` stays as it is: each reader still has their own entry for one URL.

## An old article joins a shared reading when its reader opens it

An old article has margin notes from before this change and holds no shared reading. Its old notes never become commentary. The rank of the old notes is the rank of the model that its summary row names, which is a guess: a full summary by another model overwrites that name.

When the reader opens the article, or the book part that they read next:

| Case | Result |
| --- | --- |
| A shared reading exists, at least as strong as the old notes | The shared notes replace the old ones. Notes that the reader answered, and links to their library, stay. The old main point stays. |
| A shared reading exists, weaker than the old notes | The old notes stay. If the reader's model is stronger than the shared reading and as strong as the old notes, their key pays for a new shared reading. They get it at their next visit. |
| No shared reading, and another reader has the same stored text | The reader's key pays for one shared reading, if their model is as strong as the old notes. Both readers get it at their next visit. |
| No shared reading, and another reader has opened a nearly equal copy | The same. The first reader to open leaves a record of the text and its cleaned URL, with no notes. The second reader to open finds that record and pays for the reading. Each reader sees only the notes whose quoted passage is in their own text. |
| No shared reading, and nobody else has the text | Nothing runs. |

A failed run is not tried again at every visit. Two nearly equal copies in one reader's library start nothing.

## What the release did, and what remains

- The live site still uses a development Convex deployment ([limitations](limitations.md)). The release on 2026-12-14 updated that deployment in place after a snapshot. The move to a separate production deployment is still open.
- `sharedTextBackfill.run` ran once after the deploy and does not need another run. It first records the SHA-256 of each picture of an old book, then links old entries with equal text. On the live library it linked 41 articles to 16 shared texts.
- After the backfill, a new copy of an old book uses the old book's picture files and shares its text. Two copies of one book that were both imported before this change keep their own picture files and stay separate. The live library had no book pictures on 2026-12-14, so it has no such pair.
- A projection of a raw database export must read the text of an entry with a `bodyId` from `sharedTexts` ([operations](operations.md#account-archive-restoration)).
- Account deletion removes the reader's entries, notes, marks, replies and personal notes, and their hold on each reading. A shared text and a book picture outlive the reader while another reader has them.

## Risks

- **Overlap is small today.** A read-only count of the live library on 2026-12-14 found two libraries, with 1,865 and 529 articles. They have 16 URLs in common.

  | Text of the 16 pairs | Pairs |
  | --- | --- |
  | Equal | 9, and 8 of those also have equal HTML |
  | Nearly equal: 97% to 99% of five-word runs are shared | 4 |
  | 76% shared | 1 |
  | Nothing shared | 2 |

  All nine equal pairs came from Readwise in both libraries. With few shared articles, two calls per article cost more than one.
- **Copyright is stronger with this rule, but not settled.** This is research, not legal advice, and the first and third sources are summaries.
  - For: in [MP3tunes](https://jolt.law.harvard.edu/digest/capitol-records-inc-v-mp3tunes-llc) (US, 2011), users uploaded files and the service kept one copy of bit-identical ones. The court found "no 'master copy'". PDF and EPUB uploads are close to this.
  - Against: in [MP3.com](https://www.law.uh.edu/faculty/cjoyce/copyright/release10/UGM.html) (US, 2000), users proved that they owned the CD, and the service still lost. It had made the copies itself.
  - Against: in [Ocilion](https://legalblogs.wolterskluwer.com/copyright-blog/internet-tv-services-under-the-scrutiny-of-eu-copyright-law-cjeu-ruling-in-ocilion/) (EU, 2023), one user started a recording and other users could open the same copy. The court refused the private-copy exception because the copies were commercial and scalable.
  - Pages that the server fetches are the weaker case, because Marginalia makes that copy. That is already true today.
  - The research found no ruling on a read-it-later service. Get advice before the library opens beyond invited readers.

## Unresolved questions

None.
