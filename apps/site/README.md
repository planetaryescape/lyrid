# Lyrid website

A static page in HTML, CSS and a little TypeScript. The main content works without JavaScript.

```bash
bun run --cwd apps/site dev
bun run --cwd apps/site build
```

The build goes to `apps/site/dist`.

## Change the articles in the pile

**Read now** opens a public Lyrid share link. The source holds ten links.

1. In Lyrid, open an article that you wrote or may republish. Choose **More actions → Share article… → Without your notes**. Turn on **I wrote this, or I have permission to republish it**, or the link shows only the opening.
2. Add the title, the reading time and the last part of the link (after `/shared/`) to `pile` in `main.ts`.
3. The first article for each time is also in `index.html`, for visitors without JavaScript. Change both files.
4. Open the link signed out, then release the website.

The buttons depend on settings in the Lyrid account that made the links, and Lyrid does not know that the website uses them. A button breaks when someone chooses **Turn link off**, deletes the article or takes the page down. A new link has a new address, so it needs a new release. If someone turns off the full text, the address stays the same but the page shows only the opening.

## Release the website

A merge does not publish the page. It is on Cloudflare Pages, and you upload each release from a clean checkout of `main`.

1. Check that a stranger can sign up at reader.bhekani.com, and that the repository explains how to host Lyrid.
2. Build with the public address. The build then adds the canonical link and the share image. Without `SITE_URL`, the page has neither.

   ```bash
   cd apps/site
   SITE_URL=https://lyrid.planetaryescape.xyz bun run build
   grep -c 'rel="canonical"' dist/index.html
   ```

   The `grep` must print `1`.
3. Sign in with `bunx wrangler login`, then upload `dist`. Replace `your-project` with the Pages project name. `--branch main` makes it the public release. Any other branch name makes a preview. If you have more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` first.

   ```bash
   bunx wrangler pages deploy dist --project-name your-project --branch main
   ```
4. Open the public address, signed out. Pick each time and choose **Read now**, then **Another** and **Read now** again. Every article must open in Lyrid with its full text. Repeat with reduced motion and at phone width.

To go back, open the project in the Cloudflare dashboard, find an earlier deployment and choose **Rollback to this deployment**.

Read [the design record](DESIGN.md) before you change how the page looks.
