# Host Lyrid yourself

Lyrid has two parts. The backend runs on [Convex](https://www.convex.dev/) and holds the accounts, library and files. The web app is a Next.js site that talks to it. You can try both on one computer without an account anywhere.

## What you need and what costs money

| Need | For | Cost |
| --- | --- | --- |
| [Bun](https://bun.sh/) 1.3.4 or newer and Node.js 24 or newer | Installing and running the code | Free |
| A Convex account | A backend that other devices can reach | Has a free plan. Use above it costs money. Check [Convex pricing](https://www.convex.dev/pricing) |
| A web host: Vercel, or Cloudflare with a domain on Cloudflare | A web app that other devices can reach | Both have free plans with limits. Check [Vercel](https://vercel.com/pricing) or [Cloudflare](https://www.cloudflare.com/plans/developer-platform/) |
| Your own domain | A short address. Cloudflare hosting needs one. Vercel gives you an address | Yearly fee |
| An OpenRouter, OpenAI or Anthropic key | Margin notes, answers and search by meaning. Each reader adds their own | The provider charges the owner of the key |
| A voice service key | Online voices. Device voices work without one | The provider charges the owner of the key |
| Readwise, Instapaper or YouVersion access | Those integrations only | Depends on the service |

Reading, notes, highlights, feeds and book imports work without any key. Lyrid sends no email, so you do not need an email service. Lyrid also cannot reset a password by email.

## Try it on one computer

This uses a local Convex backend, so it needs no account. Node.js, Bun, Git and OpenSSL must be installed.

1. Get the code and install it:

   ```bash
   git clone https://github.com/planetaryescape/lyrid.git
   cd lyrid
   bun install --frozen-lockfile
   ```

2. Start the backend and leave it running. The first start downloads the Convex server and writes `packages/backend/.env.local`. Wait for `Convex functions ready!`:

   ```bash
   cd packages/backend
   CONVEX_AGENT_MODE=anonymous bunx convex dev
   ```

3. In a second terminal, go to the `lyrid` folder and add the backend settings:

   ```bash
   cd packages/backend
   bunx convex env set SITE_URL http://localhost:3107
   bunx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
   bunx convex env set PROVIDER_KEYS_ENCRYPTION_KEY "$(openssl rand -base64 32)"
   cd ../..
   ```

4. Create `apps/web/.env.local`. The Convex addresses are in `packages/backend/.env.local`, where their names can start with `VITE_`. They are usually these:

   ```dotenv
   NEXT_PUBLIC_SITE_URL=http://localhost:3107
   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210
   NEXT_PUBLIC_CONVEX_SITE_URL=http://127.0.0.1:3211
   ```

5. Start the web app and leave it running. Use port 3107 or 3108, because sign-in trusts only those two local ports:

   ```bash
   cd apps/web
   bun run reader-assets
   bunx next dev --port 3107
   ```

6. In a third terminal, go to the `lyrid` folder and create the owner account:

   ```bash
   bun run setup:owner
   ```

   A browser page opens. Enter a name, an email address and a password of at least 12 characters. The link works once and expires after ten minutes. If it expires, run the command again.

You now have a private Lyrid at `http://localhost:3107`. Other devices cannot reach this copy.

## Put it online

You need a Convex account and a web host. The steps below use Convex production and Vercel.

1. In `packages/backend`, sign in and create a Convex project. If you tried Lyrid on this computer first, stop that backend. The command below replaces the local deployment in `.env.local`, and does not copy its data:

   ```bash
   bunx convex login
   bunx convex dev --once --configure new
   ```

2. Choose the web address that readers will use, such as `https://read.example.com`. Set it on the production deployment, with two new secrets:

   ```bash
   bunx convex env set --prod SITE_URL https://read.example.com
   bunx convex env set --prod BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
   bunx convex env set --prod PROVIDER_KEYS_ENCRYPTION_KEY "$(openssl rand -base64 32)"
   ```

   Keep a copy of both secrets in a password manager. If you change `PROVIDER_KEYS_ENCRYPTION_KEY`, every saved provider key stops working.

3. Deploy the backend:

   ```bash
   bunx convex deploy
   ```

4. Set these on the web host, then deploy the web app from the repository root. `vercel.json` holds the build settings. [Operations](operations.md#deploy) has the exact Vercel commands. [Cloudflare](operations.md#cloudflare-deployment) is the other supported host.

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_SITE_URL` | Your canonical HTTPS web address matching `SITE_URL`, used by `GET /api/mobile/config` |
   | `NEXT_PUBLIC_CONVEX_URL` | The production `.convex.cloud` address |
   | `NEXT_PUBLIC_CONVEX_SITE_URL` | The production `.convex.site` address |
   | `NEXT_PUBLIC_OPERATOR_NAME` | Your name or organisation |
   | `NEXT_PUBLIC_OPERATOR_EMAIL` | An address that readers can write to |

5. Point your domain at the web host. It must match `SITE_URL` exactly.

6. Create the owner account. Use the name of your production deployment from the Convex dashboard:

   ```bash
   bun run setup:owner --deployment your-production-deployment
   ```

Do this soon after the backend is online. Nobody can sign up before the owner exists, and only this command can create the owner.

## Decide who can sign up

After the owner account exists, anyone who can open the site can create an account. Each account has its own library, and your Convex and web hosting pay for its storage and traffic. To keep the site private, create the accounts you want, then close sign-up:

```bash
cd packages/backend
bunx convex env set --prod SIGN_UPS closed
```

For a local copy, leave out `--prod`. [Operations](operations.md#sign-up) lists the limits on new accounts.

## Before other people use it

- Read `/privacy` and `/terms` on your site. They describe the service at reader.bhekani.com, including its hosts. You are the operator of your copy, so change them in `apps/web/src/app` if your setup differs.
- Choose which outside services readers can connect. They are off for everyone except the owner until you [approve them](reading-services.md).
- Export your Convex data with file storage before each update. A rollback of the web app does not roll back the data.

## Connect the apps

- **iPhone and iPad:** choose **Sign in → Use your own server**, enter your address and sign in with a passkey or your email and password. The address must use HTTPS. Direct mobile clients read `GET /api/mobile/config` for the server's public auth and Convex origins (it returns `503` if `NEXT_PUBLIC_SITE_URL` or the Convex URLs are missing or unsafe) and check `GET /api/auth/ios-handoff/capabilities` for live browser passkey handoff support (`GET /api/mobile/config` leaves `browserPasskeySignIn` as `false` because Convex controls that toggle). If you compile your own iOS build with your server in Associated Domains, set `IOS_BROWSER_PASSKEY_HANDOFF=false` in Convex so other apps cannot invoke the custom-scheme browser passkey handoff on a domain that already uses native passkeys.
- **Chrome:** enter your address under **Reader address** in [Lyrid Capture](capture.md).

## Update

For a copy that is online:

```bash
git pull
bun install --frozen-lockfile
cd packages/backend
bunx convex deploy
```

Then deploy the web app again. Always update the backend first.

For a copy on one computer, stop both servers, then run `git pull` and `bun install --frozen-lockfile`. Start them again as in steps 2 and 5. The running backend loads the new code by itself.

## If something fails

| What you see | What to do |
| --- | --- |
| "Opening your reader" does not finish | Check the two `NEXT_PUBLIC_CONVEX_*` addresses, then restart or rebuild the web app |
| Sign-in fails with an origin error | Make sure that `SITE_URL` is the exact address in the browser, including the port |
| "Set SITE_URL to this reader's canonical origin first" | Set `SITE_URL` without a path. It must use HTTPS, except on this computer |
| "This reader isn't accepting new accounts" | Create the owner account first, or remove `SIGN_UPS` |

## What was tested

On 22 December 2026, the steps under **Try it on one computer** ran from a clean clone on macOS with a local backend and no service accounts. The owner setup, a second account and separate libraries worked. The steps under **Put it online** were not run from a clean clone.
