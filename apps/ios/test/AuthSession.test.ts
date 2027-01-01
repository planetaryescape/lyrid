import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Match,
  Metric,
  Option,
  Queue,
  Redacted,
  Schema,
  Scope,
  Stream,
  Struct,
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
  AuthStorageError,
  type OfflineReaderSnapshot,
  OfflineUnlockRejected,
  ReaderId,
  type SessionEvent,
  type SessionHandle,
  SessionRequired,
  SessionRevoked,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  AuthSession,
  DeviceOwnerAuthentication,
  type AuthSessionOptions,
  makeAuthSessionLayer,
} from "../src/auth/AuthSession";
import {
  AUTH_PATHS,
  makePrivateAuthTransportLayer,
  PrivateAuthTransport,
  type PrivateAuthTransportInterface,
} from "../src/auth/AuthTransport";
import {
  type DiscoveredServer,
  parseMobileServerConfig,
} from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import {
  MAX_IDENTITY_RESPONSE_BYTES,
  PrivateIdentityTransport,
  ReaderIdentityLayer,
} from "../src/identity/ReaderIdentity";
import { localTelemetry } from "../src/telemetry/Telemetry";

const PW = "fixture-only-password-1234";
const TOTP = "654321";
const BACKUP = "ABCDE-12345";
const HANDOFF_CODE = "fixture-handoff-code-0123456789abcdef";
const HANDOFF_VERIFIER =
  "fixture-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";

const emailSignIn = (email = "reader@example.org", password = PW) => ({
  _tag: "EmailPassword" as const,
  email,
  password: Redacted.make(password),
});

const b64url = (value: string) =>
  Buffer.from(value, "utf8").toString("base64url");

const makeJwt = (c: {
  readonly iss: string;
  readonly sub: string;
  readonly sessionId: string;
  readonly expSeconds: number;
  readonly kid?: string;
}) =>
  `${b64url(JSON.stringify({ alg: "EdDSA", typ: "JWT", ...(c.kid ? { kid: c.kid } : {}) }))}.${b64url(
    JSON.stringify({
      iss: c.iss,
      aud: "convex",
      sub: c.sub,
      sessionId: c.sessionId,
      exp: c.expSeconds,
      iat: c.expSeconds - 900,
    }),
  )}.fixture-sig`;

const jsonResp = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const makeServer = (
  originInput: string,
  overrides: {
    readonly convexUrl?: string;
    readonly convexSiteUrl?: string;
  } = {},
): Effect.Effect<DiscoveredServer> =>
  Effect.gen(function* () {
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

type HttpOverride = (
  handle: SessionHandle,
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
>;

interface FixtureUser {
  readonly email: string;
  readonly userId: string;
  readonly readerId: string;
  readonly isOwner: boolean;
  readonly requireTwoFactor?: boolean;
}

const DEFAULT_USER: FixtureUser = {
  email: "reader@example.org",
  userId: "user_1",
  readerId: "default_user",
  isOwner: true,
};

const networkFail: HttpOverride = (_h, req) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: req,
        cause: new Error("offline"),
      }),
    }),
  );

/** Per-`SessionHandle` isolated Better Auth 1.6.33 fixture (no shared cookies). */
function makeFixture(
  servers: ReadonlyArray<DiscoveredServer>,
  opts: {
    readonly users?: ReadonlyArray<FixtureUser>;
    readonly tokenTtlSeconds?: number;
  } = {},
) {
  const users = opts.users ?? [DEFAULT_USER];
  const tokenTtl = opts.tokenTtlSeconds ?? 900;
  const serversByOrigin = new Map<string, DiscoveredServer>(
    servers.map((s) => [s.serverOrigin, s]),
  );
  const usersByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));
  const usersById = new Map(users.map((u) => [u.userId, u]));
  const cookies = new Map<string, string>();
  const pending2fa = new Map<string, string>();
  const offline = new Map<string, OfflineReaderSnapshot>();
  const sessions = new Map<
    string,
    {
      readonly sessionId: string;
      readonly userId: string;
      readonly origin: string;
      readonly expMs: number;
    }
  >();
  const counts = new Map<string, number>();
  const overrides = new Map<string, Array<HttpOverride>>();
  let writeOfflineHook:
    | ((
        h: SessionHandle,
        r: OfflineReaderSnapshot,
      ) => Effect.Effect<void, AuthStorageError>)
    | undefined;
  let clearCredsError: AuthStorageError | undefined;
  let readOfflineError: AuthStorageError | undefined;
  let readOfflineHook:
    | PrivateAuthTransportInterface["readOfflineReader"]
    | undefined;
  let readerOverride:
    | PrivateAuthTransportInterface["resolveReader"]
    | undefined;
  let clearCredentialsHook:
    | ((h: SessionHandle) => Effect.Effect<void>)
    | undefined;
  let seq = 0;
  let tokenSeq = 0;
  let usedBackup = false;
  let usedHandoff = false;

  const decodeBody = Schema.decodeUnknownSync(
    Schema.Struct({
      email: Schema.optionalKey(Schema.String),
      password: Schema.optionalKey(Schema.String),
      code: Schema.optionalKey(Schema.String),
      verifier: Schema.optionalKey(Schema.String),
    }),
  );
  const decodeSubject = Schema.decodeUnknownSync(
    Schema.Struct({ sub: Schema.String }),
  );
  const readBody = (req: HttpClientRequest.HttpClientRequest) =>
    decodeBody(
      req.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(req.body.body))
        : {},
    );

  const issue = (
    handle: SessionHandle,
    origin: string,
    user: FixtureUser,
    nowMs: number,
  ) => {
    seq += 1;
    const sessionId = `sess_${seq}`;
    const cookie = `better-auth.session_token=secret-session-cookie-${seq}`;
    sessions.set(cookie, {
      sessionId,
      userId: user.userId,
      origin,
      expMs: nowMs + 86_400_000,
    });
    cookies.set(handle, cookie);
    pending2fa.delete(handle);
    return sessionId;
  };

  const active = (handle: SessionHandle, origin: string, nowMs: number) => {
    const c = cookies.get(handle);
    const s = c !== undefined ? sessions.get(c) : undefined;
    return s !== undefined && s.origin === origin && s.expMs > nowMs
      ? s
      : undefined;
  };

  const pushOverride = (path: string, ov: HttpOverride) => {
    const list = overrides.get(path) ?? [];
    list.push(ov);
    overrides.set(path, list);
  };

  const transport: PrivateAuthTransportInterface = {
    send: (handle, req) =>
      Effect.gen(function* () {
        const url = new URL(req.url);
        const path = url.pathname.replace(/^\/api\/auth/, "");
        counts.set(path, (counts.get(path) ?? 0) + 1);
        const ov = overrides.get(path)?.shift();
        if (ov !== undefined) return yield* ov(handle, req);

        const respond = (body: unknown, status = 200) =>
          HttpClientResponse.fromWeb(req, jsonResp(body, status));
        const server = serversByOrigin.get(url.origin);
        if (server === undefined) return respond({}, 404);
        const nowMs = yield* Clock.currentTimeMillis;

        if (path === AUTH_PATHS.signInEmail) {
          const body = readBody(req);
          const user =
            typeof body.email === "string"
              ? usersByEmail.get(body.email.toLowerCase())
              : undefined;
          if (user === undefined || body.password !== PW)
            return respond({ code: "INVALID_EMAIL_OR_PASSWORD" }, 401);
          if (user.requireTwoFactor) {
            pending2fa.set(handle, user.userId);
            cookies.set(handle, "better-auth.two_factor=pending-2fa");
            return respond({ twoFactorRedirect: true });
          }
          const sid = issue(handle, url.origin, user, nowMs);
          return respond({
            redirect: false,
            token: `tok-${sid}`,
            user: { id: user.userId, email: user.email, name: "Reader" },
          });
        }

        if (
          path === AUTH_PATHS.verifyTotp ||
          path === AUTH_PATHS.verifyBackupCode
        ) {
          const uid = pending2fa.get(handle);
          const user = uid !== undefined ? usersById.get(uid) : undefined;
          if (user === undefined)
            return respond({ code: "INVALID_TWO_FACTOR_COOKIE" }, 401);
          const body = readBody(req);
          if (path === AUTH_PATHS.verifyTotp) {
            if (body.code !== TOTP)
              return respond({ code: "INVALID_CODE" }, 401);
            const sid = issue(handle, url.origin, user, nowMs);
            return respond({
              token: `tok-${sid}`,
              user: { id: user.userId, email: user.email, name: "Reader" },
            });
          }
          if (usedBackup || body.code !== BACKUP)
            return respond({ code: "INVALID_BACKUP_CODE" }, 401);
          usedBackup = true;
          issue(handle, url.origin, user, nowMs);
          return respond({
            user: { id: user.userId, email: user.email, name: "Reader" },
          });
        }

        if (path === AUTH_PATHS.redeemIosHandoff) {
          const body = readBody(req);
          const first = users[0];
          if (
            usedHandoff ||
            body.code !== HANDOFF_CODE ||
            body.verifier !== HANDOFF_VERIFIER ||
            first === undefined
          ) {
            return respond({ code: "INVALID_HANDOFF" }, 400);
          }
          usedHandoff = true;
          issue(handle, url.origin, first, nowMs);
          return respond({ ok: true });
        }

        if (path === AUTH_PATHS.getSession) {
          const s = active(handle, url.origin, nowMs);
          const user = s !== undefined ? usersById.get(s.userId) : undefined;
          if (s === undefined || user === undefined) return respond(null);
          return respond({
            session: {
              id: s.sessionId,
              userId: s.userId,
              expiresAt: new Date(s.expMs).toISOString(),
            },
            user: { id: user.userId, email: user.email, name: "Reader" },
          });
        }

        if (path === AUTH_PATHS.convexToken) {
          const s = active(handle, url.origin, nowMs);
          if (s === undefined) return respond({ code: "UNAUTHORIZED" }, 401);
          tokenSeq += 1;
          return respond({
            token: makeJwt({
              iss: server.convexSiteUrl,
              sub: s.userId,
              sessionId: s.sessionId,
              expSeconds: Math.floor(nowMs / 1000) + tokenTtl,
              kid: `k${tokenSeq}`,
            }),
          });
        }

        if (path === AUTH_PATHS.signOut) {
          const c = cookies.get(handle);
          if (c !== undefined) sessions.delete(c);
          return respond({ success: true });
        }

        return respond({}, 404);
      }),

    clearCredentials: (h) =>
      (clearCredentialsHook?.(h) ?? Effect.void).pipe(
        Effect.andThen(
          clearCredsError !== undefined
            ? Effect.fail(clearCredsError)
            : Effect.sync(() => {
                cookies.delete(h);
                pending2fa.delete(h);
              }),
        ),
      ),

    resolveReader: (server, token) =>
      readerOverride !== undefined
        ? readerOverride(server, token)
        : Effect.sync(() => {
            const payload = decodeSubject(
              JSON.parse(
                Buffer.from(
                  Redacted.value(token).split(".")[1] ?? "",
                  "base64url",
                ).toString("utf8"),
              ),
            );
            const u = usersById.get(payload.sub);
            return u !== undefined
              ? Option.some(
                  AdmittedReader.make({
                    readerId: ReaderId.make(u.readerId),
                    isOwner: u.isOwner,
                  }),
                )
              : Option.none<AdmittedReader>();
          }),

    readOfflineReader: (h) => {
      if (readOfflineHook !== undefined) return readOfflineHook(h);
      return readOfflineError !== undefined
        ? Effect.fail(readOfflineError)
        : Effect.sync(() => Option.fromNullishOr(offline.get(h)));
    },
    writeOfflineReader: (h, r) =>
      writeOfflineHook !== undefined
        ? writeOfflineHook(h, r)
        : Effect.sync(() => {
            offline.set(h, r);
          }),
    clearOfflineReader: (h) =>
      Effect.sync(() => {
        offline.delete(h);
      }),
  };

  return {
    transport,
    layer: Layer.succeed(PrivateAuthTransport, transport),
    count: (path: string) => counts.get(path) ?? 0,
    cookie: (h: SessionHandle) => cookies.get(h),
    setCookie: (h: SessionHandle, c: string) => {
      cookies.set(h, c);
    },
    offline: (h: SessionHandle) => offline.get(h),
    writeOfflineDirect: (h: SessionHandle, r: OfflineReaderSnapshot) => {
      offline.set(h, r);
    },
    revokeCookie: (c: string) => {
      sessions.delete(c);
    },
    overrideNext: pushOverride,
    replyNext: (path: string, body: unknown, status = 200) =>
      pushOverride(path, (_h, req) =>
        Effect.succeed(HttpClientResponse.fromWeb(req, jsonResp(body, status))),
      ),
    hangNext: (path: string, onEnter?: (h: SessionHandle) => void) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        pushOverride(path, (h) => {
          onEnter?.(h);
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
          );
        });
        return started;
      }),
    gateNext: (
      path: string,
      body: unknown,
      onRelease?: (h: SessionHandle) => void,
    ) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        pushOverride(path, (h, req) =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.tap(() => Effect.sync(() => onRelease?.(h))),
            Effect.as(HttpClientResponse.fromWeb(req, jsonResp(body, 200))),
          ),
        );
        return { started, release };
      }),
    setWriteOfflineHook: (hook: typeof writeOfflineHook) => {
      writeOfflineHook = hook;
    },
    setClearCredentialsError: (err: AuthStorageError | undefined) => {
      clearCredsError = err;
    },
    setReadOfflineError: (err: AuthStorageError | undefined) => {
      readOfflineError = err;
    },
    setReadOfflineHook: (hook: typeof readOfflineHook) => {
      readOfflineHook = hook;
    },
    setReaderOverride: (override: typeof readerOverride) => {
      readerOverride = override;
    },
    setClearCredentialsHook: (hook: typeof clearCredentialsHook) => {
      clearCredentialsHook = hook;
    },
  };
}

const makeAuthLayer = (
  server: DiscoveredServer,
  fixture: ReturnType<typeof makeFixture>,
  options: AuthSessionOptions = { maxReadRetries: 0 },
) => makeAuthSessionLayer(server, options).pipe(Layer.provide(fixture.layer));

const offlineSnapshotFor = (
  server: DiscoveredServer,
): OfflineReaderSnapshot => ({
  serverOrigin: server.serverOrigin,
  sessionHandle: sessionHandleFor(server),
  readerId: ReaderId.make("default_user"),
  isOwner: true,
  lastVerifiedAtMs: 1_700_000_000_000,
});

const startLoopback = (
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse<http.IncomingMessage>,
  ) => void,
) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly server: http.Server; readonly origin: string }>(
      (resume) => {
        const server = http.createServer(handler);
        server.listen(0, "127.0.0.1", () => {
          const { port } = server.address() as AddressInfo;
          resume(
            Effect.succeed({ server, origin: `http://127.0.0.1:${port}` }),
          );
        });
      },
    ),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

describe("AuthSession", () => {
  it.effect(
    "restores offline locked without prompting and unlocks only local downloads",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server]);
        const snapshot = offlineSnapshotFor(server);
        fixture.writeOfflineDirect(handle, snapshot);
        let prompts = 0;
        const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: (request) =>
            Effect.sync(() => {
              expect(request).toEqual({
                policy: "deviceOwnerAuthentication",
                localizedReason: "Read your account downloads offline",
              });
              prompts += 1;
              return true;
            }),
        });
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          expect(yield* auth.restore).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
          });
          expect(yield* auth.currentState).not.toHaveProperty("reader");
          expect(prompts).toBe(0);
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          const requests = fixture.count(AUTH_PATHS.getSession);
          const unlocked = yield* auth.unlockOffline;
          expect(unlocked).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            reader: snapshot,
          });
          expect(yield* auth.currentState).toEqual(unlocked);
          expect(prompts).toBe(1);
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );
          expect(fixture.count(AUTH_PATHS.getSession)).toBe(requests);
          expect(fixture.count(AUTH_PATHS.convexToken)).toBe(0);
          expect(fixture.cookie(handle)).toBeUndefined();
          yield* auth.signIn(emailSignIn());
          expect((yield* auth.currentState)._tag).toBe("Authenticated");
          expect(yield* Effect.flip(auth.unlockOffline)).toBeInstanceOf(
            SessionRequired,
          );
          expect(prompts).toBe(1);
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
          ),
        );
      }).pipe(Effect.scoped),
  );

  for (const snapshotState of [
    "missing",
    "origin",
    "handle",
    "storage",
  ] as const) {
    it.effect(
      `does not prompt without a readable matching offline snapshot: ${snapshotState}`,
      () =>
        Effect.gen(function* () {
          const server = yield* makeServer("https://read.example.org");
          const other = yield* makeServer("https://other.example.org");
          const fixture = makeFixture([server, other]);
          const snapshot = offlineSnapshotFor(server);
          const handle = sessionHandleFor(server);
          const unavailable = new AuthStorageError({ reason: "unavailable" });
          if (snapshotState !== "missing") {
            fixture.writeOfflineDirect(
              handle,
              Struct.assign(snapshot, {
                serverOrigin:
                  snapshotState === "origin"
                    ? other.serverOrigin
                    : server.serverOrigin,
                sessionHandle:
                  snapshotState === "handle" ? sessionHandleFor(other) : handle,
              }),
            );
          }
          if (snapshotState === "storage")
            fixture.setReadOfflineError(unavailable);
          let prompts = 0;
          const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
            evaluatePolicy: () =>
              Effect.sync(() => {
                prompts += 1;
                return true;
              }),
          });
          yield* Effect.gen(function* () {
            const auth = yield* AuthSession;
            expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
              snapshotState === "storage"
                ? unavailable
                : new OfflineUnlockRejected({ reason: "no_snapshot" }),
            );
            expect(prompts).toBe(0);
            expect((yield* auth.currentState)._tag).toBe("SignedOut");
            expect(fixture.count(AUTH_PATHS.getSession)).toBe(0);
          }).pipe(
            Effect.provide(
              makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
            ),
          );
        }).pipe(Effect.scoped),
    );
  }

  it.effect(
    "honors interruption after proof while rechecking the saved snapshot",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server]);
        const snapshot = offlineSnapshotFor(server);
        fixture.writeOfflineDirect(handle, snapshot);
        const rechecking = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        fixture.setReadOfflineHook(() =>
          Effect.gen(function* () {
            reads += 1;
            if (reads === 2) {
              yield* Deferred.succeed(rechecking, undefined);
              yield* Deferred.await(release);
            }
            return Option.some(snapshot);
          }),
        );
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const pending = yield* Effect.forkScoped(auth.unlockOffline);
          yield* Deferred.await(rechecking);
          const cancelling = yield* Effect.forkScoped(
            Fiber.interrupt(pending),
            { startImmediately: true },
          );
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(cancelling);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.offline(handle)).toEqual(snapshot);
          expect((yield* auth.unlockOffline)._tag).toBe(
            "LocallyUnlockedOffline",
          );
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(
              Layer.provide(
                Layer.succeed(DeviceOwnerAuthentication, {
                  evaluatePolicy: () => Effect.succeed(true),
                }),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  for (const failure of [
    "absent",
    "cancelled",
    "unavailable",
    "failed",
    "false",
    "interrupted",
  ] as const) {
    it.effect(
      `keeps offline downloads locked and preserves the retry hint: ${failure}`,
      () =>
        Effect.gen(function* () {
          const server = yield* makeServer("https://read.example.org");
          const handle = sessionHandleFor(server);
          const fixture = makeFixture([server]);
          const snapshot = offlineSnapshotFor(server);
          fixture.writeOfflineDirect(handle, snapshot);
          const started = yield* Deferred.make<void>();
          let retry = false;
          const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
            evaluatePolicy: () =>
              Effect.gen(function* () {
                if (retry) return true;
                yield* Deferred.succeed(started, undefined);
                if (failure === "interrupted") return yield* Effect.never;
                if (failure === "false") return false;
                return yield* new OfflineUnlockRejected({
                  reason: failure === "absent" ? "unavailable" : failure,
                });
              }),
          });
          const authLayer = makeAuthLayer(server, fixture);
          yield* Effect.gen(function* () {
            const auth = yield* AuthSession;
            fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
            yield* auth.restore;
            if (failure === "interrupted") {
              const pending = yield* Effect.forkScoped(auth.unlockOffline);
              yield* Deferred.await(started);
              yield* Fiber.interrupt(pending);
            } else {
              const reason = failure === "false" ? "failed" : failure;
              expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
                new OfflineUnlockRejected({
                  reason: reason === "absent" ? "unavailable" : reason,
                }),
              );
            }
            expect(yield* auth.currentState).toMatchObject({
              _tag: "SignedOut",
              reason: "initial",
            });
            expect(yield* auth.currentState).not.toHaveProperty("reader");
            expect(fixture.offline(handle)).toEqual(snapshot);
            retry = true;
            if (failure !== "absent") {
              expect((yield* auth.unlockOffline)._tag).toBe(
                "LocallyUnlockedOffline",
              );
            }
            yield* auth.signOut;
            expect(fixture.offline(handle)).toBeUndefined();
            expect((yield* auth.currentState)._tag).toBe("SignedOut");
          }).pipe(
            Effect.provide(
              failure === "absent"
                ? authLayer
                : authLayer.pipe(Layer.provide(deviceOwner)),
            ),
          );
        }).pipe(Effect.scoped),
    );
  }

  for (const race of [
    "signout",
    "switch",
    "switch_back",
    "sign_in",
    "restore",
    "reader",
    "verified_at",
    "owner",
    "origin",
    "handle",
    "removed",
  ] as const) {
    it.effect(`rejects stale device-owner proof after ${race}`, () =>
      Effect.gen(function* () {
        const server = yield* makeServer("https://read.example.org");
        const other = yield* makeServer("https://other.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server, other], {
          users: [
            DEFAULT_USER,
            {
              ...DEFAULT_USER,
              email: "other@example.org",
              userId: "user_2",
              readerId: "other_reader",
            },
          ],
        });
        const snapshot = offlineSnapshotFor(server);
        fixture.writeOfflineDirect(handle, snapshot);
        const started = yield* Deferred.make<void>();
        const approved = yield* Deferred.make<boolean>();
        let prompts = 0;
        const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: () =>
            Effect.gen(function* () {
              prompts += 1;
              yield* Deferred.succeed(started, undefined);
              return yield* Deferred.await(approved);
            }),
        });
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const pending = yield* Effect.forkScoped(
            Effect.exit(auth.unlockOffline),
          );
          yield* Deferred.await(started);
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new OfflineUnlockRejected({ reason: "in_progress" }),
          );
          expect(prompts).toBe(1);
          yield* Match.value(race).pipe(
            Match.when("signout", () => auth.signOut),
            Match.when("switch", () => auth.switchServer(other)),
            Match.when("switch_back", () =>
              auth
                .switchServer(other)
                .pipe(Effect.andThen(auth.switchServer(server))),
            ),
            Match.when("sign_in", () =>
              auth.signIn(emailSignIn("other@example.org")),
            ),
            Match.when("restore", () =>
              Effect.gen(function* () {
                fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
                yield* auth.restore;
              }),
            ),
            Match.when("removed", () =>
              fixture.transport.clearOfflineReader(handle),
            ),
            Match.orElse((changed) =>
              Effect.sync(() => {
                const replacement = Match.value(changed).pipe(
                  Match.when("reader", () =>
                    Struct.assign(snapshot, {
                      readerId: ReaderId.make("other_reader"),
                    }),
                  ),
                  Match.when("verified_at", () =>
                    Struct.assign(snapshot, {
                      lastVerifiedAtMs: snapshot.lastVerifiedAtMs + 1,
                    }),
                  ),
                  Match.when("owner", () =>
                    Struct.assign(snapshot, { isOwner: false }),
                  ),
                  Match.when("origin", () =>
                    Struct.assign(snapshot, {
                      serverOrigin: other.serverOrigin,
                    }),
                  ),
                  Match.when("handle", () =>
                    Struct.assign(snapshot, {
                      sessionHandle: sessionHandleFor(other),
                    }),
                  ),
                  Match.exhaustive,
                );
                fixture.writeOfflineDirect(handle, replacement);
              }),
            ),
          );
          const afterRace = yield* auth.currentState;
          yield* Deferred.succeed(approved, true);
          const result = yield* Fiber.join(pending);
          expect(Exit.isFailure(result)).toBe(true);
          expect(yield* auth.currentState).toEqual(afterRace);
          expect((yield* auth.currentState)._tag).not.toBe(
            "LocallyUnlockedOffline",
          );
          if (race === "sign_in") {
            expect(yield* auth.currentScope).toMatchObject({
              readerId: "other_reader",
            });
            expect(fixture.offline(handle)?.readerId).toBe("other_reader");
          }
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
          ),
        );
      }).pipe(Effect.scoped),
    );
  }

  for (const scenario of [
    "admitted",
    "refused",
    "missing_reader",
    "proxy_403",
    "unavailable",
    "dropped",
    "malformed",
    "oversize",
  ] as const) {
    it.effect(
      `restores through ReaderIdentity and ConvexHttpClient: ${scenario}`,
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(1_700_000_000_000);
          const server = yield* makeServer("https://identity.example.org");
          const fixture = makeFixture([server]);
          const handle = sessionHandleFor(server);
          let restoring = false;
          const paths: Array<string> = [];
          const capabilities = {
            manualRedirects: true,
            omitAmbientCookies: true,
            disableCache: true,
            abortable: true,
            responseBody: { _tag: "Streaming" as const },
          };
          const privateTransport = makePrivateAuthTransportLayer(
            fixture.transport,
          ).pipe(
            Layer.provide(ReaderIdentityLayer),
            Layer.provide(
              Layer.succeed(PrivateIdentityTransport, {
                capabilities,
                fetch: async (_selected, _url, init) => {
                  const { path } = Schema.decodeUnknownSync(
                    Schema.fromJsonString(
                      Schema.Struct({ path: Schema.String }),
                    ),
                  )(init.body);
                  paths.push(path);
                  if (restoring) {
                    if (scenario === "refused")
                      return new Response(null, { status: 401 });
                    if (scenario === "proxy_403")
                      return new Response(null, { status: 403 });
                    if (scenario === "dropped")
                      return new Response(
                        new ReadableStream({
                          start(controller) {
                            controller.enqueue(
                              new TextEncoder().encode('{"status":'),
                            );
                            controller.error(
                              new Error("synthetic connection loss"),
                            );
                          },
                        }),
                      );
                    if (scenario === "malformed")
                      return Response.json({ status: "success", value: {} });
                    if (scenario === "oversize")
                      return new Response(
                        "x".repeat(MAX_IDENTITY_RESPONSE_BYTES + 1),
                      );
                  }
                  const value =
                    path === "readerBootstrap:readerKey"
                      ? "default_user"
                      : {
                          isOwner: true,
                          email: DEFAULT_USER.email,
                          name: "Reader",
                        };
                  return Response.json({
                    status: "success",
                    value:
                      restoring && scenario === "missing_reader" ? null : value,
                  });
                },
              }),
            ),
          );
          const authLayer = makeAuthSessionLayer(server, {
            maxReadRetries: 0,
          }).pipe(Layer.provide(privateTransport));
          const signedIn = yield* Effect.gen(function* () {
            const auth = yield* AuthSession;
            return yield* auth.signIn(emailSignIn());
          }).pipe(Effect.provide(authLayer), Effect.scoped);
          expect(signedIn._tag).toBe("Authenticated");
          expect(paths).toEqual([
            "auth:currentReader",
            "readerBootstrap:readerKey",
          ]);
          const cookie = fixture.cookie(handle);
          const offline = fixture.offline(handle);
          expect(cookie).toBeDefined();
          expect(offline).toBeDefined();
          restoring = true;
          capabilities.abortable = scenario !== "unavailable";
          paths.length = 0;
          yield* Effect.gen(function* () {
            const auth = yield* AuthSession;
            if (scenario === "admitted") {
              const restored = yield* auth.restore;
              expect(restored._tag).toBe("Authenticated");
              expect((yield* auth.acquireToken()).scope.readerId).toBe(
                "default_user",
              );
              expect(paths).toEqual([
                "auth:currentReader",
                "readerBootstrap:readerKey",
              ]);
              yield* auth.signOut;
              expect(fixture.cookie(handle)).toBeUndefined();
              expect(fixture.offline(handle)).toBeUndefined();
              return;
            }
            if (scenario === "refused" || scenario === "missing_reader") {
              expect(yield* auth.restore).toMatchObject({
                _tag: "SignedOut",
                reason: "reader_refused",
              });
              expect(fixture.cookie(handle)).toBeUndefined();
              expect(fixture.offline(handle)).toBeUndefined();
              return;
            }
            if (scenario === "dropped") {
              expect((yield* auth.restore)._tag).toBe("SignedOut");
            } else {
              const error = yield* Effect.flip(auth.restore);
              const reason = {
                proxy_403: "http_status",
                unavailable: "transport_unavailable",
                malformed: "malformed",
                oversize: "too_large",
              } as const;
              expect(error).toEqual(
                new AuthProtocolError({
                  reason: reason[scenario],
                  ...(scenario === "proxy_403" ? { status: 403 } : {}),
                }),
              );
            }
            expect(fixture.cookie(handle)).toBe(cookie);
            expect(fixture.offline(handle)).toEqual(offline);
            expect(paths).toEqual(
              scenario === "unavailable" ? [] : ["auth:currentReader"],
            );
          }).pipe(Effect.provide(authLayer), Effect.scoped);
        }),
    );
  }

  it.effect(
    "fences sign-out before a stalled restore ends without blocking a different server",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org");
        const serverB = yield* makeServer("https://b.example.org");
        const fixture = makeFixture([serverA, serverB]);
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          fixture.setCookie(sessionHandleFor(serverA), "stale-cookie-A");
          const started = yield* fixture.hangNext(AUTH_PATHS.getSession);
          const restoring = yield* Effect.forkScoped(Effect.exit(auth.restore));
          yield* Deferred.await(started);
          const changes = yield* Stream.toPull(auth.changes);
          const signingOut = yield* Effect.forkScoped(auth.signOut);
          expect(
            (yield* changes).some(
              (event) =>
                event._tag === "StateChanged" &&
                event.state._tag === "SignedOut",
            ),
          ).toBe(true);
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          const cancelled = yield* Effect.forkScoped(
            Fiber.interrupt(signingOut),
          );
          yield* auth.switchServer(serverB);
          expect((yield* auth.signIn(emailSignIn()))._tag).toBe(
            "Authenticated",
          );
          yield* TestClock.adjust("50 millis");
          yield* Fiber.join(restoring);
          yield* Fiber.join(cancelled);
          expect((yield* auth.currentScope).serverOrigin).toBe(
            serverB.serverOrigin,
          );
          expect(fixture.cookie(sessionHandleFor(serverA))).toBeUndefined();
          expect(fixture.cookie(sessionHandleFor(serverB))).toBeDefined();
        }).pipe(
          Effect.provide(
            makeAuthLayer(serverA, fixture, {
              maxReadRetries: 0,
              requestTimeout: "50 millis",
            }),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "bounds reader resolution and refuses stale password or handoff dispatch after cleanup",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org");
        const serverB = yield* makeServer("https://b.example.org");
        const fixture = makeFixture([serverA, serverB]);
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const resolving = yield* Deferred.make<void>();
          let readerCancelled = false;
          fixture.setReaderOverride(() =>
            Deferred.succeed(resolving, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  readerCancelled = true;
                }),
              ),
            ),
          );
          const login = yield* Effect.forkScoped(
            Effect.flip(auth.signIn(emailSignIn())),
          );
          yield* Deferred.await(resolving);
          yield* TestClock.adjust("50 millis");
          expect(yield* Fiber.join(login)).toEqual(
            new AuthOffline({ reason: "timeout" }),
          );
          expect(readerCancelled).toBe(true);
          expect(fixture.cookie(sessionHandleFor(serverA))).toBeUndefined();
          fixture.setReaderOverride(undefined);
          for (const input of [
            emailSignIn(),
            {
              _tag: "BrowserPasskeyHandoff" as const,
              code: Redacted.make(HANDOFF_CODE),
              verifier: Redacted.make(HANDOFF_VERIFIER),
            },
          ]) {
            yield* auth.switchServer(serverA);
            yield* auth.signIn(emailSignIn());
            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            fixture.setClearCredentialsHook(() =>
              Deferred.succeed(entered, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
              ),
            );
            const passwordCount = fixture.count(AUTH_PATHS.signInEmail);
            const handoffCount = fixture.count(AUTH_PATHS.redeemIosHandoff);
            const pending = yield* Effect.forkScoped(
              Effect.flip(auth.signIn(input)),
            );
            yield* Deferred.await(entered);
            yield* auth.switchServer(serverB);
            yield* Deferred.succeed(release, undefined);
            expect(yield* Fiber.join(pending)).toEqual(
              new AuthScopeChanged({ reason: "server_switched" }),
            );
            expect(fixture.count(AUTH_PATHS.signInEmail)).toBe(passwordCount);
            expect(fixture.count(AUTH_PATHS.redeemIosHandoff)).toBe(
              handoffCount,
            );
            fixture.setClearCredentialsHook(undefined);
          }
        }).pipe(
          Effect.provide(
            makeAuthLayer(serverA, fixture, {
              maxReadRetries: 0,
              requestTimeout: "50 millis",
            }),
          ),
        );
      }).pipe(Effect.scoped),
  );
  it.effect(
    "does not let an abandoned sign-in overwrite a newer login on the same server",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org");
        const serverB = yield* makeServer("https://b.example.org");
        const fixture = makeFixture([serverA, serverB]);
        const handle = sessionHandleFor(serverA);
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const gate = yield* fixture.gateNext(
            AUTH_PATHS.signInEmail,
            {
              token: "stale-token",
              user: { id: "user_1", email: DEFAULT_USER.email, name: "Reader" },
            },
            (h) => fixture.setCookie(h, "abandoned-cookie"),
          );
          const abandoned = yield* Effect.forkScoped(
            Effect.flip(auth.signIn(emailSignIn())),
          );
          yield* Deferred.await(gate.started);
          yield* auth.switchServer(serverB);
          yield* auth.switchServer(serverA);
          const newerStarted = yield* Deferred.make<void>();
          const newer = yield* Effect.forkScoped(
            Deferred.succeed(newerStarted, undefined).pipe(
              Effect.andThen(auth.signIn(emailSignIn())),
            ),
          );
          yield* Deferred.await(newerStarted);
          expect(fixture.count(AUTH_PATHS.signInEmail)).toBe(1);
          yield* Deferred.succeed(gate.release, undefined);
          expect(yield* Fiber.join(abandoned)).toEqual(
            new AuthScopeChanged({ reason: "server_switched" }),
          );
          expect((yield* Fiber.join(newer))._tag).toBe("Authenticated");
          expect(fixture.cookie(handle)).toContain(
            "better-auth.session_token=",
          );
          expect((yield* auth.acquireToken()).scope.readerId).toBe(
            "default_user",
          );
        }).pipe(Effect.provide(makeAuthLayer(serverA, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "sign-out cancels a blocked renewal and settles every waiter without advancing time",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const fixture = makeFixture([server]);
        const handle = sessionHandleFor(server);
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          yield* auth.signIn(emailSignIn());
          const credential = yield* auth.acquireToken();
          yield* auth.invalidateToken(credential.scope, credential.token);
          const started = yield* fixture.hangNext(AUTH_PATHS.convexToken);
          const waiter = yield* Effect.forkScoped(
            Effect.flip(auth.acquireToken()),
          );
          yield* Deferred.await(started);
          yield* auth.signOut;
          expect(yield* Fiber.join(waiter)).toEqual(
            new AuthScopeChanged({ reason: "signed_out" }),
          );
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "storage failures stay typed and do not strand authentication or skip offline cleanup",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const fixture = makeFixture([server]);
        const handle = sessionHandleFor(server);
        const unavailable = new AuthStorageError({ reason: "unavailable" });
        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          yield* auth.signIn(emailSignIn());
          fixture.setClearCredentialsError(unavailable);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            unavailable,
          );
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.offline(handle)).toBeUndefined();
          fixture.setClearCredentialsError(undefined);
          yield* auth.signIn(emailSignIn());
          fixture.setClearCredentialsError(unavailable);
          expect(yield* Effect.flip(auth.signOut)).toEqual(unavailable);
          expect(fixture.offline(handle)).toBeUndefined();
          fixture.setClearCredentialsError(undefined);
          fixture.setReadOfflineError(unavailable);
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          expect(yield* Effect.flip(auth.restore)).toEqual(unavailable);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "validates empty inputs locally, clears prior creds on re-sign-in, and completes 2FA throttle/lockout/backup and handoff flows",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server], {
          users: [{ ...DEFAULT_USER, requireTwoFactor: true }],
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          expect(
            yield* Effect.flip(auth.signIn(emailSignIn("   ", PW))),
          ).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_credentials" }),
          );
          expect(fixture.count(AUTH_PATHS.signInEmail)).toBe(0);

          expect(
            (yield* auth.signIn(emailSignIn(" reader@example.org ")))._tag,
          ).toBe("TwoFactorRequired");
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "two_factor_required" }),
          );

          // Short 429 throttle preserves live 2FA challenge.
          fixture.replyNext(
            AUTH_PATHS.verifyTotp,
            { code: "TOO_MANY_REQUESTS" },
            429,
          );
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make("111111"),
              }),
            ),
          ).toEqual(new AuthCredentialsRejected({ reason: "rate_limited" }));
          expect(yield* auth.currentState).toMatchObject({
            _tag: "Authenticating",
            stage: "awaiting_two_factor",
          });
          expect(
            (yield* auth.signIn({
              _tag: "TwoFactorTotp",
              code: Redacted.make(TOTP),
            }))._tag,
          ).toBe("Authenticated");

          // Starting a fresh signIn while Authenticated clears prior credentials/offline snapshot even if it fails.
          expect(
            yield* Effect.flip(
              auth.signIn(emailSignIn("reader@example.org", "wrong")),
            ),
          ).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_credentials" }),
          );
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();

          // ACCOUNT_TEMPORARILY_LOCKED clears the stale two_factor cookie.
          yield* auth.signIn(emailSignIn());
          fixture.replyNext(
            AUTH_PATHS.verifyTotp,
            { code: "ACCOUNT_TEMPORARILY_LOCKED" },
            429,
          );
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make("999999"),
              }),
            ),
          ).toEqual(new AuthCredentialsRejected({ reason: "rate_limited" }));
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.cookie(handle)).toBeUndefined();

          // Backup code and PKCE handoff flows complete cleanly.
          yield* auth.signIn(emailSignIn());
          expect(
            (yield* auth.signIn({
              _tag: "TwoFactorBackupCode",
              code: Redacted.make(BACKUP),
            }))._tag,
          ).toBe("Authenticated");
          yield* auth.signOut;
          expect(
            (yield* auth.signIn({
              _tag: "BrowserPasskeyHandoff",
              code: Redacted.make(HANDOFF_CODE),
              verifier: Redacted.make(HANDOFF_VERIFIER),
            }))._tag,
          ).toBe("Authenticated");
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "recovers cleanly from caller interruption during restore, 2FA verification, and password sign-in",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server], {
          users: [{ ...DEFAULT_USER, requireTwoFactor: true }],
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          const rStart = yield* fixture.hangNext(AUTH_PATHS.getSession);
          const rFiber = yield* Effect.forkScoped(auth.restore);
          yield* Deferred.await(rStart);
          yield* Fiber.interrupt(rFiber);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");

          for (const [path, kind] of [
            [AUTH_PATHS.verifyTotp, "TwoFactorTotp"],
            [AUTH_PATHS.verifyBackupCode, "TwoFactorBackupCode"],
          ] as const) {
            yield* auth.signIn(emailSignIn());
            const started = yield* fixture.hangNext(path, (h) =>
              fixture.setCookie(h, "partially-established-session"),
            );
            const verifying = yield* Effect.forkScoped(
              auth.signIn({ _tag: kind, code: Redacted.make(TOTP) }),
            );
            yield* Deferred.await(started);
            yield* Fiber.interrupt(verifying);
            expect((yield* auth.currentState)._tag).toBe("SignedOut");
            expect(fixture.cookie(handle)).toBeUndefined();
          }
          yield* auth.signIn(emailSignIn());
          expect(
            (yield* auth.signIn({
              _tag: "TwoFactorTotp",
              code: Redacted.make(TOTP),
            }))._tag,
          ).toBe("Authenticated");

          yield* auth.signOut;
          const pStart = yield* fixture.hangNext(AUTH_PATHS.signInEmail, (h) =>
            fixture.setCookie(h, "partial-cookie"),
          );
          const pFiber = yield* Effect.forkScoped(auth.signIn(emailSignIn()));
          yield* Deferred.await(pStart);
          yield* Fiber.interrupt(pFiber);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.cookie(handle)).toBeUndefined();

          yield* auth.signIn(emailSignIn());
          const finishStarted = yield* fixture.hangNext(AUTH_PATHS.convexToken);
          const finishing = yield* Effect.forkScoped(
            auth.signIn({
              _tag: "TwoFactorTotp",
              code: Redacted.make(TOTP),
            }),
          );
          yield* Deferred.await(finishStarted);
          const otherServer = yield* makeServer("https://other.example.org");
          yield* auth.switchServer(otherServer);
          yield* Fiber.interrupt(finishing);
          expect(fixture.cookie(handle)).toBeUndefined();
          expect((yield* auth.currentState).server).toEqual(otherServer);
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "serializes signOut before signIn, rejects waiting signIn if server switches, clears on interrupt, and surfaces storage errors",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org");
        const serverB = yield* makeServer("https://b.example.org");
        const handleA = sessionHandleFor(serverA);
        const fixture = makeFixture([serverA, serverB]);

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          yield* auth.signIn(emailSignIn());
          const cookie1 = fixture.cookie(handleA);
          expect(cookie1).toBeDefined();

          // Race 1: slow signOut serializes before subsequent signIn on the same server.
          const g1 = yield* fixture.gateNext(AUTH_PATHS.signOut, {
            success: true,
          });
          const soFiber = yield* Effect.forkScoped(auth.signOut);
          yield* Deferred.await(g1.started);
          const changes = yield* Stream.toPull(auth.changes);
          const overlapping = yield* Effect.forkScoped(auth.signOut);
          yield* changes;
          const cancelled = yield* Effect.forkScoped(
            Fiber.interrupt(overlapping),
          );
          const si2Fiber = yield* Effect.forkScoped(auth.signIn(emailSignIn()));
          yield* Effect.yieldNow;
          expect(fixture.count(AUTH_PATHS.signInEmail)).toBe(1);
          yield* Deferred.succeed(g1.release, undefined);
          yield* Fiber.join(soFiber);
          yield* Fiber.join(cancelled);
          expect((yield* Fiber.join(si2Fiber))._tag).toBe("Authenticated");
          expect(fixture.cookie(handleA)).not.toBe(cookie1);
          expect(fixture.offline(handleA)?.readerId).toBe("default_user");

          // Race 2: switchServer while signIn waits on pendingSignOut fails with server_switched without posting to serverB.
          const g2 = yield* fixture.gateNext(AUTH_PATHS.signOut, {
            success: true,
          });
          const so2Fiber = yield* Effect.forkScoped(auth.signOut);
          yield* Deferred.await(g2.started);
          const beforeCount = fixture.count(AUTH_PATHS.signInEmail);
          const waitingSi = yield* Effect.forkScoped(
            Effect.flip(auth.signIn(emailSignIn())),
          );
          yield* Effect.yieldNow;
          yield* auth.switchServer(serverB);
          yield* Deferred.succeed(g2.release, undefined);
          yield* Fiber.join(so2Fiber);
          expect(yield* Fiber.join(waitingSi)).toEqual(
            new AuthScopeChanged({ reason: "server_switched" }),
          );
          expect(fixture.count(AUTH_PATHS.signInEmail)).toBe(beforeCount);

          // Race 3: interrupted signOut still clears credentials + offline snapshot; storage errors surface.
          yield* auth.switchServer(serverA);
          yield* auth.signIn(emailSignIn());
          const intStart = yield* fixture.hangNext(AUTH_PATHS.signOut);
          const intOut = yield* Effect.forkScoped(auth.signOut);
          yield* Deferred.await(intStart);
          yield* Fiber.interrupt(intOut);
          expect(fixture.cookie(handleA)).toBeUndefined();
          expect(fixture.offline(handleA)).toBeUndefined();

          yield* auth.signIn(emailSignIn());
          fixture.setClearCredentialsError(
            new AuthStorageError({ reason: "unavailable" }),
          );
          expect(yield* Effect.flip(auth.signOut)).toEqual(
            new AuthStorageError({ reason: "unavailable" }),
          );
          fixture.setClearCredentialsError(undefined);
        }).pipe(Effect.provide(makeAuthLayer(serverA, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "prevents snapshot resurrection, out-of-order events, and cookie leaks across signOut, switchServer, and failed finishSignIn",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org");
        const serverB = yield* makeServer("https://b.example.org");
        const handleA = sessionHandleFor(serverA);
        const fixture = makeFixture([serverA, serverB]);

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const eventQueue = yield* Queue.unbounded<SessionEvent>();
          yield* auth.changes.pipe(
            Stream.runForEach((e) => Queue.offer(eventQueue, e)),
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;

          // Race 1: signOut while establishSession is paused in writeOfflineReader.
          const writeEntered = yield* Deferred.make<void>();
          const releaseWrite = yield* Deferred.make<void>();
          fixture.setWriteOfflineHook((h, snap) =>
            Deferred.succeed(writeEntered, undefined).pipe(
              Effect.andThen(Deferred.await(releaseWrite)),
              Effect.tap(() =>
                Effect.sync(() => fixture.writeOfflineDirect(h, snap)),
              ),
            ),
          );
          const siFiber = yield* Effect.forkScoped(auth.signIn(emailSignIn()));
          yield* Deferred.await(writeEntered);
          const soFiber = yield* Effect.forkScoped(auth.signOut);
          yield* Deferred.succeed(releaseWrite, undefined);
          yield* Fiber.join(siFiber);
          yield* Fiber.join(soFiber);
          fixture.setWriteOfflineHook(undefined);

          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.offline(handleA)).toBeUndefined();
          const stateEvents = (yield* Queue.takeAll(eventQueue)).filter(
            (
              e,
            ): e is Extract<SessionEvent, { readonly _tag: "StateChanged" }> =>
              e._tag === "StateChanged",
          );
          expect(stateEvents[stateEvents.length - 1]?.state._tag).toBe(
            "SignedOut",
          );

          // Race 2: switchServer(serverB) while signIn(serverA) is in flight wipes stale serverA cookie.
          const g = yield* fixture.gateNext(
            AUTH_PATHS.signInEmail,
            {
              redirect: false,
              token: "t",
              user: {
                id: "user_1",
                email: "reader@example.org",
                name: "Reader",
              },
            },
            (h) => fixture.setCookie(h, "stale-cookie-A"),
          );
          const staleSi = yield* Effect.forkScoped(
            Effect.flip(auth.signIn(emailSignIn())),
          );
          yield* Deferred.await(g.started);
          yield* auth.switchServer(serverB);
          yield* Deferred.succeed(g.release, undefined);
          expect(yield* Fiber.join(staleSi)).toEqual(
            new AuthScopeChanged({ reason: "server_switched" }),
          );
          expect(fixture.cookie(handleA)).toBeUndefined();

          // Race 3: finishSignIn protocol error clears newly written session cookie.
          fixture.replyNext(AUTH_PATHS.convexToken, { token: "bad-jwt" });
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new AuthProtocolError({ reason: "invalid_token" }),
          );
          expect(fixture.cookie(sessionHandleFor(serverB))).toBeUndefined();
        }).pipe(Effect.provide(makeAuthLayer(serverA, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "deduplicates renewal safely, survives waiter interrupt, ignores delayed stale-token 401s, and settles waiters on scope close",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const fixture = makeFixture([server], { tokenTtlSeconds: 300 });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const signedIn = yield* auth.signIn(emailSignIn());
          expect(signedIn._tag).toBe("Authenticated");
          if (signedIn._tag !== "Authenticated") return;
          const scope = signedIn.scope;
          const cred1 = yield* auth.acquireToken(scope);
          expect(fixture.count(AUTH_PATHS.convexToken)).toBe(1);

          // Single-flight renewal survives waiter 1 interrupting.
          yield* TestClock.adjust("250 seconds");
          const jwt2 = makeJwt({
            iss: server.convexSiteUrl,
            sub: scope.authUserId,
            sessionId: scope.sessionId,
            expSeconds:
              Math.floor((yield* Clock.currentTimeMillis) / 1000) + 600,
            kid: "k-fresh-2",
          });
          const g = yield* fixture.gateNext(AUTH_PATHS.convexToken, {
            token: jwt2,
          });
          const w1 = yield* Effect.forkScoped(auth.acquireToken(scope));
          yield* Deferred.await(g.started);
          const w2 = yield* Effect.forkScoped(auth.acquireToken(scope));
          yield* Effect.yieldNow;
          yield* Fiber.interrupt(w1);
          yield* Deferred.succeed(g.release, undefined);
          const cred2 = yield* Fiber.join(w2);
          expect(Redacted.value(cred2.token)).toBe(jwt2);
          expect(fixture.count(AUTH_PATHS.convexToken)).toBe(2);

          // Delayed 401 for old cred1 does not clobber fresh cred2; rejecting cred2 renews in same epoch.
          yield* auth.invalidateToken(scope, cred1.token);
          expect(Redacted.value((yield* auth.acquireToken(scope)).token)).toBe(
            jwt2,
          );
          expect(fixture.count(AUTH_PATHS.convexToken)).toBe(2);

          yield* auth.invalidateToken(scope, cred2.token);
          expect(yield* auth.currentState).toEqual({
            _tag: "RenewalNeeded",
            server,
            scope,
            reason: "token_rejected",
          });
          const cred3 = yield* auth.acquireToken(scope);
          expect(cred3.scope.epoch).toBe(scope.epoch);
          expect(fixture.count(AUTH_PATHS.convexToken)).toBe(3);
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));

        // Closing the layer scope settles pending renewal waiters cleanly without hanging.
        const innerScope = yield* Scope.make();
        const services = yield* Layer.buildWithScope(
          makeAuthLayer(server, fixture),
          innerScope,
        );
        const scopedAuth = Context.get(services, AuthSession);
        const si = yield* scopedAuth.signIn(emailSignIn());
        if (si._tag === "Authenticated") {
          yield* TestClock.adjust("250 seconds");
          const hung = yield* fixture.hangNext(AUTH_PATHS.convexToken);
          const waiter = yield* Effect.forkScoped(
            Effect.flip(scopedAuth.acquireToken(si.scope)),
          );
          yield* Deferred.await(hung);
          yield* Scope.close(innerScope, Exit.void);
          expect(yield* Fiber.join(waiter)).toEqual(
            new AuthScopeChanged({ reason: "epoch_stale" }),
          );
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps restore idempotent when Authenticated, distinguishes 401 revocation from 403/offline, and never replays mutations",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server], {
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
          const signedIn = yield* auth.signIn(emailSignIn());
          expect(signedIn._tag).toBe("Authenticated");
          if (signedIn._tag !== "Authenticated") return;
          const scope = signedIn.scope;

          // Restore while Authenticated is an idempotent no-op.
          const getBefore = fixture.count(AUTH_PATHS.getSession);
          expect(yield* auth.restore).toEqual({ _tag: "Authenticated", scope });
          expect(fixture.count(AUTH_PATHS.getSession)).toBe(getBefore);

          // Proxy 403 on /convex/token returns AuthProtocolError and keeps local credentials.
          yield* TestClock.adjust("70 seconds");
          fixture.replyNext(AUTH_PATHS.convexToken, { error: "waf" }, 403);
          expect(yield* Effect.flip(auth.acquireToken(scope))).toEqual(
            new AuthProtocolError({ reason: "http_status", status: 403 }),
          );
          expect(fixture.cookie(handle)).toBeDefined();
          expect(fixture.offline(handle)?.readerId).toBe("lib_reader_1");

          // Offline network exhaustion moves to RenewalNeeded; coalesced offline restore unlocks downloads only.
          fixture.overrideNext(AUTH_PATHS.convexToken, networkFail);
          fixture.overrideNext(AUTH_PATHS.convexToken, networkFail);
          const offRen = yield* Effect.forkScoped(
            Effect.flip(auth.acquireToken(scope)),
          );
          yield* TestClock.adjust("200 millis");
          expect(yield* Fiber.join(offRen)).toEqual(
            new AuthOffline({ reason: "network" }),
          );
          expect(yield* auth.currentState).toEqual({
            _tag: "RenewalNeeded",
            server,
            scope,
            reason: "network_unreachable",
          });

          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          const r1 = yield* Effect.forkScoped(auth.restore);
          const r2 = yield* Effect.forkScoped(auth.restore);
          yield* TestClock.adjust("200 millis");
          const [res1, res2] = [yield* Fiber.join(r1), yield* Fiber.join(r2)];
          expect(res1._tag).toBe("SignedOut");
          expect(res2).toEqual(res1);
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );

          // Online restore recovers; 401 revokes without retry and wipes container.
          const online = yield* auth.restore;
          expect(online._tag).toBe("Authenticated");
          if (online._tag !== "Authenticated") return;
          const cookie = fixture.cookie(handle);
          if (cookie !== undefined) fixture.revokeCookie(cookie);
          const before401 = fixture.count(AUTH_PATHS.convexToken);
          yield* TestClock.adjust("70 seconds");
          expect(yield* Effect.flip(auth.acquireToken(online.scope))).toEqual(
            new SessionRevoked({ reason: "revoked" }),
          );
          expect(fixture.count(AUTH_PATHS.convexToken)).toBe(before401 + 1);
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();

          // Mutating POST /sign-in/email never replays on network error.
          const beforeSi = fixture.count(AUTH_PATHS.signInEmail);
          fixture.overrideNext(AUTH_PATHS.signInEmail, networkFail);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new AuthOffline({ reason: "network" }),
          );
          expect(fixture.count(AUTH_PATHS.signInEmail)).toBe(beforeSi + 1);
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

  it.effect(
    "cancels an idle 2FA challenge with epoch and server fencing without remote sign-out or wiping offline snapshots",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://a.example.org");
        const serverB = yield* makeServer("https://b.example.org");
        const handleA = sessionHandleFor(serverA);
        const snapshot = offlineSnapshotFor(serverA);
        const fixture = makeFixture([serverA, serverB], {
          users: [
            { ...DEFAULT_USER, requireTwoFactor: true },
            {
              email: "other@example.org",
              userId: "user_2",
              readerId: "other_reader",
              isOwner: false,
              requireTwoFactor: true,
            },
            {
              email: "direct@example.org",
              userId: "user_3",
              readerId: "direct_reader",
              isOwner: false,
              requireTwoFactor: false,
            },
          ],
        });
        fixture.writeOfflineDirect(handleA, snapshot);

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          const first = yield* auth.signIn(emailSignIn());
          expect(first._tag).toBe("TwoFactorRequired");
          if (first._tag !== "TwoFactorRequired") return;
          expect(fixture.cookie(handleA)).toBe(
            "better-auth.two_factor=pending-2fa",
          );
          expect(fixture.offline(handleA)).toEqual(snapshot);

          // Wrong server origin does not cancel or clear credentials.
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverB.serverOrigin,
              epoch: first.epoch,
            }),
          ).toBe(false);
          expect(fixture.cookie(handleA)).toBe(
            "better-auth.two_factor=pending-2fa",
          );

          // Matching server and epoch cancels locally without /sign-out and keeps offline snapshot.
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: first.epoch,
            }),
          ).toBe(true);
          expect(yield* auth.currentState).toEqual({
            _tag: "SignedOut",
            server: serverA,
            epoch: first.epoch + 1,
            reason: "initial",
          });
          expect(fixture.cookie(handleA)).toBeUndefined();
          expect(fixture.count(AUTH_PATHS.signOut)).toBe(0);
          expect(fixture.offline(handleA)).toEqual(snapshot);

          // Repeat cancel with the old epoch is an idempotent no-op.
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: first.epoch,
            }),
          ).toBe(false);
          expect(yield* auth.currentState).toEqual({
            _tag: "SignedOut",
            server: serverA,
            epoch: first.epoch + 1,
            reason: "initial",
          });

          // Subsequent offline unlock still succeeds using the preserved snapshot.
          expect((yield* auth.unlockOffline)._tag).toBe(
            "LocallyUnlockedOffline",
          );

          // Stale epoch never cancels a newer 2FA challenge or newer authenticated session.
          yield* auth.switchServer(serverA);
          fixture.writeOfflineDirect(handleA, snapshot);
          const second = yield* auth.signIn(emailSignIn());
          if (second._tag !== "TwoFactorRequired") return;
          const third = yield* auth.signIn(emailSignIn("other@example.org"));
          if (third._tag !== "TwoFactorRequired") return;
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: second.epoch,
            }),
          ).toBe(false);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "Authenticating",
            stage: "awaiting_two_factor",
            epoch: third.epoch,
          });
          expect(fixture.cookie(handleA)).toBeDefined();

          const authed = yield* auth.signIn(emailSignIn("direct@example.org"));
          expect(authed._tag).toBe("Authenticated");
          const sessionCookie = fixture.cookie(handleA);
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: third.epoch,
            }),
          ).toBe(false);
          expect((yield* auth.currentState)._tag).toBe("Authenticated");
          expect(fixture.cookie(handleA)).toBe(sessionCookie);

          // Stale epoch is also a no-op after signOut, restore, and switchServer.
          yield* auth.signOut;
          const fourth = yield* auth.signIn(emailSignIn());
          if (fourth._tag !== "TwoFactorRequired") return;
          yield* auth.switchServer(serverB);
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: fourth.epoch,
            }),
          ).toBe(false);
          expect((yield* auth.currentState).server).toEqual(serverB);

          yield* auth.switchServer(serverA);
          const fifth = yield* auth.signIn(emailSignIn());
          if (fifth._tag !== "TwoFactorRequired") return;
          yield* auth.restore;
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: fifth.epoch,
            }),
          ).toBe(false);

          // Challenge loss when hadPrior is false preserves an existing offline snapshot.
          fixture.writeOfflineDirect(handleA, snapshot);
          yield* auth.signIn(emailSignIn());
          fixture.replyNext(
            AUTH_PATHS.verifyTotp,
            { code: "INVALID_TWO_FACTOR_COOKIE" },
            401,
          );
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make(TOTP),
              }),
            ),
          ).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_two_factor_code" }),
          );
          expect(fixture.cookie(handleA)).toBeUndefined();
          expect(fixture.offline(handleA)).toEqual(snapshot);
        }).pipe(
          Effect.provide(
            makeAuthLayer(serverA, fixture).pipe(
              Layer.provide(
                Layer.succeed(DeviceOwnerAuthentication, {
                  evaluatePolicy: () => Effect.succeed(true),
                }),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "serializes cancelTwoFactor against racing 2FA verification, newer sign-in, caller interrupt, and storage errors",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://race.example.org");
        const handle = sessionHandleFor(server);
        const snapshot = offlineSnapshotFor(server);
        const fixture = makeFixture([server], {
          users: [
            { ...DEFAULT_USER, requireTwoFactor: true },
            {
              email: "direct@example.org",
              userId: "user_2",
              readerId: "direct_reader",
              isOwner: false,
              requireTwoFactor: false,
            },
          ],
        });
        fixture.writeOfflineDirect(handle, snapshot);

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          // Race 1: verifying_two_factor already active -> cancelTwoFactor is a fast-path no-op
          // and never clears a newly issued session cookie while establishSession finishes.
          const first = yield* auth.signIn(emailSignIn());
          if (first._tag !== "TwoFactorRequired") return;
          const gate = yield* fixture.gateNext(AUTH_PATHS.getSession, {
            session: {
              id: "sess_verified",
              userId: DEFAULT_USER.userId,
              expiresAt: new Date(1_700_086_400_000).toISOString(),
            },
            user: {
              id: DEFAULT_USER.userId,
              email: DEFAULT_USER.email,
              name: "Reader",
            },
          });
          fixture.replyNext(AUTH_PATHS.convexToken, {
            token: makeJwt({
              iss: server.convexSiteUrl,
              sub: DEFAULT_USER.userId,
              sessionId: "sess_verified",
              expSeconds: 1_700_000_900,
            }),
          });
          const verifying = yield* Effect.forkScoped(
            auth.signIn({
              _tag: "TwoFactorTotp",
              code: Redacted.make(TOTP),
            }),
          );
          yield* Deferred.await(gate.started);
          const issuedCookie = fixture.cookie(handle);
          expect(issuedCookie).toContain("better-auth.session_token=");
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: server.serverOrigin,
              epoch: first.epoch,
            }),
          ).toBe(false);
          expect(fixture.cookie(handle)).toBe(issuedCookie);
          yield* Deferred.succeed(gate.release, undefined);
          expect((yield* Fiber.join(verifying))._tag).toBe("Authenticated");
          expect(fixture.cookie(handle)).toBe(issuedCookie);

          // Race 2: cancelTwoFactor commits SignedOut(E+1) before clearCredentials and holds
          // containerFor during clearCredentials; a subsequent TOTP fails SessionRequired("signed_out")
          // without hitting /verify-totp, while a newer EmailPassword waits and keeps its cookie.
          yield* auth.signOut;
          fixture.writeOfflineDirect(handle, snapshot);
          const second = yield* auth.signIn(emailSignIn());
          if (second._tag !== "TwoFactorRequired") return;
          const clearEntered = yield* Deferred.make<void>();
          const releaseClear = yield* Deferred.make<void>();
          fixture.setClearCredentialsHook(() =>
            Deferred.succeed(clearEntered, undefined).pipe(
              Effect.andThen(Deferred.await(releaseClear)),
            ),
          );
          const cancelling = yield* Effect.forkScoped(
            auth.cancelTwoFactor({
              serverOrigin: server.serverOrigin,
              epoch: second.epoch,
            }),
          );
          yield* Deferred.await(clearEntered);
          const verifyCountBefore = fixture.count(AUTH_PATHS.verifyTotp);
          const staleVerify = yield* Effect.forkScoped(
            Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make(TOTP),
              }),
            ),
          );
          const newerLogin = yield* Effect.forkScoped(
            auth.signIn(emailSignIn("direct@example.org")),
          );
          yield* Effect.yieldNow;
          yield* Deferred.succeed(releaseClear, undefined);
          expect(yield* Fiber.join(cancelling)).toBe(true);
          expect(yield* Fiber.join(staleVerify)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          expect(fixture.count(AUTH_PATHS.verifyTotp)).toBe(verifyCountBefore);
          expect((yield* Fiber.join(newerLogin))._tag).toBe("Authenticated");
          expect(fixture.cookie(handle)).toContain(
            "better-auth.session_token=",
          );
          fixture.setClearCredentialsHook(undefined);

          // Race 3: caller interruption during clearCredentials still clears cookies.
          yield* auth.signOut;
          fixture.writeOfflineDirect(handle, snapshot);
          const third = yield* auth.signIn(emailSignIn());
          if (third._tag !== "TwoFactorRequired") return;
          const intEntered = yield* Deferred.make<void>();
          const releaseInt = yield* Deferred.make<void>();
          fixture.setClearCredentialsHook(() =>
            Deferred.succeed(intEntered, undefined).pipe(
              Effect.andThen(Deferred.await(releaseInt)),
            ),
          );
          const intCancel = yield* Effect.forkScoped(
            auth.cancelTwoFactor({
              serverOrigin: server.serverOrigin,
              epoch: third.epoch,
            }),
          );
          yield* Deferred.await(intEntered);
          const interrupting = yield* Effect.forkScoped(
            Fiber.interrupt(intCancel),
          );
          yield* Effect.yieldNow;
          yield* Deferred.succeed(releaseInt, undefined);
          yield* Fiber.join(interrupting);
          fixture.setClearCredentialsHook(undefined);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toEqual(snapshot);

          // Race 4: AuthStorageError from clearCredentials still leaves SignedOut and preserves snapshot.
          const fourth = yield* auth.signIn(emailSignIn());
          if (fourth._tag !== "TwoFactorRequired") return;
          const unavailable = new AuthStorageError({ reason: "unavailable" });
          fixture.setClearCredentialsError(unavailable);
          expect(
            yield* Effect.flip(
              auth.cancelTwoFactor({
                serverOrigin: server.serverOrigin,
                epoch: fourth.epoch,
              }),
            ),
          ).toEqual(unavailable);
          fixture.setClearCredentialsError(undefined);
          expect(yield* auth.currentState).toEqual({
            _tag: "SignedOut",
            server,
            epoch: fourth.epoch + 1,
            reason: "initial",
            offlineHint: "absent",
          });
          expect(fixture.offline(handle)).toEqual(snapshot);
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));
      }).pipe(Effect.scoped),
  );

  it.live(
    "exports privacy-filtered auth OTLP traces, logs, and metrics without leaking secrets",
    () =>
      Effect.gen(function* () {
        const secretHost = "secret-auth-host-91a2b3.example.org";
        const secretPassword = "synthetic-password-secret-xyz";
        const secretCause = "synthetic-nested-transport-secret-99";
        const server = yield* makeServer(`https://${secretHost}`);
        const fixture = makeFixture([server], {
          users: [
            {
              email: "private-reader@example.org",
              userId: "user_p",
              readerId: "lib_p",
              isOwner: true,
            },
          ],
        });

        const deliveries: Array<{
          readonly url: string;
          readonly body: string;
        }> = [];
        const registry: Metric.MetricRegistry = new Map();
        const telemetryHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.body._tag === "Uint8Array") {
              deliveries.push({
                url: request.url,
                body: new TextDecoder().decode(request.body.body),
              });
            }
            return HttpClientResponse.fromWeb(request, new Response("{}"));
          }),
        );

        fixture.overrideNext(AUTH_PATHS.signInEmail, (_h, req) =>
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
            auth.signIn(
              emailSignIn("private-reader@example.org", secretPassword),
            ),
          );
          yield* auth.signIn(emailSignIn("private-reader@example.org", PW));
          const initial = yield* auth.acquireToken();
          yield* auth.invalidateToken(initial.scope, initial.token);
          const cred = yield* auth.acquireToken();
          const state = yield* auth.currentState;
          yield* (yield* OtlpExporter.Flusher).flush;
          return { failure, jwt: Redacted.value(cred.token), state };
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              makeAuthLayer(server, fixture),
              localTelemetry.pipe(
                Layer.provide(
                  Layer.succeed(HttpClient.HttpClient, telemetryHttp),
                ),
              ),
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, registry),
        );

        expect(result.failure).toEqual(new AuthOffline({ reason: "network" }));
        const byPath = (s: string) =>
          deliveries
            .filter((d) => d.url.endsWith(s))
            .map((d) => d.body)
            .join("\n");
        const [traces, logs, metrics] = [
          byPath("/v1/traces"),
          byPath("/v1/logs"),
          byPath("/v1/metrics"),
        ];

        expect(traces).toContain('"name":"AuthSession.signIn"');
        expect(traces).toContain('"key":"operation"');
        expect(logs).toContain('"stringValue":"auth.operation.completed"');
        expect(metrics).toContain('"name":"lyrid.auth.operations"');
        expect(metrics).toContain('"name":"lyrid.auth.duration"');
        expect(metrics).toContain('"name":"lyrid.auth.token_renewals"');
        expect(traces).toContain('"name":"AuthSession.renewToken"');
        expect(logs).toContain('"stringValue":"failure"');
        expect(logs).toContain('"stringValue":"success"');
        expect(metrics).toContain('"unit":"ms"');

        const combined = [
          JSON.stringify(result.failure),
          traces,
          logs,
          metrics,
        ].join("\n");
        for (const forbidden of [
          secretHost,
          secretPassword,
          PW,
          secretCause,
          result.jwt,
          "private-reader@example.org",
          "user_p",
          "lib_p",
          "secret-session-cookie-",
        ]) {
          expect(combined).not.toContain(forbidden);
        }
        expect(JSON.stringify(result.state)).not.toContain(result.jwt);
      }).pipe(Effect.scoped),
  );

  it.live(
    "verifies multi-Set-Cookie jar isolation, Max-Age=0 deletion, headers, sign-out success=false, and 302 refusal over loopback HTTP",
    () =>
      Effect.gen(function* () {
        const observedHeaders: Array<http.IncomingHttpHeaders> = [];
        const activeSessions = new Set<string>();
        const signOutCookieNames: Array<ReadonlyArray<string>> = [];
        let signOutReturnsFalse = false;
        let redirectedCookie: string | undefined;
        const writeJson = (
          res: http.ServerResponse,
          body: unknown,
          status = 200,
          setCookie?: string | ReadonlyArray<string>,
        ) => {
          const headers: http.OutgoingHttpHeaders = {
            "content-type": "application/json",
          };
          if (setCookie !== undefined)
            headers["set-cookie"] = [
              ...(typeof setCookie === "string" ? [setCookie] : setCookie),
            ];
          res.writeHead(status, headers).end(JSON.stringify(body));
        };

        const { origin } = yield* startLoopback((req, res) => {
          observedHeaders.push(req.headers);
          const sessionCookie = (req.headers.cookie ?? "")
            .split(";")
            .map((p) => p.trim())
            .find((p) => p.startsWith("better-auth.session_token="));
          const hasSession =
            sessionCookie !== undefined && activeSessions.has(sessionCookie);

          if (req.url === "/api/auth/sign-in/email" && req.method === "POST") {
            activeSessions.add("better-auth.session_token=loop-session");
            writeJson(
              res,
              {
                redirect: false,
                token: "loop-session",
                user: {
                  id: "user_loop",
                  email: "loop@example.org",
                  name: "Loop",
                },
              },
              200,
              [
                "better-auth.session_token=loop-session; HttpOnly; Path=/",
                "better-auth.convex_jwt=initial-jwt; Path=/",
              ],
            );
          } else if (
            req.url === "/api/auth/get-session" &&
            req.method === "GET"
          ) {
            writeJson(
              res,
              hasSession
                ? {
                    session: {
                      id: "sess_loop",
                      userId: "user_loop",
                      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                    },
                    user: {
                      id: "user_loop",
                      email: "loop@example.org",
                      name: "Loop",
                    },
                  }
                : null,
            );
          } else if (
            req.url === "/api/auth/convex/token" &&
            req.method === "GET"
          ) {
            if (!hasSession) {
              writeJson(res, { code: "UNAUTHORIZED" }, 401);
              return;
            }
            const token = makeJwt({
              iss: "http://127.0.0.1:3211",
              sub: "user_loop",
              sessionId: "sess_loop",
              expSeconds: Math.floor(Date.now() / 1000) + 900,
            });
            writeJson(
              res,
              { token },
              200,
              `better-auth.convex_jwt=${token}; Path=/`,
            );
          } else if (
            req.url === "/api/auth/sign-out" &&
            req.method === "POST"
          ) {
            if (signOutReturnsFalse) {
              writeJson(res, { success: false });
              return;
            }
            if (sessionCookie !== undefined)
              activeSessions.delete(sessionCookie);
            writeJson(res, { success: true }, 200, [
              "better-auth.session_token=; Max-Age=0; Path=/",
              "better-auth.convex_jwt=; Max-Age=0; Path=/",
            ]);
          } else {
            res.writeHead(404).end();
          }
        });

        const { origin: redirectOrigin } = yield* startLoopback((req, res) => {
          redirectedCookie = req.headers.cookie;
          res
            .writeHead(302, { location: `${origin}/api/auth/sign-in/email` })
            .end();
        });

        const localUrls = {
          convexUrl: "http://127.0.0.1:3210",
          convexSiteUrl: "http://127.0.0.1:3211",
        };
        const server = yield* makeServer(origin, localUrls);
        const redirectServer = yield* makeServer(redirectOrigin, localUrls);
        const jars = new Map<string, Map<string, string>>();
        const offline = new Map<string, OfflineReaderSnapshot>();

        const loopbackTransport = Layer.effect(
          PrivateAuthTransport,
          Effect.gen(function* () {
            const client = HttpClient.withScope(yield* HttpClient.HttpClient);
            return PrivateAuthTransport.of({
              send: (handle, request) =>
                Effect.gen(function* () {
                  const jar = jars.get(handle);
                  const withCookie =
                    jar !== undefined && jar.size > 0
                      ? HttpClientRequest.setHeader(
                          request,
                          "cookie",
                          [...jar.entries()]
                            .map(([k, v]) => `${k}=${v}`)
                            .join("; "),
                        )
                      : request;
                  const response = yield* client.execute(withCookie);
                  if (response.cookies.cookies.length > 0) {
                    const target =
                      jars.get(handle) ?? new Map<string, string>();
                    jars.set(handle, target);
                    for (const c of response.cookies.cookies) {
                      const expired =
                        c.options?.maxAge !== undefined &&
                        Number(c.options.maxAge) <= 0;
                      if (expired || c.value.length === 0)
                        target.delete(c.name);
                      else target.set(c.name, c.value);
                    }
                  }
                  if (request.url.endsWith(AUTH_PATHS.signOut)) {
                    signOutCookieNames.push(
                      [...(jars.get(handle)?.keys() ?? [])].sort(),
                    );
                  }
                  return response;
                }),
              clearCredentials: (h) =>
                Effect.sync(() => {
                  jars.delete(h);
                }),
              resolveReader: () =>
                Effect.succeedSome(
                  AdmittedReader.make({
                    readerId: ReaderId.make("default_user"),
                    isOwner: true,
                  }),
                ),
              readOfflineReader: (h) =>
                Effect.sync(() => Option.fromNullishOr(offline.get(h))),
              writeOfflineReader: (h, r) =>
                Effect.sync(() => {
                  offline.set(h, r);
                }),
              clearOfflineReader: (h) =>
                Effect.sync(() => {
                  offline.delete(h);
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

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          expect(
            (yield* auth.signIn(emailSignIn("loop@example.org")))._tag,
          ).toBe("Authenticated");
          const jar = jars.get(sessionHandleFor(server));
          expect(jar?.get("better-auth.session_token")).toBe("loop-session");
          expect(jar?.has("better-auth.convex_jwt")).toBe(true);

          expect((yield* auth.signOut).remoteRevocation).toBe("confirmed");
          expect(activeSessions.size).toBe(0);
          expect(signOutCookieNames[0]).toEqual([]);

          yield* auth.signIn(emailSignIn("loop@example.org"));
          signOutReturnsFalse = true;
          expect((yield* auth.signOut).remoteRevocation).toBe(
            "failed_local_cleared",
          );
          expect(signOutCookieNames[1]).toEqual([
            "better-auth.convex_jwt",
            "better-auth.session_token",
          ]);

          yield* auth.signIn(emailSignIn("loop@example.org"));
          yield* auth.switchServer(redirectServer);
          expect(
            yield* Effect.flip(auth.signIn(emailSignIn("loop@example.org"))),
          ).toEqual(
            new AuthProtocolError({ reason: "redirect_refused", status: 302 }),
          );
          expect(redirectedCookie).toBeUndefined();
          expect(
            jars
              .get(sessionHandleFor(server))
              ?.has("better-auth.session_token"),
          ).toBe(true);
        }).pipe(
          Effect.provide(
            makeAuthSessionLayer(server, { maxReadRetries: 0 }).pipe(
              Layer.provide(loopbackTransport),
            ),
          ),
        );

        for (const h of observedHeaders) {
          expect(h.accept).toBe("application/json");
          expect(h.origin).toBe(origin);
          expect(h["cache-control"]).toBe("no-store");
          expect(h.traceparent).toBeUndefined();
          expect(h.b3).toBeUndefined();
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves offline snapshot on passive expiry while failing closed on explicit revocation, refusal, sign-out, and server switch",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://expiry.example.org");
        const other = yield* makeServer("https://other.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server, other]);
        let prompts = 0;
        const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: () =>
            Effect.sync(() => {
              prompts += 1;
              return true;
            }),
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          // Fresh device with no snapshot gets reason "initial" and offlineHint "absent" on 200 null.
          expect(yield* auth.restore).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
            offlineHint: "absent",
            offlineUnreachable: false,
          });

          // Sign in, then let passive expiry happen via 200 null (expired session cookie).
          const signedIn = yield* auth.signIn(emailSignIn());
          expect(signedIn._tag).toBe("Authenticated");
          const savedSnapshot = fixture.offline(handle);
          expect(savedSnapshot).toBeDefined();
          const expiredCookie = fixture.cookie(handle);
          expect(expiredCookie).toBeDefined();
          if (expiredCookie !== undefined) fixture.revokeCookie(expiredCookie);

          // Move into RenewalNeeded via offline token refresh, then restore when session is passively gone (200 null).
          yield* TestClock.adjust("850 seconds");
          fixture.overrideNext(AUTH_PATHS.convexToken, networkFail);
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new AuthOffline({ reason: "network" }),
          );

          const afterNull = yield* auth.restore;
          expect(afterNull).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
            offlineUnreachable: false,
          });
          expect(JSON.stringify(afterNull)).not.toContain("default_user");
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toEqual(savedSnapshot);
          expect(prompts).toBe(0);
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );

          // Offline restore while already expired preserves "expired" reason and marks unreachable without leaking readerId.
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          expect(yield* auth.restore).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
            offlineUnreachable: true,
          });

          // Device-owner proof unlocks the expired snapshot with sessionExpired: true and no network principal.
          const unlocked = yield* auth.unlockOffline;
          expect(unlocked).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            reader: savedSnapshot,
            reconnecting: false,
            sessionExpired: true,
          });
          expect(prompts).toBe(1);
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );

          // Passive expiry via expiresAt <= nowMs on restore also clears cookies and preserves snapshot.
          yield* auth.signIn(emailSignIn());
          yield* TestClock.adjust("850 seconds");
          fixture.overrideNext(AUTH_PATHS.convexToken, networkFail);
          yield* Effect.flip(auth.acquireToken());
          fixture.replyNext(AUTH_PATHS.getSession, {
            session: {
              id: "sess_old",
              userId: DEFAULT_USER.userId,
              expiresAt: new Date(1_699_000_000_000).toISOString(),
            },
            user: {
              id: DEFAULT_USER.userId,
              email: DEFAULT_USER.email,
              name: "Reader",
            },
          });
          expect(yield* auth.restore).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
            offlineUnreachable: false,
          });
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeDefined();

          // Explicit 401 revocation fails closed: wipes cookies + snapshot and forbids unlockOffline.
          yield* auth.signIn(emailSignIn());
          yield* TestClock.adjust("850 seconds");
          fixture.replyNext(AUTH_PATHS.convexToken, { code: "REVOKED" }, 401);
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new SessionRevoked({ reason: "revoked" }),
          );
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "revoked",
            offlineHint: "absent",
            offlineUnreachable: false,
          });
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          // Even if a snapshot were somehow present, unlockOffline stays forbidden on revoked/refused/signed_out/server_switched.
          if (savedSnapshot !== undefined) {
            fixture.writeOfflineDirect(handle, savedSnapshot);
          }
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );

          // Explicit reader_refused fails closed and forbids unlockOffline.
          yield* auth.signIn(emailSignIn());
          yield* TestClock.adjust("850 seconds");
          fixture.overrideNext(AUTH_PATHS.convexToken, networkFail);
          yield* Effect.flip(auth.acquireToken());
          fixture.setReaderOverride(() => Effect.succeedNone);
          expect(yield* auth.restore).toMatchObject({
            _tag: "SignedOut",
            reason: "reader_refused",
            offlineHint: "absent",
            offlineUnreachable: false,
          });
          fixture.setReaderOverride(undefined);
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          if (savedSnapshot !== undefined) {
            fixture.writeOfflineDirect(handle, savedSnapshot);
          }
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );

          // Explicit signOut and switchServer both forbid unlockOffline without prompting.
          yield* auth.signOut;
          if (savedSnapshot !== undefined) {
            fixture.writeOfflineDirect(handle, savedSnapshot);
          }
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          yield* auth.switchServer(other);
          fixture.writeOfflineDirect(
            sessionHandleFor(other),
            offlineSnapshotFor(other),
          );
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          expect(prompts).toBe(1);
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves offline snapshot on failed sign-in from LocallyUnlockedOffline while failing closed on explicit refusal or revocation",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://signin-fail.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server]);
        const snapshot = offlineSnapshotFor(server);
        fixture.writeOfflineDirect(handle, snapshot);
        let prompts = 0;
        const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: () =>
            Effect.sync(() => {
              prompts += 1;
              return true;
            }),
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          // Unlock offline, then fail sign-in with wrong password, network error, 500, interrupt, and passive expiry.
          const unlock = () => auth.unlockOffline;

          yield* unlock();
          expect(
            yield* Effect.flip(
              auth.signIn(emailSignIn("reader@example.org", "wrong-password")),
            ),
          ).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_credentials" }),
          );
          expect(fixture.offline(handle)).toEqual(snapshot);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
            offlineHint: "locked",
          });

          // Must require device-owner proof again because snapshot is locked after leaving LocallyUnlockedOffline.
          yield* unlock();
          expect(prompts).toBe(2);
          fixture.overrideNext(AUTH_PATHS.signInEmail, networkFail);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new AuthOffline({ reason: "network" }),
          );
          expect(fixture.offline(handle)).toEqual(snapshot);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
            offlineHint: "locked",
          });

          yield* unlock();
          fixture.replyNext(AUTH_PATHS.signInEmail, { error: "down" }, 500);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new AuthProtocolError({ reason: "http_status", status: 500 }),
          );
          expect(fixture.offline(handle)).toEqual(snapshot);

          yield* unlock();
          const hang = yield* fixture.hangNext(AUTH_PATHS.signInEmail);
          const pending = yield* Effect.forkScoped(auth.signIn(emailSignIn()));
          yield* Deferred.await(hang);
          yield* Fiber.interrupt(pending);
          expect(fixture.offline(handle)).toEqual(snapshot);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
            offlineHint: "locked",
          });

          // Passive expiry during finishSignIn clears the session cookie and preserves the snapshot.
          yield* unlock();
          fixture.replyNext(AUTH_PATHS.getSession, null, 200);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new SessionRevoked({ reason: "expired" }),
          );
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toEqual(snapshot);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
          });

          // Explicit 401 revocation during finishSignIn from LocallyUnlockedOffline fails closed and wipes snapshot.
          yield* unlock();
          fixture.replyNext(AUTH_PATHS.getSession, { code: "REVOKED" }, 401);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new SessionRevoked({ reason: "revoked" }),
          );
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "revoked",
            offlineHint: "absent",
            offlineUnreachable: false,
          });
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );

          // Explicit reader_refused during signIn from LocallyUnlockedOffline fails closed and wipes snapshot.
          yield* auth.switchServer(server);
          fixture.writeOfflineDirect(handle, snapshot);
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          yield* auth.restore;
          yield* unlock();
          fixture.setReaderOverride(() => Effect.succeedNone);
          expect(yield* Effect.flip(auth.signIn(emailSignIn()))).toEqual(
            new SessionRevoked({ reason: "reader_refused" }),
          );
          fixture.setReaderOverride(undefined);
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "reader_refused",
            offlineHint: "absent",
          });
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reconnects from LocallyUnlockedOffline without relocking on transient errors or passive expiry, upgrades same owner, fences owner change, and fails closed on revocation or disk change",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://reconnect.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server], {
          users: [
            DEFAULT_USER,
            {
              email: "other@example.org",
              userId: "user_2",
              readerId: "reader_2",
              isOwner: false,
            },
          ],
        });
        let prompts = 0;
        const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: () =>
            Effect.sync(() => {
              prompts += 1;
              return true;
            }),
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          // Sign in to obtain valid cookie + snapshot, then simulate cold offline boot + unlockOffline.
          const firstLogin = yield* auth.signIn(emailSignIn());
          expect(firstLogin._tag).toBe("Authenticated");
          const savedCookie = fixture.cookie(handle);
          const savedSnapshot = fixture.offline(handle);
          expect(savedCookie).toBeDefined();
          expect(savedSnapshot).toBeDefined();
          if (savedCookie === undefined || savedSnapshot === undefined) return;

          const restartUnlocked = (
            cookie: string | undefined,
            snapshot: OfflineReaderSnapshot,
          ) =>
            Effect.gen(function* () {
              yield* auth.switchServer(server);
              if (cookie !== undefined) fixture.setCookie(handle, cookie);
              fixture.writeOfflineDirect(handle, snapshot);
              fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
              expect(yield* auth.restore).toMatchObject({
                _tag: "SignedOut",
                reason: "initial",
                offlineHint: "locked",
                offlineUnreachable: true,
              });
              return yield* auth.unlockOffline;
            });

          // Transition back to cold SignedOut while preserving cookie + snapshot (simulating restart).
          const unlocked = yield* restartUnlocked(savedCookie, savedSnapshot);
          expect(unlocked).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            reader: savedSnapshot,
            reconnecting: false,
            sessionExpired: false,
          });
          const unlockedEpoch = unlocked.epoch;
          expect(prompts).toBe(1);

          // 1. In-flight reconnect stays LocallyUnlockedOffline(reconnecting: true), coalesces, never exposes scope/JWT.
          const events = yield* Queue.unbounded<SessionEvent>();
          yield* auth.changes.pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;

          const offlineGateStarted = yield* Deferred.make<void>();
          const offlineGateRelease = yield* Deferred.make<void>();
          fixture.overrideNext(AUTH_PATHS.getSession, (h, req) =>
            Deferred.succeed(offlineGateStarted, undefined).pipe(
              Effect.andThen(Deferred.await(offlineGateRelease)),
              Effect.andThen(networkFail(h, req)),
            ),
          );
          const getBefore = fixture.count(AUTH_PATHS.getSession);
          const r1 = yield* Effect.forkScoped(auth.restore);
          yield* Deferred.await(offlineGateStarted);
          const r2 = yield* Effect.forkScoped(auth.restore);
          yield* Effect.yieldNow;

          expect(fixture.count(AUTH_PATHS.getSession)).toBe(getBefore + 1);
          expect(yield* auth.currentState).toEqual({
            _tag: "LocallyUnlockedOffline",
            server,
            reader: savedSnapshot,
            epoch: unlockedEpoch,
            reconnecting: true,
            sessionExpired: false,
          });
          expect(yield* Effect.flip(auth.currentScope)).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );
          expect(yield* Effect.flip(auth.acquireToken())).toEqual(
            new SessionRequired({ reason: "offline_unlock_only" }),
          );

          yield* Deferred.succeed(offlineGateRelease, undefined);
          const expectedOfflineOutcome = {
            _tag: "LocallyUnlockedOffline" as const,
            reader: savedSnapshot,
            epoch: unlockedEpoch,
            sessionExpired: false,
          };
          expect(yield* Fiber.join(r1)).toEqual(expectedOfflineOutcome);
          expect(yield* Fiber.join(r2)).toEqual(expectedOfflineOutcome);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            epoch: unlockedEpoch,
            reconnecting: false,
            sessionExpired: false,
          });
          const observedTags = (yield* Queue.takeAll(events))
            .filter(
              (
                e,
              ): e is Extract<
                SessionEvent,
                { readonly _tag: "StateChanged" }
              > => e._tag === "StateChanged",
            )
            .map((e) => e.state._tag);
          expect(
            observedTags.every((tag) => tag === "LocallyUnlockedOffline"),
          ).toBe(true);

          // 2. Transient 500, readOfflineReader storage error, and caller interrupt all keep LocallyUnlockedOffline without re-prompting.
          fixture.replyNext(AUTH_PATHS.getSession, { error: "down" }, 500);
          expect(yield* Effect.flip(auth.restore)).toEqual(
            new AuthProtocolError({ reason: "http_status", status: 500 }),
          );
          expect(yield* auth.currentState).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            epoch: unlockedEpoch,
            reconnecting: false,
          });

          const readErr = new AuthStorageError({ reason: "unavailable" });
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          fixture.setReadOfflineError(readErr);
          expect(yield* Effect.flip(auth.restore)).toEqual(readErr);
          fixture.setReadOfflineError(undefined);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            epoch: unlockedEpoch,
            reconnecting: false,
          });
          expect(prompts).toBe(1);

          const hung = yield* fixture.hangNext(AUTH_PATHS.getSession);
          const interrupted = yield* Effect.forkScoped(auth.restore);
          yield* Deferred.await(hung);
          yield* Fiber.interrupt(interrupted);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            epoch: unlockedEpoch,
            reconnecting: false,
          });

          // 3. Passive expiry (200 null) while unlocked clears cookies only and stays unlocked with sessionExpired: true.
          fixture.replyNext(AUTH_PATHS.getSession, null, 200);
          expect(yield* auth.restore).toEqual({
            _tag: "LocallyUnlockedOffline",
            reader: savedSnapshot,
            epoch: unlockedEpoch,
            sessionExpired: true,
          });
          expect(yield* auth.currentState).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            epoch: unlockedEpoch,
            reconnecting: false,
            sessionExpired: true,
          });
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toEqual(savedSnapshot);

          // 4. Same-owner reconnect upgrades smoothly to Authenticated at the same epoch.
          fixture.setCookie(handle, savedCookie);
          yield* TestClock.adjust("5 seconds");
          const upgraded = yield* auth.restore;
          expect(upgraded._tag).toBe("Authenticated");
          if (upgraded._tag !== "Authenticated") return;
          expect(upgraded.scope.epoch).toBe(unlockedEpoch);
          expect(upgraded.scope.readerId).toBe("default_user");
          expect(fixture.offline(handle)?.lastVerifiedAtMs).toBeGreaterThan(
            savedSnapshot.lastVerifiedAtMs,
          );
          expect((yield* auth.acquireToken(upgraded.scope)).scope).toEqual(
            upgraded.scope,
          );
          expect(prompts).toBe(1);

          // 5. Owner change on reconnect (different readerId) advances epoch and replaces snapshot.
          const loginOther = yield* auth.signIn(
            emailSignIn("other@example.org"),
          );
          expect(loginOther._tag).toBe("Authenticated");
          const otherCookie = fixture.cookie(handle);
          expect(otherCookie).toBeDefined();
          if (otherCookie === undefined) return;
          const unlockedForOwnerChange = yield* restartUnlocked(
            otherCookie,
            savedSnapshot,
          );
          const reconnectedOther = yield* auth.restore;
          expect(reconnectedOther._tag).toBe("Authenticated");
          if (reconnectedOther._tag !== "Authenticated") return;
          expect(reconnectedOther.scope.readerId).toBe("reader_2");
          expect(reconnectedOther.scope.epoch).toBeGreaterThan(
            unlockedForOwnerChange.epoch,
          );
          expect(fixture.offline(handle)?.readerId).toBe("reader_2");

          // 6. Owner change when writeOfflineReader fails MUST fail closed in-process and across restart.
          const unlockedWriteFail = yield* restartUnlocked(
            otherCookie,
            savedSnapshot,
          );
          const promptsBeforeWriteFail = prompts;
          const storageErr = new AuthStorageError({ reason: "unavailable" });
          fixture.setWriteOfflineHook(() => Effect.fail(storageErr));
          expect(yield* Effect.flip(auth.restore)).toEqual(storageErr);
          fixture.setWriteOfflineHook(undefined);
          const writeFailState = yield* auth.currentState;
          expect(writeFailState).toMatchObject({
            _tag: "SignedOut",
            reason: "revoked",
            offlineHint: "absent",
            offlineUnreachable: false,
          });
          if (writeFailState._tag === "SignedOut") {
            expect(writeFailState.epoch).toBeGreaterThan(
              unlockedWriteFail.epoch,
            );
          }
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          expect(prompts).toBe(promptsBeforeWriteFail);

          // Simulate restart while offline: old owner's snapshot and credentials remain gone.
          yield* Effect.gen(function* () {
            const restarted = yield* AuthSession;
            fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
            expect(yield* Effect.flip(restarted.restore)).toEqual(
              new AuthOffline({ reason: "network" }),
            );
            expect(yield* Effect.flip(restarted.unlockOffline)).toEqual(
              new OfflineUnlockRejected({ reason: "no_snapshot" }),
            );
          }).pipe(
            Effect.provide(
              makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
            ),
            Effect.scoped,
          );
          expect(prompts).toBe(promptsBeforeWriteFail);

          // Cold restore owner change when writeOfflineReader fails also wipes prior owner snapshot and credentials.
          yield* auth.switchServer(server);
          fixture.setCookie(handle, otherCookie);
          fixture.writeOfflineDirect(handle, savedSnapshot);
          fixture.setWriteOfflineHook(() => Effect.fail(storageErr));
          expect(yield* Effect.flip(auth.restore)).toEqual(storageErr);
          fixture.setWriteOfflineHook(undefined);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "revoked",
            offlineHint: "absent",
            offlineUnreachable: false,
          });
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );

          // 7. Explicit 401 revocation during reconnect fails closed and wipes cookies + snapshot.
          const unlockedForRevoke = yield* restartUnlocked(
            savedCookie,
            savedSnapshot,
          );
          fixture.replyNext(AUTH_PATHS.getSession, { code: "REVOKED" }, 401);
          const revokedOutcome = yield* auth.restore;
          expect(revokedOutcome).toMatchObject({
            _tag: "SignedOut",
            reason: "revoked",
            offlineHint: "absent",
            offlineUnreachable: false,
          });
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toBeUndefined();
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          if (revokedOutcome._tag === "SignedOut") {
            expect(revokedOutcome.epoch).toBeGreaterThan(
              unlockedForRevoke.epoch,
            );
          }

          // 8. On-disk snapshot replaced by another owner during offline reconnect fails closed to locked SignedOut.
          const unlockedDiskChange = yield* restartUnlocked(
            undefined,
            savedSnapshot,
          );
          const replacementSnapshot = Struct.assign(savedSnapshot, {
            readerId: ReaderId.make("reader_2"),
          });
          fixture.overrideNext(AUTH_PATHS.getSession, (h, req) => {
            fixture.writeOfflineDirect(handle, replacementSnapshot);
            return networkFail(h, req);
          });
          const diskChangeOutcome = yield* auth.restore;
          expect(diskChangeOutcome).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
            offlineHint: "locked",
            offlineUnreachable: true,
          });
          if (diskChangeOutcome._tag === "SignedOut") {
            expect(diskChangeOutcome.epoch).toBeGreaterThan(
              unlockedDiskChange.epoch,
            );
          }
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
          ),
        );
      }).pipe(Effect.scoped),
  );

  for (const race of ["signout", "switch", "sign_in"] as const) {
    it.effect(
      `fences stale reconnect completion from LocallyUnlockedOffline after ${race}`,
      () =>
        Effect.gen(function* () {
          yield* TestClock.setTime(1_700_000_000_000);
          const serverA = yield* makeServer("https://a.example.org");
          const serverB = yield* makeServer("https://b.example.org");
          const handleA = sessionHandleFor(serverA);
          const fixture = makeFixture([serverA, serverB], {
            users: [
              DEFAULT_USER,
              {
                email: "other@example.org",
                userId: "user_2",
                readerId: "reader_2",
                isOwner: false,
              },
            ],
          });
          const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
            evaluatePolicy: () => Effect.succeed(true),
          });

          yield* Effect.gen(function* () {
            const auth = yield* AuthSession;
            yield* auth.signIn(emailSignIn());
            const cookieA = fixture.cookie(handleA);
            const snapshotA = fixture.offline(handleA);
            expect(cookieA).toBeDefined();
            expect(snapshotA).toBeDefined();
            if (cookieA === undefined || snapshotA === undefined) return;

            yield* auth.switchServer(serverA);
            fixture.setCookie(handleA, cookieA);
            fixture.writeOfflineDirect(handleA, snapshotA);
            fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
            yield* auth.restore;
            yield* auth.unlockOffline;

            const gate = yield* fixture.gateNext(AUTH_PATHS.getSession, {
              session: {
                id: "sess_stale",
                userId: DEFAULT_USER.userId,
                expiresAt: new Date(1_700_086_400_000).toISOString(),
              },
              user: {
                id: DEFAULT_USER.userId,
                email: DEFAULT_USER.email,
                name: "Reader",
              },
            });
            const reconnecting = yield* Effect.forkScoped(
              Effect.flip(auth.restore),
            );
            yield* Deferred.await(gate.started);

            yield* Match.value(race).pipe(
              Match.when("signout", () =>
                Effect.gen(function* () {
                  const signingOut = yield* Effect.forkScoped(auth.signOut);
                  yield* Effect.yieldNow;
                  yield* Deferred.succeed(gate.release, undefined);
                  expect(yield* Fiber.join(reconnecting)).toEqual(
                    new AuthScopeChanged({ reason: "signed_out" }),
                  );
                  yield* Fiber.join(signingOut);
                  expect(yield* auth.currentState).toMatchObject({
                    _tag: "SignedOut",
                    reason: "signed_out",
                    offlineHint: "absent",
                  });
                  expect(fixture.offline(handleA)).toBeUndefined();
                  expect(fixture.cookie(handleA)).toBeUndefined();
                }),
              ),
              Match.when("switch", () =>
                Effect.gen(function* () {
                  yield* auth.switchServer(serverB);
                  yield* Deferred.succeed(gate.release, undefined);
                  expect(yield* Fiber.join(reconnecting)).toEqual(
                    new AuthScopeChanged({ reason: "server_switched" }),
                  );
                  expect(yield* auth.currentState).toMatchObject({
                    _tag: "SignedOut",
                    server: serverB,
                    reason: "server_switched",
                  });
                }),
              ),
              Match.when("sign_in", () =>
                Effect.gen(function* () {
                  // Switch away and back before signIn so a newer epoch starts while the old reconnect is still gated.
                  yield* auth.switchServer(serverB);
                  yield* auth.switchServer(serverA);
                  const newerLogin = yield* Effect.forkScoped(
                    auth.signIn(emailSignIn("other@example.org")),
                  );
                  yield* Effect.yieldNow;
                  yield* Deferred.succeed(gate.release, undefined);
                  expect(yield* Fiber.join(reconnecting)).toEqual(
                    new AuthScopeChanged({ reason: "server_switched" }),
                  );
                  expect((yield* Fiber.join(newerLogin))._tag).toBe(
                    "Authenticated",
                  );
                  expect(yield* auth.currentScope).toMatchObject({
                    readerId: "reader_2",
                  });
                  expect(fixture.offline(handleA)?.readerId).toBe("reader_2");
                }),
              ),
              Match.exhaustive,
            );
          }).pipe(
            Effect.provide(
              makeAuthLayer(serverA, fixture).pipe(Layer.provide(deviceOwner)),
            ),
          );
        }).pipe(Effect.scoped),
    );
  }

  it.effect(
    "does not resurrect stale offlineHint when offline restore observes an absent, mismatched, or corrupt snapshot",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://stale-hint.example.org");
        const other = yield* makeServer("https://other.example.org");
        const handle = sessionHandleFor(server);
        const fixture = makeFixture([server, other]);
        const snapshot = offlineSnapshotFor(server);
        fixture.writeOfflineDirect(handle, snapshot);

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const corrupt = new AuthStorageError({ reason: "corrupt" });

          for (const kind of ["absent", "mismatched", "corrupt"] as const) {
            fixture.writeOfflineDirect(handle, snapshot);
            fixture.replyNext(AUTH_PATHS.getSession, null, 200);
            expect(yield* auth.restore).toMatchObject({
              _tag: "SignedOut",
              reason: "expired",
              offlineHint: "locked",
              offlineUnreachable: false,
            });

            yield* Match.value(kind).pipe(
              Match.when("absent", () =>
                fixture.transport.clearOfflineReader(handle),
              ),
              Match.when("mismatched", () =>
                Effect.sync(() =>
                  fixture.writeOfflineDirect(
                    handle,
                    Struct.assign(snapshot, {
                      serverOrigin: other.serverOrigin,
                    }),
                  ),
                ),
              ),
              Match.when("corrupt", () =>
                Effect.sync(() => fixture.setReadOfflineError(corrupt)),
              ),
              Match.exhaustive,
            );
            fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
            expect(yield* Effect.flip(auth.restore)).toEqual(
              kind === "corrupt"
                ? corrupt
                : new AuthOffline({ reason: "network" }),
            );
            fixture.setReadOfflineError(undefined);
            expect(yield* auth.currentState).toMatchObject({
              _tag: "SignedOut",
              reason: "expired",
              offlineHint: "absent",
              offlineUnreachable: true,
            });
          }
        }).pipe(Effect.provide(makeAuthLayer(server, fixture)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves expired reason and locked offlineHint across 2FA cancel, challenge loss, offline error, and finishSignIn failure",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://tfa-recovery.example.org");
        const handle = sessionHandleFor(server);
        const snapshot = offlineSnapshotFor(server);
        const fixture = makeFixture([server], {
          users: [{ ...DEFAULT_USER, requireTwoFactor: true }],
        });
        fixture.writeOfflineDirect(handle, snapshot);
        let prompts = 0;
        const deviceOwner = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: () =>
            Effect.sync(() => {
              prompts += 1;
              return true;
            }),
        });

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;

          const startTwoFactorFromExpiredUnlock = () =>
            Effect.gen(function* () {
              const unlocked = yield* auth.unlockOffline;
              expect(unlocked.sessionExpired).toBe(true);
              const step = yield* auth.signIn(emailSignIn());
              expect(step._tag).toBe("TwoFactorRequired");
              if (step._tag !== "TwoFactorRequired") {
                return expect.unreachable();
              }
              return step.epoch;
            });

          // Passive expiry -> SignedOut(reason: "expired", offlineHint: "locked").
          fixture.replyNext(AUTH_PATHS.getSession, null, 200);
          yield* auth.restore;

          // 1. Retryable wrong TOTP code followed by cancelTwoFactor preserves expired + locked hint.
          const ep1 = yield* startTwoFactorFromExpiredUnlock();
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make("000000"),
              }),
            ),
          ).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_two_factor_code" }),
          );
          expect(
            yield* auth.cancelTwoFactor({
              serverOrigin: server.serverOrigin,
              epoch: ep1,
            }),
          ).toBe(true);
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
          });
          expect(fixture.offline(handle)).toEqual(snapshot);

          // 2. Challenge loss (INVALID_TWO_FACTOR_COOKIE) preserves expired + locked hint.
          yield* startTwoFactorFromExpiredUnlock();
          fixture.replyNext(
            AUTH_PATHS.verifyTotp,
            { code: "INVALID_TWO_FACTOR_COOKIE" },
            401,
          );
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make(TOTP),
              }),
            ),
          ).toEqual(
            new AuthCredentialsRejected({ reason: "invalid_two_factor_code" }),
          );
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
          });
          expect(fixture.offline(handle)).toEqual(snapshot);

          // 3. Network failure during verifyTotp preserves expired + locked hint.
          yield* startTwoFactorFromExpiredUnlock();
          fixture.overrideNext(AUTH_PATHS.verifyTotp, networkFail);
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make(TOTP),
              }),
            ),
          ).toEqual(new AuthOffline({ reason: "network" }));
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
          });
          expect(fixture.offline(handle)).toEqual(snapshot);

          // 4. Network failure during finishSignIn after TOTP succeeds preserves expired + locked hint.
          yield* startTwoFactorFromExpiredUnlock();
          fixture.overrideNext(AUTH_PATHS.getSession, networkFail);
          expect(
            yield* Effect.flip(
              auth.signIn({
                _tag: "TwoFactorTotp",
                code: Redacted.make(TOTP),
              }),
            ),
          ).toEqual(new AuthOffline({ reason: "network" }));
          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "expired",
            offlineHint: "locked",
          });
          expect(fixture.cookie(handle)).toBeUndefined();
          expect(fixture.offline(handle)).toEqual(snapshot);
          expect(prompts).toBe(4);
        }).pipe(
          Effect.provide(
            makeAuthLayer(server, fixture).pipe(Layer.provide(deviceOwner)),
          ),
        );
      }).pipe(Effect.scoped),
  );
});
