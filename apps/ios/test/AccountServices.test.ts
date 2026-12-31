import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Match,
  Redacted,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { makeAccountServicesLayer } from "../src/auth/AccountServices";
import {
  AuthProtocolError,
  AuthScopeChanged,
  AuthStorageError,
  CONVEX_TOKEN_REFRESH_MARGIN_MS,
  OfflineUnlockRejected,
  SessionRequired,
  type SignInOutcome,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  AuthSession,
  DeviceOwnerAuthentication,
} from "../src/auth/AuthSession";
import { NATIVE_AUTH_MODULE_NAME } from "../src/auth/NativeAuthTransport";
import {
  NATIVE_OFFLINE_READER_MODULE_NAME,
  NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
} from "../src/auth/NativeOfflineReaderStore";
import {
  type DiscoveredServer,
  parseMobileServerConfig,
} from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import { NATIVE_IDENTITY_MODULE_NAME } from "../src/identity/NativeIdentityTransport";

const NO_RETRY = { maxReadRetries: 0, retryBaseDelay: 0 } as const;

const makeServer = Effect.fnUntraced(function* (
  rawOrigin: string,
  convexBase = "https://synthetic-a.convex",
  convexSiteUrl: string = `${convexBase}.site`,
) {
  const origin = yield* parseServerOrigin(rawOrigin);
  return yield* parseMobileServerConfig(origin, {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: `${convexBase}.cloud`,
    convexSiteUrl,
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: false,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
  });
});

function makeJwt(claims: {
  readonly iss: string;
  readonly sub: string;
  readonly sessionId: string;
  readonly exp: number;
}): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ aud: "convex", ...claims }),
  ).toString("base64url");
  return `${header}.${payload}.synthetic-signature`;
}

function expectAuthenticatedScope(outcome: SignInOutcome) {
  return Match.value(outcome).pipe(
    Match.tagsExhaustive({
      Authenticated: ({ scope }) => scope,
      TwoFactorRequired: () => expect.unreachable(),
    }),
  );
}

const decodeConvexQuery = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.Literal("convex_encoded_json"),
      args: Schema.Array(Schema.Struct({})),
    }),
  ),
);

interface AuthRequestRecord {
  readonly id: string;
  readonly origin: string;
  readonly handle: string;
  readonly base: string;
  readonly url: string;
  readonly method: string;
  readonly body: string | null;
}

interface IdentityRequestRecord {
  readonly id: string;
  readonly convexOrigin: string;
  readonly authorization: string;
  readonly path: string;
}

const allowOwnerLayer = Layer.succeed(DeviceOwnerAuthentication, {
  evaluatePolicy: () => Effect.succeed(true),
});

function makeFakeNativePlatform(options?: {
  readonly os?: string;
  readonly omitModules?: ReadonlyArray<string>;
  readonly onAuthRequest?: (
    record: AuthRequestRecord,
  ) => Promise<unknown> | undefined;
  readonly onIdentityRequest?: (
    record: IdentityRequestRecord,
  ) => Promise<unknown> | undefined;
}) {
  const moduleLookups: Array<string> = [];
  const authRequests: Array<AuthRequestRecord> = [];
  const authCancelled: Array<string> = [];
  const authCleared: Array<string> = [];
  const identityRequests: Array<IdentityRequestRecord> = [];
  const identityCancelled: Array<string> = [];
  const offlineSnapshots = new Map<string, Record<string, unknown>>();
  const offlineClears: Array<string> = [];
  const serverUsers = new Map<
    string,
    {
      readonly server: DiscoveredServer;
      readonly userId: string;
      readonly sessionId: string;
      readonly readerId: string;
      readonly isOwner: boolean;
      signedIn: boolean;
      offline: boolean;
      expiresAtSec: () => number;
    }
  >();

  const registerServer = (
    server: DiscoveredServer,
    label: string,
    isOwner = true,
    expiresAtSec: () => number = () => 600,
  ) => {
    const entry = {
      server,
      userId: `user-${label}`,
      sessionId: `sess-${label}`,
      readerId: `reader-${label}`,
      isOwner,
      signedIn: false,
      offline: false,
      expiresAtSec,
    };
    serverUsers.set(server.serverOrigin, entry);
    return entry;
  };

  const jsonReply = (url: string, status: number, body: unknown) => ({
    version: 1,
    status,
    url,
    headers: { "content-type": "application/json" },
    bodyBase64: Buffer.from(JSON.stringify(body)).toString("base64"),
  });

  const authModule = {
    async sendRequest(
      id: string,
      origin: string,
      handle: string,
      base: string,
      url: string,
      method: string,
      body: string | null,
    ) {
      const record: AuthRequestRecord = {
        id,
        origin,
        handle,
        base,
        url,
        method,
        body,
      };
      authRequests.push(record);
      const custom = options?.onAuthRequest?.(record);
      if (custom !== undefined) return custom;

      const entry = serverUsers.get(origin);
      if (entry === undefined) {
        throw Object.assign(new Error("unknown server"), {
          code: "invalid_request",
        });
      }
      if (entry.offline) {
        throw Object.assign(new Error("offline"), { code: "network" });
      }
      const path = url.slice(base.length);
      if (path === "/sign-in/email") {
        entry.signedIn = true;
        return jsonReply(url, 200, {
          token: `session-cookie-${entry.sessionId}`,
          user: {
            id: entry.userId,
            email: "reader@synthetic.test",
            name: "Synthetic Reader",
          },
        });
      }
      if (path === "/get-session") {
        if (!entry.signedIn) return jsonReply(url, 200, null);
        return jsonReply(url, 200, {
          session: {
            id: entry.sessionId,
            userId: entry.userId,
            expiresAt: entry.expiresAtSec() * 1000,
          },
          user: {
            id: entry.userId,
            email: "reader@synthetic.test",
            name: "Synthetic Reader",
          },
        });
      }
      if (path === "/convex/token") {
        if (!entry.signedIn) return jsonReply(url, 401, {});
        return jsonReply(url, 200, {
          token: makeJwt({
            iss: entry.server.convexSiteUrl,
            sub: entry.userId,
            sessionId: entry.sessionId,
            exp: entry.expiresAtSec(),
          }),
        });
      }
      if (path === "/sign-out") {
        entry.signedIn = false;
        return jsonReply(url, 200, { success: true });
      }
      return jsonReply(url, 404, {});
    },
    async cancelRequest(id: string) {
      authCancelled.push(id);
    },
    async clearCredentials(origin: string, handle: string) {
      authCleared.push(handle);
      const entry = serverUsers.get(origin);
      if (entry !== undefined) entry.signedIn = false;
    },
  };

  const identityModule = {
    async startRequest(
      id: string,
      convexOrigin: string,
      authorization: string,
      _clientVersion: string,
      body: string,
    ) {
      const parsed = decodeConvexQuery(body);
      const record: IdentityRequestRecord = {
        id,
        convexOrigin,
        authorization,
        path: parsed.path,
      };
      identityRequests.push(record);
      const custom = options?.onIdentityRequest?.(record);
      if (custom !== undefined) return custom;

      const entry = [...serverUsers.values()].find(
        (candidate) => candidate.server.convexUrl === convexOrigin,
      );
      if (entry === undefined) {
        return { kind: "response", status: 401, body: "" };
      }
      return {
        kind: "response",
        status: 200,
        body: JSON.stringify({
          status: "success",
          value:
            parsed.path === "auth:currentReader"
              ? {
                  isOwner: entry.isOwner,
                  email: "reader@synthetic.test",
                  name: "Synthetic Reader",
                }
              : entry.readerId,
        }),
      };
    },
    cancelRequest(id: string) {
      identityCancelled.push(id);
    },
  };

  const offlineStoreModule = {
    async readOfflineReader(sessionHandle: string) {
      const found = offlineSnapshots.get(sessionHandle);
      if (found === undefined) {
        return {
          version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
          kind: "none",
        };
      }
      return {
        version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
        kind: "snapshot",
        snapshot: found,
      };
    },
    async writeOfflineReader(
      sessionHandle: string,
      snapshot: Record<string, unknown>,
    ) {
      offlineSnapshots.set(sessionHandle, { ...snapshot });
      return { version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION, kind: "ok" };
    },
    async clearOfflineReader(sessionHandle: string) {
      offlineClears.push(sessionHandle);
      offlineSnapshots.delete(sessionHandle);
      return { version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION, kind: "ok" };
    },
  };

  const omitted = new Set(options?.omitModules ?? []);
  const deviceLayer = Layer.succeed(Native.Device, {
    os: options?.os ?? "ios",
    module: (name) => {
      moduleLookups.push(name);
      if (omitted.has(name)) return undefined;
      if (name === NATIVE_AUTH_MODULE_NAME) return authModule;
      if (name === NATIVE_IDENTITY_MODULE_NAME) return identityModule;
      if (name === NATIVE_OFFLINE_READER_MODULE_NAME) return offlineStoreModule;
      return undefined;
    },
    on: () => () => {},
    blur() {},
    color: (value) => value,
  });

  return {
    deviceLayer,
    registerServer,
    moduleLookups,
    authRequests,
    authCancelled,
    authCleared,
    identityRequests,
    identityCancelled,
    offlineSnapshots,
    offlineClears,
  };
}

const openSession = Effect.fnUntraced(function* (
  server: DiscoveredServer,
  deviceLayer: Layer.Layer<never>,
  ownerLayer: Layer.Layer<DeviceOwnerAuthentication> = allowOwnerLayer,
  memoMap?: Layer.MemoMap,
) {
  const scope = yield* Scope.make();
  const layer = makeAccountServicesLayer(server, NO_RETRY);
  const build =
    memoMap === undefined
      ? Layer.buildWithScope(layer, scope)
      : Layer.buildWithMemoMap(layer, memoMap, scope);
  const ctx = yield* build.pipe(
    Effect.provide(Layer.merge(deviceLayer, ownerLayer)),
  );
  return { scope, session: Context.get(ctx, AuthSession) };
});

describe("AccountServices server-scoped composition", () => {
  it.effect(
    "composes private auth, identity, offline store, and injected owner proof end to end",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer("https://reader-a.synthetic.test");
        let tokenExpSec = 300;
        const platform = makeFakeNativePlatform();
        const account = platform.registerServer(
          server,
          "a",
          true,
          () => tokenExpSec,
        );

        let ownerPrompts = 0;
        let approveOwner = false;
        const ownerAuthLayer = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: (request) =>
            Effect.sync(() => {
              expect(request.policy).toBe("deviceOwnerAuthentication");
              ownerPrompts += 1;
              return approveOwner;
            }),
        });

        // Sign in, resolve real Convex ReaderIdentity, renew JWT, and persist offline snapshot.
        const first = yield* openSession(
          server,
          platform.deviceLayer,
          ownerAuthLayer,
        );
        const scope = expectAuthenticatedScope(
          yield* first.session.signIn({
            _tag: "EmailPassword",
            email: "reader@synthetic.test",
            password: Redacted.make("synthetic-password"),
          }),
        );

        expect(scope.serverOrigin).toBe(server.serverOrigin);
        expect(scope.readerId).toBe("reader-a");
        expect(scope.isOwner).toBe(true);
        expect(yield* first.session.currentScope).toEqual(scope);
        expect(platform.identityRequests.map((r) => r.path)).toEqual([
          "auth:currentReader",
          "readerBootstrap:readerKey",
        ]);
        expect(platform.offlineSnapshots.has(sessionHandleFor(server))).toBe(
          true,
        );

        const initialCred = yield* first.session.acquireToken(scope);
        expect(initialCred.expiresAtMs).toBe(300_000);

        tokenExpSec = 900;
        yield* TestClock.adjust(300_000 - CONVEX_TOKEN_REFRESH_MARGIN_MS + 1);
        const renewed = yield* first.session.acquireToken(scope);
        expect(renewed.expiresAtMs).toBe(900_000);
        expect(Redacted.value(renewed.token)).not.toBe(
          Redacted.value(initialCred.token),
        );
        yield* Scope.close(first.scope, Exit.void);

        // Relaunch offline in a fresh scope: downloads stay locked until injected owner proof approves.
        account.offline = true;
        const offline = yield* openSession(
          server,
          platform.deviceLayer,
          ownerAuthLayer,
        );

        expect(yield* offline.session.restore).toMatchObject({
          _tag: "SignedOut",
          reason: "initial",
        });
        expect(ownerPrompts).toBe(0);

        expect(yield* Effect.flip(offline.session.unlockOffline)).toEqual(
          new OfflineUnlockRejected({ reason: "failed" }),
        );
        expect(ownerPrompts).toBe(1);

        approveOwner = true;
        expect(yield* offline.session.unlockOffline).toMatchObject({
          _tag: "LocallyUnlockedOffline",
          reader: {
            serverOrigin: server.serverOrigin,
            sessionHandle: sessionHandleFor(server),
            readerId: "reader-a",
            isOwner: true,
          },
        });
        expect(ownerPrompts).toBe(2);
        expect(yield* Effect.flip(offline.session.currentScope)).toEqual(
          new SessionRequired({ reason: "offline_unlock_only" }),
        );

        // Sign out clears both native credentials and persisted offline snapshot.
        account.offline = false;
        const signedOut = yield* offline.session.signOut;
        expect(signedOut.remoteRevocation).toBe("confirmed");
        expect(platform.authCleared).toContain(sessionHandleFor(server));
        expect(platform.offlineSnapshots.has(sessionHandleFor(server))).toBe(
          false,
        );
        yield* Scope.close(offline.scope, Exit.void);
      }),
  );

  it.effect(
    "requires DeviceOwnerAuthentication and fails closed when native capabilities are unavailable",
    () =>
      Effect.gen(function* () {
        const httpsServer = yield* makeServer(
          "https://reader-a.synthetic.test",
        );
        const httpLoopbackServer = yield* makeServer("http://127.0.0.1:3210");

        // Compile-time check: DeviceOwnerAuthentication is required in RIn.
        const typedLayer: Layer.Layer<
          AuthSession,
          AuthStorageError,
          DeviceOwnerAuthentication
        > = makeAccountServicesLayer(httpsServer);
        expect(Layer.isLayer(typedLayer)).toBe(true);

        // Missing auth module, non-iOS device, and non-HTTPS authBaseUrl fail layer construction.
        for (const [target, platform] of [
          [
            httpsServer,
            makeFakeNativePlatform({ omitModules: [NATIVE_AUTH_MODULE_NAME] }),
          ],
          [httpsServer, makeFakeNativePlatform({ os: "android" })],
          [httpLoopbackServer, makeFakeNativePlatform()],
        ] as const) {
          const built = yield* Effect.scoped(
            Layer.build(makeAccountServicesLayer(target)),
          ).pipe(
            Effect.provide(Layer.merge(platform.deviceLayer, allowOwnerLayer)),
            Effect.result,
          );
          expect(built).toEqual(
            Result.fail(new AuthStorageError({ reason: "unavailable" })),
          );
        }

        // Missing native identity module fails closed with transport_unavailable without storing snapshot.
        const noIdentity = makeFakeNativePlatform({
          omitModules: [NATIVE_IDENTITY_MODULE_NAME],
        });
        noIdentity.registerServer(httpsServer, "a", false, () => 300);
        const identityFailure = yield* Effect.gen(function* () {
          const session = yield* AuthSession;
          return yield* Effect.flip(
            session.signIn({
              _tag: "EmailPassword",
              email: "reader@synthetic.test",
              password: Redacted.make("synthetic-password"),
            }),
          );
        }).pipe(
          Effect.provide(
            makeAccountServicesLayer(httpsServer, NO_RETRY).pipe(
              Layer.provide(
                Layer.merge(noIdentity.deviceLayer, allowOwnerLayer),
              ),
            ),
          ),
        );
        expect(identityFailure).toEqual(
          new AuthProtocolError({ reason: "transport_unavailable" }),
        );
        expect(noIdentity.offlineSnapshots.size).toBe(0);

        // Missing offline store fails closed without invoking DeviceOwnerAuthentication.
        let prompts = 0;
        const noOfflineStore = makeFakeNativePlatform({
          omitModules: [NATIVE_OFFLINE_READER_MODULE_NAME],
        });
        const unlockFailure = yield* Effect.gen(function* () {
          const session = yield* AuthSession;
          return yield* Effect.flip(session.unlockOffline);
        }).pipe(
          Effect.provide(
            makeAccountServicesLayer(httpsServer).pipe(
              Layer.provide(
                Layer.merge(
                  noOfflineStore.deviceLayer,
                  Layer.succeed(DeviceOwnerAuthentication, {
                    evaluatePolicy: () =>
                      Effect.sync(() => {
                        prompts += 1;
                        return true;
                      }),
                  }),
                ),
              ),
            ),
          ),
        );
        expect(unlockFailure).toEqual(
          new AuthStorageError({ reason: "unavailable" }),
        );
        expect(prompts).toBe(0);
      }),
  );

  it.effect(
    "allocates fresh capabilities per server under a shared MemoMap and blocks cross-server requests",
    () =>
      Effect.gen(function* () {
        const serverA = yield* makeServer(
          "https://reader-a.synthetic.test",
          "https://synthetic-a.convex",
        );
        const serverB = yield* makeServer(
          "https://reader-b.synthetic.test",
          "https://synthetic-b.convex",
        );
        const serverAReconfigured = yield* makeServer(
          "https://reader-a.synthetic.test",
          "https://synthetic-c.convex",
          "https://synthetic-a.convex.site",
        );

        const platform = makeFakeNativePlatform();
        platform.registerServer(serverA, "a", true);
        platform.registerServer(serverB, "b", false);

        const sharedMemoMap = yield* Layer.makeMemoMap;
        const a = yield* openSession(
          serverA,
          platform.deviceLayer,
          allowOwnerLayer,
          sharedMemoMap,
        );
        const lookupsAfterA = platform.moduleLookups.length;
        const b = yield* openSession(
          serverB,
          platform.deviceLayer,
          allowOwnerLayer,
          sharedMemoMap,
        );

        // Fresh capabilities were acquired for server B rather than memoized from server A.
        expect(platform.moduleLookups.slice(lookupsAfterA)).toEqual(
          expect.arrayContaining([
            NATIVE_AUTH_MODULE_NAME,
            NATIVE_OFFLINE_READER_MODULE_NAME,
            NATIVE_IDENTITY_MODULE_NAME,
          ]),
        );

        const scopeA = expectAuthenticatedScope(
          yield* a.session.signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          }),
        );
        const scopeB = expectAuthenticatedScope(
          yield* b.session.signIn({
            _tag: "EmailPassword",
            email: "b@synthetic.test",
            password: Redacted.make("pass-b"),
          }),
        );

        expect(yield* Effect.flip(b.session.acquireToken(scopeA))).toEqual(
          new AuthScopeChanged({ reason: "server_switched" }),
        );
        expect(yield* Effect.flip(a.session.acquireToken(scopeB))).toEqual(
          new AuthScopeChanged({ reason: "server_switched" }),
        );

        // Switching session A in place cannot cross into server B's native auth, offline store, or identity.
        yield* a.session.switchServer(serverB);
        const authCountBefore = platform.authRequests.length;
        const clearCountBefore = platform.authCleared.length;
        const offlineClearBefore = platform.offlineClears.length;
        const identityCountBefore = platform.identityRequests.length;

        expect(yield* Effect.flip(a.session.restore)).toEqual(
          new AuthProtocolError({ reason: "malformed" }),
        );
        expect(
          yield* Effect.flip(
            a.session.signIn({
              _tag: "EmailPassword",
              email: "b@synthetic.test",
              password: Redacted.make("pass-b"),
            }),
          ),
        ).toEqual(new AuthStorageError({ reason: "unavailable" }));
        expect(yield* Effect.flip(a.session.signOut)).toEqual(
          new AuthStorageError({ reason: "unavailable" }),
        );

        expect(platform.authRequests.length).toBe(authCountBefore);
        expect(platform.authCleared.length).toBe(clearCountBefore);
        expect(platform.offlineClears.length).toBe(offlineClearBefore);
        expect(platform.identityRequests.length).toBe(identityCountBefore);
        expect(platform.offlineSnapshots.has(sessionHandleFor(serverB))).toBe(
          true,
        );
        expect((yield* b.session.acquireToken(scopeB)).scope).toEqual(scopeB);

        // Even with the same serverOrigin, a different convexUrl cannot cross through server A's identity adapter.
        yield* a.session.switchServer(serverAReconfigured);
        expect(yield* Effect.flip(a.session.restore)).toEqual(
          new AuthProtocolError({ reason: "malformed" }),
        );
        expect(
          platform.identityRequests.some(
            (r) => r.convexOrigin === serverAReconfigured.convexUrl,
          ),
        ).toBe(false);

        yield* Scope.close(a.scope, Exit.void);
        yield* Scope.close(b.scope, Exit.void);
      }),
  );

  it.effect(
    "cancels in-flight auth, identity, renewal, and owner-proof work when a scope closes without affecting another server",
    () =>
      Effect.gen(function* () {
        const serverA = yield* makeServer(
          "https://reader-a.synthetic.test",
          "https://synthetic-a.convex",
        );
        const serverB = yield* makeServer(
          "https://reader-b.synthetic.test",
          "https://synthetic-b.convex",
        );

        // 1. Closing scope A cancels an in-flight native auth request while leaving scope B live.
        const authStarted = yield* Deferred.make<string>();
        const authPlatform = makeFakeNativePlatform({
          onAuthRequest: (record) => {
            if (record.origin === serverA.serverOrigin) {
              Deferred.doneUnsafe(authStarted, Exit.succeed(record.id));
              return new Promise<never>(() => {});
            }
            return undefined;
          },
        });
        authPlatform.registerServer(serverA, "a", true);
        authPlatform.registerServer(serverB, "b", false);

        const a1 = yield* openSession(serverA, authPlatform.deviceLayer);
        const b = yield* openSession(serverB, authPlatform.deviceLayer);

        const changesFiber = yield* Stream.runCollect(a1.session.changes).pipe(
          Effect.forkChild,
        );
        const signInFiber = yield* a1.session
          .signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          })
          .pipe(Effect.forkChild);
        const startedAuthId = yield* Deferred.await(authStarted);

        yield* Scope.close(a1.scope, Exit.void);
        expect(authPlatform.authCancelled).toEqual([startedAuthId]);
        const signInExit = yield* Fiber.await(signInFiber);
        expect(
          Exit.isFailure(signInExit) &&
            Cause.hasInterruptsOnly(signInExit.cause),
        ).toBe(true);
        expect(authPlatform.authCleared).toHaveLength(0);
        expect(authPlatform.offlineClears).toHaveLength(0);
        yield* Fiber.join(changesFiber);

        expectAuthenticatedScope(
          yield* b.session.signIn({
            _tag: "EmailPassword",
            email: "b@synthetic.test",
            password: Redacted.make("pass-b"),
          }),
        );
        yield* Scope.close(b.scope, Exit.void);

        // 2. Closing a scope cancels an in-flight native identity query without writing an offline snapshot.
        const identityStarted = yield* Deferred.make<string>();
        const identityPlatform = makeFakeNativePlatform({
          onIdentityRequest: (record) => {
            Deferred.doneUnsafe(identityStarted, Exit.succeed(record.id));
            return new Promise<never>(() => {});
          },
        });
        identityPlatform.registerServer(serverA, "a", true);
        const a2 = yield* openSession(serverA, identityPlatform.deviceLayer);
        const idSignInFiber = yield* a2.session
          .signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          })
          .pipe(Effect.forkChild);
        const startedIdentityId = yield* Deferred.await(identityStarted);

        yield* Scope.close(a2.scope, Exit.void);
        expect(identityPlatform.identityCancelled).toEqual([startedIdentityId]);
        const idSignInExit = yield* Fiber.await(idSignInFiber);
        expect(
          Exit.isFailure(idSignInExit) &&
            Cause.hasInterruptsOnly(idSignInExit.cause),
        ).toBe(true);
        expect(identityPlatform.offlineSnapshots.size).toBe(0);

        // 3. Closing a scope cancels an in-flight token renewal and blocks post-close reuse.
        let stallRenewal = false;
        const renewalStarted = yield* Deferred.make<string>();
        const renewalPlatform = makeFakeNativePlatform({
          onAuthRequest: (record) => {
            if (stallRenewal && record.url.endsWith("/convex/token")) {
              Deferred.doneUnsafe(renewalStarted, Exit.succeed(record.id));
              return new Promise<never>(() => {});
            }
            return undefined;
          },
        });
        renewalPlatform.registerServer(serverA, "a", true, () => 300);
        const a3 = yield* openSession(serverA, renewalPlatform.deviceLayer);
        const scopeA3 = expectAuthenticatedScope(
          yield* a3.session.signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          }),
        );

        yield* TestClock.adjust(300_000);
        stallRenewal = true;
        const renewalFiber = yield* a3.session
          .acquireToken(scopeA3)
          .pipe(Effect.forkChild);
        const renewalReqId = yield* Deferred.await(renewalStarted);

        yield* Scope.close(a3.scope, Exit.void);
        expect(renewalPlatform.authCancelled).toContain(renewalReqId);
        expect(Exit.isFailure(yield* Fiber.await(renewalFiber))).toBe(true);

        const requestsAfterClose = renewalPlatform.authRequests.length;
        expect(yield* Effect.flip(a3.session.currentScope)).toEqual(
          new SessionRequired({ reason: "signed_out" }),
        );
        expect(yield* Effect.flip(a3.session.acquireToken(scopeA3))).toEqual(
          new AuthScopeChanged({ reason: "epoch_stale" }),
        );
        expect(yield* Effect.flip(a3.session.restore)).toEqual(
          new AuthScopeChanged({ reason: "epoch_stale" }),
        );
        expect(yield* Effect.flip(a3.session.signOut)).toEqual(
          new AuthScopeChanged({ reason: "epoch_stale" }),
        );
        expect(renewalPlatform.authRequests.length).toBe(requestsAfterClose);

        // 4. Closing a scope cancels an in-flight DeviceOwnerAuthentication prompt and blocks post-close unlock.
        const promptStarted = yield* Deferred.make<void>();
        const promptInterrupted = yield* Deferred.make<void>();
        const unlockPlatform = makeFakeNativePlatform();
        unlockPlatform.offlineSnapshots.set(sessionHandleFor(serverA), {
          serverOrigin: serverA.serverOrigin,
          sessionHandle: sessionHandleFor(serverA),
          readerId: "reader-a",
          isOwner: true,
          lastVerifiedAtMs: 1,
        });
        let promptCalls = 0;
        const stalledOwnerAuth = Layer.succeed(DeviceOwnerAuthentication, {
          evaluatePolicy: () => {
            promptCalls += 1;
            return Deferred.succeed(promptStarted, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(promptInterrupted, undefined),
              ),
            );
          },
        });
        const a4 = yield* openSession(
          serverA,
          unlockPlatform.deviceLayer,
          stalledOwnerAuth,
        );
        const unlockFiber = yield* a4.session.unlockOffline.pipe(
          Effect.forkChild,
        );
        yield* Deferred.await(promptStarted);

        yield* Scope.close(a4.scope, Exit.void);
        expect(yield* Deferred.isDone(promptInterrupted)).toBe(true);
        const unlockExit = yield* Fiber.await(unlockFiber);
        expect(
          Exit.isFailure(unlockExit) &&
            Cause.hasInterruptsOnly(unlockExit.cause),
        ).toBe(true);
        expect(yield* Effect.flip(a4.session.unlockOffline)).toEqual(
          new AuthScopeChanged({ reason: "epoch_stale" }),
        );
        expect(promptCalls).toBe(1);
      }),
  );
});
