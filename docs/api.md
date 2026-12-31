# API for other apps

Use a personal token to save articles, add notes and marks, and read highlights in your library. Only tokens with the `reading` scope can read your notes and saved answers or ask questions through your connected service.

## Tokens

Create a token under `Sources → Sending from other apps`. Leave the reading access box clear for an app that only saves and marks articles. Select it only if you trust the app to read, edit and delete your notes, marks and saved answers. The app can also change your reading status and request summaries and margin notes. Your connected service can charge for these requests.

The Chrome extension requests reading access when you connect it. Existing tokens keep their original permissions. Reconnect the extension to give it reading access.

Copy the token when you create it. Lyrid keeps only its SHA-256 hash. Send the full token in each request.

```
Authorization: Bearer mrg_…
```

Each library can have up to 10 tokens and create up to 10 per hour. All tokens in the library share a limit of 120 API requests per minute. Each question and each new summary or margin request also counts against the reader's limit of 30 service requests per minute.

To disconnect an app, call `DELETE /api/v1/token` with its token. A `200 {"deleted":true}` response confirms that Lyrid revoked only that token. This works with either permission level. Disabling or deleting the account also stops its tokens from working.

The base URL is the reader's site, for example `https://reader.bhekani.com`.
The site forwards `/api/v1/*` to the Convex backend, which checks the token.

## Add an article

```
POST /api/v1/articles
Content-Type: application/json
```

```json
{
  "externalId": "your-app:item-42",
  "title": "The quiet death of the three-pane layout",
  "html": "<p>…</p>",
  "url": "https://example.com/three-pane",
  "author": "Long Reads Weekly",
  "publishedAt": 1760000000000
}
```

| Field | Required | Notes |
|---|---|---|
| `externalId` | yes | Your ID for the item, up to 200 characters. Sending the same ID again returns the article created the first time and changes nothing. |
| `title` | yes | Up to 500 characters. |
| `html` | yes | The article's HTML, already extracted. Scripts, styles, SVG and inline images are removed before storing, and the reader sanitizes it again when rendering. The request may be up to 2 MB. |
| `url` | no | An `http` or `https` address for the original, up to 2,048 characters. |
| `author` | no | Up to 200 characters. |
| `publishedAt` | no | Milliseconds since the Unix epoch, as a positive integer. |

A new article answers `201`; one sent before answers `200`:

```json
{
  "articleId": "k57…",
  "readUrl": "https://reader.bhekani.com/read/k57…",
  "created": true
}
```

Lyrid indexes and annotates new articles with the reader's connected service.

Errors use `{ "code": "…", "error": "…" }`: `400 invalid_request`,
`401 unauthorized`, `413 too_large` and `429 rate_limited`.

## Know whether a page is saved

```
GET /api/v1/saved?url=https%3A%2F%2Fexample.com%2Fthree-pane
```

```json
{
  "saved": true,
  "articleId": "k57…",
  "title": "The quiet death of the three-pane layout",
  "readUrl": "https://reader.bhekani.com/read/k57…",
  "notes": 1,
  "marks": 3
}
```

`url` is the exact address stored with the article, up to 2,048 characters; the
extension sends the page address without its fragment. A URL that is missing or
not `http`/`https` answers `400 invalid_request`. An address not in this
library answers `200 { "saved": false }`. `notes` counts this reader's notes on
the article (at most 100 are counted) and `marks` counts highlights and
underlines (at most 500). When a link-only placeholder is still waiting for
full article text, the response also includes `"needsText": true`. The response
carries no note text.

## Undo an app's article

```
DELETE /api/v1/articles/{articleId}
```

```
200 { "deleted": true }
```

Only an article this app saved can be removed: the article's external ID must
start with `marginalia:chromium:`. An article this reader wrote on — a note, a
highlight, an impression, an answered reflection, a saved answer — is kept and
answers `409 has_notes`, because deleting it would destroy the reader's words.
An article that does not exist or belongs to another library answers
`404 not_found`, and the same is true for an article another app added. Removal
also clears the article's tags, summaries, reflections and saved marker. It
does not revoke the token.

An article with an open share link is also kept, and answers
`409 has_share_link`. The reader can turn off every link to the article and try again.

## Add or undo a highlight

```
POST /api/v1/articles/{articleId}/highlights
Content-Type: application/json
```

```json
{
  "text": "shipped the same window",
  "kind": "highlight",
  "prefix": "since 2002",
  "suffix": "and never left it.",
  "clientKey": "marginalia:chromium:hl-1"
}
```

Both `POST /highlights` and `POST /notes` accept an optional `color` for a new mark. Use `yellow`, `green`, `blue`, `pink` or `purple` for a highlight. Use `vermilion`, `cobalt`, `forest` or `graphite` for an underline. A colour for the wrong kind of mark returns `400 invalid_request`. Adding a note to an existing mark preserves its colour.

The server resolves `paragraphIndex` and `occurrence` against the stored
article HTML using the reader's leaf-block paragraph numbering, using `prefix`
and `suffix` to disambiguate repeated quotes. `kind` defaults to `highlight`
(also accepts `underline`). A matching `clientKey` replay for the same article
answers `200` with `created: false`. A new mark answers `201`:

```json
{
  "id": "j97…",
  "articleId": "k57…",
  "title": "The quiet death of the three-pane layout",
  "readUrl": "https://reader.bhekani.com/read/k57…",
  "kind": "highlight",
  "text": "shipped the same window",
  "paragraphIndex": 3,
  "occurrence": 0,
  "created": true
}
```

Normalized `text` is bounded to 32,000 UTF-8 bytes (`400 invalid_request`). If
the passage does not appear in the stored article text, the API returns
`422 passage_not_found`. Reusing a `clientKey` that belongs to a mark on
another article, or with different `text` or `kind`, returns `409 conflict`.
Highlight-only requests do not check keys held only by notes.

```
DELETE /api/v1/articles/{articleId}/highlights/{highlightId}
```

Removes a highlight created by this app (`clientKey` starting with
`marginalia:chromium:`) and answers `200 { "deleted": true }`. Highlights
created inside Lyrid or in another library answer `404 not_found`.

## Save a note with its passage

```
POST /api/v1/articles/{articleId}/notes
Content-Type: application/json
```

```json
{
  "text": "shipped the same window",
  "prefix": "since 2002",
  "suffix": "and never left it.",
  "note": "Compare this with the opening example.",
  "clientKey": "marginalia:chromium:note-1"
}
```

Use a fresh `clientKey` of up to 128 characters for each note. Send plain text with up to 12,000 characters. The server saves the note and its highlight together. To use an existing mark, include its `highlightId` and the same passage. This preserves an underline.

A new note returns `201` with the mark’s `id`, the `noteId` and the article’s `readUrl`. The `created` flag refers to the mark. Open `{readUrl}?note={noteId}` to show the note. If the reply is lost, retry the same request with the same key. A replay returns `200`. Conflicts return `409`. If only the note text differs from the note saved with that key, the `409` response includes its `noteId`. Send the new text to `PATCH /api/v1/articles/{articleId}/reading-notes/{noteId}` with a token that has reading access. A missing or ambiguous passage returns `422`. For a repeated quote, send enough nearby text to identify the intended copy.

## Save a public link without opening it

```
POST /api/v1/links
Content-Type: application/json
```

```json
{
  "externalId": "marginalia:chromium:link-1",
  "url": "https://example.com/three-pane"
}
```

Validates the address as a public web URL without credentials or local hosts
(`400 invalid_request` on refusal). An existing extracted article answers `200`
with `created: false` and its `notes` and `marks` counts. A new extracted item
answers `201`:

```json
{
  "articleId": "k57…",
  "title": "The quiet death of the three-pane layout",
  "readUrl": "https://reader.bhekani.com/read/k57…",
  "created": true,
  "needsText": false
}
```

When server extraction fails, or when extracted content exceeds storage limits,
the API keeps a link-only placeholder and returns `201` for a new item or `200`
for an existing failed item with `needsText: true`. If a pending article for
that URL already exists (for example, from a reading-list import), the API
returns `200` with `needsText: false`. A later tab save upgrades a link-only
placeholder in place without creating a second article.

## Import a PDF

```
POST /api/v1/pdfs/upload-url
Content-Type: application/json
```

Send `{ "sha256": "<64-char hex>", "size": <bytes> }` (up to 60 MB). Returns
`200 { "uploadUrl": "…" }`. Errors include `400 invalid_request`, `413 too_large`,
and `429 rate_limited` (with `Retry-After: 60`). POST the raw `application/pdf`
bytes to `uploadUrl` to receive `{ "storageId": "…" }`, then start extraction:

```
POST /api/v1/pdfs
Content-Type: application/json
```

Send `{ "externalId": "marginalia:chromium:…", "storageId": "…", "fileName": "paper.pdf", "url": "https://…" }`.
Returns `202 { "status": "reading", "importId": "…" }` (or `200 { "status": "ready", "articleId": "…", "title": "…", "readUrl": "…", "created": false }`
if the URL is already extracted in the library). Errors include `400 invalid_request`,
`409 conflict` (storage blob already claimed), `413 too_large`, and `429 busy`
(at most two active document imports, PDF or EPUB, per library).

Poll `GET /api/v1/pdfs/{importId}` until `status` is `ready` (with `articleId`,
`readUrl`, `title`, `pages`, and `created`) or `failed` (with `failure` and
`error`, including `scanned`, `too_long`, `too_slow`, `protected`, `empty`, and
`unreadable`). Up to 1,500 pages are accepted.

## Read highlights back

```
GET /api/v1/articles/{articleId}/highlights
```

```json
{
  "articleId": "k57…",
  "title": "The quiet death of the three-pane layout",
  "highlights": [
    {
      "id": "j97…",
      "kind": "highlight",
      "text": "shipped the same window",
      "paragraphIndex": 3,
      "createdAt": 1760000000000
    }
  ]
}
```

`kind` is `highlight` or `underline`. `paragraphIndex` is the 0-based
paragraph the mark starts in, or `null`. The response holds at most 500
marks. An article outside the token's library answers `404 not_found`, the
same as one that doesn't exist; a bad token or too many requests answer
`401` and `429` as above.

Use `GET /api/v1/articles/{articleId}/highlights?anchors=1` to restore marks on an original page. Each mark can include a zero-based `occurrence` within its paragraph and a `paragraphHash` of the normalized paragraph text. A missing position or a changed paragraph can prevent a reliable match. Leave uncertain matches unmarked.

## Read and change a saved article

These routes require the `reading` scope. Replace the site, article ID and token in this example with your own values.

```sh
curl --header "Authorization: Bearer ${LYRID_TOKEN}" \
  "${LYRID_SITE}/api/v1/articles/${ARTICLE_ID}/reading"
```

Use `/api/v1/articles/{articleId}` before each path below. Send JSON bodies with `Content-Type: application/json`. The [reading contract](../packages/capture/src/reading.ts) lists all fields.

| Method and path | Request | Success |
|---|---|---|
| `GET /reading` | No body | `200` with the article title, reading status, paragraph openings, service availability, summary, margin notes, marks, notes and kept answers |
| `PATCH /reading` | `{"finished":true}` to finish or `{"finished":false}` to restore | `200` with the new `finished` value |
| `POST /ask` | A question or passage as described below | `200` with a `text/plain` stream and the `X-Companion-Model` header |
| `POST /summary` | No body | `202 {"status":"writing"}` or `200 {"status":"ready"}` |
| `POST /margin` | No body, or `{"ifDeferred":true}` to start only the notes that Lyrid put off when it saved the article | Same as `POST /summary`. With `ifDeferred`, an article with nothing put off answers `200` with its current `status` |
| `PATCH /margin/{noteId}` | `{"viewed":true}`, `{"dismissed":true}` to hide or `{"dismissed":false}` to restore | `200 {"ok":true}` |
| `POST /reading-notes` | `{"clientKey":"note-1","note":"Check the date."}` with optional `marginNoteId` for a reply | `201` with the note |
| `PATCH /reading-notes/{noteId}` | `{"note":"Check both dates."}` | `200` with the updated note |
| `DELETE /reading-notes/{noteId}` | No body | `200 {"deleted":true}` |
| `PATCH /reading-marks/{markId}` | `{"color":"green"}` | `200` with the updated mark |
| `DELETE /reading-marks/{markId}` | No body | `200 {"deleted":true}` for any mark you own on this article |
| `POST /kept` | `{"marginNoteId":"<id>"}` or an answer as described below | `201` with the kept answer |
| `DELETE /kept/{keptId}` | No body | `200 {"deleted":true}` |
| `POST /lookups` | `passage`, `sentence` and `sense` (the meaning in context, up to 12,000 characters) | `200 {"ok":true}` |

`GET /reading` returns up to 500 marks, 200 notes, 200 kept answers and 200 margin notes. It omits dismissed margin notes. Each paragraph opening contains up to 160 characters. For example, `¶2` refers to `paragraphs[1]`. Anchors use zero-based paragraph and occurrence numbers. An uncertain position can be `null`.

Check `summary.status` and `margin.status`. A status of `none` means there is no result yet. While either status is `writing`, poll `GET /reading` every three seconds. Stop when both finish. Notes for every reader of the text can arrive before notes that come from your own library. While `margin.settling` is `true`, more notes can still arrive, so continue to poll. It becomes `false` when the last notes arrive, or three minutes after the first notes. After `failed`, retry only at the reader's request. A `ready` result that is not settling needs no further request.

Use a new `clientKey` for each note and a new `answerId` for each answer. Both keys allow up to 128 characters. Reuse the same key on a retry. A retry with a saved note key returns the saved note, even if you send different text. If the returned text differs from yours, update the note with `PATCH`. Send notes as plain text up to 12,000 characters. If `formatted` is true, edit the note in Lyrid to keep its formatting.

### Ask about the article or a passage

Send `{"mode":"article","question":"What is the main claim?"}` for the whole article. For a selection, use `explain`, `simplify`, `define` or `ask`. Both `article` and `ask` require a question.

```json
{
  "mode": "ask",
  "passage": {"text": "the bell", "prefix": "then", "suffix": "again."},
  "sentence": "First the bell, then the bell again.",
  "question": "Why does the author repeat this phrase?"
}
```

Send up to 32,000 characters of passage text. The optional `prefix` and `suffix` take up to 400 characters each. Questions and sentences take up to 2,000 characters each. Lyrid finds the passage in the saved article. Omit paragraph text and numbers. If the passage has no clear match, the service still receives the selection.

For a follow-up, include up to 30 earlier turns in `history`. Each turn has a `role` of `user` or `assistant` and `content` of up to 12,000 characters. To stop an answer, cancel the request.

To keep an answer, send `answerId`, `mode` and 1 to 31 `turns` to `POST /kept`. Include the original `passage` and `question` when available. You can send the response header value as `model` (up to 200 characters). Storage limits in UTF-8 bytes are 32,000 for the selection, 16,000 for the question, 512 for the model and 256,000 for the JSON turns.

To add a follow-up to a kept answer, send the same `answerId` with the whole conversation. To replace the last answer, for example after the reader asks for it again, also send `replaces`: up to 10 answers that may be the last one in Lyrid now. These are the last answer that your app read or saved, and each later one whose save got no reply. Give each as `{ "answer": 2, "content": "…" }`, where `answer` is its place among the answers, from 1, and `content` is its complete text. Lyrid replaces the stored answer only when both match.

Lyrid returns `409 answer_changed` when your turns would replace a follow-up or an answer that you did not send, or when they start with a different question. Read the kept answer again, then add your turns to it.

`GET /reading` returns an answer longer than 12,000 characters as several `assistant` turns in a row. Send them back in the same order. Lyrid joins them into one answer when it saves.

### Handle reading errors

Errors before the stream starts contain `code` and a message in `error`.

| Response | What to do |
|---|---|
| `400 invalid_request` | Check the fields, lengths and mark colour. |
| `401 unauthorized` | Check the token and account status. |
| `403 reading_access_needed` | Reconnect with reading access. |
| `404 not_found` | Check that the article belongs to this library and the item belongs to the article. |
| `409 no_service` | Connect a service at `answers.settingsUrl` from `GET /reading`. |
| `409 formatted_note` or `409 conflict` | Edit formatted notes in Lyrid. Use a fresh key for a different note. |
| `409 answer_changed` | The kept answer has follow-ups or a last answer that your request does not include, or a different first question. Read it again before you save. |
| `413 too_large` | Keep the request body within 2,000,000 bytes. |
| `422 not_supported` | Choose an extracted article. Books, Bible passages and links without text do not support these tools. |
| `429 rate_limited` | Wait the number of seconds in `Retry-After`. |
| `502 models_unavailable` | The connected service could not answer. Show the message and offer a retry. |

## Bible Study and saved references

Personal API tokens do not expose Bible Study or Keeps. Signed-in app clients use the authenticated Convex `scriptureStudy` and `scriptureKeeps` functions. Study's `get({studyId})`, `listByArticle({articleId})`, `findings({runId, paginationOpts})` and `evidence({runId, evidenceId})` are read-only; `start`, `refresh`, `cancel({studyId, runId})` and `remove({studyId})` are explicit mutations. Start/refresh can schedule bounded model work. `scriptureKeeps.keep` accepts `{ runId?, findingId?, annotationId?, referenceKey }` for one citation from an owned completed Study finding or active WEB margin note. Its `page({paginationOpts})`, `count({})` and `remove({keepId})` manage saved references. Keep operations never fetch a target or dispatch model work.

`scriptureStudy.start` accepts `{ articleId, selection, sourceHash, requestKey }`; the selection contains canonical WEB verse identities. `refresh` accepts `{ studyId, publishedRunId?, requestKey }` and operates on that saved selection and source hash. A changed source requires a new selection and `start` call. Study queries expose the owned history, current published findings and requested evidence record; they do not trigger generation.
