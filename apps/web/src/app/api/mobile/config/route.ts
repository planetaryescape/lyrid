const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const ORIGIN_SYNTAX = /^https?:\/\/[^\s\\/?#@%]+\/?$/i;
const IPV4_MAPPED_LOOPBACK = /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/u;
const MAX_URL_LENGTH = 2048;
const CONVEX_CLOUD_SUFFIX = ".convex.cloud";
const CONVEX_SITE_SUFFIX = ".convex.site";

function isStrictLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
  );
}

function isLoopbackSiteHost(hostname: string): boolean {
  return isStrictLoopbackHost(hostname) || hostname.endsWith(".localhost");
}

function parseOriginUrl(raw: string, allowConvexHosts: boolean): URL | null {
  const text = raw.trim();
  if (
    text.length > MAX_URL_LENGTH ||
    !ORIGIN_SYNTAX.test(text) ||
    text.replace(/\/$/, "").endsWith(":")
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (
    url.port === "0" ||
    url.hostname.includes("*") ||
    url.hostname.startsWith(".") ||
    url.hostname.endsWith(".") ||
    url.hostname.includes("..") ||
    (url.protocol === "http:" && !isStrictLoopbackHost(url.hostname))
  ) {
    return null;
  }
  if (
    !allowConvexHosts &&
    (url.hostname.endsWith(CONVEX_CLOUD_SUFFIX) ||
      url.hostname.endsWith(CONVEX_SITE_SUFFIX))
  ) {
    return null;
  }
  return url;
}

function parseBackendOrigin(siteHost: string, raw: string): URL | null {
  const url = parseOriginUrl(raw, true);
  if (url === null) return null;
  if (
    !isLoopbackSiteHost(siteHost) &&
    (url.protocol !== "https:" ||
      isLoopbackSiteHost(url.hostname) ||
      url.hostname.startsWith("127.") ||
      IPV4_MAPPED_LOOPBACK.test(url.hostname))
  ) {
    return null;
  }
  return url;
}

function resolveMobileConfig() {
  const siteUrl = parseOriginUrl(process.env.NEXT_PUBLIC_SITE_URL ?? "", false);
  if (siteUrl === null) return null;

  const convexUrl = parseBackendOrigin(
    siteUrl.hostname,
    process.env.NEXT_PUBLIC_CONVEX_URL ?? "",
  );
  if (convexUrl === null) return null;

  const rawConvexSiteUrl = (
    process.env.NEXT_PUBLIC_CONVEX_SITE_URL ?? ""
  ).trim();
  let convexSiteOrigin: string | null = null;
  if (rawConvexSiteUrl.length > 0) {
    convexSiteOrigin =
      parseBackendOrigin(siteUrl.hostname, rawConvexSiteUrl)?.origin ?? null;
  } else if (
    convexUrl.protocol === "https:" &&
    convexUrl.hostname.endsWith(CONVEX_CLOUD_SUFFIX)
  ) {
    const port = convexUrl.port ? `:${convexUrl.port}` : "";
    convexSiteOrigin = `https://${convexUrl.hostname.slice(0, -CONVEX_CLOUD_SUFFIX.length)}${CONVEX_SITE_SUFFIX}${port}`;
  }
  if (convexSiteOrigin === null) return null;

  return {
    version: 1 as const,
    authBaseUrl: `${siteUrl.origin}/api/auth`,
    convexUrl: convexUrl.origin,
    convexSiteUrl: convexSiteOrigin,
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      // Convex owns IOS_BROWSER_PASSKEY_HANDOFF at runtime; clients probe
      // GET <authBaseUrl>/ios-handoff/capabilities as the authoritative check.
      browserPasskeySignIn: false,
      convexJwt: true,
      mobileProtocolVersions: [1] as const,
    },
  };
}

/** Forces dynamic execution so discovery reflects runtime configuration. */
export const dynamic = "force-dynamic";

/**
 * Serves read-only v1 mobile discovery configuration from public trusted app
 * configuration without inspecting request host, forwarded, or credential
 * headers.
 */
export function GET(): Response {
  const config = resolveMobileConfig();
  if (config === null) {
    return Response.json(
      { code: "unavailable", error: "Mobile configuration unavailable." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  return Response.json(config, { status: 200, headers: NO_STORE_HEADERS });
}
