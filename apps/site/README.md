# Lyrid website

A static page in HTML, CSS and a little TypeScript. The main content works without JavaScript.

```bash
bun run --cwd apps/site dev
bun run --cwd apps/site build
```

The build goes to `apps/site/dist`. Set `SITE_URL` to the public address when you build for release: `SITE_URL=https://lyrid.planetaryescape.xyz bun run build`. The build then adds the canonical link and the share image. Without it, the page has neither.

Before a release, check that a stranger can sign up at reader.bhekani.com and that the repository explains how to host Lyrid.

Read [the design record](DESIGN.md) before you change how the page looks.
