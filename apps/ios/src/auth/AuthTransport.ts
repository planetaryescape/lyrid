import {
  Context,
  type Duration,
  Effect,
  Match,
  Option,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import {
  type AdmittedReader,
  AuthCredentialsRejected,
  AuthOffline,
  AuthProtocolError,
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
  verifyTotp: "/two-factor/verify-totp",
  verifyBackupCode: "/two-factor/verify-backup-code",
  redeemIosHandoff: "/ios-handoff/redeem",
  getSession: "/get-session",
  convexToken: "/convex/token",
  signOut: "/sign-out",
} as const;

/**
 * Private per-server authentication transport and container boundary.
 *
 * Next native adapter contract for iOS:
 * - `send`: execute requests with an isolated per-`SessionHandle` cookie/session
 *   container (`URLSession` + Keychain-backed store, `redirect: "manual"`, no
 *   shared cookie jar across servers or with `WKWebView`).
 * - `clearCredentials`: wipe all cookies and session tokens for `SessionHandle`.
 * - `resolveReader`: query Convex `auth:currentReader` + `readerBootstrap:readerKey`
 *   using the `Redacted` Convex JWT through the non-React Convex client.
 * - `readOfflineReader` / `writeOfflineReader` / `clearOfflineReader`: store and
 *   clear only the non-secret `OfflineReaderSnapshot` scoped to `SessionHandle`.
 */
export interface PrivateAuthTransportInterface {
  readonly send: (
    sessionHandle: SessionHandle,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  >;
  readonly clearCredentials: (
    sessionHandle: SessionHandle,
  ) => Effect.Effect<void>;
  readonly resolveReader: (
    server: DiscoveredServer,
    convexJwt: Redacted.Redacted<string>,
  ) => Effect.Effect<Option.Option<AdmittedReader>, ReaderResolutionError>;
  readonly readOfflineReader: (
    sessionHandle: SessionHandle,
  ) => Effect.Effect<Option.Option<OfflineReaderSnapshot>>;
  readonly writeOfflineReader: (
    sessionHandle: SessionHandle,
    reader: OfflineReaderSnapshot,
  ) => Effect.Effect<void>;
  readonly clearOfflineReader: (
    sessionHandle: SessionHandle,
  ) => Effect.Effect<void>;
}

/** Effect service tag for the injected private authentication transport. */
export class PrivateAuthTransport extends Context.Service<
  PrivateAuthTransport,
  PrivateAuthTransportInterface
>()("@lyrid/ios/PrivateAuthTransport") {}

/** Parsed non-secret Better Auth session identity from `GET /get-session`. */
export interface VerifiedBetterAuthSession {
  readonly sessionId: SessionId;
  readonly authUserId: AuthUserId;
  readonly expiresAtMs: number;
}

/** Parsed response from `POST /sign-in/email`. */
export type PasswordSignInResult =
  | { readonly _tag: "TwoFactorRequired" }
  | { readonly _tag: "SignedIn" };

/** Parsed result of `POST /two-factor/verify-totp` or `/two-factor/verify-backup-code`. */
export type TwoFactorVerifyResult =
  | { readonly _tag: "Verified" }
  | {
      readonly _tag: "Rejected";
      readonly error: AuthCredentialsRejected;
      readonly disposition: "retryable_code" | "challenge_lost";
    };

/** Parsed response from `GET /convex/token`. */
export interface IssuedConvexToken {
  readonly token: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

/** Options controlling request timeouts and idempotent read retries. */
export interface AuthProtocolOptions {
  readonly requestTimeout: Duration.Input;
  readonly maxReadRetries: number;
  readonly retryBaseDelay: Duration.Input;
}

const textEncoder = new TextEncoder();

const BetterAuthErrorWire = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
});

const BetterAuthUserWire = Schema.Struct({
  id: AuthUserId,
  email: Schema.String,
  name: Schema.String,
});

const BetterAuthSessionRecordWire = Schema.Struct({
  id: SessionId,
  userId: AuthUserId,
  expiresAt: Schema.Union([Schema.Finite, Schema.NonEmptyString]),
});

const GetSessionWire = Schema.NullOr(
  Schema.Struct({
    session: BetterAuthSessionRecordWire,
    user: BetterAuthUserWire,
  }),
);

const SignInEmailWire = Schema.Union([
  Schema.Struct({ twoFactorRedirect: Schema.Literal(true) }),
  Schema.Struct({ token: Schema.NonEmptyString, user: BetterAuthUserWire }),
]);

const VerifyTotpWire = Schema.Struct({
  token: Schema.NonEmptyString,
  user: BetterAuthUserWire,
});

const VerifyBackupCodeWire = Schema.Struct({
  user: BetterAuthUserWire,
});

const RedeemHandoffWire = Schema.Struct({
  ok: Schema.Literal(true),
});

const ConvexTokenWire = Schema.Struct({
  token: Schema.NonEmptyString,
});

const SignOutWire = Schema.Struct({
  success: Schema.Boolean,
});

const decodeErrorCode = Schema.decodeUnknownOption(BetterAuthErrorWire);
const decodeGetSession = Schema.decodeUnknownEffect(GetSessionWire);
const decodeSignInEmail = Schema.decodeUnknownEffect(SignInEmailWire);
const decodeVerifyTotp = Schema.decodeUnknownEffect(VerifyTotpWire);
const decodeVerifyBackupCode = Schema.decodeUnknownEffect(VerifyBackupCodeWire);
const decodeRedeemHandoff = Schema.decodeUnknownEffect(RedeemHandoffWire);
const decodeConvexToken = Schema.decodeUnknownEffect(ConvexTokenWire);
const decodeSignOut = Schema.decodeUnknownEffect(SignOutWire);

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
) {
  const contentType = response.headers["content-type"];
  if (contentType !== undefined) {
    const mediaType = (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
    if (
      mediaType !== "" &&
      mediaType !== "application/json" &&
      !(mediaType.startsWith("application/") && mediaType.endsWith("+json"))
    ) {
      return yield* new AuthProtocolError({ reason: "malformed" });
    }
  }

  const declared = Number(response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_AUTH_RESPONSE_BYTES) {
    return yield* new AuthProtocolError({ reason: "too_large" });
  }

  const text = yield* response.text.pipe(Effect.mapError(mapHttpClientError));
  if (textEncoder.encode(text).byteLength > MAX_AUTH_RESPONSE_BYTES) {
    return yield* new AuthProtocolError({ reason: "too_large" });
  }

  return yield* Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: () => new AuthProtocolError({ reason: "malformed" }),
  });
});

function readDecodedJson<A>(
  response: HttpClientResponse.HttpClientResponse,
  decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>,
): Effect.Effect<A, AuthOffline | AuthProtocolError> {
  return readJsonBody(response).pipe(
    Effect.flatMap((json) =>
      decode(json).pipe(
        Effect.mapError(() => new AuthProtocolError({ reason: "malformed" })),
      ),
    ),
  );
}

const readOptionalErrorCode = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const body = yield* Effect.option(readJsonBody(response));
  return Option.flatMap(body, (json) =>
    Option.flatMap(decodeErrorCode(json), (parsed) =>
      Option.fromUndefinedOr(parsed.code),
    ),
  );
});

const executeAuthRequest = Effect.fnUntraced(function* (
  transport: PrivateAuthTransportInterface,
  server: DiscoveredServer,
  sessionHandle: SessionHandle,
  path: (typeof AUTH_PATHS)[keyof typeof AUTH_PATHS],
  request: HttpClientRequest.HttpClientRequest,
  requestTimeout: Duration.Input,
) {
  const targetUrl = `${server.authBaseUrl}${path}`;
  const prepared = request.pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("cache-control", "no-store"),
    HttpClientRequest.setHeader("origin", server.serverOrigin),
  );

  // Leave traceparent/b3 off self-hosted auth servers.
  const responseOption = yield* transport
    .send(sessionHandle, prepared)
    .pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(mapHttpClientError),
      Effect.timeoutOption(requestTimeout),
    );
  if (Option.isNone(responseOption)) {
    return yield* new AuthOffline({ reason: "timeout" });
  }

  const response = responseOption.value;
  if (
    (response.status >= 300 && response.status < 400) ||
    (response.url !== "" && response.url !== targetUrl)
  ) {
    return yield* new AuthProtocolError({
      reason: "redirect_refused",
      status: response.status,
    });
  }

  return response;
});

function isRetryableReadFailure(
  error: AuthOffline | AuthProtocolError | SessionRevoked,
): boolean {
  return Match.value(error).pipe(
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
    }),
  );
}

function retryIdempotentRead<A>(
  options: AuthProtocolOptions,
  effect: Effect.Effect<A, AuthOffline | AuthProtocolError | SessionRevoked>,
): Effect.Effect<A, AuthOffline | AuthProtocolError | SessionRevoked> {
  if (options.maxReadRetries <= 0) return effect;
  return Effect.retry(effect, {
    schedule: Schedule.exponential(options.retryBaseDelay),
    times: options.maxReadRetries,
    while: isRetryableReadFailure,
  });
}

/** `POST <authBaseUrl>/sign-in/email`. Never retried to avoid burning attempt budgets. */
export const postEmailPasswordSignIn = Effect.fn("AuthTransport.signInEmail")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    email: string,
    password: Redacted.Redacted<string>,
    options: AuthProtocolOptions,
  ) {
    const request = HttpClientRequest.post(
      `${server.authBaseUrl}${AUTH_PATHS.signInEmail}`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        email,
        password: Redacted.value(password),
      }),
    );
    const response = yield* executeAuthRequest(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.signInEmail,
      request,
      options.requestTimeout,
    );

    return yield* HttpClientResponse.matchStatus(response, {
      200: (res) =>
        readDecodedJson(res, decodeSignInEmail).pipe(
          Effect.map((parsed): PasswordSignInResult =>
            "twoFactorRedirect" in parsed
              ? { _tag: "TwoFactorRequired" }
              : { _tag: "SignedIn" },
          ),
        ),
      400: () =>
        Effect.fail(
          new AuthCredentialsRejected({ reason: "invalid_credentials" }),
        ),
      401: () =>
        Effect.fail(
          new AuthCredentialsRejected({ reason: "invalid_credentials" }),
        ),
      403: (res) =>
        readOptionalErrorCode(res).pipe(
          Effect.flatMap(
            (
              code,
            ): Effect.Effect<never, AuthCredentialsRejected | SessionRevoked> =>
              Option.isSome(code) && code.value === "READER_REFUSED"
                ? Effect.fail(new SessionRevoked({ reason: "reader_refused" }))
                : Effect.fail(
                    new AuthCredentialsRejected({
                      reason: "invalid_credentials",
                    }),
                  ),
          ),
        ),
      429: () =>
        Effect.fail(new AuthCredentialsRejected({ reason: "rate_limited" })),
      orElse: (res) =>
        Effect.fail(
          new AuthProtocolError({ reason: "http_status", status: res.status }),
        ),
    });
  },
);

const classifyTwoFactorFailure = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
): Effect.fn.Return<TwoFactorVerifyResult> {
  const code = yield* readOptionalErrorCode(response);
  if (Option.isSome(code)) {
    if (
      code.value === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" ||
      code.value === "TOO_MANY_REQUESTS"
    ) {
      return {
        _tag: "Rejected",
        error: new AuthCredentialsRejected({ reason: "rate_limited" }),
        disposition: "challenge_lost",
      };
    }
    if (code.value === "INVALID_TWO_FACTOR_COOKIE") {
      return {
        _tag: "Rejected",
        error: new AuthCredentialsRejected({
          reason: "invalid_two_factor_code",
        }),
        disposition: "challenge_lost",
      };
    }
  }
  return {
    _tag: "Rejected",
    error: new AuthCredentialsRejected({ reason: "invalid_two_factor_code" }),
    disposition: "retryable_code",
  };
});

/**
 * `POST <authBaseUrl>/two-factor/verify-totp` or `/two-factor/verify-backup-code`.
 * Never retried so single-use backup codes and 2FA attempt counters are never replayed.
 */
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
    const request = HttpClientRequest.post(`${server.authBaseUrl}${path}`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ code: Redacted.value(code) }),
    );
    const response = yield* executeAuthRequest(
      transport,
      server,
      sessionHandle,
      path,
      request,
      options.requestTimeout,
    );

    return yield* HttpClientResponse.matchStatus(response, {
      200: (res) =>
        readDecodedJson(
          res,
          mode === "totp" ? decodeVerifyTotp : decodeVerifyBackupCode,
        ).pipe(Effect.as<TwoFactorVerifyResult>({ _tag: "Verified" })),
      400: classifyTwoFactorFailure,
      401: classifyTwoFactorFailure,
      429: () =>
        Effect.succeed<TwoFactorVerifyResult>({
          _tag: "Rejected",
          error: new AuthCredentialsRejected({ reason: "rate_limited" }),
          disposition: "challenge_lost",
        }),
      orElse: (res) =>
        Effect.fail(
          new AuthProtocolError({ reason: "http_status", status: res.status }),
        ),
    });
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
    const request = HttpClientRequest.post(
      `${server.authBaseUrl}${AUTH_PATHS.redeemIosHandoff}`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        code: Redacted.value(code),
        verifier: Redacted.value(verifier),
      }),
    );
    const response = yield* executeAuthRequest(
      transport,
      server,
      sessionHandle,
      AUTH_PATHS.redeemIosHandoff,
      request,
      options.requestTimeout,
    );

    return yield* HttpClientResponse.matchStatus(response, {
      200: (res) =>
        readDecodedJson(res, decodeRedeemHandoff).pipe(Effect.asVoid),
      400: () =>
        Effect.fail(new AuthCredentialsRejected({ reason: "invalid_handoff" })),
      403: (res) =>
        readOptionalErrorCode(res).pipe(
          Effect.flatMap(
            (
              errorCode,
            ): Effect.Effect<
              never,
              AuthCredentialsRejected | SessionRevoked
            > => {
              if (
                Option.isSome(errorCode) &&
                errorCode.value === "READER_REFUSED"
              ) {
                return Effect.fail(
                  new SessionRevoked({ reason: "reader_refused" }),
                );
              }
              if (
                Option.isSome(errorCode) &&
                errorCode.value === "HANDOFF_DISABLED"
              ) {
                return Effect.fail(
                  new AuthCredentialsRejected({ reason: "handoff_disabled" }),
                );
              }
              return Effect.fail(
                new AuthCredentialsRejected({ reason: "invalid_handoff" }),
              );
            },
          ),
        ),
      429: () =>
        Effect.fail(new AuthCredentialsRejected({ reason: "rate_limited" })),
      orElse: (res) =>
        Effect.fail(
          new AuthProtocolError({ reason: "http_status", status: res.status }),
        ),
    });
  },
);

/**
 * `GET <authBaseUrl>/get-session`.
 * Read-only and idempotent: retries transient transport/5xx failures within
 * bounds, never retrying `401`/`403` or `null` revocation responses.
 */
export const fetchBetterAuthSession = Effect.fn("AuthTransport.getSession")(
  function* (
    transport: PrivateAuthTransportInterface,
    server: DiscoveredServer,
    sessionHandle: SessionHandle,
    nowMs: () => Effect.Effect<number>,
    options: AuthProtocolOptions,
  ) {
    const targetUrl = `${server.authBaseUrl}${AUTH_PATHS.getSession}`;
    return yield* retryIdempotentRead(
      options,
      Effect.gen(function* () {
        const response = yield* executeAuthRequest(
          transport,
          server,
          sessionHandle,
          AUTH_PATHS.getSession,
          HttpClientRequest.get(targetUrl),
          options.requestTimeout,
        );

        return yield* HttpClientResponse.matchStatus(response, {
          200: (res) =>
            Effect.gen(function* () {
              const parsed = yield* readDecodedJson(res, decodeGetSession);
              if (parsed === null) {
                return Option.none<VerifiedBetterAuthSession>();
              }
              if (parsed.session.userId !== parsed.user.id) {
                return yield* new AuthProtocolError({ reason: "malformed" });
              }
              const rawExpiry = parsed.session.expiresAt;
              const expiresAtMs =
                typeof rawExpiry === "number"
                  ? rawExpiry
                  : Date.parse(rawExpiry);
              if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
                return yield* new AuthProtocolError({ reason: "malformed" });
              }
              const currentNow = yield* nowMs();
              if (expiresAtMs <= currentNow) {
                return yield* new SessionRevoked({ reason: "expired" });
              }
              return Option.some<VerifiedBetterAuthSession>({
                sessionId: parsed.session.id,
                authUserId: parsed.session.userId,
                expiresAtMs: Math.floor(expiresAtMs),
              });
            }),
          401: () => Effect.fail(new SessionRevoked({ reason: "revoked" })),
          403: () => Effect.fail(new SessionRevoked({ reason: "revoked" })),
          orElse: (res) =>
            Effect.fail(
              new AuthProtocolError({
                reason: "http_status",
                status: res.status,
              }),
            ),
        });
      }),
    );
  },
);

/**
 * `GET <authBaseUrl>/convex/token`.
 * Read-only and idempotent: retries transient transport/5xx failures within
 * bounds, never retrying `401`/`403` revocations or malformed/mismatched JWTs.
 */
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
    const targetUrl = `${server.authBaseUrl}${AUTH_PATHS.convexToken}`;
    return yield* retryIdempotentRead(
      options,
      Effect.gen(function* () {
        const response = yield* executeAuthRequest(
          transport,
          server,
          sessionHandle,
          AUTH_PATHS.convexToken,
          HttpClientRequest.get(targetUrl),
          options.requestTimeout,
        );

        return yield* HttpClientResponse.matchStatus(response, {
          200: (res) =>
            Effect.gen(function* () {
              const parsed = yield* readDecodedJson(res, decodeConvexToken);
              const redacted = Redacted.make(parsed.token);
              const currentNow = yield* nowMs();
              const claims = yield* parseConvexJwtClaims(redacted, {
                issuer: server.convexSiteUrl,
                subject: expected.authUserId,
                sessionId: expected.sessionId,
                nowMs: currentNow,
              });
              return {
                token: redacted,
                expiresAtMs: claims.expiresAtMs,
              } satisfies IssuedConvexToken;
            }),
          401: () => Effect.fail(new SessionRevoked({ reason: "revoked" })),
          403: () => Effect.fail(new SessionRevoked({ reason: "revoked" })),
          orElse: (res) =>
            Effect.fail(
              new AuthProtocolError({
                reason: "http_status",
                status: res.status,
              }),
            ),
        });
      }),
    );
  },
);

/** `POST <authBaseUrl>/sign-out`. Never retried; local fencing already completed. */
export const postSignOut = Effect.fn("AuthTransport.signOut")(function* (
  transport: PrivateAuthTransportInterface,
  server: DiscoveredServer,
  sessionHandle: SessionHandle,
  options: AuthProtocolOptions,
) {
  const request = HttpClientRequest.post(
    `${server.authBaseUrl}${AUTH_PATHS.signOut}`,
  ).pipe(HttpClientRequest.bodyJsonUnsafe({}));
  const response = yield* executeAuthRequest(
    transport,
    server,
    sessionHandle,
    AUTH_PATHS.signOut,
    request,
    options.requestTimeout,
  );

  return yield* HttpClientResponse.matchStatus(response, {
    200: (res) => readDecodedJson(res, decodeSignOut).pipe(Effect.asVoid),
    401: () => Effect.void,
    orElse: (res) =>
      Effect.fail(
        new AuthProtocolError({ reason: "http_status", status: res.status }),
      ),
  });
});
