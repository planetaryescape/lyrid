import { Effect, Option, Schema } from "effect";
import {
  AuthBaseUrl,
  BackendOrigin,
  DEFAULT_ASSOCIATED_WEB_CREDENTIAL_DOMAINS,
  DEFAULT_SERVER_ORIGIN,
  parseSafeBackendOrigin,
  parseSameOriginAuthBaseUrl,
  ServerOrigin,
  sessionContainerKey,
  supportsNativePasskey,
} from "./ServerOrigin";

/** Path of the read-only mobile discovery endpoint defined in the rewrite spec. */
export const MOBILE_CONFIG_PATH = "/api/mobile/config";

/** Path beneath `authBaseUrl` for the live Better Auth iOS passkey handoff probe. */
export const IOS_HANDOFF_CAPABILITIES_PATH = "/ios-handoff/capabilities";

/** Supported discovery payload version. */
export const SUPPORTED_MOBILE_CONFIG_VERSION = 1 as const;

/** Supported direct mobile protocol version. */
export const SUPPORTED_MOBILE_PROTOCOL_VERSION = 1 as const;

/** Maximum accepted discovery JSON response size in UTF-8 bytes. */
export const MAX_DISCOVERY_RESPONSE_BYTES = 16_384;

/** Typed failure returned when a reachable server cannot serve direct mobile clients. */
export class UnsupportedServer extends Schema.TaggedError<
  UnsupportedServer,
  { readonly brand: unique symbol }
>()("Discovery.UnsupportedServer", {
  reason: Schema.Literals([
    "missing_config",
    "incompatible_version",
    "missing_direct_auth",
    "handoff_unavailable",
  ]),
  status: Schema.optionalKey(Schema.Int),
}) {}

/** Typed failure returned when a discovery body is malformed, oversized, or advertises unsafe endpoints. */
export class InvalidDiscoveryPayload extends Schema.TaggedError<
  InvalidDiscoveryPayload,
  { readonly brand: unique symbol }
>()("Discovery.InvalidPayload", {
  reason: Schema.Literals(["malformed", "too_large", "unsafe_endpoint"]),
}) {}

/** Capabilities advertised by `GET /api/mobile/config`. */
export const MobileServerCapabilities = Schema.Struct({
  password: Schema.Boolean,
  passkey: Schema.Boolean,
  twoFactor: Schema.Boolean,
  browserPasskeySignIn: Schema.Boolean,
  convexJwt: Schema.Boolean,
  mobileProtocolVersions: Schema.Array(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
});

/** Capabilities advertised by a Lyrid server for direct mobile clients. */
export interface MobileServerCapabilities
  extends Schema.Schema.Type<typeof MobileServerCapabilities> {}

/** Wire schema for `GET /api/mobile/config` version 1. */
export const MobileServerConfigWire = Schema.Struct({
  version: Schema.Literal(SUPPORTED_MOBILE_CONFIG_VERSION),
  authBaseUrl: Schema.NonEmptyString,
  convexUrl: Schema.NonEmptyString,
  convexSiteUrl: Schema.NonEmptyString,
  capabilities: MobileServerCapabilities,
});

/** Unrefined version 1 payload returned by `GET /api/mobile/config`. */
export interface MobileServerConfigWire
  extends Schema.Schema.Type<typeof MobileServerConfigWire> {}

/** Authoritative response schema for `GET <authBaseUrl>/ios-handoff/capabilities`. */
export const IosHandoffCapabilities = Schema.Struct({
  browserPasskeySignIn: Schema.Boolean,
});

/** Response payload from `GET <authBaseUrl>/ios-handoff/capabilities`. */
export interface IosHandoffCapabilities
  extends Schema.Schema.Type<typeof IosHandoffCapabilities> {}

/** Validated discovery configuration handed to the downstream auth and transport layers. */
export const DiscoveredServer = Schema.Struct({
  serverOrigin: ServerOrigin,
  isDefaultServer: Schema.Boolean,
  sessionContainerKey: Schema.NonEmptyString,
  configVersion: Schema.Literal(SUPPORTED_MOBILE_CONFIG_VERSION),
  protocolVersion: Schema.Literal(SUPPORTED_MOBILE_PROTOCOL_VERSION),
  authBaseUrl: AuthBaseUrl,
  convexUrl: BackendOrigin,
  convexSiteUrl: BackendOrigin,
  capabilities: MobileServerCapabilities,
});

/** Validated server configuration produced by discovery. */
export interface DiscoveredServer
  extends Schema.Schema.Type<typeof DiscoveredServer> {}

/** Passkey sign-in strategy derived from server capabilities and associated domains. */
export type PasskeyMode = "native" | "browser_handoff" | "unavailable";

const decodeVersion = Schema.decodeUnknownOption(
  Schema.Struct({ version: Schema.Finite }),
);
const decodeConfigWire = Schema.decodeUnknownEffect(MobileServerConfigWire);

/**
 * Decodes and validates a `GET /api/mobile/config` JSON payload against
 * `serverOrigin`, enforcing schema shape, version and capability support,
 * same-origin auth binding, and backend TLS/loopback isolation.
 */
export const parseMobileServerConfig = Effect.fnUntraced(function* (
  serverOrigin: ServerOrigin,
  payload: unknown,
) {
  const version = decodeVersion(payload);
  if (
    Option.isSome(version) &&
    version.value.version !== SUPPORTED_MOBILE_CONFIG_VERSION
  ) {
    return yield* new UnsupportedServer({ reason: "incompatible_version" });
  }

  const wire = yield* decodeConfigWire(payload).pipe(
    Effect.mapError(() => new InvalidDiscoveryPayload({ reason: "malformed" })),
  );

  const authBaseUrl = parseSameOriginAuthBaseUrl(
    serverOrigin,
    wire.authBaseUrl,
  );
  const convexUrl = parseSafeBackendOrigin(serverOrigin, wire.convexUrl);
  const convexSiteUrl = parseSafeBackendOrigin(
    serverOrigin,
    wire.convexSiteUrl,
  );
  if (
    Option.isNone(authBaseUrl) ||
    Option.isNone(convexUrl) ||
    Option.isNone(convexSiteUrl)
  ) {
    return yield* new InvalidDiscoveryPayload({ reason: "unsafe_endpoint" });
  }

  if (
    !wire.capabilities.mobileProtocolVersions.includes(
      SUPPORTED_MOBILE_PROTOCOL_VERSION,
    )
  ) {
    return yield* new UnsupportedServer({ reason: "incompatible_version" });
  }

  if (!wire.capabilities.convexJwt) {
    return yield* new UnsupportedServer({ reason: "missing_direct_auth" });
  }

  return DiscoveredServer.make({
    serverOrigin,
    isDefaultServer: serverOrigin === DEFAULT_SERVER_ORIGIN,
    sessionContainerKey: sessionContainerKey(serverOrigin),
    configVersion: SUPPORTED_MOBILE_CONFIG_VERSION,
    protocolVersion: SUPPORTED_MOBILE_PROTOCOL_VERSION,
    authBaseUrl: authBaseUrl.value,
    convexUrl: convexUrl.value,
    convexSiteUrl: convexSiteUrl.value,
    capabilities: wire.capabilities,
  });
});

/**
 * Resolves whether passkey sign-in uses native `AuthenticationServices`, the
 * PKCE browser handoff flow, or is unavailable for `server`.
 */
export function resolvePasskeyMode(
  server: DiscoveredServer,
  associatedDomains: ReadonlyArray<string> = DEFAULT_ASSOCIATED_WEB_CREDENTIAL_DOMAINS,
): PasskeyMode {
  if (!server.capabilities.passkey) return "unavailable";
  if (supportsNativePasskey(server.serverOrigin, associatedDomains)) {
    return "native";
  }
  return server.capabilities.browserPasskeySignIn
    ? "browser_handoff"
    : "unavailable";
}
