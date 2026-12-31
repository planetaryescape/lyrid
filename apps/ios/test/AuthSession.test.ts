import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Logger,
  Metric,
  Option,
  Queue,
  Redacted,
  References,
  Stream,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { OtlpExporter } from "effect/observability";
import { TestClock } from "effect/testing";
import {
  AdmittedReader,
  AuthCredentialsRejected,
  AuthOffline,
  AuthProtocolError,
  AuthScopeChanged,
  type OfflineReaderSnapshot,
  ReaderId,
  type SessionEvent,
  type SessionHandle,
  SessionRequired,
  SessionRevoked,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  AuthSession,
  type AuthSessionOptions,
  makeAuthSessionLayer,
} from "../src/auth/AuthSession";
import {
  AUTH_PATHS,
  PrivateAuthTransport,
  type PrivateAuthTransportInterface,
} from "../src/auth/AuthTransport";
import {
  type DiscoveredServer,
  parseMobileServerConfig,
} from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import { localTelemetry } from "../src/telemetry/Telemetry";

const FIXTURE_PASSWORD = "fixture-only-password-1234";
const FIXTURE_TOTP = "654321";
const FIXTURE_BACKUP = "ABCDE-12345";
const FIXTURE_HANDOFF_CODE = "fixture-handoff-code-0123456789abcdef";
const FIXTURE_HANDOFF_VERIFIER =
  "fixture-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";

function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function makeJwt(claims: {
  readonly iss: string;
  readonly sub: string;
  readonly sessionId: string;
  readonly expSeconds: number;
  readonly kid?: string;
}): string {
  const header = toBase64Url(
    JSON.stringify({
      alg: "EdDSA",
      typ: "JWT",
      ...(claims.kid !== undefined ? { kid: claims.kid } : {}),
    }),
  );
  const payload = toBase64Url(
    JSON.stringify({
      iss: claims.iss,
      aud: "convex",
      sub: claims.sub,
      sessionId: claims.sessionId,
      exp: claims.expSeconds,
      iat: claims.expSeconds - 900,
    }),
  );
  return `${header}.${payload}.fixture-sig`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function makeServer(
  originInput: string,
  overrides: {
    readonly convexUrl?: string;
    readonly convexSiteUrl?: string;
  } = {},
): Effect.Effect<DiscoveredServer> {
  return Effect.gen(function* () {
    const origin = yield* parseServerOrigin(originInput);
    return yield* parseMobileServerConfig(origin, {
      version: 1,
      authBaseUrl: `${origin}/api/auth`,
      convexUrl: overrides.convexUrl ?? "https://fixture-reader.convex.cloud",
      convexSiteUrl:
        overrides.convexSiteUrl ?? "https://fixture-reader.convex.site",
      capabilities: {
        password: true,
        passkey: true,
        twoFactor: true,
        browserPasskeySignIn: true,
        convexJwt: true,
        mobileProtocolVersions: [1],
      },
    });
  }).pipe(Effect.orDie);
}

interface SyntheticUserConfig {
  readonly email: string;
  readonly userId: string;
  readonly readerId: string;
  readonly isOwner: boolean;
  readonly requireTwoFactor?: boolean;
}

type HttpOverride = (
  handle: SessionHandle,
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
>;

interface SyntheticFixtureControl {
  readonly layer: Layer.Layer<PrivateAuthTransport>;
  readonly getRequestCount: (path: string) => number;
  readonly getCookie: (handle: SessionHandle) => string | undefined;
  readonly setCookie: (
    handle: SessionHandle,
    cookie: string | undefined,
  ) => void;
  readonly getOfflineSnapshot: (
    handle: SessionHandle,
  ) => OfflineReaderSnapshot | undefined;
  readonly revokeCookie: (cookie: string) => void;
  readonly setAdmitted: (userId: string, admitted: boolean) => void;
  readonly setNextHttpOverride: (path: string, override: HttpOverride) => void;
}

function readJsonRequestBody(
  request: HttpClientRequest.HttpClientRequest,
): Record<string, unknown> {
  if (request.body._tag !== "Uint8Array") return {};
  return JSON.parse(new TextDecoder().decode(request.body.body)) as Record<
    string,
    unknown
  >;
}

/**
 * In-memory per-container Better Auth fixture implementing real endpoint shapes
 * and strict per-`SessionHandle` cookie isolation (no shared cookie store).
 */
function makeSyntheticAuthFixture(options: {
  readonly servers: ReadonlyArray<DiscoveredServer>;
  readonly users: ReadonlyArray<SyntheticUserConfig>;
  readonly tokenTtlSeconds?: number;
}): SyntheticFixtureControl {
  const tokenTtlSeconds = options.tokenTtlSeconds ?? 900;
  const serversByOrigin = new Map<string, DiscoveredServer>(
    options.servers.map((server) => [server.serverOrigin, server]),
  );
  const usersByEmail = new Map(
    options.users.map((user) => [user.email.toLowerCase(), user]),
  );
  const usersById = new Map(options.users.map((user) => [user.userId, user]));
  const admittedByUserId = new Map(
    options.users.map((user) => [user.userId, true]),
  );

  // Strict per-handle container state (never shared across servers).
  const cookiesByHandle = new Map<string, string>();
  const pendingTwoFactorByHandle = new Map<string, string>();
  const offlineSnapshotsByHandle = new Map<string, OfflineReaderSnapshot>();
  const liveSessionsByCookie = new Map<
    string,
    {
      readonly sessionId: string;
      readonly userId: string;
      readonly serverOrigin: string;
      readonly expiresAtMs: number;
    }
  >();
  const requestCounts = new Map<string, number>();
  const overridesByPath = new Map<string, Array<HttpOverride>>();
  let sessionCounter = 0;
  let tokenCounter = 0;
  let usedBackupCode = false;
  let usedHandoffCode = false;

  const issueSession = (
    handle: SessionHandle,
    serverOrigin: string,
    user: SyntheticUserConfig,
    nowMs: number,
  ) => {
    sessionCounter += 1;
    const sessionId = `sess_${sessionCounter}`;
    const cookie = `better-auth.session_token=secret-session-cookie-${sessionCounter}`;
    liveSessionsByCookie.set(cookie, {
      sessionId,
      userId: user.userId,
      serverOrigin,
      expiresAtMs: nowMs + 86_400_000,
    });
    cookiesByHandle.set(handle, cookie);
    pendingTwoFactorByHandle.delete(handle);
    return sessionId;
  };

  const activeSession = (
    handle: SessionHandle,
    origin: string,
    nowMs: number,
  ) => {
    const cookie = cookiesByHandle.get(handle);
    const session =
      cookie !== undefined ? liveSessionsByCookie.get(cookie) : undefined;
    if (
      session === undefined ||
      session.serverOrigin !== origin ||
      session.expiresAtMs <= nowMs
    ) {
      return undefined;
    }
    return session;
  };

  const transport: PrivateAuthTransportInterface = {
    send: (handle, request) =>
      Effect.gen(function* () {
        const url = new URL(request.url);
        const path = url.pathname.replace(/^\/api\/auth/, "");
        requestCounts.set(path, (requestCounts.get(path) ?? 0) + 1);

        const nextOverride = overridesByPath.get(path)?.shift();
        if (nextOverride !== undefined) {
          return yield* nextOverride(handle, request);
        }

        const server = serversByOrigin.get(url.origin);
        if (server === undefined) {
          return HttpClientResponse.fromWeb(request, jsonResponse({}, 404));
        }

        const nowMs = yield* Clock.currentTimeMillis;

        if (path === AUTH_PATHS.signInEmail) {
          const body = readJsonRequestBody(request);
          const email =
            typeof body.email === "string" ? body.email.toLowerCase() : "";
          const user = usersByEmail.get(email);
          if (user === undefined || body.password !== FIXTURE_PASSWORD) {
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ code: "INVALID_EMAIL_OR_PASSWORD" }, 401),
            );
          }
          if (user.requireTwoFactor) {
            pendingTwoFactorByHandle.set(handle, user.userId);
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ twoFactorRedirect: true }),
            );
          }
          const sessionId = issueSession(handle, url.origin, user, nowMs);
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse({
              redirect: false,
              token: `secret-session-token-${sessionId}`,
              user: { id: user.userId, email: user.email, name: "Reader" },
            }),
          );
        }

        if (
          path === AUTH_PATHS.verifyTotp ||
          path === AUTH_PATHS.verifyBackupCode
        ) {
          const userId = pendingTwoFactorByHandle.get(handle);
          const user = userId !== undefined ? usersById.get(userId) : undefined;
          if (user === undefined) {
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ code: "INVALID_TWO_FACTOR_COOKIE" }, 401),
            );
          }
          const body = readJsonRequestBody(request);
          if (path === AUTH_PATHS.verifyTotp) {
            if (body.code !== FIXTURE_TOTP) {
              return HttpClientResponse.fromWeb(
                request,
                jsonResponse({ code: "INVALID_TWO_FACTOR_CODE" }, 401),
              );
            }
            const sessionId = issueSession(handle, url.origin, user, nowMs);
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({
                token: `secret-session-token-${sessionId}`,
                user: { id: user.userId, email: user.email, name: "Reader" },
              }),
            );
          }
          if (usedBackupCode || body.code !== FIXTURE_BACKUP) {
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ code: "INVALID_BACKUP_CODE" }, 400),
            );
          }
          usedBackupCode = true;
          issueSession(handle, url.origin, user, nowMs);
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse({
              user: { id: user.userId, email: user.email, name: "Reader" },
            }),
          );
        }

        if (path === AUTH_PATHS.redeemIosHandoff) {
          const body = readJsonRequestBody(request);
          const firstUser = options.users[0];
          if (
            usedHandoffCode ||
            body.code !== FIXTURE_HANDOFF_CODE ||
            body.verifier !== FIXTURE_HANDOFF_VERIFIER
          ) {
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ code: "INVALID_HANDOFF" }, 400),
            );
          }
          if (
            firstUser === undefined ||
            !(admittedByUserId.get(firstUser.userId) ?? true)
          ) {
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ code: "READER_REFUSED" }, 403),
            );
          }
          usedHandoffCode = true;
          issueSession(handle, url.origin, firstUser, nowMs);
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse({ ok: true }),
          );
        }

        if (path === AUTH_PATHS.getSession) {
          const session = activeSession(handle, url.origin, nowMs);
          const user =
            session !== undefined ? usersById.get(session.userId) : undefined;
          if (session === undefined || user === undefined) {
            return HttpClientResponse.fromWeb(request, jsonResponse(null));
          }
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse({
              session: {
                id: session.sessionId,
                userId: session.userId,
                expiresAt: new Date(session.expiresAtMs).toISOString(),
                token: `secret-session-token-${session.sessionId}`,
              },
              user: { id: user.userId, email: user.email, name: "Reader" },
            }),
          );
        }

        if (path === AUTH_PATHS.convexToken) {
          const session = activeSession(handle, url.origin, nowMs);
          if (session === undefined) {
            return HttpClientResponse.fromWeb(
              request,
              jsonResponse({ code: "UNAUTHORIZED" }, 401),
            );
          }
          tokenCounter += 1;
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse({
              token: makeJwt({
                iss: server.convexSiteUrl,
                sub: session.userId,
                sessionId: session.sessionId,
                expSeconds: Math.floor(nowMs / 1000) + tokenTtlSeconds,
                kid: `k${tokenCounter}`,
              }),
            }),
          );
        }

        if (path === AUTH_PATHS.signOut) {
          const cookie = cookiesByHandle.get(handle);
          if (cookie !== undefined) liveSessionsByCookie.delete(cookie);
          return HttpClientResponse.fromWeb(
            request,
            jsonResponse({ success: true }),
          );
        }

        return HttpClientResponse.fromWeb(request, jsonResponse({}, 404));
      }),

    clearCredentials: (handle) =>
      Effect.sync(() => {
        cookiesByHandle.delete(handle);
        pendingTwoFactorByHandle.delete(handle);
      }),

    resolveReader: (_server, token) =>
      Effect.sync(() => {
        const payloadPart = Redacted.value(token).split(".")[1] ?? "";
        const payload = JSON.parse(
          Buffer.from(
            payloadPart.replace(/-/g, "+").replace(/_/g, "/"),
            "base64",
          ).toString("utf8"),
        ) as { sub?: string };
        const user =
          payload.sub !== undefined ? usersById.get(payload.sub) : undefined;
        if (
          user === undefined ||
          !(admittedByUserId.get(user.userId) ?? true)
        ) {
          return Option.none<AdmittedReader>();
        }
        return Option.some(
          AdmittedReader.make({
            readerId: ReaderId.make(user.readerId),
            isOwner: user.isOwner,
          }),
        );
      }),

    readOfflineReader: (handle) =>
      Effect.sync(() =>
        Option.fromNullishOr(offlineSnapshotsByHandle.get(handle)),
      ),

    writeOfflineReader: (handle, reader) =>
      Effect.sync(() => {
        offlineSnapshotsByHandle.set(handle, reader);
      }),

    clearOfflineReader: (handle) =>
      Effect.sync(() => {
        offlineSnapshotsByHandle.delete(handle);
      }),
  };

  return {
    layer: Layer.succeed(PrivateAuthTransport, transport),
    getRequestCount: (path) => requestCounts.get(path) ?? 0,
    getCookie: (handle) => cookiesByHandle.get(handle),
    setCookie: (handle, cookie) => {
      if (cookie === undefined) cookiesByHandle.delete(handle);
      else cookiesByHandle.set(handle, cookie);
    },
    getOfflineSnapshot: (handle) => offlineSnapshotsByHandle.get(handle),
    revokeCookie: (cookie) => {
      liveSessionsByCookie.delete(cookie);
    },
    setAdmitted: (userId, admitted) => {
      admittedByUserId.set(userId, admitted);
    },
    setNextHttpOverride: (path, override) => {
      const existing = overridesByPath.get(path) ?? [];
      existing.push(override);
      overridesByPath.set(path, existing);
    },
  };
}

function makeAuthLayer(
  server: DiscoveredServer,
  fixture: SyntheticFixtureControl,
  options?: AuthSessionOptions,
) {
  return makeAuthSessionLayer(server, options).pipe(
    Layer.provide(fixture.layer),
  );
}

function startLoopbackServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse<http.IncomingMessage>,
  ) => void,
) {
  return Effect.acquireRelease(
    Effect.callback<{ readonly server: http.Server; readonly origin: string }>(
      (resume) => {
        const server = http.createServer(handler);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address() as AddressInfo;
          resume(
            Effect.succeed({
              server,
              origin: `http://127.0.0.1:${address.port}`,
            }),
          );
        });
      },
    ),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );
}

describe("AuthSession", () => {
  it.effect(
    "completes email/password, 2FA TOTP and backup-code, and browser passkey PKCE handoff flows",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const fixture = makeSyntheticAuthFixture({
          servers: [server],
          users: [
            {
              email: "reader@example.org",
              userId: "user_1",
              readerId: "default_user",
              isOwner: true,
              requireTwoFactor: true,
            },
          ],
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const events = yield* Queue.unbounded<SessionEvent>();
          yield* auth.changes.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;

          const step1 = yield* auth.signIn({
            _tag: "EmailPassword",
            email: " reader@example.org ",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(step1._tag).toBe("TwoFactorRequired");
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "two_factor_required" }),
          );
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new SessionRequired({ reason: "two_factor_required" }),
          );

          const badCode = yield* Effect.flip(
            auth.signIn({
              _tag: "TwoFactorTotp",
              code: Redacted.make("000000"),
            }),
          );
          expect(badCode).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_two_factor_code" }),
          );
          expect(fixture.getRequestCount(AUTH_PATHS.verifyTotp)).toBe(1);
          expect((yield* auth.currentState)._tag).toBe("Authenticating");

          const step2 = yield* auth.signIn({
            _tag: "TwoFactorTotp",
            code: Redacted.make(FIXTURE_TOTP),
          });
          expect(step2._tag).toBe("Authenticated");
          if (step2._tag !== "Authenticated") return;
          expect(step2.scope.readerId).toBe("default_user");
          expect(step2.scope.isOwner).toBe(true);
          expect(
            fixture.getOfflineSnapshot(sessionHandleFor(server))?.readerId,
          ).toBe("default_user");

          const signedOut = yield* auth.signOut;
          expect(signedOut.remoteRevocation).toBe("confirmed");
          expect(fixture.getCookie(sessionHandleFor(server))).toBeUndefined();
          expect(
            fixture.getOfflineSnapshot(sessionHandleFor(server)),
          ).toBeUndefined();

          const challenge2 = yield* auth.signIn({
            _tag: "EmailPassword",
            email: "reader@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(challenge2._tag).toBe("TwoFactorRequired");
          const recovered = yield* auth.signIn({
            _tag: "TwoFactorBackupCode",
            code: Redacted.make(FIXTURE_BACKUP),
          });
          expect(recovered._tag).toBe("Authenticated");

          yield* auth.signOut;

          const handoff = yield* auth.signIn({
            _tag: "BrowserPasskeyHandoff",
            code: Redacted.make(FIXTURE_HANDOFF_CODE),
            verifier: Redacted.make(FIXTURE_HANDOFF_VERIFIER),
          });
          expect(handoff._tag).toBe("Authenticated");

          const replayHandoff = yield* Effect.flip(
            auth.signIn({
              _tag: "BrowserPasskeyHandoff",
              code: Redacted.make(FIXTURE_HANDOFF_CODE),
              verifier: Redacted.make(FIXTURE_HANDOFF_VERIFIER),
            }),
          );
          expect(replayHandoff).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_handoff" }),
          );
          expect(fixture.getRequestCount(AUTH_PATHS.redeemIosHandoff)).toBe(2);

          const recorded = yield* Queue.takeAll(events);
          expect(recorded.some((e) => e._tag === "StateChanged")).toBe(true);
        }).pipe(
          Effect.provide(makeAuthLayer(server, fixture, { maxReadRetries: 0 })),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "deduplicates single-flight JWT renewal across concurrent callers and survives one waiter interrupting",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const fixture = makeSyntheticAuthFixture({
          servers: [server],
          tokenTtlSeconds: 300,
          users: [
            {
              email: "reader@example.org",
              userId: "user_1",
              readerId: "default_user",
              isOwner: true,
            },
          ],
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const signedIn = yield* auth.signIn({
            _tag: "EmailPassword",
            email: "reader@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(signedIn._tag).toBe("Authenticated");
          if (signedIn._tag !== "Authenticated") return;
          const initialScope = signedIn.scope;

          const cached = yield* auth.acquireToken(initialScope);
          expect(fixture.getRequestCount(AUTH_PATHS.convexToken)).toBe(1);

          yield* TestClock.adjust("250 seconds");
          const renewalStarted = yield* Deferred.make<void>();
          const releaseRenewal = yield* Deferred.make<void>();
          const renewedJwt = makeJwt({
            iss: server.convexSiteUrl,
            sub: initialScope.authUserId,
            sessionId: initialScope.sessionId,
            expSeconds:
              Math.floor((yield* Clock.currentTimeMillis) / 1000) + 600,
          });
          fixture.setNextHttpOverride(AUTH_PATHS.convexToken, (_handle, req) =>
            Deferred.succeed(renewalStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseRenewal)),
              Effect.as(
                HttpClientResponse.fromWeb(
                  req,
                  jsonResponse({ token: renewedJwt }),
                ),
              ),
            ),
          );

          const waiter1 = yield* Effect.forkScoped(
            auth.acquireToken(initialScope),
          );
          yield* Deferred.await(renewalStarted);
          const waiter2 = yield* Effect.forkScoped(
            auth.acquireToken(initialScope),
          );
          yield* Effect.yieldNow;

          yield* Fiber.interrupt(waiter1);
          yield* Deferred.succeed(releaseRenewal, undefined);

          const fresh2 = yield* Fiber.join(waiter2);
          expect(Redacted.value(fresh2.token)).toBe(renewedJwt);
          expect(Redacted.value(fresh2.token)).not.toBe(
            Redacted.value(cached.token),
          );
          expect(fresh2.scope.epoch).toBe(initialScope.epoch);
          expect(fixture.getRequestCount(AUTH_PATHS.convexToken)).toBe(2);

          const fresh3 = yield* auth.acquireToken(initialScope);
          expect(Redacted.value(fresh3.token)).toBe(renewedJwt);
          expect(fixture.getRequestCount(AUTH_PATHS.convexToken)).toBe(2);

          yield* auth.invalidateToken(initialScope);
          expect(yield* auth.currentState).toEqual({
            _tag: "RenewalNeeded",
            server,
            scope: initialScope,
            reason: "token_rejected",
          });
          const afterReject = yield* auth.acquireToken(initialScope);
          expect(afterReject.scope.epoch).toBe(initialScope.epoch);
          expect(fixture.getRequestCount(AUTH_PATHS.convexToken)).toBe(3);
        }).pipe(
          Effect.provide(makeAuthLayer(server, fixture, { maxReadRetries: 0 })),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "drops stale renewal and sign-in completions after sign-out or server switch and isolates per-server readers",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org", {
          convexUrl: "https://shared-fixture.convex.cloud",
          convexSiteUrl: "https://shared-fixture.convex.site",
        });
        const serverB = yield* makeServer("https://b.example.org", {
          convexUrl: "https://shared-fixture.convex.cloud",
          convexSiteUrl: "https://shared-fixture.convex.site",
        });
        const fixture = makeSyntheticAuthFixture({
          servers: [serverA, serverB],
          tokenTtlSeconds: 120,
          users: [
            {
              email: "owner@example.org",
              userId: "user_owner",
              readerId: "default_user",
              isOwner: true,
            },
          ],
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const signedInA = yield* auth.signIn({
            _tag: "EmailPassword",
            email: "owner@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(signedInA._tag).toBe("Authenticated");
          if (signedInA._tag !== "Authenticated") return;
          const scopeA = signedInA.scope;

          yield* TestClock.adjust("70 seconds");
          const renewalStarted = yield* Deferred.make<void>();
          const releaseStaleRenewal = yield* Deferred.make<void>();
          const staleJwt = makeJwt({
            iss: serverA.convexSiteUrl,
            sub: scopeA.authUserId,
            sessionId: scopeA.sessionId,
            expSeconds:
              Math.floor((yield* Clock.currentTimeMillis) / 1000) + 600,
          });
          fixture.setNextHttpOverride(AUTH_PATHS.convexToken, (_handle, req) =>
            Deferred.succeed(renewalStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseStaleRenewal)),
              Effect.as(
                HttpClientResponse.fromWeb(
                  req,
                  jsonResponse({ token: staleJwt }),
                ),
              ),
            ),
          );

          const pendingRenewal = yield* Effect.forkScoped(
            Effect.flip(auth.acquireToken(scopeA)),
          );
          yield* Deferred.await(renewalStarted);

          const switchedState = yield* auth.switchServer(serverB);
          expect(switchedState._tag).toBe("SignedOut");
          yield* Deferred.succeed(releaseStaleRenewal, undefined);

          expect(yield* Fiber.join(pendingRenewal)).toEqual(
            new AuthScopeChanged({ reason: "server_switched" }),
          );
          expect((yield* auth.currentState)._tag).toBe("SignedOut");

          expect(fixture.getCookie(sessionHandleFor(serverB))).toBeUndefined();
          const signedInB = yield* auth.signIn({
            _tag: "EmailPassword",
            email: "owner@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(signedInB._tag).toBe("Authenticated");
          if (signedInB._tag !== "Authenticated") return;
          const scopeB = signedInB.scope;
          expect(scopeB.serverOrigin).toBe(serverB.serverOrigin);
          expect(scopeB.sessionHandle).not.toBe(scopeA.sessionHandle);
          expect(scopeB.epoch).toBeGreaterThan(scopeA.epoch);

          expect(yield* Effect.flip(auth.acquireToken(scopeA))).toEqual(
            new AuthScopeChanged({ reason: "server_switched" }),
          );
          yield* auth.invalidateToken(scopeA);
          expect((yield* auth.currentState)._tag).toBe("Authenticated");

          yield* auth.signOut;
          const signInStarted = yield* Deferred.make<void>();
          const releaseStaleSignIn = yield* Deferred.make<void>();
          fixture.setNextHttpOverride(AUTH_PATHS.signInEmail, (handle, req) =>
            Deferred.succeed(signInStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseStaleSignIn)),
              Effect.tap(() =>
                Effect.sync(() =>
                  fixture.setCookie(
                    handle,
                    "better-auth.session_token=late-stale-cookie",
                  ),
                ),
              ),
              Effect.as(
                HttpClientResponse.fromWeb(
                  req,
                  jsonResponse({
                    redirect: false,
                    token: "late-token",
                    user: {
                      id: "user_owner",
                      email: "owner@example.org",
                      name: "Owner",
                    },
                  }),
                ),
              ),
            ),
          );

          const pendingSignIn = yield* Effect.forkScoped(
            Effect.flip(
              auth.signIn({
                _tag: "EmailPassword",
                email: "owner@example.org",
                password: Redacted.make(FIXTURE_PASSWORD),
              }),
            ),
          );
          yield* Deferred.await(signInStarted);

          yield* auth.signOut;
          yield* Deferred.succeed(releaseStaleSignIn, undefined);

          expect(yield* Fiber.join(pendingSignIn)).toEqual(
            new AuthScopeChanged({ reason: "signed_out" }),
          );
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.getCookie(sessionHandleFor(serverB))).toBeUndefined();
        }).pipe(
          Effect.provide(
            makeAuthLayer(serverA, fixture, { maxReadRetries: 0 }),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "distinguishes revoked sessions from offline unreachability, retries idempotent reads only, and never replays mutations",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeSyntheticAuthFixture({
          servers: [server],
          tokenTtlSeconds: 120,
          users: [
            {
              email: "reader@example.org",
              userId: "user_1",
              readerId: "lib_reader_1",
              isOwner: false,
            },
          ],
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const signedIn = yield* auth.signIn({
            _tag: "EmailPassword",
            email: "reader@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(signedIn._tag).toBe("Authenticated");
          if (signedIn._tag !== "Authenticated") return;
          const scope = signedIn.scope;

          yield* TestClock.adjust("70 seconds");
          fixture.setNextHttpOverride(AUTH_PATHS.convexToken, (_h, req) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                req,
                new Response("Unavailable", { status: 503 }),
              ),
            ),
          );
          const retryFiber = yield* Effect.forkScoped(auth.acquireToken(scope));
          yield* TestClock.adjust("200 millis");
          const renewed = yield* Fiber.join(retryFiber);
          expect(renewed.scope.epoch).toBe(scope.epoch);

          yield* TestClock.adjust("70 seconds");
          const networkFail: HttpOverride = (_h, req) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request: req,
                  cause: new Error("offline"),
                }),
              }),
            );
          fixture.setNextHttpOverride(AUTH_PATHS.convexToken, networkFail);
          fixture.setNextHttpOverride(AUTH_PATHS.convexToken, networkFail);
          const offlineFiber = yield* Effect.forkScoped(
            Effect.flip(auth.acquireToken(scope)),
          );
          yield* TestClock.adjust("200 millis");
          expect(yield* Fiber.join(offlineFiber)).toEqual(
            new AuthOffline({ reason: "network" }),
          );
          expect(yield* auth.currentState).toEqual({
            _tag: "RenewalNeeded",
            server,
            scope,
            reason: "network_unreachable",
          });
          expect(fixture.getCookie(handle)).toBeDefined();
          expect(fixture.getOfflineSnapshot(handle)?.readerId).toBe(
            "lib_reader_1",
          );

          fixture.setNextHttpOverride(AUTH_PATHS.getSession, networkFail);
          fixture.setNextHttpOverride(AUTH_PATHS.getSession, networkFail);
          const restoreOfflineFiber = yield* Effect.forkScoped(auth.restore);
          yield* TestClock.adjust("200 millis");
          const unlocked = yield* Fiber.join(restoreOfflineFiber);
          expect(unlocked._tag).toBe("LocallyUnlockedOffline");
          if (unlocked._tag !== "LocallyUnlockedOffline") return;
          expect(unlocked.reader.readerId).toBe("lib_reader_1");
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );

          const restoredOnline = yield* auth.restore;
          expect(restoredOnline._tag).toBe("Authenticated");
          if (restoredOnline._tag !== "Authenticated") return;
          const onlineScope = restoredOnline.scope;

          const beforeRevokeCount = fixture.getRequestCount(
            AUTH_PATHS.convexToken,
          );
          const activeCookie = fixture.getCookie(handle);
          expect(activeCookie).toBeDefined();
          if (activeCookie !== undefined) fixture.revokeCookie(activeCookie);
          yield* TestClock.adjust("70 seconds");
          expect(yield* Effect.flip(auth.acquireToken(onlineScope))).toEqual(
            new SessionRevoked({ reason: "revoked" }),
          );
          expect(fixture.getRequestCount(AUTH_PATHS.convexToken)).toBe(
            beforeRevokeCount + 1,
          );
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "revoked",
          });
          expect(fixture.getCookie(handle)).toBeUndefined();
          expect(fixture.getOfflineSnapshot(handle)).toBeUndefined();

          const signInBefore = fixture.getRequestCount(AUTH_PATHS.signInEmail);
          fixture.setNextHttpOverride(AUTH_PATHS.signInEmail, networkFail);
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "EmailPassword",
                email: "reader@example.org",
                password: Redacted.make(FIXTURE_PASSWORD),
              }),
            ),
          ).toEqual(new AuthOffline({ reason: "network" }));
          expect(fixture.getRequestCount(AUTH_PATHS.signInEmail)).toBe(
            signInBefore + 1,
          );

          fixture.setAdmitted("user_1", false);
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "EmailPassword",
                email: "reader@example.org",
                password: Redacted.make(FIXTURE_PASSWORD),
              }),
            ),
          ).toEqual(new SessionRevoked({ reason: "reader_refused" }));
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "reader_refused",
          });
          expect(fixture.getCookie(handle)).toBeUndefined();

          fixture.setAdmitted("user_1", true);
          yield* auth.signIn({
            _tag: "EmailPassword",
            email: "reader@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          const signOutBefore = fixture.getRequestCount(AUTH_PATHS.signOut);
          fixture.setNextHttpOverride(AUTH_PATHS.signOut, networkFail);
          const offlineSignOut = yield* auth.signOut;
          expect(offlineSignOut.remoteRevocation).toBe("offline_local_cleared");
          expect(fixture.getRequestCount(AUTH_PATHS.signOut)).toBe(
            signOutBefore + 1,
          );
          expect(fixture.getCookie(handle)).toBeUndefined();
          expect(fixture.getOfflineSnapshot(handle)).toBeUndefined();
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture, {
              maxReadRetries: 1,
              retryBaseDelay: "200 millis",
            }),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.live(
    "keeps passwords, codes, JWTs, cookies, hosts, and nested causes out of state, errors, events, logs, and OTLP telemetry",
    () =>
      Effect.gen(function* () {
        const secretHost = "secret-auth-host-91a2b3.example.org";
        const secretPassword = "synthetic-password-secret-xyz";
        const secretCause = "synthetic-nested-transport-secret-99";
        const server = yield* makeServer(`https://${secretHost}`);
        const fixture = makeSyntheticAuthFixture({
          servers: [server],
          users: [
            {
              email: "private-reader@example.org",
              userId: "user_private",
              readerId: "lib_private",
              isOwner: true,
            },
          ],
        });

        const capturedLogs: Array<string> = [];
        const deliveries: Array<string> = [];
        const registry: Metric.MetricRegistry = new Map();

        const captureLogger = Logger.make((options) => {
          capturedLogs.push(
            JSON.stringify({
              message: options.message,
              annotations: options.fiber.getRef(
                References.CurrentLogAnnotations,
              ),
            }),
          );
        });
        const telemetryHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.body._tag === "Uint8Array") {
              deliveries.push(new TextDecoder().decode(request.body.body));
            }
            return HttpClientResponse.fromWeb(request, new Response("{}"));
          }),
        );

        fixture.setNextHttpOverride(AUTH_PATHS.signInEmail, (_handle, req) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request: req,
                cause: new Error(secretCause),
              }),
            }),
          ),
        );

        const result = yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const failure = yield* Effect.flip(
            auth.signIn({
              _tag: "EmailPassword",
              email: "private-reader@example.org",
              password: Redacted.make(secretPassword),
            }),
          );
          yield* auth.signIn({
            _tag: "EmailPassword",
            email: "private-reader@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          const cred = yield* auth.acquireToken();
          const state = yield* auth.currentState;
          yield* (yield* OtlpExporter.Flusher).flush;
          return { failure, jwt: Redacted.value(cred.token), state };
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              makeAuthLayer(server, fixture, { maxReadRetries: 0 }),
              localTelemetry.pipe(
                Layer.provide(
                  Layer.succeed(HttpClient.HttpClient, telemetryHttp),
                ),
              ),
              Logger.layer([captureLogger], { mergeWithExisting: true }),
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, registry),
        );

        expect(result.failure).toEqual(new AuthOffline({ reason: "network" }));
        const combinedTelemetry = [
          JSON.stringify(result.failure),
          ...capturedLogs,
          ...deliveries,
        ].join("\n");
        expect(combinedTelemetry).not.toContain(secretHost);
        expect(combinedTelemetry).not.toContain(secretPassword);
        expect(combinedTelemetry).not.toContain(FIXTURE_PASSWORD);
        expect(combinedTelemetry).not.toContain(secretCause);
        expect(combinedTelemetry).not.toContain(result.jwt);
        expect(combinedTelemetry).not.toContain("private-reader@example.org");
        expect(JSON.stringify(result.state)).not.toContain(result.jwt);
        expect(JSON.stringify(result.state)).not.toContain(
          "secret-session-cookie",
        );

        const snapshot = yield* Metric.snapshot.pipe(
          Effect.provideService(Metric.MetricRegistry, registry),
        );
        expect(
          snapshot.find(
            (m) =>
              m.id === "lyrid.auth.operations" &&
              m.attributes?.operation === "signIn" &&
              m.attributes?.outcome === "failure",
          )?.state,
        ).toMatchObject({ count: 1 });
        expect(
          snapshot.find(
            (m) =>
              m.id === "lyrid.auth.operations" &&
              m.attributes?.operation === "signIn" &&
              m.attributes?.outcome === "success",
          )?.state,
        ).toMatchObject({ count: 1 });
      }).pipe(Effect.scoped),
  );

  it.live(
    "verifies HTTP wire headers, isolated cookie containers, and manual redirect refusal over loopback servers",
    () =>
      Effect.gen(function* () {
        const observedHeaders: Array<{
          readonly url: string;
          readonly headers: http.IncomingHttpHeaders;
        }> = [];
        const activeSessions = new Map<string, { readonly userId: string }>();

        const { origin } = yield* startLoopbackServer((req, res) => {
          observedHeaders.push({ url: req.url ?? "", headers: req.headers });
          const cookie = req.headers.cookie ?? "";
          if (req.url === "/api/auth/sign-in/email" && req.method === "POST") {
            activeSessions.set("better-auth.session_token=loopback-secret", {
              userId: "user_loop",
            });
            res.writeHead(200, {
              "content-type": "application/json",
              "set-cookie":
                "better-auth.session_token=loopback-secret; HttpOnly; Path=/",
            });
            res.end(
              JSON.stringify({
                redirect: false,
                token: "loopback-secret",
                user: {
                  id: "user_loop",
                  email: "loop@example.org",
                  name: "Loop Reader",
                },
              }),
            );
            return;
          }
          if (req.url === "/api/auth/get-session" && req.method === "GET") {
            const found = activeSessions.get(cookie);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify(
                found === undefined
                  ? null
                  : {
                      session: {
                        id: "sess_loop",
                        userId: found.userId,
                        expiresAt: new Date(
                          Date.now() + 3600_000,
                        ).toISOString(),
                      },
                      user: {
                        id: found.userId,
                        email: "loop@example.org",
                        name: "Loop Reader",
                      },
                    },
              ),
            );
            return;
          }
          if (req.url === "/api/auth/convex/token" && req.method === "GET") {
            const found = activeSessions.get(cookie);
            if (found === undefined) {
              res.writeHead(401, { "content-type": "application/json" });
              res.end(JSON.stringify({ code: "UNAUTHORIZED" }));
              return;
            }
            const token = makeJwt({
              iss: "http://127.0.0.1:3211",
              sub: found.userId,
              sessionId: "sess_loop",
              expSeconds: Math.floor(Date.now() / 1000) + 900,
            });
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ token }));
            return;
          }
          if (req.url === "/api/auth/sign-out" && req.method === "POST") {
            activeSessions.delete(cookie);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ success: true }));
            return;
          }
          res.writeHead(404).end();
        });

        const { origin: redirectOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res
              .writeHead(302, { location: `${origin}/api/auth/sign-in/email` })
              .end();
          },
        );

        const server = yield* makeServer(origin, {
          convexUrl: "http://127.0.0.1:3210",
          convexSiteUrl: "http://127.0.0.1:3211",
        });
        const redirectServer = yield* makeServer(redirectOrigin, {
          convexUrl: "http://127.0.0.1:3210",
          convexSiteUrl: "http://127.0.0.1:3211",
        });

        const cookieJarByHandle = new Map<string, string>();
        const offlineByHandle = new Map<string, OfflineReaderSnapshot>();

        const loopbackTransport = Layer.effect(
          PrivateAuthTransport,
          Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient;
            return PrivateAuthTransport.of({
              send: (handle, request) =>
                Effect.gen(function* () {
                  const cookie = cookieJarByHandle.get(handle);
                  const withCookie =
                    cookie !== undefined
                      ? HttpClientRequest.setHeader(request, "cookie", cookie)
                      : request;
                  const response = yield* client.execute(withCookie);
                  const setCookie = response.headers["set-cookie"];
                  if (setCookie !== undefined) {
                    const pair = setCookie.split(";")[0]?.trim();
                    if (pair !== undefined && pair.length > 0) {
                      cookieJarByHandle.set(handle, pair);
                    }
                  }
                  return response;
                }),
              clearCredentials: (handle) =>
                Effect.sync(() => {
                  cookieJarByHandle.delete(handle);
                }),
              resolveReader: () =>
                Effect.succeedSome(
                  AdmittedReader.make({
                    readerId: ReaderId.make("default_user"),
                    isOwner: true,
                  }),
                ),
              readOfflineReader: (handle) =>
                Effect.sync(() =>
                  Option.fromNullishOr(offlineByHandle.get(handle)),
                ),
              writeOfflineReader: (handle, reader) =>
                Effect.sync(() => {
                  offlineByHandle.set(handle, reader);
                }),
              clearOfflineReader: (handle) =>
                Effect.sync(() => {
                  offlineByHandle.delete(handle);
                }),
            });
          }),
        ).pipe(
          Layer.provide(
            FetchHttpClient.layer.pipe(
              Layer.provide(
                Layer.succeed(FetchHttpClient.RequestInit, {
                  redirect: "manual",
                  credentials: "omit",
                  cache: "no-store",
                }),
              ),
            ),
          ),
        );

        const authLayer = makeAuthSessionLayer(server, {
          maxReadRetries: 0,
        }).pipe(Layer.provide(loopbackTransport));

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const signedIn = yield* auth.signIn({
            _tag: "EmailPassword",
            email: "loop@example.org",
            password: Redacted.make(FIXTURE_PASSWORD),
          });
          expect(signedIn._tag).toBe("Authenticated");
          const credential = yield* auth.acquireToken();
          expect(Redacted.value(credential.token).split(".")).toHaveLength(3);

          const out = yield* auth.signOut;
          expect(out.remoteRevocation).toBe("confirmed");
          expect(activeSessions.size).toBe(0);

          yield* auth.switchServer(redirectServer);
          const redirectError = yield* Effect.flip(
            auth.signIn({
              _tag: "EmailPassword",
              email: "loop@example.org",
              password: Redacted.make(FIXTURE_PASSWORD),
            }),
          );
          expect(redirectError).toEqual(
            new AuthProtocolError({ reason: "redirect_refused", status: 302 }),
          );
        }).pipe(Effect.provide(authLayer));

        expect(observedHeaders.map((entry) => entry.url)).toEqual([
          "/api/auth/sign-in/email",
          "/api/auth/get-session",
          "/api/auth/convex/token",
          "/api/auth/sign-out",
        ]);
        for (const { headers } of observedHeaders) {
          expect(headers.accept).toBe("application/json");
          expect(headers.origin).toBe(origin);
          expect(headers["cache-control"]).toBe("no-store");
          expect(headers.traceparent).toBeUndefined();
          expect(headers.b3).toBeUndefined();
        }
      }).pipe(Effect.scoped),
  );
});
