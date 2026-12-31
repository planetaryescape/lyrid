import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Stream,
} from "effect";
import { HttpClientRequest } from "effect/http";
import {
  MAX_AUTH_RESPONSE_BYTES,
  OfflineUnlockRejected,
  ReaderId,
  SessionHandle,
  SessionRequired,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  AuthSession,
  DeviceOwnerAuthentication,
  makeAuthSessionLayer,
} from "../src/auth/AuthSession";
import { PrivateAuthTransport } from "../src/auth/AuthTransport";
import {
  makeNativeAuthTransport,
  NATIVE_AUTH_MODULE_NAME,
} from "../src/auth/NativeAuthTransport";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";

const server = Effect.gen(function* () {
  const origin = yield* parseServerOrigin("https://synthetic.example.test");
  return yield* parseMobileServerConfig(origin, {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: "https://synthetic.convex.cloud",
    convexSiteUrl: "https://synthetic.convex.site",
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

function device(module: unknown, os = "ios"): Native.Device {
  return {
    os,
    module: (name) => (name === NATIVE_AUTH_MODULE_NAME ? module : undefined),
    on: () => () => {},
    blur() {},
    color: (value) => value,
  };
}

function bridge(
  send: (id: string, url: string) => Promise<unknown> = async (_id, url) => ({
    version: 1,
    status: 200,
    url,
    headers: {
      "content-type": "application/json",
      "set-cookie": "synthetic-native-only",
    },
    bodyBase64: Buffer.from('{"ok":true}').toString("base64"),
  }),
) {
  const sent: Array<{
    id: string;
    origin: string;
    handle: string;
    base: string;
    url: string;
    method: string;
    body: string | null;
  }> = [];
  const cancelled: Array<string> = [];
  const cleared: Array<string> = [];
  return {
    sent,
    cancelled,
    cleared,
    native: {
      sendRequest(
        id: string,
        origin: string,
        handle: string,
        base: string,
        url: string,
        method: string,
        body: string | null,
      ) {
        sent.push({ id, origin, handle, base, url, method, body });
        return send(id, url);
      },
      async cancelRequest(id: string) {
        cancelled.push(id);
      },
      async clearCredentials(_origin: string, handle: string) {
        cleared.push(handle);
      },
    },
  };
}

describe("private native auth capabilities", () => {
  it.effect(
    "only connectivity retries and keeps offline downloads locked until owner proof",
    () =>
      Effect.gen(function* () {
        const config = yield* server;
        const snapshot = {
          serverOrigin: config.serverOrigin,
          sessionHandle: sessionHandleFor(config),
          readerId: ReaderId.make("synthetic-reader"),
          isOwner: false,
          lastVerifiedAtMs: 1,
        };
        for (const [code, tag, reason] of [
          ["response_too_large", "Auth.ProtocolError", "too_large"],
          ["invalid_request", "Auth.ProtocolError", "malformed"],
          ["storage", "Auth.StorageError", "unavailable"],
          ["unknown_native_failure", "Auth.ProtocolError", "malformed"],
          ["network", "offline", "network"],
          ["malformed_head", "Auth.ProtocolError", "malformed"],
          ["malformed_envelope", "Auth.ProtocolError", "malformed"],
        ] as const) {
          const secret = "synthetic-private-native-cause";
          const fixture = bridge(async () => {
            if (code === "malformed_head") return { version: 1, status: "bad" };
            if (code === "malformed_envelope") return null;
            throw Object.assign(new Error(secret), {
              code,
              cause: new Error(secret),
            });
          });
          const native = yield* makeNativeAuthTransport(config).pipe(
            Effect.provideService(Native.Device, device(fixture.native)),
          );
          let offlineReads = 0;
          let offlineHint = Option.some(snapshot);
          let prompts = 0;
          let approveOwner = false;
          const transport = {
            ...native,
            resolveReader: () => Effect.succeedNone,
            readOfflineReader: () =>
              Effect.sync(() => {
                offlineReads += 1;
                return offlineHint;
              }),
            writeOfflineReader: () => Effect.void,
            clearOfflineReader: () =>
              Effect.sync(() => {
                offlineHint = Option.none();
              }),
          };
          yield* Effect.gen(function* () {
            const session = yield* AuthSession;
            const result = yield* Effect.result(session.restore);
            expect(fixture.sent).toHaveLength(code === "network" ? 3 : 1);
            expect(offlineReads).toBe(code === "network" ? 1 : 0);
            expect(prompts).toBe(0);
            expect(JSON.stringify(result)).not.toContain(secret);
            if (tag === "offline") {
              expect(Result.isSuccess(result)).toBe(true);
              if (Result.isSuccess(result)) {
                expect(result.success).toMatchObject({
                  _tag: "SignedOut",
                  reason: "initial",
                });
              }
              const lockedState = yield* session.currentState;
              expect(lockedState).toMatchObject({
                _tag: "SignedOut",
                reason: "initial",
              });
              expect(lockedState).not.toHaveProperty("reader");
              expect(JSON.stringify([result, lockedState])).not.toContain(
                snapshot.readerId,
              );
              expect(yield* Effect.flip(session.currentScope)).toEqual(
                new SessionRequired({ reason: "signed_out" }),
              );

              expect(yield* Effect.flip(session.unlockOffline)).toEqual(
                new OfflineUnlockRejected({ reason: "failed" }),
              );
              expect(prompts).toBe(1);
              const stillLocked = yield* session.currentState;
              expect(stillLocked).toMatchObject({
                _tag: "SignedOut",
                reason: "initial",
              });
              expect(JSON.stringify(stillLocked)).not.toContain(
                snapshot.readerId,
              );

              approveOwner = true;
              const unlocked = yield* session.unlockOffline;
              expect(unlocked).toMatchObject({
                _tag: "LocallyUnlockedOffline",
                reader: snapshot,
              });
              expect(prompts).toBe(2);
              expect(yield* session.currentState).toEqual(unlocked);
              expect(yield* Effect.flip(session.currentScope)).toEqual(
                new SessionRequired({ reason: "offline_unlock_only" }),
              );
              expect(fixture.sent).toHaveLength(3);
            } else {
              expect(Result.isFailure(result)).toBe(true);
              if (Result.isFailure(result)) {
                expect(result.failure).toMatchObject({ _tag: tag, reason });
              }
            }
          }).pipe(
            Effect.provide(
              makeAuthSessionLayer(config, {
                maxReadRetries: 2,
                retryBaseDelay: 0,
              }),
            ),
            Effect.provideService(PrivateAuthTransport, transport),
            Effect.provideService(DeviceOwnerAuthentication, {
              evaluatePolicy: (request) =>
                Effect.sync(() => {
                  expect(request.policy).toBe("deviceOwnerAuthentication");
                  prompts += 1;
                  return approveOwner;
                }),
            }),
          );
        }
      }),
  );

  it.effect(
    "native cancellation remains interruption without retries or offline reads",
    () =>
      Effect.gen(function* () {
        const config = yield* server;
        const fixture = bridge(async () => {
          throw Object.assign(new Error("synthetic-private-cancellation"), {
            code: "cancelled",
          });
        });
        const native = yield* makeNativeAuthTransport(config).pipe(
          Effect.provideService(Native.Device, device(fixture.native)),
        );
        let offlineReads = 0;
        const fiber = yield* Effect.gen(function* () {
          const session = yield* AuthSession;
          return yield* session.restore;
        }).pipe(
          Effect.provide(
            makeAuthSessionLayer(config, {
              maxReadRetries: 2,
              retryBaseDelay: 0,
            }),
          ),
          Effect.provideService(PrivateAuthTransport, {
            ...native,
            resolveReader: () => Effect.succeedNone,
            readOfflineReader: () => {
              offlineReads += 1;
              return Effect.succeedNone;
            },
            writeOfflineReader: () => Effect.void,
            clearOfflineReader: () => Effect.void,
          }),
          Effect.forkChild,
        );
        const exit = yield* Fiber.await(fiber);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
        expect(fixture.sent).toHaveLength(1);
        expect(offlineReads).toBe(0);
      }),
  );

  it.effect(
    "sends a bounded private body and never exposes native cookies",
    () =>
      Effect.gen(function* () {
        const config = yield* server;
        const fixture = bridge();
        const transport = yield* makeNativeAuthTransport(config).pipe(
          Effect.provideService(Native.Device, device(fixture.native)),
        );
        const handle = sessionHandleFor(config);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const response = yield* transport.send(
              handle,
              HttpClientRequest.post(
                config.authBaseUrl + "/sign-in/email",
              ).pipe(
                HttpClientRequest.bodyJsonUnsafe({
                  email: "synthetic@example.test",
                  password: "synthetic-password",
                }),
                HttpClientRequest.setHeader(
                  "authorization",
                  "synthetic-never-forward",
                ),
              ),
            );
            expect(
              yield* Stream.mkString(Stream.decodeText(response.stream)),
            ).toBe('{"ok":true}');
            expect(response.headers["set-cookie"]).toBeUndefined();
            expect(JSON.stringify(response)).not.toContain(
              "synthetic-password",
            );
            expect(JSON.stringify(response.request)).not.toContain(
              "synthetic-password",
            );
          }),
        );
        expect(fixture.sent).toHaveLength(1);
        expect(fixture.sent[0]).toMatchObject({
          origin: config.serverOrigin,
          handle,
          base: config.authBaseUrl,
          method: "POST",
          body: '{"email":"synthetic@example.test","password":"synthetic-password"}',
        });
        expect(fixture.cancelled).toEqual([fixture.sent[0]?.id]);
        yield* transport.clearCredentials(handle);
        expect(fixture.cleared).toEqual([handle]);
      }),
  );

  it.effect(
    "rejects wrong containers paths methods and unsupported bodies",
    () =>
      Effect.gen(function* () {
        const config = yield* server;
        const fixture = bridge();
        const transport = yield* makeNativeAuthTransport(config).pipe(
          Effect.provideService(Native.Device, device(fixture.native)),
        );
        for (const request of [
          HttpClientRequest.get(config.authBaseUrl + "/sign-in/email"),
          HttpClientRequest.post(config.authBaseUrl + "/get-session"),
          HttpClientRequest.get(
            config.authBaseUrl + "/get-session?secret=synthetic",
          ),
          HttpClientRequest.get(
            "https://other.example.test/api/auth/get-session",
          ),
          HttpClientRequest.get(config.authBaseUrl + "/get-session").pipe(
            HttpClientRequest.setUrlParam("secret", "synthetic"),
          ),
          HttpClientRequest.post(config.authBaseUrl + "/sign-in/email").pipe(
            HttpClientRequest.bodyText("x".repeat(MAX_AUTH_RESPONSE_BYTES + 1)),
          ),
        ]) {
          const outcome = yield* Effect.scoped(
            Effect.result(transport.send(sessionHandleFor(config), request)),
          );
          expect(Result.isFailure(outcome)).toBe(true);
          expect(JSON.stringify(outcome)).not.toContain("secret=synthetic");
        }
        expect(
          Result.isFailure(
            yield* Effect.scoped(
              Effect.result(
                transport.send(
                  SessionHandle.make("synthetic-other-container"),
                  HttpClientRequest.get(config.authBaseUrl + "/get-session"),
                ),
              ),
            ),
          ),
        ).toBe(true);
        expect(fixture.sent).toHaveLength(0);
      }),
  );

  it.effect("rejects malformed oversized or redirected native responses", () =>
    Effect.gen(function* () {
      const config = yield* server;
      for (const wire of [
        { version: 2 },
        {
          version: 1,
          status: 200,
          url: "https://other.example.test/api/auth/get-session",
          headers: {},
          bodyBase64: "",
        },
        {
          version: 1,
          status: 200,
          url: config.authBaseUrl + "/get-session",
          headers: {},
          bodyBase64: "not base64!",
        },
        {
          version: 1,
          status: 200,
          url: config.authBaseUrl + "/get-session",
          headers: {},
          bodyBase64: Buffer.alloc(MAX_AUTH_RESPONSE_BYTES + 1).toString(
            "base64",
          ),
        },
      ]) {
        const fixture = bridge(async () => wire);
        const transport = yield* makeNativeAuthTransport(config).pipe(
          Effect.provideService(Native.Device, device(fixture.native)),
        );
        const result = yield* Effect.scoped(
          Effect.result(
            transport.send(
              sessionHandleFor(config),
              HttpClientRequest.get(config.authBaseUrl + "/get-session"),
            ),
          ),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (
          Result.isFailure(result) &&
          "url" in wire &&
          wire.url === config.authBaseUrl + "/get-session"
        ) {
          expect(result.failure._tag).toBe("Auth.ProtocolError");
        }
        expect(fixture.cancelled).toHaveLength(1);
      }
    }),
  );

  it.effect(
    "awaits native cancellation when the request scope is interrupted",
    () =>
      Effect.gen(function* () {
        const config = yield* server;
        const started = yield* Deferred.make<void>();
        const fixture = bridge(() => {
          Deferred.doneUnsafe(started, Effect.void);
          return new Promise<never>(() => {});
        });
        const transport = yield* makeNativeAuthTransport(config).pipe(
          Effect.provideService(Native.Device, device(fixture.native)),
        );
        const fiber = yield* Effect.scoped(
          transport.send(
            sessionHandleFor(config),
            HttpClientRequest.get(config.authBaseUrl + "/get-session"),
          ),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        expect(fixture.cancelled).toEqual([fixture.sent[0]?.id]);
      }),
  );

  it.effect(
    "fails unavailable runtimes without offering a fake live layer",
    () =>
      Effect.gen(function* () {
        const config = yield* server;
        for (const runtime of [
          device(undefined),
          device(bridge().native, "android"),
        ]) {
          const result = yield* makeNativeAuthTransport(config).pipe(
            Effect.provideService(Native.Device, runtime),
            Effect.result,
          );
          expect(Result.isFailure(result)).toBe(true);
        }
        const fixture = bridge();
        const transport = yield* makeNativeAuthTransport(config).pipe(
          Effect.provideService(Native.Device, device(fixture.native)),
        );
        expect(
          Result.isFailure(
            yield* transport
              .clearCredentials(SessionHandle.make("synthetic-other"))
              .pipe(Effect.result),
          ),
        ).toBe(true);
        expect(fixture.cleared).toHaveLength(0);
      }),
  );
});
