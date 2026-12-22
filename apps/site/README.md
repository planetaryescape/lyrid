# Lyrid website

A static page in HTML, CSS and a little TypeScript. The main content works without JavaScript.

```bash
bun run --cwd apps/site dev
bun run --cwd apps/site build
```

The build goes to `apps/site/dist`.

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
4. Open the public address. Pick a time, then repeat with reduced motion and at phone width.

To go back, open the project in the Cloudflare dashboard, find an earlier deployment and choose **Rollback to this deployment**.

Read [the design record](DESIGN.md) before you change how the page looks.
