import { describe, expect, it } from "@effect/vitest";
import { Clock, Deferred, Effect, Fiber, Redacted, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import {
  AccountScope,
  AuthCredentialsRejected,
  AuthOffline,
  AuthProtocolError,
  AuthUserId,
  CONVEX_TOKEN_REFRESH_MARGIN_MS,
  INITIAL_SESSION_EPOCH,
  isConvexTokenFresh,
  MAX_AUTH_RESPONSE_BYTES,
  nextSessionEpoch,
  parseConvexJwtClaims,
  ReaderId,
  sameAccountScope,
  SessionId,
  SessionRevoked,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  type AuthProtocolOptions,
  fetchBetterAuthSession,
  fetchConvexToken,
  postEmailPasswordSignIn,
  postEmailSignUp,
  postRedeemIosHandoff,
  postSignOut,
  postTwoFactorVerify,
  type PrivateAuthTransportInterface,
} from "../src/auth/AuthTransport";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import {
  BackendOrigin,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";

const b64url = (v: string) => Buffer.from(v, "utf8").toString("base64url");

const makeJwt = (payload: Record<string, unknown>) =>
  Redacted.make(
    `${b64url(JSON.stringify({ alg: "EdDSA", typ: "JWT" }))}.${b64url(JSON.stringify(payload))}.sig`,
  );

const NOW_MS = 1_700_000_000_000;
const ISSUER = BackendOrigin.make("https://fixture-reader.convex.site");
const USER_ID = AuthUserId.make("user_fixture_1");
const SESSION_ID = SessionId.make("sess_fixture_1");
const NO_RETRY: AuthProtocolOptions = {
  requestTimeout: "5 seconds",
  maxReadRetries: 0,
  retryBaseDelay: "50 millis",
};

const stub = (
  body: unknown,
  status: number,
): PrivateAuthTransportInterface => ({
  send: (_h, req) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        req,
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      ),
    ),
  clearCredentials: () => Effect.void,
  resolveReader: () => Effect.succeedNone,
  readOfflineReader: () => Effect.succeedNone,
  writeOfflineReader: () => Effect.void,
  clearOfflineReader: () => Effect.void,
});

const makeConfig = (origin: string) => ({
  version: 1,
  authBaseUrl: `${origin}/api/auth`,
  convexUrl: "https://fixture-reader.convex.cloud",
  convexSiteUrl: ISSUER,
  capabilities: {
    password: true,
    passkey: true,
    twoFactor: true,
    browserPasskeySignIn: true,
    convexJwt: true,
    mobileProtocolVersions: [1],
  },
});

describe("AuthModels and AuthTransport contracts", () => {
  it.effect(
    "bounds stalled and oversized response streams and cancels every abandoned body",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const server = yield* parseMobileServerConfig(
          origin,
          makeConfig(origin),
        );
        for (const mode of [
          "timeout",
          "overflow",
          "declared",
          "interrupt",
        ] as const) {
          let cancelled = false;
          const requested = yield* Deferred.make<void>();
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                mode === "overflow"
                  ? new Uint8Array(MAX_AUTH_RESPONSE_BYTES)
                  : new TextEncoder().encode("{"),
              );
              if (mode === "overflow") controller.enqueue(new Uint8Array(1));
            },
            pull() {
              Deferred.doneUnsafe(requested, Effect.void);
            },
            cancel() {
              cancelled = true;
            },
          });
          const headers = new Headers({ "content-type": "application/json" });
          if (mode === "declared")
            headers.set("content-length", String(MAX_AUTH_RESPONSE_BYTES + 1));
          const transport: PrivateAuthTransportInterface = {
            ...stub(null, 200),
            send: (_h, request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(body, { headers }),
                ),
              ),
          };
          const request = fetchBetterAuthSession(
            transport,
            server,
            sessionHandleFor(server),
            () => Clock.currentTimeMillis,
            { ...NO_RETRY, requestTimeout: "50 millis" },
          );
          const fiber = yield* Effect.forkScoped(Effect.flip(request));
          if (mode === "timeout" || mode === "interrupt") {
            yield* Deferred.await(requested);
          }
          if (mode === "interrupt") {
            yield* Fiber.interrupt(fiber);
          } else {
            if (mode === "timeout") {
              yield* TestClock.adjust("500 millis");
              expect(fiber.pollUnsafe()).toBeDefined();
            }
            expect(yield* Fiber.join(fiber)).toEqual(
              mode === "timeout"
                ? new AuthOffline({ reason: "timeout" })
                : new AuthProtocolError({ reason: "too_large" }),
            );
          }
          expect(cancelled).toBe(true);
          expect(body.locked).toBe(false);
        }
      }).pipe(Effect.scoped),
  );
  it.effect(
    "parses valid Convex JWT claims and rejects malformed, expired, or mismatched tokens without leaking",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const nowMs = yield* Clock.currentTimeMillis;
        const exp = Math.floor(nowMs / 1000) + 900;
        const base = {
          iss: ISSUER,
          aud: "convex",
          sub: USER_ID,
          sessionId: SESSION_ID,
          exp,
        };
        const expected = {
          issuer: ISSUER,
          subject: USER_ID,
          sessionId: SESSION_ID,
          nowMs,
        };

        expect(yield* parseConvexJwtClaims(makeJwt(base), expected)).toEqual({
          issuer: ISSUER,
          subject: USER_ID,
          sessionId: SESSION_ID,
          expiresAtMs: exp * 1000,
        });
        expect(
          isConvexTokenFresh(nowMs + CONVEX_TOKEN_REFRESH_MARGIN_MS, nowMs),
        ).toBe(false);
        expect(
          isConvexTokenFresh(nowMs + CONVEX_TOKEN_REFRESH_MARGIN_MS + 1, nowMs),
        ).toBe(true);

        const secret = "secret-jwt-marker-do-not-leak";
        const bad = new AuthProtocolError({ reason: "invalid_token" });
        const mismatch = new AuthProtocolError({ reason: "token_mismatch" });
        const cases: ReadonlyArray<
          readonly [Redacted.Redacted<string>, AuthProtocolError]
        > = [
          [Redacted.make(`not-a-jwt.${secret}`), bad],
          [makeJwt({ ...base, aud: "other" }), bad],
          [makeJwt({ ...base, exp: Math.floor(nowMs / 1000) - 5 }), bad],
          [makeJwt({ ...base, iss: "https://other.convex.site" }), mismatch],
          [makeJwt({ ...base, sub: "other_user" }), mismatch],
          [makeJwt({ ...base, sessionId: "other_session" }), mismatch],
        ];
        for (const [token, expectedErr] of cases) {
          const err = yield* Effect.flip(parseConvexJwtClaims(token, expected));
          expect(err).toEqual(expectedErr);
          expect(JSON.stringify(err)).not.toContain(secret);
          expect(JSON.stringify(err)).not.toContain(Redacted.value(token));
        }
      }),
  );

  it.effect.prop(
    "round-trips schema-generated subject and session IDs through Convex JWT claim parsing",
    [
      Schema.NonEmptyString.check(Schema.isMaxLength(48)),
      Schema.NonEmptyString.check(Schema.isMaxLength(48)),
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(3600),
      ),
    ],
    ([rawUser, rawSession, ttlSeconds]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const nowMs = yield* Clock.currentTimeMillis;
        const subject = AuthUserId.make(rawUser);
        const sessionId = SessionId.make(rawSession);
        const token = makeJwt({
          iss: ISSUER,
          aud: "convex",
          sub: subject,
          sessionId,
          exp: Math.floor(nowMs / 1000) + ttlSeconds,
        });
        const parsed = yield* parseConvexJwtClaims(token, {
          issuer: ISSUER,
          subject,
          sessionId,
          nowMs,
        });
        expect(parsed.subject).toBe(subject);
        expect(parsed.sessionId).toBe(sessionId);
        expect(isConvexTokenFresh(parsed.expiresAtMs, nowMs)).toBe(
          ttlSeconds * 1000 > CONVEX_TOKEN_REFRESH_MARGIN_MS,
        );
      }),
  );

  it.effect(
    "isolates per-server session handles and compares all AccountScope fields including isOwner",
    () =>
      Effect.gen(function* () {
        const originA = yield* parseServerOrigin("https://a.example.org");
        const originB = yield* parseServerOrigin("https://b.example.org");
        const serverA = yield* parseMobileServerConfig(
          originA,
          makeConfig(originA),
        );
        const serverB = yield* parseMobileServerConfig(
          originB,
          makeConfig(originB),
        );
        expect(sessionHandleFor(serverA)).not.toBe(sessionHandleFor(serverB));

        const scopeA = AccountScope.make({
          serverOrigin: serverA.serverOrigin,
          sessionHandle: sessionHandleFor(serverA),
          authUserId: USER_ID,
          readerId: ReaderId.make("default_user"),
          sessionId: SESSION_ID,
          isOwner: true,
          epoch: INITIAL_SESSION_EPOCH,
        });
        expect(sameAccountScope(scopeA, scopeA)).toBe(true);
        expect(
          sameAccountScope(
            scopeA,
            AccountScope.make({
              ...scopeA,
              serverOrigin: serverB.serverOrigin,
              sessionHandle: sessionHandleFor(serverB),
            }),
          ),
        ).toBe(false);
        expect(
          sameAccountScope(
            scopeA,
            AccountScope.make({ ...scopeA, isOwner: false }),
          ),
        ).toBe(false);
        expect(
          sameAccountScope(
            scopeA,
            AccountScope.make({
              ...scopeA,
              epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
            }),
          ),
        ).toBe(false);
      }),
  );

  it.effect(
    "matches Better Auth 1.6.33 error and status contracts on sign-out, 403, 409, and 2FA 429",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const server = yield* parseMobileServerConfig(
          origin,
          makeConfig(origin),
        );
        const handle = sessionHandleFor(server);
        const now = () => Clock.currentTimeMillis;
        const err403 = new AuthProtocolError({
          reason: "http_status",
          status: 403,
        });
        const handoff = (body: unknown, status: number) =>
          postRedeemIosHandoff(
            stub(body, status),
            server,
            handle,
            Redacted.make("c"),
            Redacted.make("v"),
            NO_RETRY,
          );
        const tfa = (
          body: unknown,
          status: number,
          mode: "totp" | "backup_code" = "totp",
        ) =>
          postTwoFactorVerify(
            stub(body, status),
            server,
            handle,
            mode,
            Redacted.make("123456"),
            NO_RETRY,
          );

        expect(
          yield* Effect.flip(
            postSignOut(
              stub({ success: false }, 200),
              server,
              handle,
              NO_RETRY,
            ),
          ),
        ).toEqual(new AuthProtocolError({ reason: "malformed" }));
        expect(
          yield* Effect.flip(
            postSignOut(stub({}, 401), server, handle, NO_RETRY),
          ),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 401 }),
        );
        expect(
          yield* Effect.flip(
            fetchBetterAuthSession(
              stub({}, 403),
              server,
              handle,
              now,
              NO_RETRY,
            ),
          ),
        ).toEqual(err403);
        expect(
          yield* Effect.flip(
            fetchConvexToken(
              stub({}, 403),
              server,
              handle,
              { authUserId: USER_ID, sessionId: SESSION_ID },
              now,
              NO_RETRY,
            ),
          ),
        ).toEqual(err403);
        expect(
          yield* Effect.flip(
            postEmailPasswordSignIn(
              stub({ code: "INVALID_ORIGIN" }, 403),
              server,
              handle,
              "r@example.org",
              Redacted.make("pw"),
              NO_RETRY,
            ),
          ),
        ).toEqual(err403);
        expect(
          yield* Effect.flip(handoff({ code: "INVALID_ORIGIN" }, 403)),
        ).toEqual(err403);
        expect(
          yield* Effect.flip(handoff({ code: "READER_REFUSED" }, 403)),
        ).toEqual(new SessionRevoked({ reason: "reader_refused" }));

        expect(yield* tfa({ code: "TOO_MANY_REQUESTS" }, 429)).toEqual({
          _tag: "Rejected",
          error: new AuthCredentialsRejected({ reason: "rate_limited" }),
          disposition: "retryable_code",
        });
        expect(yield* tfa({ code: "ACCOUNT_TEMPORARILY_LOCKED" }, 429)).toEqual(
          {
            _tag: "Rejected",
            error: new AuthCredentialsRejected({ reason: "rate_limited" }),
            disposition: "challenge_lost",
          },
        );
        expect(
          yield* Effect.flip(tfa({ code: "TOTP_NOT_ENABLED" }, 400)),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 400 }),
        );
        expect(yield* tfa({}, 409, "backup_code")).toEqual({
          _tag: "Rejected",
          error: new AuthCredentialsRejected({
            reason: "invalid_two_factor_code",
          }),
          disposition: "retryable_code",
        });
      }),
  );

  it.effect(
    "posts sign-up with name, email and password and maps Better Auth sign-up rejections",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://join.example.org");
        const server = yield* parseMobileServerConfig(
          origin,
          makeConfig(origin),
        );
        const handle = sessionHandleFor(server);
        const sent: Array<{
          readonly url: string;
          readonly method: string;
          readonly body: unknown;
        }> = [];
        const transport: PrivateAuthTransportInterface = {
          ...stub({ token: "synthetic", user: {} }, 200),
          send: (_h, request) =>
            Effect.gen(function* () {
              sent.push({
                url: request.url,
                method: request.method,
                body:
                  request.body._tag === "Uint8Array"
                    ? JSON.parse(new TextDecoder().decode(request.body.body))
                    : null,
              });
              return yield* Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ token: "synthetic" }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                  }),
                ),
              );
            }),
        };
        yield* postEmailSignUp(
          transport,
          server,
          handle,
          "Sam",
          "sam@example.org",
          Redacted.make("long-enough-password"),
          NO_RETRY,
        );
        expect(sent).toEqual([
          {
            url: `${server.authBaseUrl}/sign-up/email`,
            method: "POST",
            body: {
              name: "Sam",
              email: "sam@example.org",
              password: "long-enough-password",
            },
          },
        ]);

        const signUp = (body: unknown, status: number) =>
          postEmailSignUp(
            stub(body, status),
            server,
            handle,
            "Sam",
            "sam@example.org",
            Redacted.make("long-enough-password"),
            NO_RETRY,
          );
        const cases: ReadonlyArray<
          readonly [
            unknown,
            number,
            AuthCredentialsRejected | AuthProtocolError,
          ]
        > = [
          [
            { code: "SIGN_UP_CLOSED" },
            403,
            new AuthCredentialsRejected({ reason: "sign_up_closed" }),
          ],
          [
            { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" },
            422,
            new AuthCredentialsRejected({ reason: "email_taken" }),
          ],
          [
            { code: "PASSWORD_TOO_LONG" },
            422,
            new AuthCredentialsRejected({ reason: "password_too_long" }),
          ],
          [
            { code: "PASSWORD_TOO_SHORT" },
            400,
            new AuthCredentialsRejected({ reason: "password_too_short" }),
          ],
          [
            { code: "INVALID_EMAIL" },
            400,
            new AuthCredentialsRejected({ reason: "invalid_email" }),
          ],
          [
            { code: "TOO_MANY_REQUESTS" },
            429,
            new AuthCredentialsRejected({ reason: "sign_up_rate_limited" }),
          ],
          [
            { code: "TOO_MANY_REQUESTS" },
            400,
            new AuthCredentialsRejected({ reason: "sign_up_rate_limited" }),
          ],
          [{}, 422, new AuthCredentialsRejected({ reason: "sign_up_failed" })],
          [
            { code: "OTHER" },
            500,
            new AuthProtocolError({ reason: "http_status", status: 500 }),
          ],
        ];
        for (const [body, status, expected] of cases) {
          expect(yield* Effect.flip(signUp(body, status))).toEqual(expected);
        }
      }),
  );
});
