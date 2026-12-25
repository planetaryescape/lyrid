import type { NextConfig } from "next";

export function localBackendSources(
  urls: (string | undefined)[] = [
    process.env.NEXT_PUBLIC_CONVEX_URL,
    process.env.NEXT_PUBLIC_CONVEX_SITE_URL,
  ],
) {
  const hosts = urls.flatMap((value) => {
    const url = value && URL.canParse(value.trim()) && new URL(value.trim());
    return url &&
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname)
      ? [url.host]
      : [];
  });
  const http = hosts.map((host) => ` http://${host}`).join("");
  return { http, all: http + hosts.map((host) => ` ws://${host}`).join("") };
}

const local = localBackendSources();

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://cdn.youversion.com",
  `img-src 'self' https: data: blob:${local.http}`,
  "font-src 'self' data: https://cdn.youversion.com",
  `media-src 'self' https: blob: data:${local.http}`,
  `connect-src 'self' https: wss:${local.all}`,
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), fullscreen=(self), screen-wake-lock=(self)",
  },
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
];

const nextConfig: NextConfig = {
  turbopack: {},
  typescript: {
    ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "1",
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/phonon/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/offline-answers/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/.well-known/apple-app-site-association",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
  async redirects() {
    return [
      {
        source:
          "/:path((?!api(?:/|$)|_next(?:/|$)|\\.well-known(?:/|$)|.*\\.[^/]+$).*)",
        has: [{ type: "host", value: "marginalia-drab\\.vercel\\.app" }],
        destination: "https://reader.bhekani.com/:path",
        permanent: false,
      },
    ];
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
