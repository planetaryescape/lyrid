import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  AccountScope,
  AuthProtocolError,
  AuthUserId,
  CONVEX_TOKEN_REFRESH_MARGIN_MS,
  INITIAL_SESSION_EPOCH,
  isConvexTokenFresh,
  nextSessionEpoch,
  parseConvexJwtClaims,
  ReaderId,
  sameAccountScope,
  serverReaderKey,
  SessionId,
  sessionHandleFor,
} from "../src/auth/AuthModels";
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

describe("AuthModels", () => {
  it.effect(
    "parses valid Convex JWT claims and enforces issuer, subject, sessionId, and expiry",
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
        expect(isConvexTokenFresh(claims.expiresAtMs, nowMs)).toBe(true);
        expect(
          isConvexTokenFresh(nowMs + CONVEX_TOKEN_REFRESH_MARGIN_MS, nowMs),
        ).toBe(false);
        expect(
          isConvexTokenFresh(nowMs + CONVEX_TOKEN_REFRESH_MARGIN_MS + 1, nowMs),
        ).toBe(true);
      }),
  );

  it.effect(
    "rejects malformed, expired, and mismatched JWTs without leaking raw token text",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const nowMs = yield* Clock.currentTimeMillis;
        const secretMarker = "secret-jwt-marker-do-not-leak";
        const invalidCases: ReadonlyArray<
          readonly [Redacted.Redacted<string>, AuthProtocolError]
        > = [
          [
            Redacted.make(`not-a-jwt.${secretMarker}`),
            new AuthProtocolError({ reason: "invalid_token" }),
          ],
          [
            Redacted.make(`a.${secretMarker}!!.c`),
            new AuthProtocolError({ reason: "invalid_token" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "other",
              sub: USER_ID,
              sessionId: SESSION_ID,
              exp: Math.floor(nowMs / 1000) + 300,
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
              iss: "https://other-deployment.convex.site",
              aud: "convex",
              sub: USER_ID,
              sessionId: SESSION_ID,
              exp: Math.floor(nowMs / 1000) + 300,
            }),
            new AuthProtocolError({ reason: "token_mismatch" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "convex",
              sub: "other_user",
              sessionId: SESSION_ID,
              exp: Math.floor(nowMs / 1000) + 300,
            }),
            new AuthProtocolError({ reason: "token_mismatch" }),
          ],
          [
            makeSyntheticJwt({
              iss: ISSUER,
              aud: "convex",
              sub: USER_ID,
              sessionId: "other_session",
              exp: Math.floor(nowMs / 1000) + 300,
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
        expect(parsed.expiresAtMs).toBe(expSeconds * 1000);
        expect(isConvexTokenFresh(parsed.expiresAtMs, nowMs)).toBe(
          ttlSeconds * 1000 > CONVEX_TOKEN_REFRESH_MARGIN_MS,
        );
      }),
  );

  it.effect(
    "isolates per-server reader keys and scopes even when two servers share a backend and readerId",
    () =>
      Effect.gen(function* () {
        const originA = yield* parseServerOrigin("https://a.example.org");
        const originB = yield* parseServerOrigin("https://b.example.org");
        const sharedPayload = (origin: string) => ({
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
          sharedPayload(originA),
        );
        const serverB = yield* parseMobileServerConfig(
          originB,
          sharedPayload(originB),
        );
        const defaultReader = ReaderId.make("default_user");

        expect(sessionHandleFor(serverA)).not.toBe(sessionHandleFor(serverB));
        expect(serverReaderKey(serverA.serverOrigin, defaultReader)).not.toBe(
          serverReaderKey(serverB.serverOrigin, defaultReader),
        );

        const scopeA = AccountScope.make({
          serverOrigin: serverA.serverOrigin,
          sessionHandle: sessionHandleFor(serverA),
          authUserId: USER_ID,
          readerId: defaultReader,
          sessionId: SESSION_ID,
          isOwner: true,
          epoch: INITIAL_SESSION_EPOCH,
        });
        const scopeB = AccountScope.make({
          ...scopeA,
          serverOrigin: serverB.serverOrigin,
          sessionHandle: sessionHandleFor(serverB),
        });
        const scopeANext = AccountScope.make({
          ...scopeA,
          epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
        });

        expect(sameAccountScope(scopeA, scopeA)).toBe(true);
        expect(sameAccountScope(scopeA, scopeB)).toBe(false);
        expect(sameAccountScope(scopeA, scopeANext)).toBe(false);
      }),
  );
});
