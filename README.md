# Lyrid

A personal reading desk with contextual margin notes, notes and a searchable library. See what it does at [lyrid.planetaryescape.xyz](https://lyrid.planetaryescape.xyz).

Choose a reading window, continue an article, or find something by asking for it. While reading, explain a passage, follow connections to your notes, save highlights, or record what stayed with you. RSS, pasted links, optional Readwise Reader sync and articles sent from other apps feed the same library. The website keeps your unread library on each device, so you can [read and annotate without a connection](docs/mobile-and-pwa.md#read-and-write-offline).

Each reader signs in with a passkey or password and sees only their own library.

## Sign up, or host it yourself

- **Sign up** at [reader.bhekani.com](https://reader.bhekani.com). Choose **Create an account**. It is free, and you do not need an invitation.
- **Host it yourself** from this repository. You keep the database, the files and the accounts. The [self-hosting guide](docs/self-hosting.md) lists the accounts you need and what can cost money.

## Connect to your own server

Use the web address of your Lyrid installation, for example `https://read.example.org`. Each server has its own accounts, library and notes.

- **Web** — Open that address directly or choose **Use another server** on the sign-in screen or in **Settings → Account**. Your browser opens the server in this tab. Sign in there and bookmark the address.
- **Chrome** — Sign in on your server, then open [Lyrid Capture](docs/capture.md). Enter the same address under **Reader address** and choose **Connect**. If you’re already connected, finish pending saves and choose **Change server**.
- **iPhone and iPad** — Open **Sign in**, choose **Use your own server** and enter the address. Sign in with your passkey (using the server's sign-in sheet) or your email and password.

If you run the server, follow the [self-hosting guide](docs/self-hosting.md) first.

## Run locally

Use Bun 1.3.4 or newer, Node.js 24+ for Portless, and a Convex account. [Portless](https://github.com/vercel-labs/portless) is pinned as a web dev dependency and installed by Bun; no global installation is needed. Start from a checkout of this repo:

```bash
bun install --frozen-lockfile
bun run --cwd packages/backend dev
```

The Convex CLI creates or selects a development deployment and writes `packages/backend/.env.local`. Leave it running. In another terminal, create the web config:

```bash
cp apps/web/.env.example apps/web/.env.local
```

Replace both example URLs with `CONVEX_URL` and `CONVEX_SITE_URL` from your backend's `.env.local`. Never copy the existing personal deployment into a new installation. Then start the web app:

```bash
bun run --cwd apps/web dev
```

On first run, Portless may ask for administrator approval to trust its local HTTPS certificate and bind port 443. Approve these prompts on your development machine. If certificate trust was skipped, run `bun run --cwd apps/web portless trust`.

Open **https://lyrid.localhost**. Set `SITE_URL=https://lyrid.localhost` on your isolated Convex deployment so sign-in trusts the Portless origin. The existing numbered localhost origins remain supported; the Portless-assigned loopback port of the web dev server is not the browser origin. Add an RSS feed in **Sources**, or paste an article URL into the desk's search. For AI annotations and search, set `PROVIDER_KEYS_ENCRYPTION_KEY` on your Convex deployment and add your own provider key in **Settings → AI and voices**; see [setup](docs/development.md#enable-ai). Ordinary library data lives in Convex, not in the web process.

To create the first owner, run `bun run setup:owner` from the checkout. It uses the deployment configured in `packages/backend/.env.local`; pass `--deployment deployment-name` to select another explicitly. The command opens a short-lived setup handoff without printing the setup token. Create your owner account, optionally add a passkey, then choose how to start your library. An existing owner is sent to sign-in and `/setup` instead, without resetting their account. See [first owner setup](docs/operations.md#first-owner-setup).

## Check a change

```bash
bun run check
bun run build
```

`check` runs formatting/lint checks, TypeScript and every package's tests. Building the web app requires its public Convex URL configuration. Tests use fixtures and mocked requests rather than your live library or paid model calls.

## Documentation

- [Host Lyrid yourself](docs/self-hosting.md)
- [Set up integrations and development](docs/development.md)
- [Send articles in from other apps](docs/api.md)
- [Save pages, highlights and PDFs from Chromium](docs/capture.md)
- [Import an Apple Books EPUB, highlights and notes](docs/apple-books-import.md)
- [Use the reader and keyboard shortcuts](docs/reader-guide.md)
- [Connect a model, a voice or another reader](docs/reading-services.md)
- [Check what still blocks App Store review](docs/app-store-review.md)
- [Use your phone, install the PWA and read offline in the browser](docs/mobile-and-pwa.md)
- [Read and listen offline with the native iOS app](apps/ios/README.md)
- [Understand the architecture](ARCHITECTURE.md)
- [Product boundaries](PRODUCT.md) and [recorded decisions](docs/decisions.md)
- [Web design conventions](apps/web/DESIGN.md)
- [Change or release the public website](apps/site/README.md)
- [Deploy, verify and troubleshoot](docs/operations.md)
- [Remaining limitations](docs/limitations.md)

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
