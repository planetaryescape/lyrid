import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, Option, Schema, Struct } from "effect";
import { HttpClientError } from "effect/http";
import {
  AuthStorageError,
  OfflineReaderSnapshot,
  ReaderId,
  SessionHandle,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  AuthSession,
  DeviceOwnerAuthentication,
  makeAuthSessionLayer,
} from "../src/auth/AuthSession";
import { PrivateAuthTransport } from "../src/auth/AuthTransport";
import {
  NATIVE_OFFLINE_READER_MODULE_NAME,
  NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
  NativeOfflineReaderStoreLive,
  OfflineReaderStore,
} from "../src/auth/NativeOfflineReaderStore";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import {
  parseServerOrigin,
  type ServerOrigin,
} from "../src/discovery/ServerOrigin";

const makeServer = (rawOrigin: string) =>
  Effect.gen(function* () {
    const origin = yield* parseServerOrigin(rawOrigin);
    return yield* parseMobileServerConfig(origin, {
      version: 1,
      authBaseUrl: `${origin}/api/auth`,
      convexUrl: "https://fixture-reader.convex.cloud",
      convexSiteUrl: "https://fixture-reader.convex.site",
      capabilities: {
        password: true,
        passkey: true,
        twoFactor: true,
        browserPasskeySignIn: true,
        convexJwt: true,
        mobileProtocolVersions: [1],
      },
    });
  });

const makeSnapshot = (
  serverOrigin: ServerOrigin,
  sessionHandle: SessionHandle,
  overrides: Partial<
    Pick<OfflineReaderSnapshot, "readerId" | "isOwner" | "lastVerifiedAtMs">
  > = {},
): OfflineReaderSnapshot =>
  OfflineReaderSnapshot.make({
    serverOrigin,
    sessionHandle,
    readerId: overrides.readerId ?? ReaderId.make("reader_fixture_1"),
    isOwner: overrides.isOwner ?? true,
    lastVerifiedAtMs: overrides.lastVerifiedAtMs ?? 1_700_000_000_000,
  });

const snapshotPayload = (
  snapshot: OfflineReaderSnapshot,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  serverOrigin: snapshot.serverOrigin,
  sessionHandle: snapshot.sessionHandle,
  readerId: snapshot.readerId,
  isOwner: snapshot.isOwner,
  lastVerifiedAtMs: snapshot.lastVerifiedAtMs,
  ...overrides,
});

function makeFakeNativeModule() {
  const persisted = new Map<string, Record<string, unknown>>();
  let calls = 0;

  return {
    persisted,
    callCount: () => calls,
    module: {
      readOfflineReader: async (sessionHandle: string) => {
        calls += 1;
        const found = persisted.get(sessionHandle);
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
      writeOfflineReader: async (
        sessionHandle: string,
        snapshot: Record<string, unknown>,
      ) => {
        calls += 1;
        persisted.set(sessionHandle, { ...snapshot });
        return {
          version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
          kind: "ok",
        };
      },
      clearOfflineReader: async (sessionHandle: string) => {
        calls += 1;
        persisted.delete(sessionHandle);
        return {
          version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
          kind: "ok",
        };
      },
    },
  };
}

const storeLayer = (module: unknown, os = "ios") =>
  NativeOfflineReaderStoreLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === NATIVE_OFFLINE_READER_MODULE_NAME ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

describe("NativeOfflineReaderStore", () => {
  it.effect(
    "persists, overwrites, isolates per handle, clears exactly, and emits no logs",
    () => {
      const fake = makeFakeNativeModule();
      const logged: Array<unknown> = [];
      const captureLogger = Logger.layer([
        Logger.make((options) => {
          logged.push(options.message);
        }),
      ]);

      return Effect.gen(function* () {
        const store = yield* OfflineReaderStore;
        const serverA = yield* makeServer("https://read.example.org");
        const serverAPort = yield* makeServer("https://read.example.org:8443");
        const serverIpv6 = yield* makeServer("https://[::1]:9443");
        const serverLoopback = yield* makeServer("http://[::1]:3210");
        const handleA = sessionHandleFor(serverA);
        const handleAPort = sessionHandleFor(serverAPort);
        const handleIpv6 = sessionHandleFor(serverIpv6);
        const handleLoopback = sessionHandleFor(serverLoopback);

        expect(yield* store.readOfflineReader(handleA)).toEqual(Option.none());

        const firstA = makeSnapshot(serverA.serverOrigin, handleA, {
          readerId: ReaderId.make("reader_a_1"),
          isOwner: false,
          lastVerifiedAtMs: 0,
        });
        const updatedA = makeSnapshot(serverA.serverOrigin, handleA, {
          readerId: ReaderId.make("reader_a_2"),
          isOwner: true,
          lastVerifiedAtMs: 1_700_000_000_123,
        });
        const snapPort = makeSnapshot(serverAPort.serverOrigin, handleAPort, {
          readerId: ReaderId.make("reader_port"),
        });
        const snapIpv6 = makeSnapshot(serverIpv6.serverOrigin, handleIpv6, {
          readerId: ReaderId.make("reader_ipv6"),
        });
        const snapLoopback = makeSnapshot(
          serverLoopback.serverOrigin,
          handleLoopback,
          { readerId: ReaderId.make("reader_loopback") },
        );

        yield* store.writeOfflineReader(handleA, firstA);
        expect(yield* store.readOfflineReader(handleA)).toEqual(
          Option.some(firstA),
        );

        yield* store.writeOfflineReader(handleA, updatedA);
        yield* store.writeOfflineReader(handleAPort, snapPort);
        yield* store.writeOfflineReader(handleIpv6, snapIpv6);
        yield* store.writeOfflineReader(handleLoopback, snapLoopback);

        expect(yield* store.readOfflineReader(handleA)).toEqual(
          Option.some(updatedA),
        );
        expect(yield* store.readOfflineReader(handleAPort)).toEqual(
          Option.some(snapPort),
        );
        expect(yield* store.readOfflineReader(handleIpv6)).toEqual(
          Option.some(snapIpv6),
        );
        expect(yield* store.readOfflineReader(handleLoopback)).toEqual(
          Option.some(snapLoopback),
        );

        yield* store.clearOfflineReader(handleA);
        yield* store.clearOfflineReader(handleA);

        expect(yield* store.readOfflineReader(handleA)).toEqual(Option.none());
        expect(yield* store.readOfflineReader(handleAPort)).toEqual(
          Option.some(snapPort),
        );
        expect(yield* store.readOfflineReader(handleIpv6)).toEqual(
          Option.some(snapIpv6),
        );
        expect(yield* store.readOfflineReader(handleLoopback)).toEqual(
          Option.some(snapLoopback),
        );
        expect(logged).toEqual([]);
      }).pipe(
        Effect.provide(Layer.merge(storeLayer(fake.module), captureLogger)),
      );
    },
  );

  it.effect(
    "rejects invalid handles, mismatched ownership, and extra fields before native dispatch",
    () => {
      const fake = makeFakeNativeModule();
      return Effect.gen(function* () {
        const store = yield* OfflineReaderStore;
        const serverA = yield* makeServer("https://read.example.org");
        const serverB = yield* makeServer("https://other.example.org");
        const handleA = sessionHandleFor(serverA);
        const handleB = sessionHandleFor(serverB);
        const validA = makeSnapshot(serverA.serverOrigin, handleA);

        const invalidHandles = [
          "https://read.example.org",
          "server:",
          "server:https://read.example.org/",
          "server:https://READ.example.org",
          "server:https://read.example.org:443",
          "server:http://read.example.org",
          "server:http://127.0.0.2:3210",
          "server:https://read.convex.cloud",
          "server:https://read.convex.site",
          "server:https://user@read.example.org",
          "server:https://read.example.org/path",
          "server:../escape",
        ];

        for (const raw of invalidHandles) {
          const badHandle = SessionHandle.make(raw);
          const readErr = yield* Effect.flip(
            store.readOfflineReader(badHandle),
          );
          const writeErr = yield* Effect.flip(
            store.writeOfflineReader(badHandle, validA),
          );
          const clearErr = yield* Effect.flip(
            store.clearOfflineReader(badHandle),
          );
          expect(readErr).toEqual(new AuthStorageError({ reason: "corrupt" }));
          expect(writeErr).toEqual(new AuthStorageError({ reason: "corrupt" }));
          expect(clearErr).toEqual(new AuthStorageError({ reason: "corrupt" }));
          expect(JSON.stringify(readErr)).not.toContain(raw);
        }

        const wrongOrigin = Struct.assign(validA, {
          serverOrigin: serverB.serverOrigin,
        });
        const wrongHandle = Struct.assign(validA, {
          sessionHandle: handleB,
        });
        const withExtraToken: OfflineReaderSnapshot = Object.assign(
          makeSnapshot(serverA.serverOrigin, handleA),
          { token: "synthetic-bearer-secret" },
        );

        for (const bad of [wrongOrigin, wrongHandle, withExtraToken]) {
          const err = yield* Effect.flip(
            store.writeOfflineReader(handleA, bad),
          );
          expect(err).toEqual(new AuthStorageError({ reason: "corrupt" }));
          expect(JSON.stringify(err)).not.toContain("synthetic-bearer-secret");
        }

        expect(fake.callCount()).toBe(0);
      }).pipe(Effect.provide(storeLayer(fake.module)));
    },
  );

  it.effect(
    "maps corrupt, tampered, mismatched, and unavailable native replies without leaking details",
    () =>
      Effect.gen(function* () {
        const serverA = yield* makeServer("https://read.example.org");
        const serverB = yield* makeServer("https://other.example.org");
        const handleA = sessionHandleFor(serverA);
        const handleB = sessionHandleFor(serverB);
        const validA = makeSnapshot(serverA.serverOrigin, handleA);

        const corruptReadReplies: ReadonlyArray<unknown> = [
          null,
          {},
          { version: 2, kind: "none" },
          { version: 1, kind: "none", extra: "secret" },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, { token: "secret-jwt" }),
          },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, {
              serverOrigin: serverB.serverOrigin,
            }),
          },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, { sessionHandle: handleB }),
          },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, { readerId: "" }),
          },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, { isOwner: 1 }),
          },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, { lastVerifiedAtMs: -1 }),
          },
          {
            version: 1,
            kind: "snapshot",
            snapshot: snapshotPayload(validA, { lastVerifiedAtMs: 12.5 }),
          },
          { version: 1, kind: "error", code: "corrupt" },
        ];

        for (const reply of corruptReadReplies) {
          const err = yield* Effect.gen(function* () {
            const store = yield* OfflineReaderStore;
            return yield* Effect.flip(store.readOfflineReader(handleA));
          }).pipe(
            Effect.provide(
              storeLayer({
                readOfflineReader: async () => reply,
                writeOfflineReader: async () => ({ version: 1, kind: "ok" }),
                clearOfflineReader: async () => ({ version: 1, kind: "ok" }),
              }),
            ),
          );
          expect(err).toEqual(new AuthStorageError({ reason: "corrupt" }));
          expect(JSON.stringify(err)).not.toContain("secret-jwt");
        }

        const unavailableErr = yield* Effect.gen(function* () {
          const store = yield* OfflineReaderStore;
          return yield* Effect.flip(store.readOfflineReader(handleA));
        }).pipe(
          Effect.provide(
            storeLayer({
              readOfflineReader: async () => ({
                version: 1,
                kind: "error",
                code: "unavailable",
              }),
              writeOfflineReader: async () => ({ version: 1, kind: "ok" }),
              clearOfflineReader: async () => ({ version: 1, kind: "ok" }),
            }),
          ),
        );
        expect(unavailableErr).toEqual(
          new AuthStorageError({ reason: "unavailable" }),
        );

        const rejectedErr = yield* Effect.gen(function* () {
          const store = yield* OfflineReaderStore;
          const r = yield* Effect.flip(store.readOfflineReader(handleA));
          const w = yield* Effect.flip(
            store.writeOfflineReader(handleA, validA),
          );
          const c = yield* Effect.flip(store.clearOfflineReader(handleA));
          return [r, w, c] as const;
        }).pipe(
          Effect.provide(
            storeLayer({
              readOfflineReader: async () => {
                throw new Error("raw-os-path-/var/mobile/secret");
              },
              writeOfflineReader: async () => {
                throw new Error("raw-os-path-/var/mobile/secret");
              },
              clearOfflineReader: async () => {
                throw new Error("raw-os-path-/var/mobile/secret");
              },
            }),
          ),
        );
        for (const err of rejectedErr) {
          expect(err).toEqual(new AuthStorageError({ reason: "unavailable" }));
          expect(JSON.stringify(err)).not.toContain("/var/mobile");
        }

        for (const code of ["unavailable", "corrupt"] as const) {
          const ackErrors = yield* Effect.gen(function* () {
            const store = yield* OfflineReaderStore;
            const w = yield* Effect.flip(
              store.writeOfflineReader(handleA, validA),
            );
            const c = yield* Effect.flip(store.clearOfflineReader(handleA));
            return [w, c] as const;
          }).pipe(
            Effect.provide(
              storeLayer({
                readOfflineReader: async () => ({ version: 1, kind: "none" }),
                writeOfflineReader: async () => ({
                  version: 1,
                  kind: "error",
                  code,
                }),
                clearOfflineReader: async () => ({
                  version: 1,
                  kind: "error",
                  code,
                }),
              }),
            ),
          );
          expect(ackErrors).toEqual([
            new AuthStorageError({ reason: code }),
            new AuthStorageError({ reason: code }),
          ]);
        }

        const badAckErr = yield* Effect.gen(function* () {
          const store = yield* OfflineReaderStore;
          const w = yield* Effect.flip(
            store.writeOfflineReader(handleA, validA),
          );
          const c = yield* Effect.flip(store.clearOfflineReader(handleA));
          return [w, c] as const;
        }).pipe(
          Effect.provide(
            storeLayer({
              readOfflineReader: async () => ({ version: 1, kind: "none" }),
              writeOfflineReader: async () => ({
                version: 1,
                kind: "ok",
                extra: 1,
              }),
              clearOfflineReader: async () => ({ version: 2, kind: "ok" }),
            }),
          ),
        );
        expect(badAckErr).toEqual([
          new AuthStorageError({ reason: "corrupt" }),
          new AuthStorageError({ reason: "corrupt" }),
        ]);
      }),
  );

  for (const os of ["ios", "android"]) {
    it.effect(`fails closed when native module is absent on ${os}`, () =>
      Effect.gen(function* () {
        const store = yield* OfflineReaderStore;
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const snap = makeSnapshot(server.serverOrigin, handle);
        const expected = new AuthStorageError({ reason: "unavailable" });
        expect(yield* Effect.flip(store.readOfflineReader(handle))).toEqual(
          expected,
        );
        expect(
          yield* Effect.flip(store.writeOfflineReader(handle, snap)),
        ).toEqual(expected);
        expect(yield* Effect.flip(store.clearOfflineReader(handle))).toEqual(
          expected,
        );
      }).pipe(Effect.provide(storeLayer(undefined, os))),
    );
  }

  it.effect.prop(
    "round-trips schema-generated offline reader snapshots through the native boundary",
    [
      Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      Schema.Boolean,
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
      ),
    ],
    ([rawReaderId, isOwner, lastVerifiedAtMs]) => {
      const fake = makeFakeNativeModule();
      return Effect.gen(function* () {
        const store = yield* OfflineReaderStore;
        const server = yield* makeServer("https://read.example.org");
        const handle = sessionHandleFor(server);
        const snap = makeSnapshot(server.serverOrigin, handle, {
          readerId: ReaderId.make(rawReaderId),
          isOwner,
          lastVerifiedAtMs,
        });
        yield* store.writeOfflineReader(handle, snap);
        expect(yield* store.readOfflineReader(handle)).toEqual(
          Option.some(snap),
        );
      }).pipe(Effect.provide(storeLayer(fake.module)));
    },
  );

  it.effect(
    "integrates with AuthSession offline restore, unlockOffline, corrupt handling, and signOut",
    () => {
      const fake = makeFakeNativeModule();
      let prompts = 0;

      return Effect.gen(function* () {
        const server = yield* makeServer("https://read.example.org");
        const otherServer = yield* makeServer("https://other.example.org");
        const handle = sessionHandleFor(server);
        const otherHandle = sessionHandleFor(otherServer);
        const snapshot = makeSnapshot(server.serverOrigin, handle, {
          readerId: ReaderId.make("reader_offline_1"),
          isOwner: true,
          lastVerifiedAtMs: 1_700_000_000_000,
        });
        const otherSnapshot = makeSnapshot(
          otherServer.serverOrigin,
          otherHandle,
          { readerId: ReaderId.make("reader_other") },
        );

        const transportLayer = Layer.effect(
          PrivateAuthTransport,
          Effect.gen(function* () {
            const store = yield* OfflineReaderStore;
            return PrivateAuthTransport.of({
              send: (_handle, request) =>
                Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({
                      request,
                      description: "offline fixture",
                    }),
                  }),
                ),
              clearCredentials: () => Effect.void,
              resolveReader: () => Effect.succeedNone,
              readOfflineReader: store.readOfflineReader,
              writeOfflineReader: store.writeOfflineReader,
              clearOfflineReader: store.clearOfflineReader,
            });
          }),
        );

        const authLayer = makeAuthSessionLayer(server, {
          maxReadRetries: 0,
        }).pipe(
          Layer.provide(transportLayer),
          Layer.provide(storeLayer(fake.module)),
          Layer.provide(
            Layer.succeed(DeviceOwnerAuthentication, {
              evaluatePolicy: () =>
                Effect.sync(() => {
                  prompts += 1;
                  return true;
                }),
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const store = yield* OfflineReaderStore;
          const auth = yield* AuthSession;

          yield* store.writeOfflineReader(handle, snapshot);
          yield* store.writeOfflineReader(otherHandle, otherSnapshot);

          expect(yield* auth.restore).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
          });
          expect(prompts).toBe(0);

          const unlocked = yield* auth.unlockOffline;
          expect(unlocked).toMatchObject({
            _tag: "LocallyUnlockedOffline",
            reader: snapshot,
          });
          expect(prompts).toBe(1);

          expect((yield* auth.signOut).remoteRevocation).toBe(
            "offline_local_cleared",
          );
          expect(yield* store.readOfflineReader(handle)).toEqual(Option.none());
          expect(yield* store.readOfflineReader(otherHandle)).toEqual(
            Option.some(otherSnapshot),
          );

          fake.persisted.set(
            handle,
            snapshotPayload(snapshot, {
              serverOrigin: otherServer.serverOrigin,
            }),
          );
          expect(yield* Effect.flip(auth.restore)).toEqual(
            new AuthStorageError({ reason: "corrupt" }),
          );
          expect(yield* Effect.flip(auth.unlockOffline)).toEqual(
            new AuthStorageError({ reason: "corrupt" }),
          );
          expect(prompts).toBe(1);
        }).pipe(
          Effect.provide(Layer.merge(authLayer, storeLayer(fake.module))),
        );
      });
    },
  );
});
