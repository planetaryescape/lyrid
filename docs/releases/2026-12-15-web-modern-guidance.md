# Web security headers, CSP, accessibility, and PWA pass

Released 2026-12-15 to https://reader.bhekani.com through [PR #170](https://github.com/planetaryescape/marginalia/pull/170) (`2a2e5e57`), [PR #171](https://github.com/planetaryescape/marginalia/pull/171) (`76b448fe`), and [PR #172](https://github.com/planetaryescape/marginalia/pull/172) (`8d73675c`), with the CSP architecture decision recorded in [PR #174](https://github.com/planetaryescape/marginalia/pull/174) (`26e11a93`). Vercel production deployment `dpl_krBWC4sRBrcoTTxjcmWgc1Kngtik` serves `8d73675c`. The Convex backend `stoic-hare-718` stayed on `1ec6b70` with no schema or data changes.

## What changed

- `apps/web/next.config.ts` sets `Content-Security-Policy`, `Strict-Transport-Security` (`max-age=63072000; includeSubDomains; preload`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, and `Cross-Origin-Resource-Policy: same-origin` (`cross-origin` on `/.well-known/apple-app-site-association`), removes wildcard `images.remotePatterns` (`images: { unoptimized: true }`), and adds immutable caching for `/offline-answers/:path*`.
- `apps/web/src/instrumentation-client.ts`, `apps/web/src/lib/zod-config.ts`, and `apps/web/src/lib/reading-list-worker.ts` call `z.config({ jitless: true })` before any schema constructs so Zod never probes `Function("")` under the CSP.
- `apps/web/src/lib/sanitize.ts`, `apps/web/src/lib/ios-reader.ts`, and `apps/web/src/lib/safe-url.ts` harden untrusted HTML sanitisation, prefer native `Element.prototype.setHTML` with a lazy fallback, and guard external link schemes. `apps/web/src/lib/reader-proxy.ts` enforces `Sec-Fetch-Site` and same-origin checks, streaming UTF-8 body byte caps, and `Cache-Control: no-store`; `apps/web/src/app/api/reader/extension-token/route.ts` requires `x-marginalia-extension: connect` and returns `Cache-Control: no-store` on every response.
- Standalone, legal, loading, and fallback views expose focusable `<main id="main-content" tabIndex={-1}>` landmarks; dialogs support light-dismiss (`closedby="any"`) and visible close controls; comboboxes handle IME composition safely; and touch targets, focus restoration, and native switch semantics follow WCAG 2.2 AA.
- Six-theme CSS adds explicit `color-scheme`, `--danger` contrast at 4.5:1 or higher (checked in `src/app/theme-contrast.test.ts`), `.reader-float` contrast tokens, `prefers-reduced-motion: reduce` parity, `@media (forced-colors: active)`, standard scrollbars with `@supports` fallback, 4-sided `env(safe-area-inset-*)`, and `dvh`/`svh` sizing.
- `apps/web/public/sw.js` enables Navigation Preload, caches `/offline-answers/*`, `/phonon/*`, `/_next/static/*`, and `/dictionary/english-2026.tsv.gz` cache-first, and serves `/icons/*` and `/manifest.webmanifest` stale-while-revalidate. `apps/web/public/favicon.ico` resolves the root favicon request with HTTP 200.

## Rollback

- Website-only release: promote the previous production deployment `dpl_Ah6hbmuiAuMqZEuLGAp5zQyR95un` to roll back `https://reader.bhekani.com`.
- No Convex backend changes shipped in this pass.

## Live checks

Run these checks against `https://reader.bhekani.com`:

```sh
curl -sI https://reader.bhekani.com/
curl -sI https://reader.bhekani.com/favicon.ico | head -n 1
curl -sI 'https://reader.bhekani.com/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75' | head -n 1
curl -sX POST -D - -o /dev/null https://reader.bhekani.com/api/reader/extension-token | grep -iE '^HTTP|^cache-control'
```

Observed results on `dpl_krBWC4sRBrcoTTxjcmWgc1Kngtik` (`8d73675c`):

- Mobile Lighthouse on `/` scored Accessibility 100, Best Practices 100, SEO 100, and Agentic Browsing 100 (45 passed, 0 failed) with 0 console messages and 0 Chrome DevTools issues.
- Mobile Lighthouse on `/privacy` scored Accessibility 100, Best Practices 100, SEO 100, and Agentic Browsing 100 (48 passed, 0 failed) with 0 console messages and 0 Chrome DevTools issues.
- 4x CPU Fast 4G trace on `/` measured 799 ms LCP (172 ms TTFB) and 0.00 CLS.
- `/`, `/privacy`, `/terms`, `/support`, `/favicon.ico`, and `/.well-known/apple-app-site-association` returned HTTP 200; `/_next/image?url=...` returned HTTP 404; `POST /api/reader/extension-token` returned `cache-control: no-store`.
- Deterministic Modern Web Guidance scan on `apps/web` (331 files) found 0 real issues (2 third-party API-key inputs excluded per rubric).
- Not checked live in this pass: signed-in passkey flows, physical-device PWA install prompts, and Chrome built-in AI runtime execution.
