import {
  Context,
  type Duration,
  Effect,
  Layer,
  Match,
  Option,
  Redacted,
  Schedule,
  Schema,
  type Scope,
  Stream,
} from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import { ReaderIdentity } from "../identity/ReaderIdentity";
import {
  type AdmittedReader,
  AuthCredentialsRejected,
  AuthOffline,
  AuthProtocolError,
  type AuthStorageError,
  AuthUserId,
  MAX_AUTH_RESPONSE_BYTES,
  type OfflineReaderSnapshot,
  parseConvexJwtClaims,
  type ReaderResolutionError,
  type SessionHandle,
  SessionId,
  SessionRevoked,
} from "./AuthModels";

/** Existing Better Auth endpoint paths beneath `DiscoveredServer.authBaseUrl`. */
export const AUTH_PATHS = {
  signInEmail: "/sign-in/email",
  signUpEmail: "/sign-up/email",
  verifyTotp: "/two-factor/verify-totp",
  verifyBackupCode: "/two-factor/verify-backup-code",
  redeemIosHandoff: "/ios-handoff/redeem",
  getSession: "/get-session",
  convexToken: "/convex/token",
  signOut: "/sign-out",
} as const;

type AuthPath = (typeof AUTH_PATHS)[keyof typeof AUTH_PATHS];

/**
 * Private per-server authentication transport and container boundary.
 *
 * Next native adapter contract for iOS:
 * - `send`: per-`SessionHandle` isolated `URLSession` + Keychain cookie store,
 *   `redirect: "manual"`, never sharing cookies across servers or with `WKWebView`.
 *   The request scope owns cancellation of the request and any unread body.
 * - `clearCredentials`: wipe all cookies and session tokens for `SessionHandle`.
 * - `resolveReader`: query Convex `auth:currentReader` + `readerBootstrap:readerKey`
 *   using the redacted JWT through the non-React Convex client.
 * - `readOfflineReader` / `writeOfflineReader` / `clearOfflineReader`: store and
 *   clear only the non-secret `OfflineReaderSnapshot` scoped to `SessionHandle`.
 */
export interface PrivateAuthTransportInterface {
  readonly send: (
    sessionHandle: SessionHandle,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError | AuthProtocolError | AuthStorageError,
    Scope.Scope
  >;
  readonly clearCredentials: (
    sessionHandle: SessionHandle,
  ) => Effect.Effect<void, AuthStorageError>;
  readonly resolveReader: (
    server: DiscoveredServer,
    convexJwt: Redacted.Redacted<string>,
  ) => Effect.Effect<Option.Option<AdmittedReader>, ReaderResolutionError>;
  readonly readOfflineReader: (
    sessionHandle: SessionHandle,
  ) => Effect.Effect<Option.Option<OfflineReaderSnapshot>, AuthStorageError>;
  readonly writeOfflineReader: (
    sessionHandle: SessionHandle,
    reader: OfflineReaderSnapshot,
  ) => Effect.Effect<void, AuthStorageError>;
  readonly clearOfflineReader: (
    sessionHandle: SessionHandle,
  ) => Effect.Effect<void, AuthStorageError>;
}

export class PrivateAuthTransport extends Context.Service<
  PrivateAuthTransport,
  PrivateAuthTransportInterface
>()("@lyrid/ios/PrivateAuthTransport") {}

export const makePrivateAuthTransportLayer = (
  transport: Omit<PrivateAuthTransportInterface, "resolveReader">,
) =>
  Layer.effect(
    PrivateAuthTransport,
    Effect.gen(function* () {
      const identity = yield* ReaderIdentity;
      return PrivateAuthTransport.of({
        ...transport,
        resolveReader: Effect.fn("AuthTransport.resolveReader")(
          (server, convexJwt) =>
            identity.resolveReader(server, convexJwt).pipe(
              Effect.mapError((error): ReaderResolutionError =>
                Match.value(error).pipe(
                  Match.tagsExhaustive({
                    "Identity.Refused": () =>
                      new SessionRevoked({ reason: "reader_refused" }),
                    "Identity.TransportUnavailable": () =>
                      new AuthProtocolError({
                        reason: "transport_unavailable",
                      }),
                    "Identity.TransportError": () =>
                      new AuthOffline({ reason: "network" }),
                    "Identity.HttpError": ({ status }) =>
                      new AuthProtocolError({ reason: "http_status", status }),
                    "Identity.ProtocolError": ({ reason }) =>
                      new AuthProtocolError({
                        reason:
                          reason === "too_large" ? "too_large" : "malformed",
                      }),
                  }),
                ),
              ),
            ),
        ),
      });
    }),
  );

export interface VerifiedBetterAuthSession {
  readonly sessionId: SessionId;
  readonly authUserId: AuthUserId;
  readonly expiresAtMs: number;
}

export type PasswordSignInResult =
  | { readonly _tag: "TwoFactorRequired" }
  | { readonly _tag: "SignedIn" };

export type TwoFactorVerifyResult =
  | { readonly _tag: "Verified" }
  | {
      readonly _tag: "Rejected";
      readonly error: AuthCredentialsRejected;
      readonly disposition: "retryable_code" | "challenge_lost";
    };

export interface IssuedConvexToken {
  readonly token: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

export interface AuthProtocolOptions {
  readonly requestTimeout: Duration.Input;
  readonly maxReadRetries: number;
  readonly retryBaseDelay: Duration.Input;
}

const BetterAuthUserWire = Schema.Struct({
  id: AuthUserId,
  email: Schema.String,
  name: Schema.String,
});
const decodeErrorCode = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.optionalKey(Schema.String) }),
);
const decodeGetSession = Schema.decodeUnknownEffect(
  Schema.NullOr(
    Schema.Struct({
      session: Schema.Struct({
        id: SessionId,
        userId: AuthUserId,
        expiresAt: Schema.Union([Schema.Finite, Schema.NonEmptyString]),
      }),
      user: BetterAuthUserWire,
    }),
  ),
);
const decodeSignInEmail = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ twoFactorRedirect: Schema.Literal(true) }),
    Schema.Struct({ token: Schema.NonEmptyString, user: BetterAuthUserWire }),
  ]),
);
const decodeSignUp = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Unknown),
);
const decodeVerifyTotp = Schema.decodeUnknownEffect(
  Schema.Struct({ token: Schema.NonEmptyString, user: BetterAuthUserWire }),
);
const decodeVerifyBackupCode = Schema.decodeUnknownEffect(
  Schema.Struct({ user: BetterAuthUserWire }),
);
const decodeRedeemHandoff = Schema.decodeUnknownEffect(
  Schema.Struct({ ok: Schema.Literal(true) }),
);
const decodeConvexToken = Schema.decodeUnknownEffect(
  Schema.Struct({ token: Schema.RedactedFromValue(Schema.NonEmptyString) }),
);
const decodeSignOut = Schema.decodeUnknownEffect(
  Schema.Struct({ success: Schema.Literal(true) }),
);

const httpStatusError = (res: HttpClientResponse.HttpClientResponse) =>
  Effect.fail(
    new AuthProtocolError({ reason: "http_status", status: res.status }),
  );

function mapHttpClientError(
  error: HttpClientError.HttpClientError,
): AuthOffline | AuthProtocolError {
  return Match.value(error.reason).pipe(
    Match.tagsExhaustive({
      TransportError: () => new AuthOffline({ reason: "network" }),
      EncodeError: () => new AuthOffline({ reason: "network" }),
      InvalidUrlError: () => new AuthOffline({ reason: "network" }),
      EmptyBodyError: () => new AuthProtocolError({ reason: "malformed" }),
      DecodeError: () => new AuthProtocolError({ reason: "malformed" }),
      StatusCodeError: ({ response }) =>
        new AuthProtocolError({
          reason: "http_status",
          status: response.status,
        }),
    }),
  );
}

const readJsonBody = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
  body: Stream.Stream<Uint8Array, HttpClientError.HttpClientError>,
) {
  const contentType = response.headers["content-type"];
  if (contentType !== undefined) {
    const media = (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
    if (
      media !== "" &&
      media !== "application/json" &&
      !(media.startsWith("application/") && media.endsWith("+json"))
    ) {
      return yield* new AuthProtocolError({ reason: "malformed" });
    }
  }
  const declared = Number(response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_AUTH_RESPONSE_BYTES) {
    return yield* new AuthProtocolError({ reason: "too_large" });
  }
  const bytes = new Uint8Array(MAX_AUTH_RESPONSE_BYTES);
  let size = 0;
  yield* body.pipe(
    Stream.mapError(mapHttpClientError),
    Stream.runForEach((chunk) =>
      Effect.gen(function* () {
        if (chunk.byteLength > MAX_AUTH_RESPONSE_BYTES - size) {
          return yield* new AuthProtocolError({ reason: "too_large" });
        }
        bytes.set(chunk, size);
        size += chunk.byteLength;
      }),
    ),
  );
  return yield* Effect.try({
    try: (): unknown =>
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size),
        ),
      ),
    catch: () => new AuthProtocolError({ reason: "malformed" }),
  });
});

function readDecodedJson<A>(
  body: Effect.Effect<unknown, AuthOffline | AuthProtocolError>,
  decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>,
): Effect.Effect<A, AuthOffline | AuthProtocolError> {
  return body.pipe(
    Effect.flatMap((json) =>
      decode(json).pipe(
        Effect.mapError(() => new AuthProtocolError({ reason: "malformed" })),
      ),
    ),
  );
}

const readErrorCode = (
  body: Effect.Effect<unknown, AuthOffline | AuthProtocolError>,
) =>
  Effect.option(body).pipe(
    Effect.map((body) =>
      Option.getOrUndefined(
        Option.flatMap(body, (json) =>
          Option.flatMap(decodeErrorCode(json), (p) =>
            Option.fromUndefinedOr(p.code),
          ),
        ),
      ),
    ),
  );

const sendAuthRequest = Effect.fnUntraced(function* <A, E>(
  transport: PrivateAuthTransportInterface,
  server: DiscoveredServer,
  sessionHandle: SessionHandle,
  path: AuthPath,
  body: Record<string, unknown> | undefined,
  options: AuthProtocolOptions,
  consume: (
    response: HttpClientResponse.HttpClientResponse,
    body: Effect.Effect<unknown, AuthOffline | AuthProtocolError>,
  ) => Effect.Effect<A, E>,
) {
  const targetUrl = `${server.authBaseUrl}${path}`;
  const base =
    body === undefined
      ? HttpClientRequest.get(targetUrl)
      : HttpClientRequest.post(targetUrl).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
        );
  const prepared = base.pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("cache-control", "no-store"),
    HttpClientRequest.setHeader("origin", server.serverOrigin),
  );
  // Leave traceparent/b3 off self-hosted auth servers.
  const result = yield* Effect.scoped(
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const response = yield* restore(
          transport.send(sessionHandle, prepared).pipe(
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.mapError((error) =>
              Match.value(error).pipe(
                Match.tagsExhaustive({
                  HttpClientError: mapHttpClientError,
                  "Auth.ProtocolError": (error) => error,
                  "Auth.StorageError": (error) => error,
                }),
              ),
            ),
          ),
        );
        const pull = yield* Stream.toPull(response.stream);
        if (
          (response.status >= 300 && response.status < 400) ||
          (response.url !== "" && response.url !== targetUrl)
        ) {
          return yield* new AuthProtocolError({
            reason: "redirect_refused",
            status: response.status,
          });
        }
        return yield* restore(
          consume(
            response,
            readJsonBody(response, Stream.fromPull(Effect.succeed(pull))),
          ),
        );
      }),
    ),
  ).pipe(Effect.timeoutOption(options.requestTimeout));
  if (Option.isNone(result)) {
    return yield* new AuthOffline({ reason: "timeout" });
  }
  return result.value;
});

function readAuthGet<A>(
  transport: PrivateAuthTransportInterface,
  server: DiscoveredServer,
  sessionHandle: SessionHandle,
  path: AuthPath,
  options: AuthProtocolOptions,
  onOk: (
    body: Effect.Effect<unknown, AuthOffline | AuthProtocolError>,
  ) => Effect.Effect<A, AuthOffline | AuthProtocolError | SessionRevoked>,
): Effect.Effect<
  A,
  AuthOffline | AuthProtocolError | AuthStorageError | SessionRevoked
> {
  const attempt = sendAuthRequest(
    transport,
    server,
    sessionHandle,
    path,
    undefined,
    options,
    (response, body) =>
      HttpClientResponse.matchStatus(response, {
        200: () => onOk(body),
        401: () => Effect.fail(new SessionRevoked({ reason: "revoked" })),
        orElse: httpStatusError,
      }),
  );
  if (options.maxReadRetries <= 0) return attempt;
  return Effect.retry(attempt, {
    schedule: Schedule.exponential(options.retryBaseDelay),
    times: options.maxReadRetries,
    while: (error) =>
      Match.value(error).pipe(
        Match.tagsExhaustive({
          "Auth.Offline": () => true,
          "Auth.ProtocolError": ({ reason, status }) =>
            reason === "http_status" &&
            (status === 408 ||
              status === 500 ||
              status === 502 ||
              status === 503 ||
              status === 504),
          "Auth.SessionRevoked": () => false,
          "Auth.StorageError": () => false,
        }),
      ),
  });
}

/** `POST <authBaseUrl>/sign-in/email`. Never retried to protect attempt budgets. */
export const postEmailPasswordSignIn = Effect.fn("AuthTransport.signInEmail")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    email: string,
    password: Redacted.Redacted<string>,
    options: AuthProtocolOptions,
  ) {
    const badCreds = () =>
      Effect.fail(
        new AuthCredentialsRejected({ reason: "invalid_credentials" }),
      );
    return yield* sendAuthRequest(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.signInEmail,
      { email, password: Redacted.value(password) },
      options,
      (response, body) =>
        HttpClientResponse.matchStatus(response, {
          200: () =>
            readDecodedJson(body, decodeSignInEmail).pipe(
              Effect.map((parsed): PasswordSignInResult =>
                "twoFactorRedirect" in parsed
                  ? { _tag: "TwoFactorRequired" }
                  : { _tag: "SignedIn" },
              ),
            ),
          400: badCreds,
          401: badCreds,
          429: () =>
            Effect.fail(
              new AuthCredentialsRejected({ reason: "rate_limited" }),
            ),
          orElse: httpStatusError,
        }),
    );
  },
);

/** `POST <authBaseUrl>/sign-up/email`. Never retried to protect sign-up budgets. */
export const postEmailSignUp = Effect.fn("AuthTransport.signUpEmail")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    name: string,
    email: string,
    password: Redacted.Redacted<string>,
    options: AuthProtocolOptions,
  ) {
    const rejected = (
      reason:
        | "sign_up_closed"
        | "email_taken"
        | "invalid_email"
        | "password_too_short"
        | "password_too_long"
        | "sign_up_rate_limited"
        | "sign_up_failed",
    ) => Effect.fail(new AuthCredentialsRejected({ reason }));
    return yield* sendAuthRequest(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.signUpEmail,
      { name, email, password: Redacted.value(password) },
      options,
      (response, body) =>
        HttpClientResponse.matchStatus(response, {
          200: () => readDecodedJson(body, decodeSignUp).pipe(Effect.asVoid),
          orElse: (res) =>
            readErrorCode(body).pipe(
              Effect.flatMap(
                (
                  code,
                ): Effect.Effect<
                  never,
                  AuthCredentialsRejected | AuthProtocolError
                > => {
                  if (res.status === 429 || code === "TOO_MANY_REQUESTS") {
                    return rejected("sign_up_rate_limited");
                  }
                  if (res.status >= 500) return httpStatusError(res);
                  if (res.status === 403) return rejected("sign_up_closed");
                  if (code?.startsWith("USER_ALREADY_EXISTS") === true) {
                    return rejected("email_taken");
                  }
                  if (code === "INVALID_EMAIL") {
                    return rejected("invalid_email");
                  }
                  if (code === "PASSWORD_TOO_SHORT") {
                    return rejected("password_too_short");
                  }
                  if (code === "PASSWORD_TOO_LONG") {
                    return rejected("password_too_long");
                  }
                  if (code === "SIGN_UP_CLOSED" || code === "FORBIDDEN") {
                    return rejected("sign_up_closed");
                  }
                  return rejected("sign_up_failed");
                },
              ),
            ),
        }),
    );
  },
);

const reject2fa = (
  reason: "invalid_two_factor_code" | "rate_limited",
  disposition: "retryable_code" | "challenge_lost",
): TwoFactorVerifyResult => ({
  _tag: "Rejected",
  error: new AuthCredentialsRejected({ reason }),
  disposition,
});

const classifyTwoFactorFailure = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
  body: Effect.Effect<unknown, AuthOffline | AuthProtocolError>,
): Effect.fn.Return<TwoFactorVerifyResult, AuthProtocolError> {
  const code = yield* readErrorCode(body);
  if (
    code === "TOTP_NOT_ENABLED" ||
    code === "BACKUP_CODES_NOT_ENABLED" ||
    code === "TWO_FACTOR_NOT_ENABLED"
  ) {
    return yield* new AuthProtocolError({
      reason: "http_status",
      status: response.status,
    });
  }
  if (code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE") {
    return reject2fa("rate_limited", "challenge_lost");
  }
  return reject2fa(
    "invalid_two_factor_code",
    code === "INVALID_TWO_FACTOR_COOKIE" ? "challenge_lost" : "retryable_code",
  );
});

/** `POST /two-factor/verify-totp` or `/verify-backup-code`. Never retried. */
export const postTwoFactorVerify = Effect.fn("AuthTransport.verifyTwoFactor")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    mode: "totp" | "backup_code",
    code: Redacted.Redacted<string>,
    options: AuthProtocolOptions,
  ) {
    const path =
      mode === "totp" ? AUTH_PATHS.verifyTotp : AUTH_PATHS.verifyBackupCode;
    return yield* sendAuthRequest(
      transport,
      server,
      sessionHandle,
      path,
      { code: Redacted.value(code) },
      options,
      (response, body) =>
        HttpClientResponse.matchStatus(response, {
          200: () =>
            readDecodedJson(
              body,
              mode === "totp" ? decodeVerifyTotp : decodeVerifyBackupCode,
            ).pipe(Effect.as<TwoFactorVerifyResult>({ _tag: "Verified" })),
          400: (res) => classifyTwoFactorFailure(res, body),
          401: (res) => classifyTwoFactorFailure(res, body),
          409: () =>
            Effect.succeed(
              reject2fa("invalid_two_factor_code", "retryable_code"),
            ),
          429: () =>
            readErrorCode(body).pipe(
              Effect.map((errorCode) =>
                reject2fa(
                  "rate_limited",
                  errorCode === "ACCOUNT_TEMPORARILY_LOCKED"
                    ? "challenge_lost"
                    : "retryable_code",
                ),
              ),
            ),
          orElse: httpStatusError,
        }),
    );
  },
);

/** `POST <authBaseUrl>/ios-handoff/redeem`. Never retried because handoff codes are single-use. */
export const postRedeemIosHandoff = Effect.fn("AuthTransport.redeemIosHandoff")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    code: Redacted.Redacted<string>,
    verifier: Redacted.Redacted<string>,
    options: AuthProtocolOptions,
  ) {
    return yield* sendAuthRequest(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.redeemIosHandoff,
      { code: Redacted.value(code), verifier: Redacted.value(verifier) },
      options,
      (response, body) =>
        HttpClientResponse.matchStatus(response, {
          200: () =>
            readDecodedJson(body, decodeRedeemHandoff).pipe(Effect.asVoid),
          400: () =>
            Effect.fail(
              new AuthCredentialsRejected({ reason: "invalid_handoff" }),
            ),
          403: (res) =>
            readErrorCode(body).pipe(
              Effect.flatMap(
                (
                  errorCode,
                ): Effect.Effect<
                  never,
                  AuthCredentialsRejected | SessionRevoked | AuthProtocolError
                > => {
                  if (errorCode === "READER_REFUSED") {
                    return Effect.fail(
                      new SessionRevoked({ reason: "reader_refused" }),
                    );
                  }
                  if (errorCode === "HANDOFF_DISABLED") {
                    return Effect.fail(
                      new AuthCredentialsRejected({
                        reason: "handoff_disabled",
                      }),
                    );
                  }
                  return httpStatusError(res);
                },
              ),
            ),
          429: () =>
            Effect.fail(
              new AuthCredentialsRejected({ reason: "rate_limited" }),
            ),
          orElse: httpStatusError,
        }),
    );
  },
);

/** `GET <authBaseUrl>/get-session`. Retries transient reads; only `401` and `200 null` revoke. */
export const fetchBetterAuthSession = Effect.fn("AuthTransport.getSession")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    nowMs: () => Effect.Effect<number>,
    options: AuthProtocolOptions,
  ) {
    return yield* readAuthGet(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.getSession,
      options,
      (body) =>
        Effect.gen(function* () {
          const parsed = yield* readDecodedJson(body, decodeGetSession);
          if (parsed === null) {
            return Option.none<VerifiedBetterAuthSession>();
          }
          if (parsed.session.userId !== parsed.user.id) {
            return yield* new AuthProtocolError({ reason: "malformed" });
          }
          const raw = parsed.session.expiresAt;
          const expiresAtMs = typeof raw === "number" ? raw : Date.parse(raw);
          if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
            return yield* new AuthProtocolError({ reason: "malformed" });
          }
          if (expiresAtMs <= (yield* nowMs())) {
            return yield* new SessionRevoked({ reason: "expired" });
          }
          return Option.some<VerifiedBetterAuthSession>({
            sessionId: parsed.session.id,
            authUserId: parsed.session.userId,
            expiresAtMs: Math.floor(expiresAtMs),
          });
        }),
    );
  },
);

/** `GET <authBaseUrl>/convex/token`. Retries transient reads; only `401` revokes. */
export const fetchConvexToken = Effect.fn("AuthTransport.getConvexToken")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    expected: {
      readonly authUserId: AuthUserId;
      readonly sessionId: SessionId;
    },
    nowMs: () => Effect.Effect<number>,
    options: AuthProtocolOptions,
  ) {
    return yield* readAuthGet(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.convexToken,
      options,
      (body) =>
        Effect.gen(function* () {
          const parsed = yield* readDecodedJson(body, decodeConvexToken);
          const claims = yield* parseConvexJwtClaims(parsed.token, {
            issuer: server.convexSiteUrl,
            subject: expected.authUserId,
            sessionId: expected.sessionId,
            nowMs: yield* nowMs(),
          });
          return {
            token: parsed.token,
            expiresAtMs: claims.expiresAtMs,
          } satisfies IssuedConvexToken;
        }),
    );
  },
);

/** `POST <authBaseUrl>/sign-out`. Requires `{ success: true }` for confirmed revocation. */
export const postSignOut = Effect.fn("AuthTransport.signOut")(function* (
  transport: PrivateAuthTransportInterface,
  server: DiscoveredServer,
  sessionHandle: SessionHandle,
  options: AuthProtocolOptions,
) {
  return yield* sendAuthRequest(
    transport,
    server,
    sessionHandle,
    AUTH_PATHS.signOut,
    {},
    options,
    (response, body) =>
      HttpClientResponse.matchStatus(response, {
        200: () => readDecodedJson(body, decodeSignOut).pipe(Effect.asVoid),
        orElse: httpStatusError,
      }),
  );
});
