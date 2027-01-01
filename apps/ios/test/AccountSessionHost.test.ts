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
  readonly onAuthCancel?: (id: string) => Promise<void> | undefined;
  readonly onAuthClear?: (handle: string) => Promise<void> | undefined;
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
            const custom = options?.onAuthCancel?.(id);
            if (custom !== undefined) await custom;
            events.push(`cancelAuthDone:${id}`);
          },
          async clearCredentials(_origin: string, handle: string) {
            const custom = options?.onAuthClear?.(handle);
            if (custom !== undefined) await custom;
            events.push(`clearAuthDone:${handle}`);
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
    "closes the old account scope completely before building the replacement scope on direct same-origin and cross-origin switches",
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
        const cancelStarted = yield* Deferred.make<string>();
        const ownerStarted = yield* Deferred.make<string>();
        let releaseCancel: (() => void) | undefined;
        let stallFirstAuth = true;
        let gateFirstCancel = true;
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
          onAuthCancel: (id) => {
            if (gateFirstCancel) {
              gateFirstCancel = false;
              const pending = new Promise<void>((resolve) => {
                releaseCancel = resolve;
              });
              Deferred.doneUnsafe(cancelStarted, Exit.succeed(id));
              return pending;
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

          // Direct same-origin switch (identical serverOrigin & sessionHandle, different convexUrl):
          // replacement scope must not even open until serverA's async native cancellation finishes.
          platform.register(serverAReconfigured, "a2");
          const eventsBeforeSameOrigin = platform.events.length;
          const sameOriginSwitchFiber = yield* host
            .selectServer(serverAReconfigured)
            .pipe(Effect.forkChild);

          expect(yield* Deferred.await(cancelStarted)).toBe(authReqId);
          expect(
            platform.events
              .slice(eventsBeforeSameOrigin)
              .includes(`module:${NATIVE_AUTH_MODULE_NAME}`),
          ).toBe(false);

          releaseCancel?.();
          const second = yield* Fiber.join(sameOriginSwitchFiber);
          expect(second.id).toBe(2);

          const sameOriginEvents = platform.events.slice(
            eventsBeforeSameOrigin,
          );
          const cancelDoneIdx = sameOriginEvents.indexOf(
            `cancelAuthDone:${authReqId}`,
          );
          const nextAuthModuleIdx = sameOriginEvents.indexOf(
            `module:${NATIVE_AUTH_MODULE_NAME}`,
          );
          expect(cancelDoneIdx).toBeGreaterThanOrEqual(0);
          expect(nextAuthModuleIdx).toBeGreaterThan(cancelDoneIdx);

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

          const sessionA2 = yield* host.sessionFor(second.id);
          const outcomeA2 = yield* sessionA2.signIn({
            _tag: "EmailPassword",
            email: "a2@example.test",
            password: Redacted.make("synthetic-pass-a2"),
          });
          expect(outcomeA2._tag).toBe("Authenticated");

          // Cross-origin switch closes serverB's scope and cancels in-flight
          // device-owner unlock before building a fresh scope.
          const third = yield* host.selectServer(serverB);
          expect(third.id).toBe(3);
          const sessionB = yield* host.sessionFor(third.id);
          const unlockFiber = yield* sessionB.unlockOffline.pipe(
            Effect.forkChild,
          );
          const ownerReqId = yield* Deferred.await(ownerStarted);

          const eventsBeforeSwitchBack = platform.events.length;
          const fourth = yield* host.selectServer(serverAReconfigured);
          expect(fourth.id).toBe(4);

          const switchBackEvents = platform.events.slice(
            eventsBeforeSwitchBack,
          );
          const ownerCancelIdx = switchBackEvents.indexOf(
            `cancelOwner:${ownerReqId}`,
          );
          const nextModuleIdx = switchBackEvents.indexOf(
            `module:${NATIVE_AUTH_MODULE_NAME}`,
          );
          expect(ownerCancelIdx).toBeGreaterThanOrEqual(0);
          expect(nextModuleIdx).toBeGreaterThan(ownerCancelIdx);

          const unlockExit = yield* Fiber.await(unlockFiber);
          expect(
            Exit.isFailure(unlockExit) &&
              Cause.hasInterruptsOnly(unlockExit.cause),
          ).toBe(true);
          expect(yield* Effect.flip(host.sessionFor(third.id))).toEqual(
            new AccountBindingUnavailable(),
          );
          expect(yield* Effect.flip(sessionB.currentScope)).toEqual(
            new SessionRequired({ reason: "signed_out" }),
          );
          const freshSession = yield* host.sessionFor(fourth.id);
          expect((yield* freshSession.currentState)._tag).toBe("SignedOut");
        }).pipe(Effect.provide(platform.hostLayer));
        // Direct same-origin switch while an idle 2FA challenge is active:
        // replacement scope must not open until the old scope's async clearCredentials finishes.
        const clearStarted = yield* Deferred.make<string>();
        let releaseClear: (() => void) | undefined;
        let returnTwoFactorOnce = true;
        const mfaPlatform = makeFakeNativeDevice({
          onAuthSend: ({ url }) => {
            if (returnTwoFactorOnce && url.endsWith("/sign-in/email")) {
              returnTwoFactorOnce = false;
              return Promise.resolve({
                version: 1,
                status: 200,
                url,
                headers: { "content-type": "application/json" },
                bodyBase64: Buffer.from(
                  JSON.stringify({ twoFactorRedirect: true }),
                ).toString("base64"),
              });
            }
            return undefined;
          },
          onAuthClear: (handle) => {
            const pending = new Promise<void>((resolve) => {
              releaseClear = resolve;
            });
            Deferred.doneUnsafe(clearStarted, Exit.succeed(handle));
            return pending;
          },
        });
        mfaPlatform.register(serverA, "a");
        yield* Effect.gen(function* () {
          const host = yield* AccountSessionHost;
          const first = yield* host.selectServer(serverA);
          const sessionA = yield* host.sessionFor(first.id);
          const outcome = yield* sessionA.signIn({
            _tag: "EmailPassword",
            email: "a@example.test",
            password: Redacted.make("synthetic-pass-a"),
          });
          expect(outcome._tag).toBe("TwoFactorRequired");

          mfaPlatform.register(serverAReconfigured, "a2");
          const eventsBefore = mfaPlatform.events.length;
          const switchFiber = yield* host
            .selectServer(serverAReconfigured)
            .pipe(Effect.forkChild);

          const expectedHandle = sessionHandleFor(serverA);
          expect(yield* Deferred.await(clearStarted)).toBe(expectedHandle);
          expect(
            mfaPlatform.events
              .slice(eventsBefore)
              .includes(`module:${NATIVE_AUTH_MODULE_NAME}`),
          ).toBe(false);

          releaseClear?.();
          const second = yield* Fiber.join(switchFiber);
          expect(second.id).toBe(2);
          const switchEvents = mfaPlatform.events.slice(eventsBefore);
          const clearDoneIdx = switchEvents.indexOf(
            `clearAuthDone:${expectedHandle}`,
          );
          const nextModuleIdx = switchEvents.indexOf(
            `module:${NATIVE_AUTH_MODULE_NAME}`,
          );
          expect(clearDoneIdx).toBeGreaterThanOrEqual(0);
          expect(nextModuleIdx).toBeGreaterThan(clearDoneIdx);
        }).pipe(Effect.provide(mfaPlatform.hostLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "finishes closing the old scope without opening the replacement when selectServer is interrupted mid-switch",
    () =>
      Effect.gen(function* () {
        const serverA = yield* makeServer("https://reader-a.example.test");
        const serverB = yield* makeServer(
          "https://reader-b.example.test",
          "https://synthetic-b.convex",
        );
        const authStarted = yield* Deferred.make<string>();
        const cancelStarted = yield* Deferred.make<string>();
        let releaseCancel: (() => void) | undefined;

        const platform = makeFakeNativeDevice({
          onAuthSend: ({ id }) => {
            Deferred.doneUnsafe(authStarted, Exit.succeed(id));
            return new Promise<never>(() => {});
          },
          onAuthCancel: (id) => {
            const pending = new Promise<void>((resolve) => {
              releaseCancel = resolve;
            });
            Deferred.doneUnsafe(cancelStarted, Exit.succeed(id));
            return pending;
          },
        });
        platform.register(serverA, "a");
        platform.register(serverB, "b");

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

          const eventsBeforeSwitch = platform.events.length;
          const switchFiber = yield* host
            .selectServer(serverB)
            .pipe(Effect.forkChild);
          expect(yield* Deferred.await(cancelStarted)).toBe(authReqId);

          const interruptFiber = yield* Fiber.interrupt(switchFiber).pipe(
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          releaseCancel?.();
          yield* Fiber.await(interruptFiber);

          const switchExit = yield* Fiber.await(switchFiber);
          expect(
            Exit.isFailure(switchExit) &&
              Cause.hasInterruptsOnly(switchExit.cause),
          ).toBe(true);
          expect(
            platform.events
              .slice(eventsBeforeSwitch)
              .includes(`cancelAuthDone:${authReqId}`),
          ).toBe(true);
          expect(
            platform.events
              .slice(eventsBeforeSwitch)
              .includes(`module:${NATIVE_AUTH_MODULE_NAME}`),
          ).toBe(false);
          expect(yield* host.currentBinding).toEqual(Option.none());
          expect(yield* Effect.flip(sessionA.restore)).toEqual(
            new AuthScopeChanged({ reason: "epoch_stale" }),
          );
          expect(Exit.isFailure(yield* Fiber.await(signInFiber))).toBe(true);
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
      expect(platform.events).toContain(`cancelAuthDone:${authReqId}`);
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
