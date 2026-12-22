# Operations

This app supports Vercel/Next.js and Cloudflare/vinext frontends with a separate Convex backend. Deploying the frontend does not deploy Convex. Read the access warning before exposing a new installation.

## Readers connect through the web address

Give readers the HTTPS address of the web app, such as `https://read.example.org`. Keep the Convex cloud and site URLs in the deployment settings. See [how to connect](../README.md#connect-to-your-own-server).

Set `SITE_URL` to the web origin, including a nonstandard port if you use one. The reader endpoints accept browser requests from that origin by default. Set `READER_ORIGINS` to a comma-separated list only if you need an explicit allowlist. The list replaces the default, so include the web origin. Each reader keeps its own sessions, passkeys and offline data.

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

Review the plan before deploying. Alchemy manages the Worker, vinext KV cache and configured custom domain. Worker dev and preview URLs are disabled. The frontend relies on Marginalia authentication, not a Cloudflare Access gate. Static assets use `apps/web/public/_headers` for service-worker cache and scope headers.

State is local to the deployment machine. Preserve ignored `.alchemy` and the profile's state under `~/.alchemy`; do not deploy from another machine or checkout with empty state. Keep snapshots, credentials, private exports and domain-handoff records outside Git. Do not destroy or redeploy an old application's stack without checking which retained resources and hostname declarations it owns.

Select the existing Convex deployment explicitly before any backend update. `convex dev --once` updates a live development backend; `convex deploy` is not an interchangeable command. Back up auth records and file storage before an approved update. Passkeys are hostname-bound; retain the password fallback when changing origins.

The stack reads `READER_DOMAIN` and `READER_ZONE_NAME` from the deployment machine's environment, not from shared source. Both are required for stage `prod` and must be lowercase DNS hostnames without a scheme, port or path. `READER_DOMAIN` is the complete reader hostname, such as `read.example.com`; `READER_ZONE_NAME` is its existing Cloudflare zone, such as `example.com`, accessible to the selected Alchemy profile. Other stages do not bind a custom domain or require these two values. See the root `.env.example` for the public configuration names; keep actual values in ignored `.env.local`.

For a new installation, configure the matching Convex backend URLs, then set backend `SITE_URL` to `https://<READER_DOMAIN>` before claiming an owner. Changing these variables on an existing installation can move live traffic and invalidate hostname-bound passkeys. Preserve the current values during an upgrade, review `bun run infra:plan`, and coordinate any domain move explicitly. Never use a deploy to discover which domain or state store belongs to an installation.

## Access control

Personal Convex queries, mutations, actions and companion/Library/checkpoint HTTP endpoints require a live reader session, and each reader reaches only their own library. Better Auth stores credentials in a local Convex component. The owner's library keeps its `default_user` IDs; `readerAccess` binds access to the owner and deployment issuer, and other readers join through owner-approved invites. Other apps use personal API tokens, which reach only their reader's [API endpoints](api.md). Signing out revokes session access, including through an otherwise unexpired JWT. Vault endpoints still use the separate `VAULT_INDEXER_API_KEY`.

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

A fresh deployment shows owner setup instructions, not public registration. A visitor cannot become the owner just by arriving first. The owner creates a named account with an email and password, then sees an optional passkey step and a choice to connect Readwise Reader, add an article or book, or start empty. AI configuration and invitations do not block reading.

If the setup link expires or a request fails, run the command again. It never resets a claimed owner. Once the owner account exists, setup progress is stored on that owner record and survives signing out or changing devices. A cancelled passkey prompt leaves the password fallback available. A successful passkey enrollment is not repeated if only saving the next step fails.

Established owners without a setup-progress record keep their usual reading flow. They can open `/setup` or **Account → Reader setup** to start the guided steps deliberately. Completed setup is not reopened by a retry. Invited readers keep their separate invitation journey and cannot run owner setup. This flow does not replace account recovery and does not provide email password reset; save the fallback password in a password manager.

**Authentication is deployed.** The October 12 rollout denies anonymous `home:overview` queries and returns 401 from personal/AI HTTP endpoints. Public signup returns 403. The owner confirmed access to the existing library and enrolled a passkey; the final backup verifies one owner binding and passkey record with the setup token consumed. Passkey sign-in after sign-out and phone/PWA access still need testing. See [rollout verification](verification.md#owner-authentication-rollout).

## Roll out owner authentication

Schedule a short maintenance window with the owner present. Backend-first deployment denies the old frontend's unauthenticated requests until the matching frontend is promoted and the reader is claimed. Do not add a public bypass to avoid that window.

1. Export the intended deployment, including storage. Retain the verified previous frontend and backend source. Verify the CLI deployment before any mutation: the reader currently uses a shared **dev** backend, not Convex production.
2. Provision a random, password-manager-held `BETTER_AUTH_SECRET` of at least 32 characters on Convex. Set `SITE_URL=https://reader.bhekani.com`. Confirm the web deployment's cloud/site URLs match this backend. Never put secrets in `NEXT_PUBLIC_*` variables.
3. Run checks and build the matching frontend. Deploy the backend only after approval, then promote the frontend promptly. `convex codegen` uploads bundles for analysis and generates bindings; the observed live check confirmed it had not activated these auth functions. `convex dev --once` is a live update, not a verification command.
4. Generate a cryptographically random setup token and its lowercase SHA-256 hex digest on the administrator's computer. Keep the token in a private file or password manager, not terminal output, shell history or chat. Issue the digest with a ten-minute expiry through the deployment-admin CLI:

   ```sh
   cd packages/backend
   # SETUP_HASH is the digest; EXPIRES_AT is the expiry in Unix milliseconds.
   bunx convex run access:prepareSetup "{\"hash\":\"$SETUP_HASH\",\"expiresAt\":$EXPIRES_AT}"
   ```

   This is an internal mutation, not a public signup endpoint. Reissuing a token clears an uncompleted reservation; it refuses once an owner exists. The command contains only a hash, never the plaintext token.
5. Open `https://reader.bhekani.com/#setup=<token>` privately. The UI immediately removes the fragment and sends the token in `x-reader-setup`. `#setup=` and `#invite=` fragments are removed on every load, signed in or not; a signed-in reader who opens an invite link is told to sign out first, and the token is never sent. Choose the owner's email and a password of at least 12 characters. Claiming consumes the token transactionally; signup without it remains closed.
6. In **Your account**, add a passkey. Verify sign-out and passkey sign-in before relying on it. Keep the fallback password in a password manager. Sessions persist for up to 30 days and refresh during use. Password attempts have a shared eight-per-minute budget; passkeys remain available if that budget is flooded.
7. Optionally set up authenticator codes. Save the displayed recovery codes **before** verifying: verification may refresh the session and close the panel. Password sign-in then asks for an authenticator or recovery code; passkeys instead require device verification. There is no email provider, magic-link or email password-reset flow. Losing all credentials requires administrator recovery; automatic owner reassignment is not implemented.
8. Verify anonymous backend queries are denied, anonymous companion requests return 401 without provider activity, the owner sees the existing library, and sign-out denies session replay. Then check phone/PWA sign-in and installation on the reader domain.

Passkeys are origin-bound. Development at `localhost:3107` or `localhost:3108` uses separate **localhost** credentials; production credentials do not work there. Raw LAN HTTP addresses and Vercel preview aliases are not trusted auth origins. Use the HTTPS reader domain for phone access. For another installation, set `SITE_URL` to its canonical HTTPS origin.

Open the reader at `https://reader.bhekani.com` before signing in with a passkey. The established `marginalia-drab.vercel.app` alias redirects page URLs to that canonical host, preserving the path and query. API routes, Next assets, paths ending in a file extension and `/.well-known/` requests stay on their requested host. Browser fragments such as `#invite=<token>` and `#setup=<token>` are not sent in the HTTP request; the redirect does not add them to its `Location`, so the browser keeps the fragment for the canonical page to handle.

Include owner/auth component records in backups. Rolling back only the frontend does not remove backend auth; reverting to the previous public backend reopens personal content. Do not clear auth tables or detach the owner as a rollback shortcut.

## Current deployment

**2026-12-22 Red confirm buttons:** the Vercel frontend `dpl_5spogWC5Lem7CiEgvh1Atod7Edax` (live from 10:38 UTC) runs `f841257b` (#214). It is a website-only change of colour: every button that confirms a destructive action is now red. The backend stays at `e1915e40`. To roll back, promote `dpl_6NhhZ1oEodkX96WFJL8RgBne6fzZ`.

**Earlier on 2026-12-22, delete an article or book on iPhone and iPad:** the Vercel frontend `dpl_6NhhZ1oEodkX96WFJL8RgBne6fzZ` (live from 10:13 UTC) ran `86b4f9be` (#212). It lets the app call `articles:deletionPreview` and `articles:remove`. The backend stays at `e1915e40`. iOS 1.3 build 33 (`019eba30-bf8f-48d7-b031-3a0c3358daa7`) comes from the same source. At 10:19 UTC it was `IN_BETA_TESTING` in `Personal`, and it was waiting for Beta App Review for `Invited readers`. App Store version 1.3 was `WAITING_FOR_REVIEW` and goes live by itself after approval. To roll back the website, promote `dpl_JAGjwQ4qJkanm6RWxuMfmRCtgsAT`. The app then cannot delete until a deployment with the two functions is live again. See [the release](releases/2026-12-22-delete-articles.md).

**Earlier on 2026-12-22, delete an article or book on the web:** the Convex backend `stoic-hare-718` (updated 07:53:16 UTC) and the Vercel frontend `dpl_JAGjwQ4qJkanm6RWxuMfmRCtgsAT` (live from 07:54 UTC) both ran `e1915e40` (#210). The snapshot before that backend update is `marginalia-before-e1915e4.zip` (48 MB, with file storage, owner-only, ZIP-tested). To roll back the website, promote `dpl_Ay14UKL6dFMBH5sVwZ49BVRoC9Qn` and leave the backend as it is. The earlier backend schema does not accept the rows that a deletion leaves. Releases between 2026-12-17 and this one are not recorded here. See [the release](releases/2026-12-22-delete-articles.md).

**2026-12-17 Notes map gap-routed detours, `writeConnected` key validation, and iOS 1.1 train:** the Convex backend `stoic-hare-718` (updated 13:01:15 UTC) and the Vercel frontend `dpl_Ap5p1aryhSa54FfPVQcxV63YmgQY` (live from 13:16:03 UTC) both run `c95bea12` (#186; routes blocked iOS idea-map detours along card gaps with rounded corners, validates `from` key length in `writeConnected` before inserting `userNotes`, and encodes web detail cache keys with `JSON.stringify`). The snapshot before that backend update is `marginalia-before-c95bea1.zip` (timestamp `1797512088946607200`, 47 MB, with file storage, ZIP-tested). App Store version `1.0` (Build 20) reached `READY_FOR_SALE`, so #187 (`4c44095c`) bumped `MARKETING_VERSION` to `1.1`, and iOS TestFlight `1.1` Build 28 (`51ad0fbc-ade4-4487-903d-a10f30b88696`) is `VALID` and `IN_BETA_TESTING` in `Personal`, attached to `Invited readers` with external Beta App Review in `WAITING_FOR_REVIEW` (`autoNotifyEnabled: true`). To roll back the website, promote `dpl_BFW4Fa2SoMwjGT8EBKd4oh26h2X4` (`bf92051c`). Verify the live headers, Notes route, auth session endpoint, and closed image proxy after a web deploy:

```bash
curl -sI https://reader.bhekani.com/notes | grep -iE '^(HTTP/|content-security-policy:|strict-transport-security:|x-content-type-options:|x-frame-options:|referrer-policy:|permissions-policy:|cross-origin-opener-policy:|cross-origin-resource-policy:)'
curl -s -o /dev/null -w '%{http_code}\n' https://reader.bhekani.com/api/auth/get-session
curl -sI 'https://reader.bhekani.com/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75' | head -n 1
```

Expect `HTTP/2 200` with all eight security headers on `/notes`, `200` on `GET /api/auth/get-session`, and `HTTP/2 404` on `/_next/image`.

**2026-12-16 Browser capture follow-ups and import-cycle lint enforcement:** the Convex backend `stoic-hare-718` (updated 17:52:25 UTC) and the Vercel frontend `dpl_BFW4Fa2SoMwjGT8EBKd4oh26h2X4` (live from 17:53:49 UTC) both ran `bf92051c` (#184; includes #183 selected-passage highlights, browser PDFs, and link saving plus #184 `suspicious/noImportCycles` and cycle-breaking refactors). The snapshot before that backend update is `marginalia-before-bf92051.zip` (timestamp `1797443503332572590`, 47 MB, with file storage, owner-only, and ZIP-tested). iOS TestFlight Build 27 (`ca2c85a5-25da-4883-9eb6-126f074255fa`) stayed live in `Personal` and `Invited readers`. To roll back to that prior website, promote `dpl_AXJxsQxGb6zUBjaPaYGiTWYRmv3T` (`5b714496`).

**Earlier on 2026-12-16, Notes map tree arming, directional travel, and vault non-collapse:** the Convex backend `stoic-hare-718` ran `a48e2567` (#177, unchanged through #180; adds `ideaGraph.bundle` and `actions/ideaNeighbours:warm`), the Vercel frontend `dpl_AXJxsQxGb6zUBjaPaYGiTWYRmv3T` ran `5b714496` (#180; includes #177, #178, #179, and #180), and iOS TestFlight Build 27 (`ca2c85a5-25da-4883-9eb6-126f074255fa`) went live in `Personal` and `Invited readers`. To roll back to the prior website, promote `dpl_75iiX3HdxFJk4WhxwStBDzTWJDGc` (`989e015e`). See [the release](releases/2026-12-15-instant-notes-map.md).

**Earlier on 2026-12-15, Instant Notes map and list navigation:** the Convex backend `stoic-hare-718` and the Vercel frontend `dpl_DUWZH2ZsRUJ8Leox8mkCQ7srNCTV` both ran `6d5b1d17` (#173). The snapshot before that backend update is `marginalia-before-6d5b1d1.zip`. To roll back to the prior website, promote `dpl_krBWC4sRBrcoTTxjcmWgc1Kngtik`. See [the release](releases/2026-12-15-instant-notes-map.md).

**Earlier on 2026-12-15, Web security headers, CSP, accessibility, and PWA pass:** the Vercel frontend `dpl_krBWC4sRBrcoTTxjcmWgc1Kngtik` ran `8d73675c` (#170, #171, #172; CSP decision recorded in #174). The Convex backend `stoic-hare-718` stayed at `1ec6b70` (#163). To roll back to the prior website, promote `dpl_Ah6hbmuiAuMqZEuLGAp5zQyR95un`. See [the release](releases/2026-12-15-web-modern-guidance.md).

**Earlier on 2026-12-15, Shared library hardening, shared caches, and margin discussions:** the backend `stoic-hare-718` (16:28:57 UTC) and the Vercel frontend `dpl_Ah6hbmuiAuMqZEuLGAp5zQyR95un` (16:37:04 UTC) both ran `1ec6b70` (#163). The snapshot before that backend update is `marginalia-before-shared-upgrades-2026-12-15.zip`. To roll back the website, promote `dpl_DSZvnHvYeUNbT88kE1HEcvej2JAQ`. See [the release](releases/2026-12-15-shared-library-upgrades.md).

**Earlier on 2026-12-14, Privacy page and install panel:** the Vercel frontend `dpl_68cng2iWevJKGsZ8sDSPMva2TLMF` runs `8f44e8e6` (#152), live from 19:35:29 UTC. It is a website-only change of text: both places now say that the website keeps unread articles and unfinished books on the device. The backend stays at `59363eaf`. To roll back, promote `dpl_BdA7AffkjbxmzyAkWzcqiDfSwtQq`.

**Earlier on 2026-12-14, no section longer than one reading:** the backend and the Vercel frontend `dpl_BdA7AffkjbxmzyAkWzcqiDfSwtQq` both ran `59363eaf` (#151), live from 19:26:56 UTC. The snapshot before that backend update is `marginalia-before-long-sections.zip`. To roll back, promote `dpl_Gm7C5htqes3ngMzSA1YPywjNxCuP` and leave the backend as it is. See [the release](releases/2026-12-14-long-sections.md).

**Earlier on 2026-12-14, Keep without a connection:** the backend and the Vercel frontend `dpl_Gm7C5htqes3ngMzSA1YPywjNxCuP` both ran `5eecb2c9` (#145), live from 17:13:36 UTC. The snapshot before that backend update is `marginalia-before-keep-offline.zip`. To roll back, promote `dpl_4MbYTAjBYKCxd636benqMrAr8Km3` and leave the backend as it is. See [the release](releases/2026-12-14-keep-offline.md).

**Earlier on 2026-12-14, More margin notes in long texts:** the backend and the Vercel frontend `dpl_4MbYTAjBYKCxd636benqMrAr8Km3` both ran `73d706c1` (#144), live from 16:56:24 UTC. The snapshot before that backend update is `marginalia-before-more-notes-long-texts.zip`. To roll back, promote `dpl_CSASJzZ8QtZujQ6eonhF2oTieimc`. The backend can stay, because the older website does not send the new optional argument. See [the release](releases/2026-12-14-more-notes-long-texts.md).

**Earlier on 2026-12-14, shared library, More margin notes, Copy and note stepping:** the backend and the Vercel frontend `dpl_CSASJzZ8QtZujQ6eonhF2oTieimc` both ran `99205fbf` (#142, which includes #140), live from 15:36:51 UTC. The snapshot before that backend update is `marginalia-before-shared-library.zip`. `sharedTextBackfill:run` ran once after the update and does not need another run. To roll back, promote `dpl_34FSDmZKQkRa33GmZGdP6LwjQ49r` and leave the backend as it is. See [the release](releases/2026-12-14-shared-library.md).

**Earlier on 2026-12-14, keep a margin note:** the backend and the Vercel frontend `dpl_34FSDmZKQkRa33GmZGdP6LwjQ49r` both ran `d98b22a1` (#139), live from 12:50:08 UTC. The snapshot before that backend update is `marginalia-before-keep-margin-note.zip`. The frontend before it was `dpl_7j9dEyWKXqjahbQmUsLBSFa34L58`. See [the release](releases/2026-12-14-keep-margin-note.md).

**Earlier on 2026-12-14, lint clean-up:** the Vercel frontend `dpl_7j9dEyWKXqjahbQmUsLBSFa34L58` ran `38595b62` (#136), live from 11:47:37 UTC. It was a website-only change with no change in behaviour. The frontend before it was `dpl_Gj7pzUL4jaisTDQbxMqVrAFREEW6`.

**Earlier on 2026-12-14, shared sign-in sentence:** the Vercel frontend `dpl_Gj7pzUL4jaisTDQbxMqVrAFREEW6` ran `1546256d` (#134), live from 11:15:11 UTC. It was a website-only change with no change in behaviour. The frontend before it was `dpl_6y96LBdkER58rZMqMyg6WjuQjMqZ`.

**Earlier on 2026-12-14, outbox refusal codes:** the backend and the Vercel frontend `dpl_6y96LBdkER58rZMqMyg6WjuQjMqZ` both ran `a471db79` (#132). The snapshot before that backend update is `marginalia-before-outbox-refusal-codes.zip`. See [the release](releases/2026-12-14-outbox-refusal-codes.md).

**Earlier on 2026-12-14, offline copy gaps:** the backend and the Vercel frontend `dpl_8rUL6SNcvMBTaouRGugW4uFuuYKd` both ran `d33b649e` (#129). The snapshot before that backend update is `marginalia-before-offline-gaps.zip`. See [the release](releases/2026-12-14-offline-copy-gaps.md).

**Earlier on 2026-12-14, offline reading:** the backend and the Vercel frontend `dpl_2ddNBsvrVqhvwiNFLh7fgN6Qkise` both ran `4fd4eed5` (#127, which includes #126). The snapshot before that backend update is `marginalia-before-offline-reading.zip`. See [the release](releases/2026-12-14-offline-reading.md), which also records 24 seconds of failed sign-in. Releases between 2026-10-29 and this one are not recorded here.

**2026-10-29 topic text-match first card:** the backend and the Vercel frontend `dpl_AfKTmZHwj33QF2ygw8t8q3LHdau7` both run `8d02cce`, the Deep Study release below plus #82. The snapshot before that backend update is `marginalia-before-main-781ff29.zip`. See [the release](releases/2026-10-29-topic-text-first-card.md), which also records a wrong website served from 17:53 to 17:57.

**2026-10-29 Deep study quality:** backend `stoic-hare-718` and frontend `dpl_CKLTAKHC65y9HrKHYyyNbrx9KEAM` run merged source `cec94f5` (#81). The live owner-contract study/follow-up and supplemental-source readback passed on Gemini 3.8 Flash. Signed-in Dia checks passed saved-study reopening, supplemental citations after reload and Stop during refresh. A blinded quality comparison remains unverified. See [the release](releases/2026-10-29-deep-study-quality.md).

The established reader is **https://reader.bhekani.com**, hosted in Vercel's `planetaryescape` scope. At the time of this documentation pass, its frontend points at the Convex **development** deployment `stoic-hare-718` in `eu-west-1`. Local development has used that same backend.

Treat it as live: `convex dev --once` uploads changes to the real reader's backend, and local mutations affect real notes. Moving to a separate production deployment requires a planned data migration, backup and coordinated web URL change; it is not accomplished by blindly running `convex deploy`.

Verify the actual web environment and Convex dashboard before deploying. This record describes the observed setup, not a guarantee it remains unchanged.

The deployed baseline before Deep Study is commit `82a4a8d5fdcbb990ff37e77600968be7c25971b3` (tree `c5d87315ca85f4ab12b72ea5b973f5a946e5ac9c`): backend `stoic-hare-718` and Vercel frontend deployment `dpl_7DwA9HyVpZpSTREZoYM1N1f3dgbJ`, aliased to the reader domain on 2026-10-26. See the [Scripture margins release](releases/2026-10-26-scripture-margins.md).

**2026-10-29 Listen rung 2, exact feed counts and upload binding:** the backend and the Vercel frontend `dpl_AyB3AmsDnhK5bFfLBagPqT2B6Eeq` both run `e70e7b0` (#76–#79). The snapshot before that backend update is `marginalia-before-release-2026-10-29b.zip`. See [the release](releases/2026-10-29-listen-rung-2-and-fixes.md).

**Earlier on 2026-10-29, kept answers and stale tabs:** the backend and the Vercel frontend `dpl_DXgKAtAteDA41fukDtukd85fDTRN` both ran `25aba24`, which adds kept answers reopening on the selected words (#73) and refusing a stale tab's follow-up (#74). The snapshot before that backend update is `marginalia-before-release-2026-10-29.zip`. See [the release](releases/2026-10-29-kept-answers-and-stale-tabs.md).

**Earlier, 2026-10-28 Listen keyboard controls and voice choice:** the backend and the Vercel frontend `dpl_4qAfVwN5oH1Yc1GaBBqNr3UA8yTb` both ran `6462ce4`, which adds Listen's keyboard and media-key controls (#70) and choosing a Kokoro voice (#71). The snapshot before that backend update is `marginalia-before-voice-choice.zip`. See [the release](releases/2026-10-28-listen-keys-and-voice-choice.md), including the live check still to run.

**Earlier on 2026-10-28, Listen natural voice and follow-ups:** the backend ran `0816ca1` on `stoic-hare-718`. The Vercel frontend `dpl_BXu56huMSRxk9kbSxTgDGogzoZXD` ran `5a3c2bd`, which adds keyboard passage actions and verse-by-verse j/k (#67) to `0816ca1`. That commit adds the always-visible reader bar (#63), reasoning headroom so Explain isn't cut short (#64) and clip requests that no longer trigger the leave-site prompt (#65). The snapshot before #64 is `marginalia-before-explain-headroom.zip` (timestamp `1793192925705630616`). See the [Listen release](releases/2026-10-28-listen-natural-voice.md) for the snapshots, rollback target and what the live smoke did and didn't verify.

Deploy Deep Study backend-first, then the matching frontend. Verify selection → Deep study → evidence → Keep → reopen → ordinary reading and finish in a signed-in reader session. Use a compatible API deep model; the ChatGPT-plan adapter cannot enforce the study output cap. Do not describe component fixtures or automated checks as proof of this live journey.

If a study fails, inspect Convex logs for `scripture_study_failed` before retrying. The event identifies the run, model and failed phase (`setup`, `retrieval`, `generation` or `publication`), with an allowlisted error type, HTTP status and fixed diagnostic signals and parameter names. Nested provider errors are classified internally; their messages, prompts, evidence text, headers and credentials are not logged. An explicit Retry is a new bounded request and may incur provider cost.

Study validates drafts before publication and feeds fixed, finding-specific errors into a bounded correction attempt. The application owns the combined two-dispatch budget; SDK parse retries are disabled inside each individual Study dispatch. Publication still validates independently. A run with no verifiable findings after correction fails with `findings_not_verified`; verified subsets disclose omissions. New run metadata includes `generation` and `contextSummary`, with model-attempt counts, chapter coverage and saved-note counts. Note prose is sent only as untrusted personal context: it is excluded from logs, shared caches, evidence records and metadata responses. This changes the Study policy version, not existing completed results; replay never starts a replacement run. If Retry reports a changed model policy for an older run, reselect the passage and start a new Study; its old result remains in history.

**2026-10-27 Deep study verification:** backend commit `490ad6b26f47270d273e2db27ab6f300f91f74f6` fixes Google's rejection of nested `maxItems` bounds in the Study response grammar. A production-SDK differential reproduced HTTP 400 with the original grammar and succeeded when only `maxItems` was omitted. The Gemini wire adapter omits those bounds while the SDK, generation helper and publication still enforce the full local schema. Other providers and AI tasks are unchanged.

The signed-in Dia journey completed for Psalms 23:4–6: three findings published, Aquifer and WEB evidence expanded, John 10:11 was kept with provenance, and the result reopened without creating another run. The kept passage opened from Saved as ordinary reading and finished successfully. Desktop split view and a narrow full-screen pane retained 24 px body text. The narrow check used a resized desktop browser, not a physical phone. No original Note draft was reloaded or discarded.

The earlier 2026-10-16 release at commit `fae6801` followed a snapshot export and added feed-removal choices, including deleting removed articles from Readwise Reader; its earlier backend update from `bb7790c` stopped broken emoji from stalling imports. Before that, the 2026-10-15 release at `d95edca` moved Vercel functions to `dub1` beside Convex, and the 2026-10-16 backend update from `fbd775e` limited a new feed to its three newest posts from the prior month. The owner's 19 Readwise Reader RSS subscriptions were added directly, importing only posts published after 2026-10-16 01:03. Those releases stopped suggesting read articles, allowed Up next rows to be archived and finished articles to be marked unread, and carried over Reader archives. Earlier releases added personal API tokens and the [API for other apps](api.md), statistics/mobile/auth, the [search rejection and iPhone feedback fixes](verification.md#search-rejections-and-iphone-feedback), the [summary and mobile collision fixes](verification.md#summary-credit-reservation-and-mobile-collisions), and the [docked mobile Ask correction](verification.md#docked-mobile-ask-correction). The shared backend has the matching owner authentication component and retains paced Reader backfill. See [auth rollout verification](verification.md#owner-authentication-rollout). Backfill runs without keeping a browser or local frontend open.

## Deploy

First, select the intended deployment and take a backup using the Convex dashboard/export tools. Then verify locally:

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

For the **existing reader**, that command targets a different deployment from the one currently used by the web app. Only after verifying the CLI points at `stoic-hare-718` and acknowledging this is a live backend update, use:

```bash
cd packages/backend
bunx convex dev --once
```

Set `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CONVEX_SITE_URL` in Vercel to the chosen backend URLs. Never include backend provider keys in Vercel public variables. The commands below name the existing reader's Vercel project and scope. For a new installation, replace both with your own in every command. From the repository root:

```bash
vercel link --yes --project marginalia --scope planetaryescape
vercel pull --yes --environment=production --scope planetaryescape
grep -E '^NEXT_PUBLIC_[A-Z_]+=.*\[SENSITIVE\]' .vercel/.env.production.local
```

Vercel hides sensitive variables from `vercel pull` and writes `[SENSITIVE]` in their place. A build accepts that text as the value of a public variable without an error. A server-only secret can stay hidden, because the build does not read it, so the `grep` looks only at `NEXT_PUBLIC_` variables. It must find nothing. The existing reader's two Convex addresses are saved as readable variables since 2026-12-14. If the `grep` finds a variable, save it again in Vercel as a readable one (`vercel env add <name> production --no-sensitive --force`) and pull again. A variable that is already set in the shell replaces the pulled value, so the build command removes both Convex URLs from its environment. Build, then check the output:

```bash
env -u NEXT_PUBLIC_CONVEX_URL -u NEXT_PUBLIC_CONVEX_SITE_URL vercel build --yes --prod
grep -rlF '[SENSITIVE]' .vercel/output
grep -rhoE 'https://[a-z0-9.-]+\.convex\.(cloud|site)' .vercel/output | sort -u
```

The first `grep` must find nothing. The second must list the chosen backend's `.convex.cloud` and `.convex.site` addresses. The only other address is `happy-otter-123`, an example inside the Convex library. Then upload without moving the reader domain:

```bash
vercel deploy --prebuilt --prod --skip-domain --yes --scope planetaryescape
vercel curl /api/auth/get-session --deployment <new-url> -- -s -i
```

The auth request must return 200. Only then move the reader domain:

```bash
vercel promote <new-url> --yes --scope planetaryescape
```

`vercel link` and `vercel pull` can change `.gitignore`; discard that change. These commands upload and change the public app. `vercel.json` installs with Bun, builds `apps/web` and serves `apps/web/.next`. `.vercelignore` keeps local caches, dependencies and populated env files out of uploads; inspect inputs with `vercel deploy --dry --format=json` if an upload is unexpectedly large. Turbo's build outputs exclude the running dev server's `.next/dev` cache.

After deploy, verify the reader domain, not just the generated deployment URL:

1. Navigate through every main destination; header, palette and mobile active-route indicator remain stable.
2. Open the desk's search with `/`; arrow navigation, Enter and Escape work.
3. Read an existing article; annotations, settings and source links appear.
4. Check Notes and saved activity without changing real content. Test writes only in isolated fixtures or a separate deployment.
5. Check browser errors, overflow at mobile width and selected light/dark themes.
6. Check `/manifest.webmanifest`, `/sw.js` and install icons; launch from a phone's home screen and confirm the worker's offline fallback. Follow [the PWA verification steps](mobile-and-pwa.md#verify-a-deployed-pwa).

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
agent-work run -- bun run --cwd packages/backend test convex/noProviderReading.test.ts convex/readableQueueMigration.test.ts convex/readableCandidates.test.ts convex/readableQueueBudget.test.ts --maxWorkers=3
```

The fixtures cover the no-key import-to-reader journey, tenant isolation, more than 1,000 existing counted rows, interrupted scans, contribution changes, rollback generations, and native read/write limits. They use no live library, credential or provider requests.

## Catching up after a key is saved

Without a usable key, marginalia are skipped (`annotationStatus: "skipped"`, `skipReason: "no_provider"`) and articles, notes, highlights, Ask threads and impressions are saved without embeddings. Saving a provider key starts a catch-up for that reader's library only (`convex/catchUp.ts`): first embeddings, when the key can embed (OpenAI or OpenRouter), then marginalia for the articles skipped for lack of a key.

- It queues at most 10 jobs per batch, 3 seconds apart, and waits 45 seconds between batches. Each reader may run at most 30 batches an hour (`catchUp` in `limits.ts`); after that it waits ten minutes and tries again.
- One run per library: saving keys again while it runs doesn't start another. Adding an embedding key to a text-only one restarts the scan so the embeddings are included.
- Each item is tried once per run. It stops when nothing is left, or when the reader is disabled or being deleted. Your account → AI providers shows a status line while it runs.
- Articles skipped before skip reasons were recorded aren't included. Open them and use **Re-annotate**.
- `actions/embedReaderActivity:backfill` takes a `userId` and embeds only that library's highlights and threads, for running by hand.

## ChatGPT plan

On iPhone and iPad, open **Settings → Continue with ChatGPT**. Each reader connects on each device. The [native client](../apps/ios/Desk/PlanSession.swift) opens the system browser, checks the reply and stores the connection in that device’s Keychain. Questions go directly to OpenAI. No change to the hosted server enables this path.

- **Auto** prefers GPT-6.3 Astra when the account lists it. The reader can choose a specific model or connect another account. **Use plan for margin suggestions** needs separate permission.
- At a usage limit, the app pauses the plan. Check [usage](https://chatgpt.com/settings/usage) before choosing **Try again**. A supported question can fall back to the device. To use paid keys instead, choose **Other reading services**.
- **Disconnect ChatGPT** signs out here. If the service cannot confirm the change, disconnect Marginalia in ChatGPT settings too. Reading voice, embedding and web search services need their own connections.

The [open-source integration](https://developers.openai.com/siwc/token-sharing-open-source) is for a reader’s own device. Follow [OpenAI’s terms](https://openai.com/policies/sign-in-with-chatgpt-terms/). The web [connection check](../packages/backend/convex/lib/providers.ts) requires a local Convex URL, even for the owner. A hosted deployment cannot turn this on with an environment variable. See the [hosted application](issues/chatgpt-plan-approval.md).

For loopback development, the server path requires `CHATGPT_PLAN_ENABLED=true` and `PROVIDER_KEYS_ENCRYPTION_KEY`. Changing the encryption key requires reconnecting. Only a registered browser client can use `CHATGPT_CLIENT_ID` with an HTTPS `CHATGPT_REDIRECT_URI` ending in `/api/chatgpt/callback`. Use `CHATGPT_CLIENT_SECRET` only for a confidential client. The legacy owner test path takes `CHATGPT_HOST_ID` in the form `urn:uuid:<lowercase UUIDv4>`. The native app uses neither path.

## Troubleshooting

| Symptom | Check / action |
| --- | --- |
| App fails before loading | Confirm the `.convex.cloud` URL in `apps/web/.env.local`; restart Next after changing it |
| Reader says "Your reader isn't available right now" | Opening waited 30 seconds for the session, the reader record or owner setup. Open the browser console for one `Marginalia startup unavailable` entry per waiting phase (`session`, `reader` or `onboarding`) with connection counts only. Then check the Convex dashboard for deployment health and usage; the app cannot see why the library is unreachable. See [startup availability](limitations.md#startup-availability) |
| Queries work but AI HTTP calls fail | Confirm the `.convex.site` URL and deployment-side provider key; inspect Convex action logs |
| No annotation output | Check extraction and annotation status; inspect model errors/quota before manually retrying one article |
| Answer stops mid-stream | Retry; do not treat the incomplete answer as finished. Check provider/network logs |
| Note says it was not saved | Keep the editor open, restore connectivity and Retry before navigating away |
| Readwise sync completed but Up next is empty | Confirm extraction has saved text and the article is unfinished. `skipped/no_provider` is readable; deploy the eligibility repair rather than replacing the token or reimporting. If time counts are unavailable, check the readable queue migration and resume its queue job |
| Reader card disconnected | Connect a Readwise token from the Sources page; it's stored encrypted per reader |
| Vault request returns 401 | The local and deployment vault keys must match |
| Vault run exits non-zero | Old file index is preserved for failed replacements; resolve the error and rerun the same vault |
| Route typecheck refers to an old path | `bun run typecheck` regenerates Next route types before checking |
| Passkey sign-in fails on a Vercel alias | Open `https://reader.bhekani.com` and confirm the browser address changed there before signing in. Passkeys are scoped to the current origin; the established alias redirects page URLs before the app requests a credential. |
| `::highlight` build warnings | Known Turbopack CSS parser warning for valid Custom Highlight API selectors; verify the actual marks in the browser |

Logs may contain article titles, URLs and provider error bodies. Do not paste credentials or private passages into public issue reports.
