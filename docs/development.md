# Development and integration setup

Get the app running with [the README](../README.md#run-locally) first. Use your own Convex deployment: the existing reader's deployment contains personal content.

## Configuration reference

| Variable | Set where | Required for |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `apps/web/.env.local`; Vercel web environment | Canonical web origin advertised by `GET /api/mobile/config` for direct mobile discovery; fails closed with `503` if unset or invalid |
| `NEXT_PUBLIC_CONVEX_URL` | `apps/web/.env.local`; Vercel web environment | Live queries and mutations; the `.convex.cloud` URL |
| `NEXT_PUBLIC_CONVEX_SITE_URL` | Same web environment | HTTP AI routes; `.convex.site`, derived from the cloud URL if omitted |
| `CONVEX_DEPLOYMENT` | `packages/backend/.env.local`, created by Convex CLI | Selecting the CLI's development deployment |
| `PROVIDER_KEYS_ENCRYPTION_KEY` | Convex deployment environment only | Encrypting readers' own AI provider keys; base64 of 32 random bytes (`openssl rand -base64 32`) |
| `OPENROUTER_API_KEY` | Local vault indexer environment only | The indexer's embeddings. The backend never reads it; every reader, including the owner, uses their own saved key |
| `READWISE_TOKEN` | Convex deployment environment (transition only) | The owner's Readwise sync until they connect their own token on the Sources page; never used for other readers |
| `READER_ORIGINS` | Convex deployment environment | Comma-separated origins for direct reader requests. For local development, set the exact local web origin, including its port, on the local backend. |
| `SITE_URL` | Convex deployment environment | Canonical HTTPS web origin for auth; defaults to `https://lyrid.localhost` |
| `SIGN_UPS` | Convex deployment environment | Set to `closed` to refuse new accounts. See [sign-up](operations.md#sign-up) |
| `YOUVERSION_OPEN_SIGN_UPS` | Convex deployment environment | Set to `true` to let accounts made through open sign-up use your licensed Bible key |
| `NEXT_PUBLIC_OPERATOR_NAME`, `NEXT_PUBLIC_OPERATOR_EMAIL` | Web environment | Your name and contact address on the privacy, terms and support pages |
| `BETTER_AUTH_SECRET` | Convex deployment environment only | Credential/session protection; random secret of at least 32 characters |
| `VAULT_INDEXER_API_KEY` | Convex deployment and local indexer environment, matching values | Authenticated vault index uploads and hash reads |
| `CONVEX_SITE_URL` | Local indexer environment | Vault HTTP endpoints, not the `.convex.cloud` URL |
| `VAULT_PATH` | Local indexer environment, or `--vault` argument | Vault directory to index |
| `READER_ORIGINS` | Convex deployment environment | The web origins whose pages may call the companion, Library and offline picture routes from the browser. Signed-out requests are still refused. `/api/engagement` uses `SITE_URL` instead. See [operations](operations.md) |

Only deployment URLs and the operator's public contact belong in public web variables. Never prefix provider keys with `NEXT_PUBLIC_`, put secrets in docs, or commit a populated environment file. Use your password manager to inject secrets, or an ignored local env file.

The web app uses `/api/auth/*` and authenticated Convex queries. For answers, the [reader](../apps/web/src/lib/reader-transport.ts) first tries the Convex site with a bearer token. It uses the same-origin `/api/reader/*` proxy if the request has not started or the server rejects it before generation. A failed connection after dispatch requires a manual retry to avoid duplicate charges. Use a separate backend with disposable content for owner setup tests. [The rollout guide](operations.md#moving-an-existing-installation-to-owner-accounts) explains claiming and credential recovery limits. Local `convex-test` fixtures exercise authentication without enrolling a real owner.

## Enable AI

Each reader brings their own key. Set the server-side encryption key first, from the backend package so the CLI selects the correct project:

```bash
cd packages/backend
openssl rand -base64 32   # copy the output into the next prompt
bunx convex env set PROVIDER_KEYS_ENCRYPTION_KEY
```

Open **Settings → AI and voices**. Save an OpenRouter, OpenAI or Anthropic key. The [ChatGPT connection](operations.md#chatgpt-plan) runs on iPhone and iPad. Server-side testing requires a loopback deployment. Review what each service receives. The server checks the key with the provider and encrypts it. The page shows only the last four characters. Search and Ask your library need an OpenAI or OpenRouter key for embeddings. The backend has no shared AI key.

[Reading services](reading-services.md) lists the deployment settings, the order in which models answer and the checks for paid voices. For readers other than the owner, keep external services off until the operator has the required agreements. An existing connection also needs the reader’s permission. Readers can open extracted articles, write notes and highlight text without any provider.

Verify by adding one article in your own deployment, waiting for extraction and opening its annotations. Ask Explain for one passage, then use the desk's search.

## Enable Readwise Reader

For another reader, first check the [service requirements](reading-services.md) for `READWISE_APPROVED`. Copy a token from [Readwise’s access-token page](https://readwise.io/access_token), open **Sources**, paste it into the Reader card and connect. The token is checked, stored encrypted for that reader's library, and the card shows it is connected. Saving it needs `PROVIDER_KEYS_ENCRYPTION_KEY` on the deployment, as for AI keys.

A deployment `READWISE_TOKEN` (`bunx convex env set READWISE_TOKEN`) still works as a stopgap for the owner's library only, and only while the owner has no saved token (`convex/lib/ownerTransition.ts`). It never serves another reader. Use **Sync now** to start or resume the pull. The full Inbox (`new`), Later and Shortlist is imported in pages of five documents, with a minute between pages and paced annotation jobs. There is no total import cap. Older installations also get this full backfill, even if the earlier 100-item sync recorded a watermark. After backfill, each completed sync overlaps its incremental watermark by two minutes. Feed, PDFs, EPUBs, tweets and videos remain excluded, and Archive is never imported: after the first backfill it is only checked so articles you archive in Reader are finished in Lyrid; missing text and oversized documents are skipped. The card shows checked/imported/skipped counts and pending annotations. A large library takes time and incurs model costs as eligible new articles are embedded and annotated. Automatic sync starts or resumes every 15 minutes; successful pages continue without the browser staying open.

This integration is **not read-only**: reading actions can move a linked document between Reader locations, and highlights are pushed to Reader. Inspect `actions/readwiseSync.ts` before testing against a personal account. Use [operations](operations.md#readwise-sync) to verify a change without deleting real data.

## Optional vault index

Index only a vault you intend to send to external embedding providers and make available to this deployment. The CLI reads Markdown and writes remote index records; it never edits local notes. Preview before making changes:

```bash
cp .env.example .env.local
# Fill the local file with indexer configuration, or inject values with your password manager.
bun --env-file=.env.local run --cwd packages/vault-indexer index --vault /absolute/path/to/vault --dry-run
```

Expected: lists of files that are new, changed or gone since the last run, ending with a line that starts with `Dry run (no embeddings or writes):` and gives the counts. Dry run needs the site URL and matching vault key, but not the provider key. It doesn't check the files' contents, so the real run can still refuse a file that it lists, for example an empty note. Read the list before proceeding:

```bash
bun --env-file=.env.local run --cwd packages/vault-indexer index --vault /absolute/path/to/vault
```

Unchanged files are skipped by hash. A changed file replaces its remote chunks only after all its embeddings succeed, in one Convex transaction. Partial embedding/upload failures leave its previous index and exit non-zero for retry. Files missing from the eligible local note list have their remote chunks deleted, so pointing at the wrong vault can remove the prior index. One deployment holds one vault, in the owner's library only: the vault key is deployment-wide and the upload endpoints always write to the owner (`convex/http.ts`), so other readers can't index a vault yet.

The scanner skips `.obsidian`, `.git`, `.smart-env`, `.smart-connections`, `Extras`, `node_modules` and Markdown files over 100KB. A read or frontmatter error stops the run before any removal, so that file is not mistaken for a deletion. Files uploaded before the error stay. The chunker keeps short sections and splits long text to fit its size limit. Replacement accepts at most 128 chunks per file and requires 1536-dimensional vectors. Empty notes have no chunks and do not replace an old nonempty index. See [limitations](limitations.md) before treating the index as a complete copy of a vault.

## Commands

Run at the repository root:

| Command | Result |
| --- | --- |
| `bun run dev` | Runs both web and Convex watchers through Turbo |
| `bun run format` | Formats eligible workspace files with pinned Oxfmt |
| `bun run format:check` | Checks formatting with pinned Oxfmt without writing files |
| `bun run lint` | Runs type-aware Oxlint with `@effect/tsgo` diagnostics across the repo |
| `bun run lint:strict` | Runs zero-warning Oxlint on `apps/ios` and clean script workspaces |
| `bun run lint:fix` | Applies safe Oxlint fixes; inspect the diff |
| `bun run typecheck` | All workspace TypeScript via `effect-tsgo tsrs`, including generated Next routes |
| `bun run test` | Script tests (`scripts/deep-study`, `scripts/owner-setup`, `scripts/apple-books`), then web tests, backend pure/mutation tests and indexer tests |
| `bun run check` | Format check → strict lint → repo lint → typecheck → tests |
| `bun run build` | Production Next.js build |
| `bun run dev:vinext` | Runs the web app with vinext, the build for Cloudflare Workers |
| `bun run build:vinext` | Production vinext build. See [Cloudflare deployment](operations.md#cloudflare-deployment) |
| `bun run infra:dev` | Runs the Alchemy stack in its `dev` stage, with the root `.env.local` |
| `bun run infra:plan` | Shows what a Cloudflare deployment would change. Run it before `bun run infra:deploy` |

The Chromium capture client builds as part of the workspace build. Its unpacked
installation, privacy limits, durable outbox and disposable smoke procedure are
documented in [capture](capture.md). Its shared API fixtures and recovery tests
run in the ordinary workspace test/typecheck gate without deploying a backend.

Pull requests also run `.github/workflows/check.yml` on an isolated GitHub runner using pinned Node 24 and Bun 1.3.4: frozen installation, the ordinary check and production build. CI uses placeholder public Convex URLs, read-only repository permissions and no deployment secrets. It does not run Convex development/deployment commands or update any backend. The runner keeps Turbo’s task results for seven days, so a pull request that changes only docs or one package reuses the results for the rest. The `reader-assets` step runs on every build, because its 195 MB of speech and answer files are too large to keep with each result. If a test or typecheck reads a file outside its own package and that package’s dependencies, add the file to `inputs` in the package’s `turbo.json`. Otherwise Turbo can replay an old pass. A workflow existing or a branch being pushed is not proof of a passing run.

The web dev script runs through the project's exact-pinned Portless dependency at `https://lyrid.localhost`, with a dynamically assigned loopback port. `bun install --frozen-lockfile` installs it; a global Portless installation is not required. Node.js 24+ is required. First startup may request administrator approval for the local HTTPS certificate and port 443. Set that HTTPS URL as `SITE_URL` on an isolated Convex deployment to enable sign-in. Do not change the existing personal deployment's canonical origin for local setup. Next generates route types before typecheck so moved route groups do not leave stale references. Turbo build cache includes public Convex URLs and env files; changing deployments must not reuse a bundle with the previous URL.

On the desk, open the search field and select **choose a PDF or EPUB**, or drop a file on the desk outside Bible scope. The drop target is unavailable in Bible scope. PDFs support up to 60 MiB; DRM-free EPUBs support up to 32 MiB. Imports use the configured Convex backend, even when the web app runs locally. Use generated fixtures for cloud smoke tests; upload a private book only to an isolated deployment and only with the book owner's permission. The signed-in desk trial exposed a long-list refusal, addressed by parser follow-up [#105](https://github.com/planetaryescape/lyrid/pull/105); automated fixture/component evidence does not replace a successful signed-in import and reader-navigation check, which remain outstanding.

EPUB imports preview the title and author from bounded metadata reads before hashing/uploading; the backend independently verifies the stored metadata. The original filename stays secondary. A backend refusal with an import record and diagnostic offers **Diagnostic details** with its import reference, stage and stable code. Limit diagnostics also show the observed value and supported limit. Client-side refusals before upload have no import record/reference and do not show that panel. The optional diagnostic schema needs the same explicit deployment approval as other backend changes.

To investigate a deployed import, select the intended isolated deployment with `bunx convex logs --deployment <isolated-deployment> --history 200 --jsonl` from `packages/backend`, then find its import reference in `epub_import_refused`, `epub_import_failed` or `epub_import_completed` events. Convex supplies native execution/request correlation. Refusal/failure records allowlist `event`, `importId`, `failure`, `stage`, `code`, optional `observed`/`limit`, optional `spineIndex`/`blockIndex`, and finite `errorType`. Completion records contain `event`, `importId`, `units` and `images` counts. They exclude filenames, book text, internal EPUB paths and raw exception messages. Logging is diagnostic, not an audit or permanent recovery record.

Backend mutation tests use `convex-test` and the edge runtime. Its version is currently pinned to a release compatible with the installed Convex SDK; update the pair together rather than ignoring peer dependency errors. Tests do not require a deployed backend or real credentials.

Web and backend Vitest suites each use half the available parallelism, bounded to one through three workers. The root test command runs package suites one at a time to reduce contention. Later fixture/projection changes and a quadratic context-matcher fix address the underlying slow paths; worker limits alone are not the resolution. Test timeouts and coverage remain unchanged. Tests that need browser APIs select their browser environment per file, rather than changing the default Node environment for pure tests.

Web test workers use an `en-US` locale through `LANG` and `LC_ALL`, keeping number-format assertions independent of the developer's host locale. This is test configuration only; the application keeps its locale-aware display behavior.

## Make a safe change

1. Inspect the existing implementation and [recorded decisions](decisions.md).
2. Add regression coverage for changed behaviour, using fixtures rather than live records.
3. Run `bun run check` and `bun run build`.
4. Exercise the affected UI with keyboard, desktop/mobile widths and an empty/error state.
5. Review the diff, including generated bindings and env examples. Follow [deployment](operations.md#deploy) only after checks pass.

Do not run `convex dev` against the existing personal deployment merely to generate bindings: it uploads backend changes.
