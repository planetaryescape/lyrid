# API for other apps

An app with a personal token can save articles, add highlights and notes, and read highlights in that reader’s library. These endpoints never return the body of a note.

## Tokens

Create a token under **Sources → Sending from other apps**. The token starts with
`mrg_` and is shown once; Lyrid keeps only its SHA-256 hash. Each reader
can have up to 10 tokens. Revoking a token, disabling a reader or deleting the
account stops it working at once.

Send it as a bearer token:

```
Authorization: Bearer mrg_…
```

A token can only call the endpoints below, and only on its own reader's library. Each library gets 60 API requests a minute; over that the API
answers `429` with `Retry-After: 60`.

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

New articles are embedded and annotated like any other, using the reader's
own AI keys.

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

A new note returns `201` with the mark’s `id`, the `noteId` and the article’s `readUrl`. The `created` flag refers to the mark. Open `{readUrl}?note={noteId}` to show the note. If the reply is lost, retry the same request with the same key. A replay returns `200`. Conflicts return `409`. A missing or ambiguous passage returns `422`. For a repeated quote, send enough nearby text to identify the intended copy.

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

## Bible Study and saved references

Personal API tokens do not expose Bible Study or Keeps. Signed-in app clients use the authenticated Convex `scriptureStudy` and `scriptureKeeps` functions. Study's `get({studyId})`, `listByArticle({articleId})`, `findings({runId, paginationOpts})` and `evidence({runId, evidenceId})` are read-only; `start`, `refresh`, `cancel({studyId, runId})` and `remove({studyId})` are explicit mutations. Start/refresh can schedule bounded model work. `scriptureKeeps.keep` accepts `{ runId?, findingId?, annotationId?, referenceKey }` for one citation from an owned completed Study finding or active WEB margin note. Its `page({paginationOpts})`, `count({})` and `remove({keepId})` manage saved references. Keep operations never fetch a target or dispatch model work.

`scriptureStudy.start` accepts `{ articleId, selection, sourceHash, requestKey }`; the selection contains canonical WEB verse identities. `refresh` accepts `{ studyId, publishedRunId?, requestKey }` and operates on that saved selection and source hash. A changed source requires a new selection and `start` call. Study queries expose the owned history, current published findings and requested evidence record; they do not trigger generation.
