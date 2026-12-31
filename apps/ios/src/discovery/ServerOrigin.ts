import { Effect, Option, Schema } from "effect";

const ORIGIN_SYNTAX = /^https?:\/\/[^\s\\/?#@%]+\/?$/i;
const PATH_SYNTAX = /^\/[^\s\\?#@%*]+$/;
const MAX_URL_LENGTH = 2048;
const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;
const MAPPED_IPV6_LOOPBACK = /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/;

function isStrictLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
  );
}

function isLoopbackHost(hostname: string): boolean {
  return (
    isStrictLoopbackHost(hostname) ||
    hostname.endsWith(".localhost") ||
    IPV4_LOOPBACK.test(hostname) ||
    MAPPED_IPV6_LOOPBACK.test(hostname)
  );
}

function parseOriginUrl(raw: string, allowConvexHosts: boolean): URL | null {
  const text = raw.trim();
  if (
    text.length === 0 ||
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
  const host = url.hostname;
  if (
    url.port === "0" ||
    host.includes("*") ||
    host.startsWith(".") ||
    host.endsWith(".") ||
    host.includes("..") ||
    (url.protocol === "http:" && !isStrictLoopbackHost(host))
  ) {
    return null;
  }
  if (
    !allowConvexHosts &&
    (host.endsWith(".convex.cloud") || host.endsWith(".convex.site"))
  ) {
    return null;
  }
  return url;
}

function normalizeAuthBaseUrl(raw: string): string | null {
  const text = raw.trim();
  const schemeEnd = text.indexOf("://");
  if (text.length === 0 || text.length > MAX_URL_LENGTH || schemeEnd < 0) {
    return null;
  }
  const pathStart = text.indexOf("/", schemeEnd + 3);
  if (pathStart < 0) return null;
  const originUrl = parseOriginUrl(text.slice(0, pathStart), false);
  const rawPath = text.slice(pathStart);
  if (
    originUrl === null ||
    !PATH_SYNTAX.test(rawPath) ||
    rawPath.includes("//")
  ) {
    return null;
  }
  const segments = rawPath.split("/").filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  return `${originUrl.origin}/${segments.join("/")}`;
}

/**
 * Typed failure returned when a server origin or entered address violates
 * Lyrid's origin policy. Never includes raw user input.
 */
export class InvalidServerOrigin extends Schema.TaggedError<
  InvalidServerOrigin,
  { readonly brand: unique symbol }
>()("Discovery.InvalidServerOrigin", {}) {}

/** Branded canonical Lyrid reader server origin. */
export const ServerOrigin = Schema.String.check(
  Schema.makeFilter((value) => parseOriginUrl(value, false)?.origin === value, {
    identifier: "ServerOrigin",
  }),
).pipe(Schema.brand("ServerOrigin"));

/** Canonical validated Lyrid server origin. */
export type ServerOrigin = typeof ServerOrigin.Type;

/** Branded canonical authentication base URL (origin plus non-empty base path). */
export const AuthBaseUrl = Schema.String.check(
  Schema.makeFilter((value) => normalizeAuthBaseUrl(value) === value, {
    identifier: "AuthBaseUrl",
  }),
).pipe(Schema.brand("AuthBaseUrl"));

/** Canonical validated authentication base URL. */
export type AuthBaseUrl = typeof AuthBaseUrl.Type;

/** Branded canonical backend deployment origin (`convexUrl` or `convexSiteUrl`). */
export const BackendOrigin = Schema.String.check(
  Schema.makeFilter((value) => parseOriginUrl(value, true)?.origin === value, {
    identifier: "BackendOrigin",
  }),
).pipe(Schema.brand("BackendOrigin"));

/** Canonical validated backend origin. */
export type BackendOrigin = typeof BackendOrigin.Type;

/** Default hosted Lyrid server origin matching Swift `ReaderServer.hosted`. */
export const DEFAULT_SERVER_ORIGIN: ServerOrigin = ServerOrigin.make(
  "https://reader.bhekani.com",
);

/** Parses a strict origin with an explicit scheme into a `ServerOrigin`. */
export const parseServerOrigin = Effect.fnUntraced(function* (input: string) {
  const url = parseOriginUrl(input, false);
  if (url === null) return yield* new InvalidServerOrigin();
  return ServerOrigin.make(url.origin, { disableChecks: true });
});

/**
 * Parses a user-entered server address matching Swift `ReaderServer.entered`
 * and `@lyrid/capture/origin` `readerAddress`.
 */
export const parseEnteredServerOrigin = Effect.fnUntraced(function* (
  input: string,
) {
  const text = input.trim();
  if (text.length === 0 || text.startsWith("//")) {
    return yield* new InvalidServerOrigin();
  }
  if (text.includes("://")) return yield* parseServerOrigin(text);
  const url = parseOriginUrl(`https://${text}`, false);
  if (url === null) return yield* new InvalidServerOrigin();
  const host = url.hostname;
  if (!host.includes(".") && !host.includes(":") && host !== "localhost") {
    return yield* new InvalidServerOrigin();
  }
  return ServerOrigin.make(url.origin, { disableChecks: true });
});

/** Parses an authentication base URL and verifies it stays on `serverOrigin`. */
export function parseSameOriginAuthBaseUrl(
  serverOrigin: ServerOrigin,
  input: string,
): Option.Option<AuthBaseUrl> {
  const normalized = normalizeAuthBaseUrl(input);
  if (normalized === null || !normalized.startsWith(`${serverOrigin}/`)) {
    return Option.none();
  }
  return Option.some(AuthBaseUrl.make(normalized, { disableChecks: true }));
}

/**
 * Parses a backend origin (`convexUrl` or `convexSiteUrl`) and enforces TLS and
 * loopback isolation relative to `serverOrigin`.
 */
export function parseSafeBackendOrigin(
  serverOrigin: ServerOrigin,
  input: string,
): Option.Option<BackendOrigin> {
  const backendUrl = parseOriginUrl(input, true);
  if (backendUrl === null) return Option.none();
  if (
    !isLoopbackHost(new URL(serverOrigin).hostname) &&
    isLoopbackHost(backendUrl.hostname)
  ) {
    return Option.none();
  }
  return Option.some(
    BackendOrigin.make(backendUrl.origin, { disableChecks: true }),
  );
}

/** Returns a session-container key isolated to `origin` even across shared backends. */
export function sessionContainerKey(origin: ServerOrigin): string {
  return `server:${origin}`;
}
