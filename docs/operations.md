# Operations

This app supports Vercel/Next.js and Cloudflare/vinext frontends with a separate Convex backend. Deploying the frontend does not deploy Convex. Read the access warning before exposing a new installation.

## Readers connect through the web address

Give readers the HTTPS address of the web app, such as `https://read.example.org`. Keep the Convex cloud and site URLs in the deployment settings. See [how to connect](../README.md#connect-to-your-own-server).

Set `SITE_URL` to the web origin, including a nonstandard port if you use one. Set `NEXT_PUBLIC_SITE_URL` on the web host to that same canonical origin so `GET /api/mobile/config` can advertise direct mobile discovery without trusting `Host` or forwarded headers (it returns `503` when unset or unsafe). The reader endpoints accept browser requests from that origin by default. Set `READER_ORIGINS` to a comma-separated list only if you need an explicit allowlist. The list replaces the default, so include the web origin. Each reader keeps its own sessions, passkeys and offline data.

## Cloudflare deployment

The optional vinext frontend runs on Cloudflare Workers through the `MarginaliaReader` Alchemy stack. The original Next.js and Vercel build remains available. Frontend deployment does not deploy Convex or move account data.

The root `.env.example` lists the public configuration keys. For example:

```dotenv
NEXT_PUBLIC_CONVEX_URL=https://your-deployment.convex.cloud
NEXT_PUBLIC_CONVEX_SITE_URL=https://your-deployment.convex.site
READER_DOMAIN=read.example.com
READER_ZONE_NAME=example.com
```

On the deployment machine, put the intended backend's `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CONVEX_SITE_URL` in the ignored root `.env.local`. Set `READER_DOMAIN` and `READER_ZONE_NAME` for your installation, and configure Convex `SITE_URL` for that canonical origin. Include it in `READER_ORIGINS` if you set an explicit list.

```bash
bun install --frozen-lockfile
bun run check
bun run build:vinext
bun run infra:plan
bun run infra:deploy --no-input --yes
```

Review the plan before deploying. Alchemy manages the Worker, vinext KV cache and configured custom domain. Worker dev and preview URLs are disabled. The frontend relies on Lyrid authentication, not a Cloudflare Access gate. Static assets use `apps/web/public/_headers` for service-worker cache and scope headers.

After deploy, run the checks under [Deploy](#deploy) against the reader domain, with one difference: the image proxy returns 400 on Cloudflare and 404 on Vercel. Both refuse an outside address.

State is local to the deployment machine. Preserve ignored `.alchemy` and the profile's state under `~/.alchemy`; do not deploy from another machine or checkout with empty state. Keep snapshots, credentials, private exports and domain-handoff records outside Git. Do not destroy or redeploy an old application's stack without checking which retained resources and hostname declarations it owns.

Select the existing Convex deployment explicitly before any backend update. `convex dev --once` updates a live development backend; `convex deploy` is not an interchangeable command. Back up auth records and file storage before an approved update. Passkeys are hostname-bound; retain the password fallback when changing origins.

The stack reads `READER_DOMAIN` and `READER_ZONE_NAME` from the deployment machine's environment, not from shared source. Both are required for stage `prod` and must be lowercase DNS hostnames without a scheme, port or path. `READER_DOMAIN` is the complete reader hostname, such as `read.example.com`; `READER_ZONE_NAME` is its existing Cloudflare zone, such as `example.com`, accessible to the selected Alchemy profile. Other stages do not bind a custom domain or require these two values. See the root `.env.example` for the public configuration names; keep actual values in ignored `.env.local`.

For a new installation, configure the matching Convex backend URLs, then set backend `SITE_URL` to `https://<READER_DOMAIN>` before claiming an owner. Changing these variables on an existing installation can move live traffic and invalidate hostname-bound passkeys. Preserve the current values during an upgrade, review `bun run infra:plan`, and coordinate any domain move explicitly. Never use a deploy to discover which domain or state store belongs to an installation.

## Access control

Personal Convex queries, mutations, actions and companion/Library/checkpoint HTTP endpoints require a live reader session, and each reader reaches only their own library. Better Auth stores credentials in a local Convex component. The owner's library keeps its `default_user` IDs; `readerAccess` binds access to the owner and deployment issuer, and every other reader gets a separate library when they [create an account](#sign-up). Other apps use personal API tokens, which reach only their reader's [API endpoints](api.md). Signing out revokes session access, including through an otherwise unexpired JWT. Vault endpoints still use the separate `VAULT_INDEXER_API_KEY`.

### Sign-up

Anyone can create an account after the owner account exists. A deployment without an owner refuses sign-up. To close sign-up, set this on the Convex deployment:

```bash
cd packages/backend
bunx convex env set SIGN_UPS closed
```

This command changes the deployment that `packages/backend/.env.local` names. Add `--prod` if your readers use the production deployment.

Existing readers keep their access. Remove the variable to open sign-up again. There is no email provider, so Lyrid does not check that a reader owns the email address and cannot reset a password by email.

These limits protect the operator. The server refuses more, with a message that says what to do.

| Limit | Value | Applies to |
| --- | --- | --- |
| Sign-up attempts | 30 a minute | The whole server |
| New accounts | 20 an hour, 100 a day | The whole server |
| Document uploads, including failed ones | 60 in 30 days | Each account made through open sign-up |
| New articles | 500 a day | Each account made through open sign-up |
| Feeds | 50 | Each account made through open sign-up |
| Share links created | 20 a day | Every reader except the owner |

Feed checks, Readwise sync and early annotations stop for an account made through open sign-up when it has no live session. A session lasts 30 days and renews with use. The values are in `convex/signUp.ts`, `convex/limits.ts` and `convex/lib/openSignUpLimits.ts`.

New accounts cannot use the operator's keys. AI, voice and Readwise need the reader's own key, and the operator must [approve each service](reading-services.md) first. Licensed Bible translations need `YOUVERSION_OPEN_SIGN_UPS=true`.

The owner can disable an account under **Settings → Readers**. Reported share pages also appear there (`shares:reported`, `shares:decide`): taking a page down stops public access at once and prevents that reader from sharing the article again until the owner restores it. The block stays if the reader deletes the article and adds it again. The page stays in the list with its old title. If the owner puts back a page whose article is gone, the old links do not return, but the reader can share the article again. A changed text at another address, or a book file that is uploaded again, is not recognised ([limits](limitations.md)). To stop a reader who does that, disable the account, which closes all its links. A new page appears under **Reported pages** only after someone reports it. Old invite links open the ordinary sign-up form. Old access requests and invites stay in the `accessRequests` and `invites` tables. Deleting an account removes only the invite that created it and the request behind that invite.

An older backend without the `openSignUp` field refuses the new reader rows. To go back after someone signs up, keep that field in the schema. The same applies to `articleShares.deletedArticle` after a reader deletes an article that was taken down.

Better Auth rate-limits every auth route at 100 requests a minute per client, with counts stored in the database; password sign-in allows 8 and sign-up 3 a minute (`convex/auth.ts`). `/get-session` and `/convex/token` are exempt because every page load calls them and they only answer for a valid session cookie. Keep that exemption if you change the limits: on those routes each check costs a database read and write. An hourly cron sweeps stale sign-in budgets.

## Account archive restoration

`convex/accountArchive.ts` exposes only internal administrator functions, not a public upload or signup endpoint. `inspect` checks a projected article without writing; `importOne` restores that article, its Reader highlights, available recent interactions and saved position in one transaction. The caller must pin the destination origin and verify the complete source archive checksum before applying a plan. A claimed destination owner is required; restored records belong to the owner's existing library.

An article that shares its text with another entry has a `bodyId` and no `content` in a raw snapshot. A projection for this importer must take `content` and `contentHtml` from the `sharedTexts` row that `bodyId` names, because the parser rejects an article without text.

The version-one parser deliberately supports the observed article/Reader-highlight export. Unsupported nonempty notes, annotations, saved items and other collections are rejected, not silently discarded. This is not a general replacement for a Convex database snapshot.

Original document IDs are remapped. Reader document IDs identify duplicates; different Reader documents remain separate even when URL normalization groups them together. An existing matching article with different text is a conflict, not an overwrite. Existing matching metadata and library preferences remain intact. Source timestamps are retained in application fields; destination system IDs and creation timestamps are new.

Import receipts live in the existing `articleImportKeys` table and commit with their article's associated records. Their identity includes the source origin, archive checksum and source article ID. Repeating the same immutable archive resumes committed work without duplicating marks or recent interactions. Run a full dry run before the first write, stop on conflicts, and verify content and remapped relationships against a fresh destination snapshot afterward.

Saved reading positions become explicitly namespaced, zero-duration checkpoints at the export capture time. They do not reconstruct missing historical visits, reading time or page credit. Speech and Bible preferences are copied only when their destination fields are unset. Authentication, provider keys, integration credentials, source sync cursors, embeddings and in-flight jobs are not copied; the importer does not schedule extraction, synchronization or provider work.

Verification used a complete private archive against an isolated local backend before the approved personal restoration. Snapshot comparison verified imported article fields, remapped highlight relationships, available interactions and positions, unset preferences, and preservation of the original article and owner. Repeat dry runs found no additional work. Private exports, checksums, counts, before/after snapshots and operator records stay outside the repository in ignored desktop-local storage.

Always include file storage and auth-component records in before/after backups, verify ZIP integrity, and preserve the source export. A whole-snapshot rollback would also revert later account and library changes; do not restore it blindly or remove import receipts as a retry strategy. This archive format excludes original uploaded binaries and complete raw reading history; dashboard aggregates must not be fabricated into historical events.

## First owner setup

Deploy the matching backend and frontend, and set Convex `SITE_URL` to the canonical browser origin before creating an owner. From the checkout on the deployment machine, run:

```bash
bun run setup:owner
```

The command selects the backend from `packages/backend/.env.local`. Use `--deployment deployment-name` to choose a target explicitly. It generates the owner token in memory, sends only its SHA-256 hash to the internal setup function, then opens a one-use loopback browser handoff. The real setup token is not printed, stored in a file or placed in a subprocess argument. The browser receives it in a fragment and immediately removes the fragment. The claim expires after ten minutes; an unopened local handoff closes after two minutes. `--no-open` prints the local handoff address instead of launching a browser; open it on the same machine while the command is running.

A fresh deployment shows owner setup instructions, not sign-up. A visitor cannot become the owner just by arriving first. The owner creates a named account with an email and password, then sees an optional passkey step and a choice to connect Readwise Reader, add an article or book, or start empty. AI configuration does not block reading.

If the setup link expires or a request fails, run the command again. It never resets a claimed owner. Once the owner account exists, setup progress is stored on that owner record and survives signing out or changing devices. A cancelled passkey prompt leaves the password fallback available. A successful passkey enrollment is not repeated if only saving the next step fails.

Established owners without a setup-progress record keep their usual reading flow. They can open `/setup` or **Settings → Readers** (**Reader setup**) to start the guided steps deliberately. Completed setup is not reopened by a retry. Other readers cannot run owner setup. This flow does not replace account recovery and does not provide email password reset; save the fallback password in a password manager.

## Moving an existing installation to owner accounts

Schedule a short maintenance window with the owner present. A new backend refuses the old frontend's unauthenticated requests until you promote the matching frontend and claim the owner account. Do not add a public bypass to avoid that window.

1. Export the deployment with file storage. Keep the previous frontend and backend source.
2. Set a random `BETTER_AUTH_SECRET` of at least 32 characters on Convex. Set `SITE_URL` to the web app's HTTPS origin. Never put secrets in `NEXT_PUBLIC_*` variables.
3. Run the checks and build the frontend. Deploy the backend, then promote the frontend. `convex dev --once` updates the selected deployment; it is not a verification command.
4. Run `bun run setup:owner` and create the owner account. See [first owner setup](#first-owner-setup).
5. In **Settings → Account**, add a passkey. Sign out and sign in with it before you rely on it. Keep the password in a password manager. Sessions last up to 30 days and refresh during use.
6. If you add authenticator codes, save the recovery codes **before** you verify. Verification can refresh the session and close the panel. There is no email provider, magic link or email password reset. An owner who loses every credential needs administrator recovery.
7. Check that an anonymous backend query is refused, an anonymous companion request returns 401, the owner sees the existing library, and a signed-out session cannot be used again.

Passkeys belong to one origin. A passkey for `localhost:3107` does not work on your public domain. Plain HTTP addresses on a local network and preview deployment addresses are not trusted sign-in origins.

Include owner/auth component records in backups. Rolling back only the frontend does not remove backend auth; reverting to the previous public backend reopens personal content. Do not clear auth tables or detach the owner as a rollback shortcut.

## Record each deployment outside the repository

Keep the live deployment's names, IDs, snapshots and rollback targets in a private record. For each release, write down the source commit, the backend update time, the snapshot file and the frontend deployment to promote for a rollback.

If your web app uses a Convex **development** deployment, treat that deployment as live. `convex dev --once` changes it, and local mutations change real notes. A move to a separate production deployment needs a data migration, a backup and a matching web URL change. `convex deploy` alone does not do that.

## Deep Study failures


If a study fails, inspect Convex logs for `scripture_study_failed` before retrying. The event identifies the run, model and failed phase (`setup`, `retrieval`, `generation` or `publication`), with an allowlisted error type, HTTP status and fixed diagnostic signals and parameter names. Nested provider errors are classified internally; their messages, prompts, evidence text, headers and credentials are not logged. An explicit Retry is a new bounded request and may incur provider cost.

Study validates drafts before publication and feeds fixed, finding-specific errors into a bounded correction attempt. The application owns the combined two-dispatch budget; SDK parse retries are disabled inside each individual Study dispatch. Publication still validates independently. A run with no verifiable findings after correction fails with `findings_not_verified`; verified subsets disclose omissions. New run metadata includes `generation` and `contextSummary`, with model-attempt counts, chapter coverage and saved-note counts. Note prose is sent only as untrusted personal context: it is excluded from logs, shared caches, evidence records and metadata responses. This changes the Study policy version, not existing completed results; replay never starts a replacement run. If Retry reports a changed model policy for an older run, reselect the passage and start a new Study; its old result remains in history.

## Deploy

First, select the intended deployment and take a backup. Run this in `packages/backend`, and keep the file outside the repository, because it holds every reader's library:

```bash
bunx convex export --include-file-storage --path ~/lyrid-backup.zip
```

Then verify locally:

```bash
bun run check
bun run build
git diff --check
```

For a **new installation** with separate production data, configure its Convex production environment and deploy from the backend package:

```bash
cd packages/backend
bunx convex deploy
```

If your web app uses a development deployment, check that the CLI points at it, then update it with:

```bash
cd packages/backend
bunx convex dev --once
```

Set `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CONVEX_SITE_URL` in Vercel to the canonical reader origin and chosen backend URLs. Never include backend provider keys in Vercel public variables. Replace `your-project` and `your-team` in every command. From the repository root:

```bash
vercel link --yes --project your-project --scope your-team
vercel pull --yes --environment=production --scope your-team
grep -E '^NEXT_PUBLIC_[A-Z_]+=.*\[SENSITIVE\]' .vercel/.env.production.local
```

Vercel hides sensitive variables from `vercel pull` and writes `[SENSITIVE]` in their place. A build accepts that text as the value of a public variable without an error. A server-only secret can stay hidden, because the build does not read it, so the `grep` looks only at `NEXT_PUBLIC_` variables. It must find nothing. If the `grep` finds a variable, save it again in Vercel as a readable one (`vercel env add <name> production --no-sensitive --force`) and pull again. A variable that is already set in the shell replaces the pulled value, so the build command removes the site URL and both Convex URLs from its environment. Build, then check the output:

```bash
env -u NEXT_PUBLIC_SITE_URL -u NEXT_PUBLIC_CONVEX_URL -u NEXT_PUBLIC_CONVEX_SITE_URL vercel build --yes --prod
grep -rlF '[SENSITIVE]' .vercel/output
grep -rhoE 'https://[a-z0-9.-]+\.convex\.(cloud|site)' .vercel/output | sort -u
```

The first `grep` must find nothing. The second must list the chosen backend's `.convex.cloud` and `.convex.site` addresses. The only other address is `happy-otter-123`, an example inside the Convex library. Then upload without moving the reader domain:

```bash
vercel deploy --prebuilt --prod --skip-domain --yes --scope your-team
vercel curl /api/auth/get-session --deployment <new-url> -- -s -i
```

The auth request must return 200. Only then move the reader domain:

```bash
vercel promote <new-url> --yes --scope your-team
```

`vercel link` and `vercel pull` can change `.gitignore`; discard that change. These commands upload and change the public app. `vercel.json` installs with Bun, builds `apps/web` and serves `apps/web/.next`. `.vercelignore` keeps local caches, dependencies and populated env files out of uploads; inspect inputs with `vercel deploy --dry --format=json` if an upload is unexpectedly large. Turbo's build outputs exclude the running dev server's `.next/dev` cache.

After deploy, verify the reader domain, not just the generated deployment URL. Expect 200 with the security headers on `/notes`, 200 from the session request and 404 from the image proxy:

```bash
curl -sI https://read.example.com/notes
curl -s -o /dev/null -w '%{http_code}\n' https://read.example.com/api/auth/get-session
curl -sI 'https://read.example.com/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75' | head -n 1
```

Then check the app itself:

1. Navigate through every main destination; header, palette and mobile active-route indicator remain stable.
2. Open the desk's search with `/`; arrow navigation, Enter and Escape work.
3. Read an existing article; annotations, settings and source links appear.
4. Check Notes and saved activity without changing real content. Test writes only in isolated fixtures or a separate deployment.
5. Check browser errors, overflow at mobile width and selected light/dark themes.
6. Open a share link in a private window, signed out. Use a link that shows notes and an article that has a summary. The shared page uses the reader's own components, so a change to a signed-in page can stop it from loading.
7. Check `/manifest.webmanifest`, `/sw.js` and install icons; launch from a phone's home screen and confirm the worker's offline fallback. Follow [the PWA verification steps](mobile-and-pwa.md#verify-a-deployed-pwa).

The public website in `apps/site` is a separate static page with [its own release steps](../apps/site/README.md#release-the-website).

To roll back the frontend, promote the previously verified Vercel deployment using its dashboard. That does **not** roll back Convex code or data. Use a compatible backend version and explicit restore plan; never clear tables as a shortcut.

## Readwise sync

Check [service access](reading-services.md) before enabling imports. Readers other than the owner need `READWISE_APPROVED=true`. An existing token stays removable when access is off.

Sources shows connection, progress and last completed sync. The 15-minute cron starts or resumes a single leased job; successful pages schedule their successor after one minute. It checks every page of Inbox, Later and Shortlist, then highlights, then Archive for documents updated since the last sync (skipped on a first import). A failure retains the cursor and bounded current-page checkpoints; **Sync now** retries after the pacing delay. The watermark advances only after all phases finish. Finishing, auto-finishing or archiving a linked article from Up next archives it in Reader; **Mark unread** or **Undo** moves it to Later, not back to where it was. Creating/removing linked highlights changes Reader records.

Deploy the backend before the frontend: the new `define` mode requires matching schema and mutation validators. **Backend deployment automatically enables a full backfill on the next Reader cron, including on previously connected accounts, and can incur embedding/annotation costs.** Obtain approval before updating the shared live backend. Removing `READWISE_TOKEN` pauses sync only for an owner library with no saved token; readers who connected from Sources disconnect there. Neither deletes imports or checkpoints, and already scheduled annotation jobs can still run.

Extracted articles with saved text remain readable in Library Up next and the desk's time choices when annotations are skipped, including `no_provider` and short articles. Missing/empty extractions, finished sources and book containers are excluded from ordinary candidates. Books keep their separate next-part picks. Reading these skipped articles does not start an annotation retry; saving a provider key still starts the existing catch-up.

The desk's counts use `readableQueueStats`, independent of the paged Up next shelf. The 15-minute queue initialization cron runs even without Reader. For deployment and recovery, follow [the counter rollout](#readable-queue-counters-use-an-independent-baseline). Do not manually delete counters or edit queue-affecting article fields in the dashboard; use the article/session mutations so counts stay consistent.

Per-feed outcome counts (`feedStats`: offered, opened, finished, skipped) are derived data. Once a reader's counts are built, each `articleInteractions` insert increments them in the same transaction and sets `feedCounted: true` on the interaction. The marker means "decided", so each interaction is decided exactly once. A desk open and the reader page's first checkpoint for the same article and session (no session is its own key) count as one `opened`: `feedOpenCounts` keeps a desk and a visit count per reader, article and session, and the feed gains one whenever the larger rises, so the result does not depend on row order or on how many opens an article has. A visit's `finished` retried on another day counts once, found by an indexed lookup for an already-marked finish with the same visit. Interactions on deleted articles, and articles without a feed, are not counted. Nothing is written for a library that is disabled or being deleted. The counts are rebuilt, not patched, when the rules change: `feedStats:backfill` (state in `feedStatsBackfill`, versioned by `REBUILD_VERSION` in `feedStats.ts`) clears the reader's `feedStats`, `feedOpenCounts` and markers, then recounts every interaction in creation order, four rows per step. Until it finishes, live interactions are left unmarked for it to count, and a row that lands behind its cursor makes it pass again. Re-running it, running it twice at once or resuming it adds nothing. After a backend deploy that raises the version (including this one), start it for every active reader with `bunx convex run background:fanOut '{"job":"feedStats"}'` from `packages/backend`; a reader's first interaction also starts it. Counts for a reader are zero or partial until their rebuild finishes. Paragraph dwell lands in `paragraphDwell`, one row per reading visit and day, keyed by the displayed paragraph number.

What a reader tends to read (rung 5c) is learned, suggested and spent on in four small pieces, all per reader and none acting without them. `tasteProfiles` holds one row of affinities (feed, author, active tag; each capped at 40) recomputed daily at 03:00 UTC and, after a finish, five minutes later (one queued at a time). It reads recent interactions, loves and ratings, then their articles eight at a time, so it never reads more than a page of article bodies per transaction. `suggestions:forWindow` and `moreForWindow` add a taste term of at most two points (a minute of fit) to articles that fit, so it never lifts a pick past one three minutes closer. A daily job at 04:00 UTC (`preAnnotate`) starts the marginalia of up to five deferred articles by taste, only for readers with a provider key and a profile, and logs them in `preAnnotations` with a control sample it passed over. Compare their open rates with `bunx convex run preAnnotate:preAnnotationReport '{"userId":"default_user"}'` from `packages/backend`; only choices at least three days old count (`minAgeMs` changes that). Feed suggestions are read live from `feedStats` (offered at least 15, opened under 10%); Keep is a `suggestionKeeps` row that lapses after 90 days. Tag merge suggestions (`tagMergeSuggestions`) are recomputed daily at 03:30 UTC from active tags by normalised name, then embeddings (0.90 strong, 0.80 suggested). Accepting one moves the links 50 at a time and turns the removed tag into an alias; Keep both is remembered for good. After a deploy, run each job once with `bunx convex run background:fanOut '{"job":"taste"}'`, then `'{"job":"tagMerge"}'`, then (once taste has finished) `'{"job":"preAnnotate"}'`.

Before testing, choose a disposable article in a separate Reader account if possible. Do not delete real Reader documents to verify cleanup. Inspect Convex logs and `readwiseSyncState` after a failure; provider rate limits use bounded retries. Removing the token stops new integration calls but does not delete imported content.

## Readable queue counters use an independent baseline

After backing up and approving the intended backend deployment, resume every active library with:

```sh
cd packages/backend
bunx convex run background:fanOut '{"job":"queue"}'
```

For one library, use `bunx convex run readingQueue:initialize '{"userId":"<library-id>"}'`. These are writes; no live command is needed to verify a candidate locally. The initializer first completes any legacy count/finish-history scan, then scans the readable queue in pages of at most four sources with a 1,500,000-byte pagination ceiling plus one-document overshoot. Successor pages schedule themselves. A legacy `ready: true` does not skip the new scan. Counts stay unavailable until the new scan completes; article lists and reading work during the scan. This migration schedules no AI jobs and does not reimport or change annotation statuses.

Keep `readingQueueStats` and `queueCounted` unchanged in meaning. They retain the annotated/deferred baseline for compatibility. The new namespace starts at zero. Each source's compact `readableQueueEntries` receipt stores the contribution actually applied and its generation; a registered article trigger updates the receipt and new totals in the same transaction as the source write. Backfill uses that same receipt, so retries, imports behind a cursor, archive/restore, finishes and annotation transitions cannot count a source twice. Receipts avoid an additional full-body patch on each article. Source writes that cannot affect a contribution do not touch the totals. Account deletion purges both new tables.

Deploy the backend first. Existing frontend field names and return shapes remain valid, old suggestion status cursors are accepted, and legacy/metadata pagination cursors remain pinned to their original storage. Skipped suggestions append a fourth status range; clients must keep paging after empty intermediate pages. Reload open suggestion lists after a backend rollback because the older backend cannot parse a new skipped-status cursor.

Prefer a forward fix that retains the new trigger, receipt schema and generation. Rolling back the frontend leaves counts intact. To reverse backend behavior safely, retain the additive tables and writer trigger while reverting the read policy; do not deploy a pre-receipt writer alongside readable counters. If an older backend or a raw administrative write has already changed/deleted sources without updating receipts, first deploy a recovery build that restores the new schema/writer trigger but keeps `home.counts` and `home.overview` on legacy counters. Then run:

```sh
bunx convex run readingQueue:rebuildReadable '{"userId":"<library-id>"}'
```

This approved recovery mutation clears only the derived readable totals, increments their generation and starts a full bounded scan. Previous-generation receipts contribute zero, including receipts for sources deleted by older code. Live source changes during rebuilding use the new generation. Repeating recovery starts another generation safely, but delays readiness. Keep the compatible schema when rolling back code; do not delete receipts, edit their generations, or subtract a newly computed contribution from the old baseline. Complete this rebuild for every affected library and confirm `readableQueueStats.ready` before publishing the readable-counter queries again; then verify the reader's time choices. Old finish history and legacy totals remain available throughout.

Local synthetic coverage:

```sh
bun run --cwd packages/backend test convex/noProviderReading.test.ts convex/readableQueueMigration.test.ts convex/readableCandidates.test.ts convex/readableQueueBudget.test.ts --maxWorkers=3
```

The fixtures cover the no-key import-to-reader journey, tenant isolation, more than 1,000 existing counted rows, interrupted scans, contribution changes, rollback generations, and native read/write limits. They use no live library, credential or provider requests.

## Catching up after a key is saved

Without a usable key, marginalia are skipped (`annotationStatus: "skipped"`, `skipReason: "no_provider"`) and articles, notes, highlights, Ask threads and impressions are saved without embeddings. Saving a provider key starts a catch-up for that reader's library only (`convex/catchUp.ts`): first embeddings, when the key can embed (OpenAI or OpenRouter), then marginalia for the articles skipped for lack of a key.

- It queues at most 10 jobs per batch, 3 seconds apart, and waits 45 seconds between batches. Each reader may run at most 30 batches an hour (`catchUp` in `limits.ts`); after that it waits ten minutes and tries again.
- One run per library: saving keys again while it runs doesn't start another. Adding an embedding key to a text-only one restarts the scan so the embeddings are included.
- Each item is tried once per run. It stops when nothing is left, or when the reader is disabled or being deleted. Settings → AI and voices shows a status line while it runs.
- Articles skipped before skip reasons were recorded aren't included. Open them and use **Re-annotate**.
- `actions/embedReaderActivity:backfill` takes a `userId` and embeds only that library's highlights and threads, for running by hand.

## ChatGPT plan

On iPhone and iPad, open **Settings → AI services → Continue with ChatGPT**. Each reader connects on each device. The [native client](../apps/ios/Desk/PlanSession.swift) opens the system browser, checks the reply and stores the connection in that device’s Keychain. Questions go directly to OpenAI. No change to the hosted server enables this path.

- **Auto** prefers GPT-6.3 Astra when the account lists it. The reader can choose a specific model or connect another account. **Use plan for margin suggestions** needs separate permission.
- At a usage limit, the app pauses the plan. Check [usage](https://chatgpt.com/settings/usage) before choosing **Try again**. A supported question can fall back to the device. To use paid keys instead, choose **Other reading services**.
- **Disconnect ChatGPT** signs out here. If the service cannot confirm the change, disconnect Marginalia in ChatGPT settings too. Reading voice, embedding and web search services need their own connections.

The [open-source integration](https://developers.openai.com/siwc/token-sharing-open-source) is for a reader’s own device. Follow [OpenAI’s terms](https://openai.com/policies/sign-in-with-chatgpt-terms/). The web [connection check](../packages/backend/convex/lib/providers.ts) requires a local Convex URL, even for the owner. A hosted deployment cannot turn this on with an environment variable. See the [hosted application](issues/chatgpt-plan-approval.md).

For loopback development, the server path requires `CHATGPT_PLAN_ENABLED=true` and `PROVIDER_KEYS_ENCRYPTION_KEY`. Changing the encryption key requires reconnecting. Only a registered browser client can use `CHATGPT_CLIENT_ID` with an HTTPS `CHATGPT_REDIRECT_URI` ending in `/api/chatgpt/callback`. Use `CHATGPT_CLIENT_SECRET` only for a confidential client. The legacy owner test path takes `CHATGPT_HOST_ID` in the form `urn:uuid:<lowercase UUIDv4>`. The native app uses neither path.

## Troubleshooting

| Symptom | Check / action |
| --- | --- |
| App fails before loading | Confirm the `.convex.cloud` URL in `apps/web/.env.local`; restart Next after changing it |
| Reader says "Your reader isn't available right now" | Opening waited 30 seconds for the session, the reader record or owner setup. Open the browser console for one `Lyrid startup unavailable` entry per waiting phase (`session`, `reader` or `onboarding`) with connection counts only. Then check the Convex dashboard for deployment health and usage; the app cannot see why the library is unreachable. See [startup availability](limitations.md#startup-availability) |
| Queries work but AI HTTP calls fail | Confirm the `.convex.site` URL and deployment-side provider key; inspect Convex action logs |
| No annotation output | Check extraction and annotation status; inspect model errors/quota before manually retrying one article |
| Answer stops mid-stream | Retry; do not treat the incomplete answer as finished. Check provider/network logs |
| Note says it was not saved | Keep the editor open, restore connectivity and Retry before navigating away |
| Readwise sync completed but Up next is empty | Confirm extraction has saved text and the article is unfinished. `skipped/no_provider` is readable; deploy the eligibility repair rather than replacing the token or reimporting. If time counts are unavailable, check the readable queue migration and resume its queue job |
| Reader card disconnected | Connect a Readwise token from the Sources page; it's stored encrypted per reader |
| Vault request returns 401 | The local and deployment vault keys must match |
| Vault run exits non-zero | Old file index is preserved for failed replacements; resolve the error and rerun the same vault |
| Route typecheck refers to an old path | `bun run typecheck` regenerates Next route types before checking |
| Passkey sign-in fails on a Vercel alias | Open the web app at its `SITE_URL` address and sign in there. Passkeys are scoped to the current origin. |
| `::highlight` build warnings | Known Turbopack CSS parser warning for valid Custom Highlight API selectors; verify the actual marks in the browser |

Logs may contain article titles, URLs and provider error bodies. Do not paste credentials or private passages into public issue reports.
