import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Schema,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import {
  AccountBindingUnavailable,
  AccountSessionHost,
  AccountSessionHostLive,
} from "../src/app/AccountSessionHost";
import {
  AuthScopeChanged,
  AuthStorageError,
  SessionRequired,
  sessionHandleFor,
} from "../src/auth/AuthModels";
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

const makeServer = Effect.fnUntraced(function* (
  rawOrigin: string,
  convexBase = "https://synthetic-a.convex",
) {
  const origin = yield* parseServerOrigin(rawOrigin);
  return yield* parseMobileServerConfig(origin, {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: `${convexBase}.cloud`,
    convexSiteUrl: `${convexBase}.site`,
    capabilities: {
      password: true,
      passkey: false,
      twoFactor: true,
      browserPasskeySignIn: false,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
  });
});

const decodeConvexQuery = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.Literal("convex_encoded_json"),
      args: Schema.Array(Schema.Struct({})),
    }),
  ),
);

function makeJwt(server: DiscoveredServer, label: string, exp: number): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      aud: "convex",
      iss: server.convexSiteUrl,
      sub: `user-${label}`,
      sessionId: `sess-${label}`,
      exp,
    }),
  ).toString("base64url");
  return `${header}.${payload}.synthetic-sig`;
}

function makeFakeNativeDevice(options?: {
  readonly onAuthSend?: (record: {
    readonly id: string;
    readonly origin: string;
    readonly url: string;
  }) => Promise<unknown> | undefined;
  readonly onOwnerAuth?: (requestId: string) => Promise<unknown> | undefined;
}) {
  const events: Array<string> = [];
  const servers = new Map<
    string,
    { readonly server: DiscoveredServer; readonly label: string }
  >();
  const offlineSnapshots = new Map<string, Record<string, unknown>>();

  const register = (server: DiscoveredServer, label: string) => {
    servers.set(server.serverOrigin, { server, label });
  };

  const jsonReply = (url: string, status: number, body: unknown) => ({
    version: 1,
    status,
    url,
    headers: { "content-type": "application/json" },
    bodyBase64: Buffer.from(JSON.stringify(body)).toString("base64"),
  });

  const device: Native.Device = {
    os: "ios",
    module: (name) => {
      events.push(`module:${name}`);
      if (name === NATIVE_AUTH_MODULE_NAME) {
        return {
          async sendRequest(
            id: string,
            origin: string,
            _handle: string,
            _base: string,
            url: string,
          ) {
            const custom = options?.onAuthSend?.({ id, origin, url });
            if (custom !== undefined) return custom;
            const entry = servers.get(origin);
            if (entry === undefined) {
              return jsonReply(url, 500, { error: "unknown_server" });
            }
            if (url.endsWith("/sign-in/email")) {
              return jsonReply(url, 200, {
                token: `session-cookie-${entry.label}`,
                user: {
                  id: `user-${entry.label}`,
                  email: "reader@example.test",
                  name: "Synthetic Reader",
                },
              });
            }
            if (url.endsWith("/get-session")) {
              return jsonReply(url, 200, {
                session: {
                  id: `sess-${entry.label}`,
                  userId: `user-${entry.label}`,
                  expiresAt: 1_700_003_600_000,
                },
                user: {
                  id: `user-${entry.label}`,
                  email: "reader@example.test",
                  name: "Synthetic Reader",
                },
              });
            }
            if (url.endsWith("/convex/token")) {
              return jsonReply(url, 200, {
                token: makeJwt(entry.server, entry.label, 1_700_000_900),
              });
            }
            return jsonReply(url, 404, { error: "unexpected" });
          },
          async cancelRequest(id: string) {
            events.push(`cancelAuth:${id}`);
          },
          async clearCredentials(_origin: string, handle: string) {
            events.push(`clearAuth:${handle}`);
          },
        };
      }
      if (name === NATIVE_IDENTITY_MODULE_NAME) {
        return {
          async startRequest(
            _id: string,
            convexOrigin: string,
            _authorization: string,
            _clientVersion: string,
            body: string,
          ) {
            const parsed = decodeConvexQuery(body);
            const match = Array.from(servers.values()).find(
              ({ server }) => server.convexUrl === convexOrigin,
            );
            if (match === undefined) {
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
                        isOwner: true,
                        email: "reader@example.test",
                        name: "Synthetic Reader",
                      }
                    : `reader-${match.label}`,
              }),
            };
          },
          cancelRequest(id: string) {
            events.push(`cancelIdentity:${id}`);
          },
        };
      }
      if (name === NATIVE_OFFLINE_READER_MODULE_NAME) {
        return {
          async readOfflineReader(handle: string) {
            const snapshot = offlineSnapshots.get(handle);
            return snapshot === undefined
              ? {
                  version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                  kind: "none",
                }
              : {
                  version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                  kind: "snapshot",
                  snapshot,
                };
          },
          async writeOfflineReader(
            handle: string,
            snapshot: Record<string, unknown>,
          ) {
            offlineSnapshots.set(handle, { ...snapshot });
            return {
              version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
              kind: "ok",
            };
          },
          async clearOfflineReader(handle: string) {
            offlineSnapshots.delete(handle);
            return {
              version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
              kind: "ok",
            };
          },
        };
      }
      if (name === NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME) {
        return {
          async evaluatePolicy(requestId: string) {
            const custom = options?.onOwnerAuth?.(requestId);
            if (custom !== undefined) return custom;
            return { kind: "approved" };
          },
          cancelRequest(requestId: string) {
            events.push(`cancelOwner:${requestId}`);
          },
        };
      }
      return undefined;
    },
    on: () => () => {},
    blur() {},
    color: (value) => value,
  };

  const hostLayer = AccountSessionHostLive.pipe(
    Layer.provide(NativeDeviceOwnerAuthenticationLive),
    Layer.provide(Layer.succeed(Native.Device, device)),
  );

  return { events, offlineSnapshots, register, hostLayer };
}

describe("AccountSessionHost", () => {
  it.effect(
    "starts without any account scope and preserves an authenticated session when the same server is re-selected",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer("https://reader-a.example.test");
        const platform = makeFakeNativeDevice();
        platform.register(serverA, "a");

        yield* Effect.gen(function* () {
          const host = yield* AccountSessionHost;
          expect(yield* host.currentBinding).toEqual(Option.none());
          expect(yield* Effect.flip(host.sessionFor(1))).toEqual(
            new AccountBindingUnavailable(),
          );
          expect(platform.events).toEqual([
            `module:${NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME}`,
          ]);

          const binding = yield* host.selectServer(serverA);
          expect(binding.id).toBe(1);
          expect(Redacted.value(binding.serverOrigin)).toBe(
            serverA.serverOrigin,
          );
          expect(JSON.stringify(binding)).not.toContain(
            "reader-a.example.test",
          );

          const session = yield* host.sessionFor(binding.id);
          const signInOutcome = yield* session.signIn({
            _tag: "EmailPassword",
            email: "reader@example.test",
            password: Redacted.make("synthetic-secret-pass"),
          });
          expect(signInOutcome._tag).toBe("Authenticated");

          const reselected = yield* host.selectServer(serverA);
          expect(reselected.id).toBe(binding.id);
          expect(yield* host.sessionFor(reselected.id)).toBe(session);
          expect((yield* session.currentState)._tag).toBe("Authenticated");
        }).pipe(Effect.provide(platform.hostLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "closes the old account scope before building the replacement scope on server or backend switches",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const serverA = yield* makeServer(
          "https://reader-a.example.test",
          "https://synthetic-a.convex",
        );
        const serverAReconfigured = yield* makeServer(
          "https://reader-a.example.test",
          "https://synthetic-a2.convex",
        );
        const serverB = yield* makeServer(
          "https://reader-b.example.test",
          "https://synthetic-b.convex",
        );

        const authStarted = yield* Deferred.make<string>();
        const ownerStarted = yield* Deferred.make<string>();
        let stallFirstAuth = true;
        let stallFirstOwner = true;

        const platform = makeFakeNativeDevice({
          onAuthSend: ({ id, origin }) => {
            if (stallFirstAuth && origin === serverA.serverOrigin) {
              stallFirstAuth = false;
              Deferred.doneUnsafe(authStarted, Exit.succeed(id));
              return new Promise<never>(() => {});
            }
            return undefined;
          },
          onOwnerAuth: (requestId) => {
            if (stallFirstOwner) {
              stallFirstOwner = false;
              Deferred.doneUnsafe(ownerStarted, Exit.succeed(requestId));
              return new Promise<never>(() => {});
            }
            return undefined;
          },
        });
        platform.register(serverA, "a");
        platform.register(serverAReconfigured, "a2");
        platform.register(serverB, "b");
        platform.offlineSnapshots.set(sessionHandleFor(serverB), {
          serverOrigin: serverB.serverOrigin,
          sessionHandle: sessionHandleFor(serverB),
          readerId: "reader-b",
          isOwner: true,
          lastVerifiedAtMs: 1,
        });

        yield* Effect.gen(function* () {
          const host = yield* AccountSessionHost;
          const first = yield* host.selectServer(serverA);
          const sessionA = yield* host.sessionFor(first.id);

          const signInFiber = yield* sessionA
            .signIn({
              _tag: "EmailPassword",
              email: "a@example.test",
              password: Redacted.make("synthetic-pass-a"),
            })
            .pipe(Effect.forkChild);
          const authReqId = yield* Deferred.await(authStarted);

          const eventsBeforeSwitchToB = platform.events.length;
          const second = yield* host.selectServer(serverB);
          expect(second.id).toBe(2);

          const switchToBEvents = platform.events.slice(eventsBeforeSwitchToB);
          const authCancelIdx = switchToBEvents.indexOf(
            `cancelAuth:${authReqId}`,
          );
          const nextAuthModuleIdx = switchToBEvents.indexOf(
            `module:${NATIVE_AUTH_MODULE_NAME}`,
          );
          expect(authCancelIdx).toBeGreaterThanOrEqual(0);
          expect(nextAuthModuleIdx).toBeGreaterThan(authCancelIdx);

          const signInExit = yield* Fiber.await(signInFiber);
          expect(
            Exit.isFailure(signInExit) &&
              Cause.hasInterruptsOnly(signInExit.cause),
          ).toBe(true);
          expect(yield* Effect.flip(host.sessionFor(first.id))).toEqual(
            new AccountBindingUnavailable(),
          );
          expect(yield* Effect.flip(sessionA.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          expect(yield* Effect.flip(sessionA.restore)).toEqual(
            new AuthScopeChanged({ reason: "epoch_stale" }),
          );

          // Same-origin backend reconfiguration closes scope B (canceling in-flight
          // device-owner unlock) before building the fresh scope.
          const sessionB = yield* host.sessionFor(second.id);
          const unlockFiber = yield* sessionB.unlockOffline.pipe(
            Effect.forkChild,
          );
          const ownerReqId = yield* Deferred.await(ownerStarted);

          const eventsBeforeSwitchToA2 = platform.events.length;
          const third = yield* host.selectServer(serverAReconfigured);
          expect(third.id).toBe(3);

          const switchToA2Events = platform.events.slice(
            eventsBeforeSwitchToA2,
          );
          const ownerCancelIdx = switchToA2Events.indexOf(
            `cancelOwner:${ownerReqId}`,
          );
          const a2AuthModuleIdx = switchToA2Events.indexOf(
            `module:${NATIVE_AUTH_MODULE_NAME}`,
          );
          expect(ownerCancelIdx).toBeGreaterThanOrEqual(0);
          expect(a2AuthModuleIdx).toBeGreaterThan(ownerCancelIdx);

          const unlockExit = yield* Fiber.await(unlockFiber);
          expect(
            Exit.isFailure(unlockExit) &&
              Cause.hasInterruptsOnly(unlockExit.cause),
          ).toBe(true);
          expect(yield* Effect.flip(host.sessionFor(second.id))).toEqual(
            new AccountBindingUnavailable(),
          );
          expect(yield* Effect.flip(sessionB.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          const sessionA2 = yield* host.sessionFor(third.id);
          expect((yield* sessionA2.currentState)._tag).toBe("SignedOut");
        }).pipe(Effect.provide(platform.hostLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "closes the prior scope and returns AuthStorageError when a server cannot open native auth storage",
    () =>
      Effect.gen(function* () {
        const httpsServer = yield* makeServer("https://reader-a.example.test");
        const localHttpServer = yield* makeServer("http://localhost:3000");
        const platform = makeFakeNativeDevice();
        platform.register(httpsServer, "a");

        yield* Effect.gen(function* () {
          const host = yield* AccountSessionHost;
          const first = yield* host.selectServer(httpsServer);
          const sessionA = yield* host.sessionFor(first.id);

          const error = yield* Effect.flip(host.selectServer(localHttpServer));
          expect(error).toEqual(
            new AuthStorageError({ reason: "unavailable" }),
          );
          expect(yield* host.currentBinding).toEqual(Option.none());
          expect(yield* Effect.flip(host.sessionFor(first.id))).toEqual(
            new AccountBindingUnavailable(),
          );
          expect(yield* Effect.flip(sessionA.restore)).toEqual(
            new AuthScopeChanged({ reason: "epoch_stale" }),
          );
        }).pipe(Effect.provide(platform.hostLayer));
      }).pipe(Effect.scoped),
  );

  it.effect("closes the active account scope when the host scope closes", () =>
    Effect.gen(function* () {
      const serverA = yield* makeServer("https://reader-a.example.test");
      const authStarted = yield* Deferred.make<string>();
      const platform = makeFakeNativeDevice({
        onAuthSend: ({ id }) => {
          Deferred.doneUnsafe(authStarted, Exit.succeed(id));
          return new Promise<never>(() => {});
        },
      });
      platform.register(serverA, "a");

      const hostScope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        platform.hostLayer,
        hostScope,
      );
      const host = yield* Effect.provide(AccountSessionHost, context);

      const first = yield* host.selectServer(serverA);
      const sessionA = yield* host.sessionFor(first.id);
      const signInFiber = yield* sessionA
        .signIn({
          _tag: "EmailPassword",
          email: "a@example.test",
          password: Redacted.make("synthetic-pass-a"),
        })
        .pipe(Effect.forkChild);
      const authReqId = yield* Deferred.await(authStarted);

      yield* Scope.close(hostScope, Exit.void);
      expect(platform.events).toContain(`cancelAuth:${authReqId}`);
      const exit = yield* Fiber.await(signInFiber);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true,
      );
      expect(yield* Effect.flip(sessionA.restore)).toEqual(
        new AuthScopeChanged({ reason: "epoch_stale" }),
      );
    }).pipe(Effect.scoped),
  );
});
