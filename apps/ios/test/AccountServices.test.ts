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
  Logger,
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
  NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME,
  NativeDeviceOwnerAuthenticationLive,
} from "../src/auth/NativeDeviceOwnerAuthentication";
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

interface OwnerAuthRequestRecord {
  readonly requestId: string;
  readonly policy: string;
  readonly localizedReason: string;
}

function makeFakeNativePlatform(options?: {
  readonly os?: string;
  readonly omitModules?: ReadonlyArray<string>;
  readonly onAuthRequest?: (
    record: AuthRequestRecord,
  ) => Promise<unknown> | undefined;
  readonly onClearCredentials?: (
    origin: string,
    handle: string,
  ) => Promise<void> | undefined;
  readonly onIdentityRequest?: (
    record: IdentityRequestRecord,
  ) => Promise<unknown> | undefined;
  readonly onOwnerAuthRequest?: (
    record: OwnerAuthRequestRecord,
  ) => Promise<unknown> | undefined;
}) {
  const moduleLookups: Array<string> = [];
  const authRequests: Array<AuthRequestRecord> = [];
  const authCancelled: Array<string> = [];
  const authCleared: Array<string> = [];
  const identityRequests: Array<IdentityRequestRecord> = [];
  const identityCancelled: Array<string> = [];
  const ownerAuthRequests: Array<OwnerAuthRequestRecord> = [];
  const ownerAuthCancelled: Array<string> = [];
  const offlineSnapshots = new Map<string, Record<string, unknown>>();
  const offlineClears: Array<string> = [];
  let ownerAuthReply:
    | { readonly kind: "approved" }
    | {
        readonly kind: "rejected";
        readonly reason: "unavailable" | "cancelled" | "failed" | "in_progress";
      } = { kind: "approved" };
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
      const custom = options?.onClearCredentials?.(origin, handle);
      if (custom !== undefined) await custom;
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

  const ownerAuthModule = {
    async evaluatePolicy(
      requestId: string,
      policy: string,
      localizedReason: string,
    ) {
      const record: OwnerAuthRequestRecord = {
        requestId,
        policy,
        localizedReason,
      };
      ownerAuthRequests.push(record);
      const custom = options?.onOwnerAuthRequest?.(record);
      if (custom !== undefined) return custom;
      return ownerAuthReply;
    },
    cancelRequest(requestId: string) {
      ownerAuthCancelled.push(requestId);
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
      if (name === NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME) return ownerAuthModule;
      return undefined;
    },
    on: () => () => {},
    blur() {},
    color: (value) => value,
  });

  return {
    deviceLayer,
    registerServer,
    setOwnerAuthReply: (reply: typeof ownerAuthReply) => {
      ownerAuthReply = reply;
    },
    moduleLookups,
    authRequests,
    authCancelled,
    authCleared,
    identityRequests,
    identityCancelled,
    ownerAuthRequests,
    ownerAuthCancelled,
    offlineSnapshots,
    offlineClears,
  };
}

const openSession = Effect.fnUntraced(function* (
  server: DiscoveredServer,
  deviceLayer: Layer.Layer<never>,
  ownerLayer: Layer.Layer<DeviceOwnerAuthentication> = NativeDeviceOwnerAuthenticationLive,
  memoMap?: Layer.MemoMap,
) {
  const scope = yield* Scope.make();
  const layer = makeAccountServicesLayer(server, NO_RETRY).pipe(
    Layer.provide(ownerLayer),
  );
  const build =
    memoMap === undefined
      ? Layer.buildWithScope(layer, scope)
      : Layer.buildWithMemoMap(layer, memoMap, scope);
  const ctx = yield* build.pipe(Effect.provide(deviceLayer));
  return { scope, session: Context.get(ctx, AuthSession) };
});

describe("AccountServices server-scoped composition", () => {
  it.effect(
    "composes private auth, identity, offline store, and real NativeDeviceOwnerAuthenticationLive end to end",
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

        // Sign in, resolve real Convex ReaderIdentity, renew JWT, and persist offline snapshot.
        const first = yield* openSession(server, platform.deviceLayer);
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

        // Relaunch offline in a fresh scope: downloads stay locked until native owner proof approves.
        account.offline = true;
        platform.setOwnerAuthReply({ kind: "rejected", reason: "failed" });
        const offline = yield* openSession(server, platform.deviceLayer);

        expect(yield* offline.session.restore).toMatchObject({
          _tag: "SignedOut",
          reason: "initial",
        });
        expect(platform.ownerAuthRequests).toHaveLength(0);

        expect(yield* Effect.flip(offline.session.unlockOffline)).toEqual(
          new OfflineUnlockRejected({ reason: "failed" }),
        );
        expect(platform.ownerAuthRequests).toHaveLength(1);
        expect(platform.ownerAuthRequests[0]?.policy).toBe(
          "deviceOwnerAuthentication",
        );

        platform.setOwnerAuthReply({ kind: "approved" });
        expect(yield* offline.session.unlockOffline).toMatchObject({
          _tag: "LocallyUnlockedOffline",
          reader: {
            serverOrigin: server.serverOrigin,
            sessionHandle: sessionHandleFor(server),
            readerId: "reader-a",
            isOwner: true,
          },
        });
        expect(platform.ownerAuthRequests).toHaveLength(2);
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
            Layer.build(
              makeAccountServicesLayer(target).pipe(
                Layer.provide(NativeDeviceOwnerAuthenticationLive),
              ),
            ),
          ).pipe(Effect.provide(platform.deviceLayer), Effect.result);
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
              Layer.provide(NativeDeviceOwnerAuthenticationLive),
              Layer.provide(noIdentity.deviceLayer),
            ),
          ),
        );
        expect(identityFailure).toEqual(
          new AuthProtocolError({ reason: "transport_unavailable" }),
        );
        expect(noIdentity.offlineSnapshots.size).toBe(0);

        // Missing offline store fails closed without invoking LyridDeviceOwnerAuthentication.
        const noOfflineStore = makeFakeNativePlatform({
          omitModules: [NATIVE_OFFLINE_READER_MODULE_NAME],
        });
        const unlockWithoutStore = yield* Effect.gen(function* () {
          const session = yield* AuthSession;
          return yield* Effect.flip(session.unlockOffline);
        }).pipe(
          Effect.provide(
            makeAccountServicesLayer(httpsServer).pipe(
              Layer.provide(NativeDeviceOwnerAuthenticationLive),
              Layer.provide(noOfflineStore.deviceLayer),
            ),
          ),
        );
        expect(unlockWithoutStore).toEqual(
          new AuthStorageError({ reason: "unavailable" }),
        );
        expect(noOfflineStore.ownerAuthRequests).toHaveLength(0);

        // Missing native device-owner module fails closed with OfflineUnlockRejected(unavailable).
        const noOwnerAuth = makeFakeNativePlatform({
          omitModules: [NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME],
        });
        noOwnerAuth.offlineSnapshots.set(sessionHandleFor(httpsServer), {
          serverOrigin: httpsServer.serverOrigin,
          sessionHandle: sessionHandleFor(httpsServer),
          readerId: "reader-a",
          isOwner: true,
          lastVerifiedAtMs: 1,
        });
        const unlockWithoutOwnerAuth = yield* Effect.gen(function* () {
          const session = yield* AuthSession;
          return yield* Effect.flip(session.unlockOffline);
        }).pipe(
          Effect.provide(
            makeAccountServicesLayer(httpsServer).pipe(
              Layer.provide(NativeDeviceOwnerAuthenticationLive),
              Layer.provide(noOwnerAuth.deviceLayer),
            ),
          ),
        );
        expect(unlockWithoutOwnerAuth).toEqual(
          new OfflineUnlockRejected({ reason: "unavailable" }),
        );
      }),
  );

  it.effect(
    "allocates fresh capabilities per server and re-open, fences backend changes, and blocks switching back",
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
        const accountA = platform.registerServer(serverA, "a", true);
        platform.registerServer(serverB, "b", false);

        const sharedMemoMap = yield* Layer.makeMemoMap;
        const a = yield* openSession(
          serverA,
          platform.deviceLayer,
          NativeDeviceOwnerAuthenticationLive,
          sharedMemoMap,
        );
        const lookupsAfterA = platform.moduleLookups.length;
        const b = yield* openSession(
          serverB,
          platform.deviceLayer,
          NativeDeviceOwnerAuthenticationLive,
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

        // Switching session A to a same-origin reconfigured backend fences BEFORE any request,
        // credential/snapshot mutation, or offline unlock, and cannot be undone by switching back.
        const switchedState =
          yield* a.session.switchServer(serverAReconfigured);
        expect(switchedState).toMatchObject({
          _tag: "SignedOut",
          server: serverAReconfigured,
          reason: "server_switched",
        });

        const authCountBefore = platform.authRequests.length;
        const clearCountBefore = platform.authCleared.length;
        const offlineClearBefore = platform.offlineClears.length;
        const identityCountBefore = platform.identityRequests.length;
        const ownerCountBefore = platform.ownerAuthRequests.length;

        const switchedError = new AuthScopeChanged({
          reason: "server_switched",
        });
        expect(yield* Effect.flip(a.session.currentScope)).toEqual(
          new SessionRequired({ reason: "signed_out" }),
        );
        expect(yield* Effect.flip(a.session.restore)).toEqual(switchedError);
        expect(
          yield* Effect.flip(
            a.session.signIn({
              _tag: "EmailPassword",
              email: "a@synthetic.test",
              password: Redacted.make("pass-a"),
            }),
          ),
        ).toEqual(switchedError);
        expect(yield* Effect.flip(a.session.signOut)).toEqual(switchedError);
        expect(yield* Effect.flip(a.session.acquireToken(scopeA))).toEqual(
          switchedError,
        );
        accountA.offline = true;
        expect(yield* Effect.flip(a.session.unlockOffline)).toEqual(
          switchedError,
        );

        // Switching back to server A still requires a fresh service instance.
        const switchBackState = yield* a.session.switchServer(serverA);
        expect(switchBackState).toMatchObject({
          _tag: "SignedOut",
          server: serverAReconfigured,
          reason: "server_switched",
        });
        expect(yield* Effect.flip(a.session.restore)).toEqual(switchedError);
        expect(yield* Effect.flip(a.session.unlockOffline)).toEqual(
          switchedError,
        );

        expect(platform.authRequests.length).toBe(authCountBefore);
        expect(platform.authCleared.length).toBe(clearCountBefore);
        expect(platform.offlineClears.length).toBe(offlineClearBefore);
        expect(platform.identityRequests.length).toBe(identityCountBefore);
        expect(platform.ownerAuthRequests.length).toBe(ownerCountBefore);
        // Server A's credentials and snapshot were never wiped, and server B remains live.
        expect(accountA.signedIn).toBe(true);
        expect(platform.offlineSnapshots.has(sessionHandleFor(serverA))).toBe(
          true,
        );
        expect((yield* b.session.acquireToken(scopeB)).scope).toEqual(scopeB);

        // Cross-origin switch on session B also fences with server_switched without touching server A.
        yield* b.session.switchServer(serverA);
        expect(yield* Effect.flip(b.session.restore)).toEqual(switchedError);
        expect(yield* Effect.flip(b.session.signOut)).toEqual(switchedError);
        expect(platform.authRequests.length).toBe(authCountBefore);
        expect(platform.authCleared.length).toBe(clearCountBefore);
        expect(platform.offlineClears.length).toBe(offlineClearBefore);

        yield* Scope.close(a.scope, Exit.void);
        yield* Scope.close(b.scope, Exit.void);

        // A fresh service for the reconfigured binding under the same MemoMap works independently.
        accountA.offline = false;
        platform.registerServer(serverAReconfigured, "a-reconfigured", false);
        const lookupsBeforeFresh = platform.moduleLookups.length;
        const freshReconfigured = yield* openSession(
          serverAReconfigured,
          platform.deviceLayer,
          NativeDeviceOwnerAuthenticationLive,
          sharedMemoMap,
        );
        expect(platform.moduleLookups.slice(lookupsBeforeFresh)).toEqual(
          expect.arrayContaining([
            NATIVE_AUTH_MODULE_NAME,
            NATIVE_OFFLINE_READER_MODULE_NAME,
            NATIVE_IDENTITY_MODULE_NAME,
          ]),
        );
        const freshScope = expectAuthenticatedScope(
          yield* freshReconfigured.session.signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          }),
        );
        expect(freshScope.readerId).toBe("reader-a-reconfigured");
        yield* Scope.close(freshReconfigured.scope, Exit.void);
      }),
  );

  it.effect(
    "cancels in-flight auth, identity, renewal, and native owner-proof work on scope close or switchServer and blocks post-close disclosure",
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

        // 1. Closing scope A cancels in-flight native auth while leaving scope B live.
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

        // 2. Calling switchServer to a changed binding cancels in-flight signIn without wiping credentials.
        const switchAuthStarted = yield* Deferred.make<string>();
        const switchPlatform = makeFakeNativePlatform({
          onAuthRequest: (record) => {
            Deferred.doneUnsafe(switchAuthStarted, Exit.succeed(record.id));
            return new Promise<never>(() => {});
          },
        });
        switchPlatform.registerServer(serverA, "a", true);
        const aSwitch = yield* openSession(serverA, switchPlatform.deviceLayer);
        const switchSignInFiber = yield* aSwitch.session
          .signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          })
          .pipe(Effect.forkChild);
        const switchReqId = yield* Deferred.await(switchAuthStarted);

        const afterSwitch =
          yield* aSwitch.session.switchServer(serverAReconfigured);
        expect(afterSwitch).toMatchObject({
          _tag: "SignedOut",
          server: serverAReconfigured,
          reason: "server_switched",
        });
        expect(switchPlatform.authCancelled).toEqual([switchReqId]);
        const switchSignInExit = yield* Fiber.await(switchSignInFiber);
        expect(
          Exit.isFailure(switchSignInExit) &&
            Cause.hasInterruptsOnly(switchSignInExit.cause),
        ).toBe(true);
        expect(switchPlatform.authCleared).toHaveLength(0);
        expect(switchPlatform.offlineClears).toHaveLength(0);
        yield* Scope.close(aSwitch.scope, Exit.void);

        // 3. Closing a scope cancels an in-flight native identity query without writing an offline snapshot.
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

        // 4. Closing a scope cancels in-flight token renewal and freezes currentState/invalidateToken/switchServer.
        const loggedMessages: Array<unknown> = [];
        const captureLogger = Logger.layer([
          Logger.make((opts) => {
            loggedMessages.push(opts.message);
          }),
        ]);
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
        const initialToken = (yield* a3.session.acquireToken(scopeA3)).token;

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
        const logsBeforePostClose = loggedMessages.length;
        yield* Effect.gen(function* () {
          const closedState = yield* a3.session.currentState;
          expect(closedState).toMatchObject({
            _tag: "SignedOut",
            server: serverA,
            reason: "signed_out",
          });
          expect(closedState).not.toHaveProperty("scope");
          expect(closedState).not.toHaveProperty("reader");

          yield* a3.session.invalidateToken(scopeA3, initialToken);
          expect(yield* a3.session.currentState).toEqual(closedState);

          expect(yield* a3.session.switchServer(serverB)).toEqual(closedState);
          expect(yield* a3.session.currentState).toEqual(closedState);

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
        }).pipe(Effect.provide(captureLogger));
        expect(loggedMessages.length).toBe(logsBeforePostClose);
        expect(renewalPlatform.authRequests.length).toBe(requestsAfterClose);

        // 5. Real NativeDeviceOwnerAuthenticationLive under shared MemoMap: closing scope A cancels
        // native evaluation, ignores late approval, hides unlocked reader on close, and leaves scope B working.
        const sharedMemoMap = yield* Layer.makeMemoMap;
        const ownerStarted = yield* Deferred.make<string>();
        let resolveLateApproval: ((value: unknown) => void) | undefined;
        let stallFirstOwnerPrompt = true;
        const unlockPlatform = makeFakeNativePlatform({
          onOwnerAuthRequest: (record) => {
            if (stallFirstOwnerPrompt) {
              stallFirstOwnerPrompt = false;
              Deferred.doneUnsafe(ownerStarted, Exit.succeed(record.requestId));
              return new Promise((resolve) => {
                resolveLateApproval = resolve;
              });
            }
            return undefined;
          },
        });
        unlockPlatform.offlineSnapshots.set(sessionHandleFor(serverA), {
          serverOrigin: serverA.serverOrigin,
          sessionHandle: sessionHandleFor(serverA),
          readerId: "reader-a",
          isOwner: true,
          lastVerifiedAtMs: 1,
        });
        unlockPlatform.offlineSnapshots.set(sessionHandleFor(serverB), {
          serverOrigin: serverB.serverOrigin,
          sessionHandle: sessionHandleFor(serverB),
          readerId: "offline-reader-id-b",
          isOwner: false,
          lastVerifiedAtMs: 2,
        });

        const a4 = yield* openSession(
          serverA,
          unlockPlatform.deviceLayer,
          NativeDeviceOwnerAuthenticationLive,
          sharedMemoMap,
        );
        const b4 = yield* openSession(
          serverB,
          unlockPlatform.deviceLayer,
          NativeDeviceOwnerAuthenticationLive,
          sharedMemoMap,
        );
        const unlockFiber = yield* a4.session.unlockOffline.pipe(
          Effect.forkChild,
        );
        const ownerReqId = yield* Deferred.await(ownerStarted);

        yield* Scope.close(a4.scope, Exit.void);
        expect(unlockPlatform.ownerAuthCancelled).toEqual([ownerReqId]);
        resolveLateApproval?.({ kind: "approved" });
        const unlockExit = yield* Fiber.await(unlockFiber);
        expect(
          Exit.isFailure(unlockExit) &&
            Cause.hasInterruptsOnly(unlockExit.cause),
        ).toBe(true);
        expect(yield* Effect.flip(a4.session.unlockOffline)).toEqual(
          new AuthScopeChanged({ reason: "epoch_stale" }),
        );
        expect(unlockPlatform.ownerAuthRequests).toHaveLength(1);

        // Scope B's unlock succeeds through the shared NativeDeviceOwnerAuthenticationLive,
        // and closing scope B stops disclosing its offline reader snapshot via currentState.
        const unlockedB = yield* b4.session.unlockOffline;
        expect(unlockedB).toMatchObject({
          _tag: "LocallyUnlockedOffline",
          reader: { readerId: "offline-reader-id-b" },
        });
        yield* Scope.close(b4.scope, Exit.void);
        const closedBState = yield* b4.session.currentState;
        expect(closedBState).toMatchObject({
          _tag: "SignedOut",
          server: serverB,
          reason: "signed_out",
        });
        expect(closedBState).not.toHaveProperty("reader");
        expect(JSON.stringify(closedBState)).not.toContain(
          "offline-reader-id-b",
        );
      }),
  );

  it.effect(
    "clears idle 2FA credentials on scope close and server switch without sign-out, wiping snapshots, or post-close/cross-server access",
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
        const handleA = sessionHandleFor(serverA);
        const handleB = sessionHandleFor(serverB);
        const platform = makeFakeNativePlatform({
          onAuthRequest: (record) => {
            if (
              record.origin === serverA.serverOrigin &&
              record.url.endsWith("/sign-in/email")
            ) {
              return Promise.resolve({
                version: 1,
                status: 200,
                url: record.url,
                headers: { "content-type": "application/json" },
                bodyBase64: Buffer.from(
                  JSON.stringify({ twoFactorRedirect: true }),
                ).toString("base64"),
              });
            }
            return undefined;
          },
        });
        platform.registerServer(serverA, "a", true);
        platform.registerServer(serverB, "b", false);
        platform.offlineSnapshots.set(handleA, {
          serverOrigin: serverA.serverOrigin,
          sessionHandle: handleA,
          readerId: "reader-a",
          isOwner: true,
          lastVerifiedAtMs: 1,
        });

        // 1. Open scope A and B; enter idle 2FA on A and authenticate on B.
        const a1 = yield* openSession(serverA, platform.deviceLayer);
        const b = yield* openSession(serverB, platform.deviceLayer);
        const challenge = yield* a1.session.signIn({
          _tag: "EmailPassword",
          email: "a@synthetic.test",
          password: Redacted.make("pass-a"),
        });
        expect(challenge._tag).toBe("TwoFactorRequired");
        if (challenge._tag !== "TwoFactorRequired") return;

        const scopeB = expectAuthenticatedScope(
          yield* b.session.signIn({
            _tag: "EmailPassword",
            email: "b@synthetic.test",
            password: Redacted.make("pass-b"),
          }),
        );

        // Cross-server cancelTwoFactor fails closed with server_switched and zero native calls.
        const clearsBeforeCross = platform.authCleared.length;
        expect(
          yield* Effect.flip(
            a1.session.cancelTwoFactor({
              serverOrigin: serverB.serverOrigin,
              epoch: challenge.epoch,
            }),
          ),
        ).toEqual(new AuthScopeChanged({ reason: "server_switched" }));
        expect(platform.authCleared.length).toBe(clearsBeforeCross);

        // Closing scope A while idle in awaiting_two_factor clears A's challenge cookie only.
        yield* Scope.close(a1.scope, Exit.void);
        expect(platform.authCleared).toEqual([handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);
        expect(
          platform.authRequests.some((r) => r.url.endsWith("/sign-out")),
        ).toBe(false);

        // Post-close cancelTwoFactor fails closed with epoch_stale / server_switched and zero native calls.
        expect(
          yield* Effect.flip(
            a1.session.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: challenge.epoch,
            }),
          ),
        ).toEqual(new AuthScopeChanged({ reason: "epoch_stale" }));
        expect(
          yield* Effect.flip(
            a1.session.cancelTwoFactor({
              serverOrigin: serverB.serverOrigin,
              epoch: challenge.epoch,
            }),
          ),
        ).toEqual(new AuthScopeChanged({ reason: "server_switched" }));
        expect(platform.authCleared).toEqual([handleA]);

        // Scope B stays authenticated, and closing it while Authenticated clears neither cookies nor snapshot.
        expect((yield* b.session.acquireToken(scopeB)).scope).toEqual(scopeB);
        yield* Scope.close(b.scope, Exit.void);
        expect(platform.authCleared).toEqual([handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleB)).toBe(true);

        // 2. Closing a SignedOut scope with existing snapshot clears neither cookies nor snapshot.
        const a2 = yield* openSession(serverA, platform.deviceLayer);
        yield* Scope.close(a2.scope, Exit.void);
        expect(platform.authCleared).toEqual([handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);

        // 3. Switching server while idle in awaiting_two_factor clears the abandoned challenge cookie without /sign-out.
        const a3 = yield* openSession(serverA, platform.deviceLayer);
        const challenge3 = yield* a3.session.signIn({
          _tag: "EmailPassword",
          email: "a@synthetic.test",
          password: Redacted.make("pass-a"),
        });
        expect(challenge3._tag).toBe("TwoFactorRequired");
        if (challenge3._tag !== "TwoFactorRequired") return;
        const switched = yield* a3.session.switchServer(serverB);
        expect(switched).toMatchObject({
          _tag: "SignedOut",
          server: serverB,
          reason: "server_switched",
        });
        expect(platform.authCleared).toEqual([handleA, handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);
        expect(
          platform.authRequests.some((r) => r.url.endsWith("/sign-out")),
        ).toBe(false);
        expect(
          yield* Effect.flip(
            a3.session.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: challenge3.epoch,
            }),
          ),
        ).toEqual(new AuthScopeChanged({ reason: "server_switched" }));
        yield* Scope.close(a3.scope, Exit.void);
        expect(platform.authCleared).toEqual([handleA, handleA]);
      }),
  );

  it.effect(
    "awaits in-flight cancelTwoFactor and switchServer credential clears on concurrent Scope.close without deadlock or stale clears",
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
        const handleA = sessionHandleFor(serverA);
        let clearEntered: Deferred.Deferred<void> | undefined;
        let releaseClear: (() => void) | undefined;
        const releasePendingClear = () => {
          const resolve = releaseClear;
          releaseClear = undefined;
          resolve?.();
        };
        let hangVerifyStarted: Deferred.Deferred<string> | undefined;
        const platform = makeFakeNativePlatform({
          onAuthRequest: (record) => {
            if (record.url.endsWith("/sign-in/email")) {
              return Promise.resolve({
                version: 1,
                status: 200,
                url: record.url,
                headers: { "content-type": "application/json" },
                bodyBase64: Buffer.from(
                  JSON.stringify({ twoFactorRedirect: true }),
                ).toString("base64"),
              });
            }
            if (
              record.url.endsWith("/two-factor/verify-totp") &&
              hangVerifyStarted !== undefined
            ) {
              Deferred.doneUnsafe(hangVerifyStarted, Exit.succeed(record.id));
              return new Promise<never>(() => {});
            }
            return undefined;
          },
          onClearCredentials: () => {
            if (clearEntered === undefined) return undefined;
            const entered = clearEntered;
            clearEntered = undefined;
            return new Promise<void>((resolve) => {
              releaseClear = resolve;
              Deferred.doneUnsafe(entered, Exit.void);
            });
          },
        });
        platform.registerServer(serverA, "a", true);
        platform.registerServer(serverB, "b", false);
        platform.offlineSnapshots.set(handleA, {
          serverOrigin: serverA.serverOrigin,
          sessionHandle: handleA,
          readerId: "reader-a",
          isOwner: true,
          lastVerifiedAtMs: 1,
        });

        // 1. Concurrent cancelTwoFactor + Scope.close: Scope.close waits for clearCredentials
        // without interrupting cancelTwoFactor or issuing a duplicate clear.
        const a1 = yield* openSession(serverA, platform.deviceLayer);
        const c1 = yield* a1.session.signIn({
          _tag: "EmailPassword",
          email: "a@synthetic.test",
          password: Redacted.make("pass-a"),
        });
        expect(c1._tag).toBe("TwoFactorRequired");
        if (c1._tag !== "TwoFactorRequired") return;

        const entered1 = yield* Deferred.make<void>();
        clearEntered = entered1;
        const cancelFiber = yield* a1.session
          .cancelTwoFactor({
            serverOrigin: serverA.serverOrigin,
            epoch: c1.epoch,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered1);

        let close1Done = false;
        const close1Fiber = yield* Scope.close(a1.scope, Exit.void).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              close1Done = true;
            }),
          ),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        expect(close1Done).toBe(false);
        expect(platform.authCleared).toHaveLength(0);

        releasePendingClear();
        expect(yield* Fiber.join(cancelFiber)).toBe(true);
        yield* Fiber.join(close1Fiber);
        expect(close1Done).toBe(true);
        expect(platform.authCleared).toEqual([handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);
        expect(
          yield* Effect.flip(
            a1.session.cancelTwoFactor({
              serverOrigin: serverA.serverOrigin,
              epoch: c1.epoch,
            }),
          ),
        ).toEqual(new AuthScopeChanged({ reason: "epoch_stale" }));
        expect(platform.authCleared).toEqual([handleA]);

        // 2. Concurrent switchServer + Scope.close: Scope.close waits for switchServer's
        // idle-challenge clearCredentials without interrupting it.
        const a2 = yield* openSession(serverA, platform.deviceLayer);
        const c2 = yield* a2.session.signIn({
          _tag: "EmailPassword",
          email: "a@synthetic.test",
          password: Redacted.make("pass-a"),
        });
        expect(c2._tag).toBe("TwoFactorRequired");
        if (c2._tag !== "TwoFactorRequired") return;

        const entered2 = yield* Deferred.make<void>();
        clearEntered = entered2;
        const switchFiber = yield* a2.session
          .switchServer(serverB)
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered2);

        let close2Done = false;
        const close2Fiber = yield* Scope.close(a2.scope, Exit.void).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              close2Done = true;
            }),
          ),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        expect(close2Done).toBe(false);
        expect(platform.authCleared).toEqual([handleA]);

        releasePendingClear();
        expect(yield* Fiber.join(switchFiber)).toMatchObject({
          _tag: "SignedOut",
          server: serverB,
          reason: "server_switched",
        });
        yield* Fiber.join(close2Fiber);
        expect(close2Done).toBe(true);
        expect(platform.authCleared).toEqual([handleA, handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);
        expect(
          platform.authRequests.some((r) => r.url.endsWith("/sign-out")),
        ).toBe(false);

        // 3. In-flight verifying_two_factor + Scope.close: cancels network request without
        // deadlock or post-close clearCredentials from abandonSignIn.
        const a3 = yield* openSession(serverA, platform.deviceLayer);
        const c3 = yield* a3.session.signIn({
          _tag: "EmailPassword",
          email: "a@synthetic.test",
          password: Redacted.make("pass-a"),
        });
        expect(c3._tag).toBe("TwoFactorRequired");
        const verifyStarted = yield* Deferred.make<string>();
        hangVerifyStarted = verifyStarted;
        const verifyFiber = yield* a3.session
          .signIn({
            _tag: "TwoFactorTotp",
            code: Redacted.make("654321"),
          })
          .pipe(Effect.forkChild);
        const verifyReqId = yield* Deferred.await(verifyStarted);
        hangVerifyStarted = undefined;

        yield* Scope.close(a3.scope, Exit.void);
        expect(platform.authCancelled).toContain(verifyReqId);
        const verifyExit = yield* Fiber.await(verifyFiber);
        expect(
          Exit.isFailure(verifyExit) &&
            Cause.hasInterruptsOnly(verifyExit.cause),
        ).toBe(true);
        expect(platform.authCleared).toEqual([handleA, handleA]);
        expect(platform.offlineClears).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);
      }),
  );

  it.effect(
    "preserves offline unlock through passive expiry and transient reconnects and cancels in-flight reconnect on Scope.close",
    () =>
      Effect.gen(function* () {
        const serverA = yield* makeServer(
          "https://reader-a.synthetic.test",
          "https://synthetic-a.convex",
        );
        const handleA = sessionHandleFor(serverA);
        let hangReconnect: Deferred.Deferred<string> | undefined;
        const platform = makeFakeNativePlatform({
          onAuthRequest: (record) => {
            if (
              record.url.endsWith("/get-session") &&
              hangReconnect !== undefined
            ) {
              const started = hangReconnect;
              hangReconnect = undefined;
              Deferred.doneUnsafe(started, Exit.succeed(record.id));
              return new Promise<never>(() => {});
            }
            return undefined;
          },
        });
        const userA = platform.registerServer(serverA, "a", true);

        const first = yield* openSession(serverA, platform.deviceLayer);
        expectAuthenticatedScope(
          yield* first.session.signIn({
            _tag: "EmailPassword",
            email: "a@synthetic.test",
            password: Redacted.make("pass-a"),
          }),
        );
        yield* Scope.close(first.scope, Exit.void);

        // Passive expiry on fresh scope preserves snapshot; unlockOffline prompts once.
        userA.signedIn = false;
        const second = yield* openSession(serverA, platform.deviceLayer);
        expect(yield* second.session.restore).toMatchObject({
          _tag: "SignedOut",
          reason: "expired",
          offlineHint: "locked",
          offlineUnreachable: false,
        });
        expect(platform.ownerAuthRequests).toHaveLength(0);
        expect(platform.offlineSnapshots.has(handleA)).toBe(true);

        const unlocked = yield* second.session.unlockOffline;
        expect(unlocked).toMatchObject({
          _tag: "LocallyUnlockedOffline",
          reconnecting: false,
          sessionExpired: true,
        });
        expect(platform.ownerAuthRequests).toHaveLength(1);

        // Transient offline reconnect stays unlocked without a second device-owner prompt.
        userA.offline = true;
        expect(yield* second.session.restore).toMatchObject({
          _tag: "LocallyUnlockedOffline",
          epoch: unlocked.epoch,
          sessionExpired: true,
        });
        expect(platform.ownerAuthRequests).toHaveLength(1);

        // Closing scope mid-reconnect cancels native auth request and hides unlocked reader.
        userA.offline = false;
        const started = yield* Deferred.make<string>();
        hangReconnect = started;
        const reconnectFiber = yield* second.session.restore.pipe(
          Effect.forkChild,
        );
        const reqId = yield* Deferred.await(started);
        yield* Scope.close(second.scope, Exit.void);
        expect(platform.authCancelled).toContain(reqId);
        const exit = yield* Fiber.await(reconnectFiber);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
        const closedState = yield* second.session.currentState;
        expect(closedState).toMatchObject({
          _tag: "SignedOut",
          reason: "signed_out",
        });
        expect(closedState).not.toHaveProperty("reader");
      }),
  );
});
