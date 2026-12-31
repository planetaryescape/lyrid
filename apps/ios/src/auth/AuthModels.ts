import { Effect, Redacted, Schema } from "effect";
import { DiscoveredServer } from "../discovery/MobileServerConfig";
import { BackendOrigin, ServerOrigin } from "../discovery/ServerOrigin";

/** Refresh Convex JWTs this long before expiry, matching `apps/web/src/lib/convex-token.ts`. */
export const CONVEX_TOKEN_REFRESH_MARGIN_MS = 60_000;

/** Maximum accepted Better Auth JSON response size in UTF-8 bytes. */
export const MAX_AUTH_RESPONSE_BYTES = 65_536;

/** Branded Better Auth session identifier. */
export const SessionId = Schema.NonEmptyString.pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

/** Branded Better Auth user identifier (JWT `sub`). */
export const AuthUserId = Schema.NonEmptyString.pipe(
  Schema.brand("AuthUserId"),
);
export type AuthUserId = typeof AuthUserId.Type;

/** Branded Lyrid reader library identifier (`default_user` or reader `libraryId`). */
export const ReaderId = Schema.NonEmptyString.pipe(Schema.brand("ReaderId"));
export type ReaderId = typeof ReaderId.Type;

/** Monotonic fencing epoch that advances on sign-in, sign-out, revocation, and server switch. */
export const SessionEpoch = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
).pipe(Schema.brand("SessionEpoch"));
export type SessionEpoch = typeof SessionEpoch.Type;

/** Opaque per-server credential container handle; never contains a bearer secret. */
export const SessionHandle = Schema.NonEmptyString.pipe(
  Schema.brand("SessionHandle"),
);
export type SessionHandle = typeof SessionHandle.Type;

/** Initial epoch for a fresh `AuthSession` instance. */
export const INITIAL_SESSION_EPOCH: SessionEpoch = SessionEpoch.make(1, {
  disableChecks: true,
});

/** Advances a fencing epoch monotonically. */
export function nextSessionEpoch(epoch: SessionEpoch): SessionEpoch {
  return SessionEpoch.make(epoch + 1, { disableChecks: true });
}

/** Derives the isolated session-container handle for a discovered server. */
export function sessionHandleFor(server: DiscoveredServer): SessionHandle {
  return SessionHandle.make(server.sessionContainerKey, {
    disableChecks: true,
  });
}

/** Returns a server-qualified reader storage key that isolates identical reader IDs across servers. */
export function serverReaderKey(
  serverOrigin: ServerOrigin,
  readerId: ReaderId,
): string {
  return `${serverOrigin}|${readerId}`;
}

/** Server-qualified authenticated reader identity plus connection epoch. */
export const AccountScope = Schema.Struct({
  serverOrigin: ServerOrigin,
  sessionHandle: SessionHandle,
  authUserId: AuthUserId,
  readerId: ReaderId,
  sessionId: SessionId,
  isOwner: Schema.Boolean,
  epoch: SessionEpoch,
});
export interface AccountScope extends Schema.Schema.Type<typeof AccountScope> {}

/** Compares two account scopes across server, container, reader, session, and epoch. */
export function sameAccountScope(
  left: AccountScope,
  right: AccountScope,
): boolean {
  return (
    left.serverOrigin === right.serverOrigin &&
    left.sessionHandle === right.sessionHandle &&
    left.authUserId === right.authUserId &&
    left.readerId === right.readerId &&
    left.sessionId === right.sessionId &&
    left.epoch === right.epoch
  );
}

/** Admitted Lyrid reader identity resolved from `auth:currentReader` and `readerBootstrap:readerKey`. */
export const AdmittedReader = Schema.Struct({
  readerId: ReaderId,
  isOwner: Schema.Boolean,
});
export interface AdmittedReader extends Schema.Schema.Type<
  typeof AdmittedReader
> {}

/**
 * Persisted non-secret hint enabling offline access to protected downloads only.
 * Never carries a token and is not a network authorization principal.
 */
export const OfflineReaderSnapshot = Schema.Struct({
  serverOrigin: ServerOrigin,
  sessionHandle: SessionHandle,
  readerId: ReaderId,
  isOwner: Schema.Boolean,
  lastVerifiedAtMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export interface OfflineReaderSnapshot extends Schema.Schema.Type<
  typeof OfflineReaderSnapshot
> {}

/** Validated Convex JWT claims bound to a server, user, and Better Auth session. */
export const ConvexJwtClaims = Schema.Struct({
  issuer: BackendOrigin,
  subject: AuthUserId,
  sessionId: SessionId,
  expiresAtMs: Schema.Int.check(Schema.isGreaterThan(0)),
});
export interface ConvexJwtClaims extends Schema.Schema.Type<
  typeof ConvexJwtClaims
> {}

/** Authorized Convex bearer credential bound to its account scope. */
export interface AuthorizedCredential {
  readonly scope: AccountScope;
  readonly token: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

/** Typed failure when an operation requires an active authenticated session. */
export class SessionRequired extends Schema.TaggedError<
  SessionRequired,
  { readonly brand: unique symbol }
>()("Auth.SessionRequired", {
  reason: Schema.Literals([
    "signed_out",
    "authenticating",
    "two_factor_required",
    "offline_unlock_only",
  ]),
}) {}

/** Typed failure when the server explicitly expired, revoked, or refused the reader session. */
export class SessionRevoked extends Schema.TaggedError<
  SessionRevoked,
  { readonly brand: unique symbol }
>()("Auth.SessionRevoked", {
  reason: Schema.Literals(["expired", "revoked", "reader_refused"]),
}) {}

/** Typed failure when the server cannot be reached; never treated as sign-out. */
export class AuthOffline extends Schema.TaggedError<
  AuthOffline,
  { readonly brand: unique symbol }
>()("Auth.Offline", {
  reason: Schema.Literals(["network", "timeout"]),
}) {}

/** Typed failure when sign-in credentials, second factor, or handoff code are rejected. */
export class AuthCredentialsRejected extends Schema.TaggedError<
  AuthCredentialsRejected,
  { readonly brand: unique symbol }
>()("Auth.CredentialsRejected", {
  reason: Schema.Literals([
    "invalid_credentials",
    "invalid_two_factor_code",
    "invalid_handoff",
    "handoff_disabled",
    "rate_limited",
  ]),
}) {}

/** Typed failure for malformed auth replies, refused redirects, or invalid JWT claims. */
export class AuthProtocolError extends Schema.TaggedError<
  AuthProtocolError,
  { readonly brand: unique symbol }
>()("Auth.ProtocolError", {
  reason: Schema.Literals([
    "malformed",
    "too_large",
    "redirect_refused",
    "invalid_token",
    "token_mismatch",
    "http_status",
  ]),
  status: Schema.optionalKey(Schema.Int),
}) {}

/** Typed failure when an in-flight or caller-scoped operation is fenced by a scope change. */
export class AuthScopeChanged extends Schema.TaggedError<
  AuthScopeChanged,
  { readonly brand: unique symbol }
>()("Auth.ScopeChanged", {
  reason: Schema.Literals(["signed_out", "server_switched", "epoch_stale"]),
}) {}

/** Expected failures when resolving Convex reader admission with a Convex JWT. */
export type ReaderResolutionError =
  | SessionRevoked
  | AuthOffline
  | AuthProtocolError;

/** Expected failures from `AuthSession.signIn`. */
export type SignInError =
  | SessionRequired
  | SessionRevoked
  | AuthOffline
  | AuthCredentialsRejected
  | AuthProtocolError
  | AuthScopeChanged;

/** Expected failures from `AuthSession.restore`. */
export type RestoreError = AuthOffline | AuthProtocolError | AuthScopeChanged;

/** Expected failures from `AuthSession.acquireToken`. */
export type AcquireTokenError =
  | SessionRequired
  | SessionRevoked
  | AuthOffline
  | AuthProtocolError
  | AuthScopeChanged;

/** Supported direct Better Auth sign-in inputs; secrets stay redacted. */
export type SignInInput =
  | {
      readonly _tag: "EmailPassword";
      readonly email: string;
      readonly password: Redacted.Redacted<string>;
    }
  | {
      readonly _tag: "TwoFactorTotp";
      readonly code: Redacted.Redacted<string>;
    }
  | {
      readonly _tag: "TwoFactorBackupCode";
      readonly code: Redacted.Redacted<string>;
    }
  | {
      readonly _tag: "BrowserPasskeyHandoff";
      readonly code: Redacted.Redacted<string>;
      readonly verifier: Redacted.Redacted<string>;
    };

export type SignedOutReason =
  | "initial"
  | "signed_out"
  | "revoked"
  | "reader_refused"
  | "server_switched";

export type AuthenticatingStage =
  | "signing_in"
  | "awaiting_two_factor"
  | "verifying_two_factor"
  | "restoring";

export type RenewalReason = "token_rejected" | "network_unreachable";

/** Explicit authentication lifecycle state (never contains credentials or tokens). */
export type AuthState =
  | {
      readonly _tag: "SignedOut";
      readonly server: DiscoveredServer;
      readonly epoch: SessionEpoch;
      readonly reason: SignedOutReason;
    }
  | {
      readonly _tag: "Authenticating";
      readonly server: DiscoveredServer;
      readonly epoch: SessionEpoch;
      readonly stage: AuthenticatingStage;
    }
  | {
      readonly _tag: "Authenticated";
      readonly server: DiscoveredServer;
      readonly scope: AccountScope;
    }
  | {
      readonly _tag: "RenewalNeeded";
      readonly server: DiscoveredServer;
      readonly scope: AccountScope;
      readonly reason: RenewalReason;
    }
  | {
      readonly _tag: "LocallyUnlockedOffline";
      readonly server: DiscoveredServer;
      readonly reader: OfflineReaderSnapshot;
      readonly epoch: SessionEpoch;
    };

export type SignInOutcome =
  | { readonly _tag: "Authenticated"; readonly scope: AccountScope }
  | { readonly _tag: "TwoFactorRequired"; readonly epoch: SessionEpoch };

export type RestoreOutcome =
  | { readonly _tag: "Authenticated"; readonly scope: AccountScope }
  | {
      readonly _tag: "LocallyUnlockedOffline";
      readonly reader: OfflineReaderSnapshot;
      readonly epoch: SessionEpoch;
    }
  | {
      readonly _tag: "SignedOut";
      readonly reason: "initial" | "revoked" | "reader_refused";
      readonly epoch: SessionEpoch;
    };

export type SignOutOutcome = {
  readonly _tag: "SignedOut";
  readonly remoteRevocation:
    | "confirmed"
    | "offline_local_cleared"
    | "failed_local_cleared";
  readonly epoch: SessionEpoch;
};

/** Events published by `AuthSession.changes` (never contains secrets). */
export type SessionEvent =
  | { readonly _tag: "StateChanged"; readonly state: AuthState }
  | {
      readonly _tag: "TokenRenewed";
      readonly scope: AccountScope;
      readonly expiresAtMs: number;
    };

const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

const RawConvexJwtPayload = Schema.Struct({
  iss: Schema.NonEmptyString,
  aud: Schema.Literal("convex"),
  sub: AuthUserId,
  sessionId: SessionId,
  exp: Schema.Finite.check(Schema.isGreaterThan(0)),
});

const decodeJwtPayload = Schema.decodeUnknownEffect(RawConvexJwtPayload);

/**
 * Parses a redacted `@convex-dev/better-auth` JWT and verifies its expiry and
 * binding to the expected Convex site issuer, user subject, and session ID.
 * Never embeds the raw JWT in any failure.
 */
export const parseConvexJwtClaims = Effect.fn("Auth.parseConvexJwtClaims")(
  function* (
    token: Redacted.Redacted<string>,
    expected: {
      readonly issuer: BackendOrigin;
      readonly subject: AuthUserId;
      readonly sessionId: SessionId;
      readonly nowMs: number;
    },
  ) {
    const parts = Redacted.value(token).split(".");
    const payloadSegment = parts[1];
    if (
      parts.length !== 3 ||
      payloadSegment === undefined ||
      parts.some((part) => !BASE64URL_SEGMENT.test(part))
    ) {
      return yield* new AuthProtocolError({ reason: "invalid_token" });
    }

    const rawJson = yield* Effect.try({
      try: (): unknown => {
        const padded = payloadSegment
          .replace(/-/g, "+")
          .replace(/_/g, "/")
          .padEnd(Math.ceil(payloadSegment.length / 4) * 4, "=");
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return JSON.parse(utf8Decoder.decode(bytes));
      },
      catch: () => new AuthProtocolError({ reason: "invalid_token" }),
    });

    const payload = yield* decodeJwtPayload(rawJson).pipe(
      Effect.mapError(() => new AuthProtocolError({ reason: "invalid_token" })),
    );

    const expiresAtMs = Math.floor(payload.exp * 1000);
    if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= expected.nowMs) {
      return yield* new AuthProtocolError({ reason: "invalid_token" });
    }

    if (
      payload.iss !== expected.issuer ||
      payload.sub !== expected.subject ||
      payload.sessionId !== expected.sessionId
    ) {
      return yield* new AuthProtocolError({ reason: "token_mismatch" });
    }

    return ConvexJwtClaims.make(
      {
        issuer: expected.issuer,
        subject: payload.sub,
        sessionId: payload.sessionId,
        expiresAtMs,
      },
      { disableChecks: true },
    );
  },
);

/** True when a cached Convex JWT is outside the 60-second pre-expiry refresh window. */
export function isConvexTokenFresh(
  expiresAtMs: number,
  nowMs: number,
): boolean {
  return expiresAtMs - nowMs > CONVEX_TOKEN_REFRESH_MARGIN_MS;
}
