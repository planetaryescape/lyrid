import { Effect, Option, Schema } from "effect";

const ORIGIN_SYNTAX = /^https?:\/\/[^\s\\/?#@%]+\/?$/i;
const PATH_SYNTAX = /^\/[^\s\\?#@%*]+$/;
const MAX_URL_LENGTH = 2048;

function isStrictLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
  );
}

function isLoopbackHost(hostname: string): boolean {
  const lowered = hostname.toLowerCase();
  return isStrictLoopbackHost(lowered) || lowered.endsWith(".localhost");
}

function parseOriginUrl(raw: string, allowConvexHosts: boolean): string | null {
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
  const host = url.hostname.toLowerCase();
  if (
    url.port === "0" ||
    host.includes("*") ||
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
  return url.origin;
}

function normalizeAuthBaseUrl(raw: string): string | null {
  const text = raw.trim();
  const schemeEnd = text.indexOf("://");
  if (text.length === 0 || text.length > MAX_URL_LENGTH || schemeEnd < 0) {
    return null;
  }
  const pathStart = text.indexOf("/", schemeEnd + 3);
  if (pathStart < 0) return null;
  const origin = parseOriginUrl(text.slice(0, pathStart), true);
  const rawPath = text.slice(pathStart);
  if (origin === null || !PATH_SYNTAX.test(rawPath) || rawPath.includes("//")) {
    return null;
  }
  const segments = rawPath.split("/").filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  return `${origin}/${segments.join("/")}`;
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
  Schema.makeFilter((value) => parseOriginUrl(value, false) === value, {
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
  Schema.makeFilter((value) => parseOriginUrl(value, true) === value, {
    identifier: "BackendOrigin",
  }),
).pipe(Schema.brand("BackendOrigin"));

/** Canonical validated backend origin. */
export type BackendOrigin = typeof BackendOrigin.Type;

/** Default hosted Lyrid server origin matching Swift `ReaderServer.hosted`. */
export const DEFAULT_SERVER_ORIGIN: ServerOrigin = ServerOrigin.make(
  "https://reader.bhekani.com",
);

/** Default Apple webcredentials domains compiled for the hosted server. */
export const DEFAULT_ASSOCIATED_WEB_CREDENTIAL_DOMAINS: ReadonlyArray<string> =
  ["reader.bhekani.com"];

/** Parses a strict origin with an explicit scheme into a `ServerOrigin`. */
export const parseServerOrigin = Effect.fnUntraced(function* (input: string) {
  const origin = parseOriginUrl(input, false);
  if (origin === null) return yield* new InvalidServerOrigin();
  return ServerOrigin.make(origin);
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
  const origin = parseOriginUrl(`https://${text}`, false);
  if (origin === null) return yield* new InvalidServerOrigin();
  const host = new URL(origin).hostname.toLowerCase();
  if (!host.includes(".") && !host.includes(":") && host !== "localhost") {
    return yield* new InvalidServerOrigin();
  }
  return ServerOrigin.make(origin);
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
  return Option.some(AuthBaseUrl.make(normalized));
}

/**
 * Parses a backend origin (`convexUrl` or `convexSiteUrl`) and enforces TLS and
 * loopback isolation relative to `serverOrigin`.
 */
export function parseSafeBackendOrigin(
  serverOrigin: ServerOrigin,
  input: string,
): Option.Option<BackendOrigin> {
  const normalized = parseOriginUrl(input, true);
  if (normalized === null) return Option.none();
  if (!isLoopbackHost(new URL(serverOrigin).hostname)) {
    const backendUrl = new URL(normalized);
    if (
      backendUrl.protocol !== "https:" ||
      isLoopbackHost(backendUrl.hostname)
    ) {
      return Option.none();
    }
  }
  return Option.some(BackendOrigin.make(normalized));
}

/** Encodes a remote reader ID into a server-scoped local key matching Swift `ReaderServer.localKey`. */
export function localReaderKey(
  origin: ServerOrigin,
  remoteReaderId: string,
): string {
  return origin === DEFAULT_SERVER_ORIGIN
    ? remoteReaderId
    : `${origin}|${remoteReaderId}`;
}

/** Extracts a remote reader ID from a local key when it belongs to `origin`. */
export function remoteReaderKey(
  origin: ServerOrigin,
  localKey: string,
): Option.Option<string> {
  if (origin === DEFAULT_SERVER_ORIGIN) {
    return localKey.includes("|") ? Option.none() : Option.some(localKey);
  }
  const prefix = `${origin}|`;
  return localKey.startsWith(prefix)
    ? Option.some(localKey.slice(prefix.length))
    : Option.none();
}

/** Returns a session-container key isolated to `origin` even across shared backends. */
export function sessionContainerKey(origin: ServerOrigin): string {
  return `server:${origin}`;
}

/**
 * Matches Swift `ReaderServer.supportsNativePasskey`: eligible only for HTTPS
 * port 443 hosts listed in the compiled associated web-credential domains.
 */
export function supportsNativePasskey(
  origin: ServerOrigin,
  associatedDomains: ReadonlyArray<string> = DEFAULT_ASSOCIATED_WEB_CREDENTIAL_DOMAINS,
): boolean {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.port !== "") return false;
  const host = url.hostname.toLowerCase();
  return associatedDomains.some((entry) => {
    const clean = entry.trim().toLowerCase().split("?", 1)[0] ?? "";
    if (clean.length === 0) return false;
    if (clean.startsWith("*.")) {
      const suffix = clean.slice(1);
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return host === clean;
  });
}
