import { Effect, Redacted, Schema } from "effect";
import { DiscoveredServer } from "../discovery/MobileServerConfig";
import { BackendOrigin, ServerOrigin } from "../discovery/ServerOrigin";
import { ReaderId } from "../identity/ReaderModels";

export { AdmittedReader, ReaderId } from "../identity/ReaderModels";

/** Refresh Convex JWTs this long before expiry, matching `apps/web/src/lib/convex-token.ts`. */
export const CONVEX_TOKEN_REFRESH_MARGIN_MS = 60_000;

/** Maximum accepted Better Auth JSON response size in UTF-8 bytes. */
export const MAX_AUTH_RESPONSE_BYTES = 65_536;

export const SessionId = Schema.NonEmptyString.pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

export const AuthUserId = Schema.NonEmptyString.pipe(
  Schema.brand("AuthUserId"),
);
export type AuthUserId = typeof AuthUserId.Type;

export const SessionEpoch = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
).pipe(Schema.brand("SessionEpoch"));
export type SessionEpoch = typeof SessionEpoch.Type;

export const SessionHandle = Schema.NonEmptyString.pipe(
  Schema.brand("SessionHandle"),
);
export type SessionHandle = typeof SessionHandle.Type;

export const INITIAL_SESSION_EPOCH: SessionEpoch = SessionEpoch.make(1, {
  disableChecks: true,
});

export function nextSessionEpoch(epoch: SessionEpoch): SessionEpoch {
  return SessionEpoch.make(epoch + 1, { disableChecks: true });
}

export function sessionHandleFor(server: DiscoveredServer): SessionHandle {
  return SessionHandle.make(server.sessionContainerKey, {
    disableChecks: true,
  });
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
    left.isOwner === right.isOwner &&
    left.epoch === right.epoch
  );
}

/** Persisted non-secret hint for offline download unlock only; never a network principal. */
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

export interface ConvexJwtClaims {
  readonly issuer: BackendOrigin;
  readonly subject: AuthUserId;
  readonly sessionId: SessionId;
  readonly expiresAtMs: number;
}

export interface AuthorizedCredential {
  readonly scope: AccountScope;
  readonly token: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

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

export class SessionRevoked extends Schema.TaggedError<
  SessionRevoked,
  { readonly brand: unique symbol }
>()("Auth.SessionRevoked", {
  reason: Schema.Literals(["expired", "revoked", "reader_refused"]),
}) {}

export class AuthOffline extends Schema.TaggedError<
  AuthOffline,
  { readonly brand: unique symbol }
>()("Auth.Offline", {
  reason: Schema.Literals(["network", "timeout"]),
}) {}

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
    "transport_unavailable",
  ]),
  status: Schema.optionalKey(Schema.Int),
}) {}

export class AuthScopeChanged extends Schema.TaggedError<
  AuthScopeChanged,
  { readonly brand: unique symbol }
>()("Auth.ScopeChanged", {
  reason: Schema.Literals(["signed_out", "server_switched", "epoch_stale"]),
}) {}

export class AuthStorageError extends Schema.TaggedError<
  AuthStorageError,
  { readonly brand: unique symbol }
>()("Auth.StorageError", {
  reason: Schema.Literals(["unavailable", "corrupt"]),
}) {}

export class OfflineUnlockRejected extends Schema.TaggedError<
  OfflineUnlockRejected,
  { readonly brand: unique symbol }
>()("Auth.OfflineUnlockRejected", {
  reason: Schema.Literals([
    "unavailable",
    "cancelled",
    "failed",
    "in_progress",
    "no_snapshot",
    "snapshot_changed",
  ]),
}) {}

export type OfflineUnlockError =
  | OfflineUnlockRejected
  | SessionRequired
  | AuthScopeChanged
  | AuthStorageError;

export type ReaderResolutionError =
  | SessionRevoked
  | AuthOffline
  | AuthProtocolError;

export type SignInError =
  | SessionRequired
  | SessionRevoked
  | AuthOffline
  | AuthCredentialsRejected
  | AuthProtocolError
  | AuthScopeChanged
  | AuthStorageError;

export type RestoreError =
  | AuthOffline
  | AuthProtocolError
  | AuthScopeChanged
  | AuthStorageError;

export type AcquireTokenError =
  | SessionRequired
  | SessionRevoked
  | AuthOffline
  | AuthProtocolError
  | AuthScopeChanged
  | AuthStorageError;

export type SignOutError = AuthStorageError | AuthScopeChanged;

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

export type OfflineHint = "absent" | "locked";

export type SignedOutReason =
  | "initial"
  | "expired"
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

export type AuthState =
  | {
      readonly _tag: "SignedOut";
      readonly server: DiscoveredServer;
      readonly epoch: SessionEpoch;
      readonly reason: SignedOutReason;
      readonly offlineHint?: OfflineHint;
      readonly offlineUnreachable?: boolean;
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
      readonly reconnecting: boolean;
      readonly sessionExpired: boolean;
    };

export type SignInOutcome =
  | { readonly _tag: "Authenticated"; readonly scope: AccountScope }
  | { readonly _tag: "TwoFactorRequired"; readonly epoch: SessionEpoch };

export type RestoreOutcome =
  | { readonly _tag: "Authenticated"; readonly scope: AccountScope }
  | {
      readonly _tag: "SignedOut";
      readonly reason: "initial" | "expired" | "revoked" | "reader_refused";
      readonly epoch: SessionEpoch;
      readonly offlineHint?: OfflineHint;
      readonly offlineUnreachable?: boolean;
    }
  | {
      readonly _tag: "LocallyUnlockedOffline";
      readonly reader: OfflineReaderSnapshot;
      readonly epoch: SessionEpoch;
      readonly sessionExpired: boolean;
    };

export type OfflineUnlockOutcome = Extract<
  AuthState,
  { readonly _tag: "LocallyUnlockedOffline" }
>;

export type SignOutOutcome = {
  readonly _tag: "SignedOut";
  readonly remoteRevocation:
    | "confirmed"
    | "offline_local_cleared"
    | "failed_local_cleared";
  readonly epoch: SessionEpoch;
};

export type SessionEvent =
  | { readonly _tag: "StateChanged"; readonly state: AuthState }
  | {
      readonly _tag: "TokenRenewed";
      readonly scope: AccountScope;
      readonly expiresAtMs: number;
    };

const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

const decodeJwtPayload = Schema.decodeUnknownEffect(
  Schema.Struct({
    iss: Schema.NonEmptyString,
    aud: Schema.Literal("convex"),
    sub: AuthUserId,
    sessionId: SessionId,
    exp: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
);

/** Parses a redacted Convex JWT and verifies expiry, issuer, subject, and session binding. */
export const parseConvexJwtClaims = Effect.fnUntraced(function* (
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
      const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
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

  return {
    issuer: expected.issuer,
    subject: payload.sub,
    sessionId: payload.sessionId,
    expiresAtMs,
  } satisfies ConvexJwtClaims;
});

export function isConvexTokenFresh(
  expiresAtMs: number,
  nowMs: number,
): boolean {
  return expiresAtMs - nowMs > CONVEX_TOKEN_REFRESH_MARGIN_MS;
}
