import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect, Redacted, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import {
  AccountScope,
  AuthCredentialsRejected,
  AuthProtocolError,
  AuthUserId,
  CONVEX_TOKEN_REFRESH_MARGIN_MS,
  INITIAL_SESSION_EPOCH,
  isConvexTokenFresh,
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

function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function makeSyntheticJwt(
  payload: Record<string, unknown>,
): Redacted.Redacted<string> {
  const header = toBase64Url(JSON.stringify({ alg: "EdDSA", typ: "JWT" }));
  const body = toBase64Url(JSON.stringify(payload));
  return Redacted.make(`${header}.${body}.synthetic-signature`);
}

const NOW_MS = 1_700_000_000_000;
const ISSUER = BackendOrigin.make("https://fixture-reader.convex.site");
const USER_ID = AuthUserId.make("user_fixture_1");
const SESSION_ID = SessionId.make("sess_fixture_1");
const NO_RETRY: AuthProtocolOptions = {
  requestTimeout: "5 seconds",
  maxReadRetries: 0,
  retryBaseDelay: "50 millis",
};

function stubTransport(
  buildResponse: () => Response,
): PrivateAuthTransportInterface {
  return {
    send: (_handle, request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, buildResponse())),
    clearCredentials: () => Effect.void,
    resolveReader: () => Effect.succeedNone,
    readOfflineReader: () => Effect.succeedNone,
    writeOfflineReader: () => Effect.void,
    clearOfflineReader: () => Effect.void,
  };
}

function jsonResp(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AuthModels and AuthTransport contracts", () => {
  it.effect(
    "parses valid Convex JWT claims and rejects malformed, expired, or mismatched tokens without leaking",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const nowMs = yield* Clock.currentTimeMillis;
        const expSeconds = Math.floor(nowMs / 1000) + 900;
        const valid = makeSyntheticJwt({
          iss: ISSUER,
          aud: "convex",
          sub: USER_ID,
          sessionId: SESSION_ID,
          exp: expSeconds,
        });

        const claims = yield* parseConvexJwtClaims(valid, {
          issuer: ISSUER,
          subject: USER_ID,
          sessionId: SESSION_ID,
          nowMs,
        });
        expect(claims).toEqual({
          issuer: ISSUER,
          subject: USER_ID,
          sessionId: SESSION_ID,
          expiresAtMs: expSeconds * 1000,
        });
        expect(
          isConvexTokenFresh(nowMs + CONVEX_TOKEN_REFRESH_MARGIN_MS, nowMs),
        ).toBe(false);
        expect(
          isConvexTokenFresh(nowMs + CONVEX_TOKEN_REFRESH_MARGIN_MS + 1, nowMs),
        ).toBe(true);

        const secretMarker = "secret-jwt-marker-do-not-leak";
        const invalidCases: ReadonlyArray<
          readonly [Redacted.Redacted<string>, AuthProtocolError]
        > = [
          [
            Redacted.make(`not-a-jwt.${secretMarker}`),
            new AuthProtocolError({ reason: "invalid_token" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "other",
              sub: USER_ID,
              sessionId: SESSION_ID,
              exp: expSeconds,
            }),
            new AuthProtocolError({ reason: "invalid_token" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "convex",
              sub: USER_ID,
              sessionId: SESSION_ID,
              exp: Math.floor(nowMs / 1000) - 5,
            }),
            new AuthProtocolError({ reason: "invalid_token" }),
          ],
          [
            makeSyntheticJwt({
              iss: "https://other.convex.site",
              aud: "convex",
              sub: USER_ID,
              sessionId: SESSION_ID,
              exp: expSeconds,
            }),
            new AuthProtocolError({ reason: "token_mismatch" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "convex",
              sub: "other_user",
              sessionId: SESSION_ID,
              exp: expSeconds,
            }),
            new AuthProtocolError({ reason: "token_mismatch" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "convex",
              sub: USER_ID,
              sessionId: "other_session",
              exp: expSeconds,
            }),
            new AuthProtocolError({ reason: "token_mismatch" }),
          ],
        ];

        for (const [token, expected] of invalidCases) {
          const error = yield* Effect.flip(
            parseConvexJwtClaims(token, {
              issuer: ISSUER,
              subject: USER_ID,
              sessionId: SESSION_ID,
              nowMs,
            }),
          );
          expect(error).toEqual(expected);
          expect(JSON.stringify(error)).not.toContain(secretMarker);
          expect(JSON.stringify(error)).not.toContain(Redacted.value(token));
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
        const expSeconds = Math.floor(nowMs / 1000) + ttlSeconds;
        const token = makeSyntheticJwt({
          iss: ISSUER,
          aud: "convex",
          sub: subject,
          sessionId,
          exp: expSeconds,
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
        const config = (origin: string) => ({
          version: 1,
          authBaseUrl: `${origin}/api/auth`,
          convexUrl: "https://shared-fixture.convex.cloud",
          convexSiteUrl: "https://shared-fixture.convex.site",
          capabilities: {
            password: true,
            passkey: true,
            twoFactor: true,
            browserPasskeySignIn: true,
            convexJwt: true,
            mobileProtocolVersions: [1],
          },
        });
        const serverA = yield* parseMobileServerConfig(
          originA,
          config(originA),
        );
        const serverB = yield* parseMobileServerConfig(
          originB,
          config(originB),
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
        const server = yield* parseMobileServerConfig(origin, {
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
        const handle = sessionHandleFor(server);
        const now = () => Clock.currentTimeMillis;

        // 200 { success: false } on /sign-out is not confirmed revocation.
        expect(
          yield* Effect.flip(
            postSignOut(
              stubTransport(() => jsonResp({ success: false }, 200)),
              server,
              handle,
              NO_RETRY,
            ),
          ),
        ).toEqual(new AuthProtocolError({ reason: "malformed" }));

        // 403 from a proxy/WAF on /get-session or /convex/token is AuthProtocolError, never SessionRevoked.
        expect(
          yield* Effect.flip(
            fetchBetterAuthSession(
              stubTransport(() => jsonResp({}, 403)),
              server,
              handle,
              now,
              NO_RETRY,
            ),
          ),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 403 }),
        );
        expect(
          yield* Effect.flip(
            fetchConvexToken(
              stubTransport(() => jsonResp({}, 403)),
              server,
              handle,
              { authUserId: USER_ID, sessionId: SESSION_ID },
              now,
              NO_RETRY,
            ),
          ),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 403 }),
        );

        // 403 INVALID_ORIGIN on /sign-in/email and /ios-handoff/redeem is AuthProtocolError.
        expect(
          yield* Effect.flip(
            postEmailPasswordSignIn(
              stubTransport(() => jsonResp({ code: "INVALID_ORIGIN" }, 403)),
              server,
              handle,
              "reader@example.org",
              Redacted.make("pw"),
              NO_RETRY,
            ),
          ),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 403 }),
        );
        expect(
          yield* Effect.flip(
            postRedeemIosHandoff(
              stubTransport(() => jsonResp({ code: "INVALID_ORIGIN" }, 403)),
              server,
              handle,
              Redacted.make("code"),
              Redacted.make("verifier"),
              NO_RETRY,
            ),
          ),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 403 }),
        );
        expect(
          yield* Effect.flip(
            postRedeemIosHandoff(
              stubTransport(() => jsonResp({ code: "READER_REFUSED" }, 403)),
              server,
              handle,
              Redacted.make("code"),
              Redacted.make("verifier"),
              NO_RETRY,
            ),
          ),
        ).toEqual(new SessionRevoked({ reason: "reader_refused" }));

        // 2FA 429 throttle preserves live challenge; ACCOUNT_TEMPORARILY_LOCKED loses challenge.
        expect(
          yield* postTwoFactorVerify(
            stubTransport(() => jsonResp({ code: "TOO_MANY_REQUESTS" }, 429)),
            server,
            handle,
            "totp",
            Redacted.make("123456"),
            NO_RETRY,
          ),
        ).toEqual({
          _tag: "Rejected",
          error: new AuthCredentialsRejected({ reason: "rate_limited" }),
          disposition: "retryable_code",
        });
        expect(
          yield* postTwoFactorVerify(
            stubTransport(() =>
              jsonResp({ code: "ACCOUNT_TEMPORARILY_LOCKED" }, 429),
            ),
            server,
            handle,
            "totp",
            Redacted.make("123456"),
            NO_RETRY,
          ),
        ).toEqual({
          _tag: "Rejected",
          error: new AuthCredentialsRejected({ reason: "rate_limited" }),
          disposition: "challenge_lost",
        });

        // TOTP_NOT_ENABLED is AuthProtocolError, not retryable_code; 409 backup conflict is retryable.
        expect(
          yield* Effect.flip(
            postTwoFactorVerify(
              stubTransport(() => jsonResp({ code: "TOTP_NOT_ENABLED" }, 400)),
              server,
              handle,
              "totp",
              Redacted.make("123456"),
              NO_RETRY,
            ),
          ),
        ).toEqual(
          new AuthProtocolError({ reason: "http_status", status: 400 }),
        );
        expect(
          yield* postTwoFactorVerify(
            stubTransport(() => jsonResp({}, 409)),
            server,
            handle,
            "backup_code",
            Redacted.make("ABCDE-12345"),
            NO_RETRY,
          ),
        ).toEqual({
          _tag: "Rejected",
          error: new AuthCredentialsRejected({
            reason: "invalid_two_factor_code",
          }),
          disposition: "retryable_code",
        });
      }),
  );
});
