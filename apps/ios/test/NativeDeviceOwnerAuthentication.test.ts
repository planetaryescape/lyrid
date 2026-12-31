import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Scope,
} from "effect";
import {
  OfflineReaderSnapshot,
  OfflineUnlockRejected,
  ReaderId,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import {
  AuthSession,
  DeviceOwnerAuthentication,
  makeAuthSessionLayer,
} from "../src/auth/AuthSession";
import {
  PrivateAuthTransport,
  type PrivateAuthTransportInterface,
} from "../src/auth/AuthTransport";
import {
  NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME,
  NativeDeviceOwnerAuthenticationLive,
} from "../src/auth/NativeDeviceOwnerAuthentication";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseEnteredServerOrigin } from "../src/discovery/ServerOrigin";

const DEFAULT_REQUEST = {
  policy: "deviceOwnerAuthentication",
  localizedReason: "Read your account downloads offline",
} as const;

const nativeAuthLayer = (module: unknown, os = "ios") =>
  NativeDeviceOwnerAuthenticationLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

describe("native device-owner authentication", () => {
  it.effect(
    "forwards deviceOwnerAuthentication policy and reason and returns true on approval",
    () => {
      const seen: Array<{
        readonly requestId: string;
        readonly policy: string;
        readonly localizedReason: string;
      }> = [];
      return Effect.gen(function* () {
        const auth = yield* DeviceOwnerAuthentication;
        const approved = yield* auth.evaluatePolicy(DEFAULT_REQUEST);
        expect(approved).toBe(true);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.requestId).not.toBe("");
        expect(seen[0]?.policy).toBe("deviceOwnerAuthentication");
        expect(seen[0]?.localizedReason).toBe(DEFAULT_REQUEST.localizedReason);
      }).pipe(
        Effect.provide(
          nativeAuthLayer({
            async evaluatePolicy(
              requestId: string,
              policy: string,
              localizedReason: string,
            ) {
              seen.push({ requestId, policy, localizedReason });
              return { kind: "approved" };
            },
            cancelRequest() {},
          }),
        ),
      );
    },
  );

  for (const reason of [
    "cancelled",
    "unavailable",
    "failed",
    "in_progress",
  ] as const) {
    it.effect(`maps native rejection reason ${reason}`, () =>
      Effect.gen(function* () {
        const auth = yield* DeviceOwnerAuthentication;
        const error = yield* Effect.flip(auth.evaluatePolicy(DEFAULT_REQUEST));
        expect(error).toEqual(new OfflineUnlockRejected({ reason }));
      }).pipe(
        Effect.provide(
          nativeAuthLayer({
            evaluatePolicy: async () => ({ kind: "rejected", reason }),
            cancelRequest() {},
          }),
        ),
      ),
    );
  }

  it.effect(
    "fails closed on malformed replies, rejected promises, and synchronous throws without leaking text",
    () =>
      Effect.gen(function* () {
        for (const malformed of [
          null,
          { kind: "unknown" },
          { kind: "rejected", reason: "unexpected_reason" },
        ]) {
          const error = yield* Effect.gen(function* () {
            const auth = yield* DeviceOwnerAuthentication;
            return yield* Effect.flip(auth.evaluatePolicy(DEFAULT_REQUEST));
          }).pipe(
            Effect.provide(
              nativeAuthLayer({
                evaluatePolicy: async () => malformed,
                cancelRequest() {},
              }),
            ),
          );
          expect(error).toEqual(
            new OfflineUnlockRejected({ reason: "failed" }),
          );
        }

        for (const mode of ["reject", "throw"] as const) {
          const error = yield* Effect.gen(function* () {
            const auth = yield* DeviceOwnerAuthentication;
            return yield* Effect.flip(auth.evaluatePolicy(DEFAULT_REQUEST));
          }).pipe(
            Effect.provide(
              nativeAuthLayer({
                evaluatePolicy() {
                  if (mode === "throw") {
                    throw new Error("private-sync-failure");
                  }
                  return Promise.reject(new Error("private-async-failure"));
                },
                cancelRequest() {},
              }),
            ),
          );
          expect(error).toEqual(
            new OfflineUnlockRejected({ reason: "failed" }),
          );
          expect(JSON.stringify(error)).not.toContain("private-");
        }
      }),
  );

  for (const scenario of [
    { label: "missing module on ios", os: "ios", module: undefined },
    {
      label: "incomplete module on ios",
      os: "ios",
      module: { evaluatePolicy: async () => ({ kind: "approved" }) },
    },
    {
      label: "android runtime",
      os: "android",
      module: {
        evaluatePolicy: async () => ({ kind: "approved" }),
        cancelRequest() {},
      },
    },
  ]) {
    it.effect(`fails closed as unavailable for ${scenario.label}`, () =>
      Effect.gen(function* () {
        const auth = yield* DeviceOwnerAuthentication;
        const error = yield* Effect.flip(auth.evaluatePolicy(DEFAULT_REQUEST));
        expect(error).toEqual(
          new OfflineUnlockRejected({ reason: "unavailable" }),
        );
      }).pipe(Effect.provide(nativeAuthLayer(scenario.module, scenario.os))),
    );
  }

  it.effect(
    "cancels the native request on caller interruption and ignores late approval",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<string>();
        const cancelled: Array<string> = [];
        let resolveLate: ((value: unknown) => void) | undefined;

        yield* Effect.gen(function* () {
          const auth = yield* DeviceOwnerAuthentication;
          const fiber = yield* Effect.forkScoped(
            auth.evaluatePolicy(DEFAULT_REQUEST),
          );
          const requestId = yield* Deferred.await(started);
          yield* Fiber.interrupt(fiber);
          const exit = yield* Fiber.await(fiber);
          expect(Exit.isFailure(exit)).toBe(true);
          expect(cancelled).toEqual([requestId]);

          // Deliver a late native approval after interruption.
          resolveLate?.({ kind: "approved" });
          yield* Effect.yieldNow;
        }).pipe(
          Effect.provide(
            nativeAuthLayer({
              evaluatePolicy(requestId: string) {
                Deferred.doneUnsafe(started, Effect.succeed(requestId));
                return new Promise<unknown>((resolve) => {
                  resolveLate = resolve;
                });
              },
              cancelRequest(requestId: string) {
                cancelled.push(requestId);
              },
            }),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "cancels pending evaluations on layer teardown and refuses later calls",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<string>();
        const cancelled: Array<string> = [];
        let resolveLate: ((value: unknown) => void) | undefined;

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          nativeAuthLayer({
            evaluatePolicy(requestId: string) {
              Deferred.doneUnsafe(started, Effect.succeed(requestId));
              return new Promise<unknown>((resolve) => {
                resolveLate = resolve;
              });
            },
            cancelRequest(requestId: string) {
              cancelled.push(requestId);
            },
          }),
          scope,
        );
        const auth = Context.get(context, DeviceOwnerAuthentication);

        const pending = yield* Effect.forkScoped(
          Effect.flip(auth.evaluatePolicy(DEFAULT_REQUEST)),
        );
        const requestId = yield* Deferred.await(started);

        yield* Scope.close(scope, Exit.void);
        expect(cancelled).toEqual([requestId]);
        expect(yield* Fiber.join(pending)).toEqual(
          new OfflineUnlockRejected({ reason: "cancelled" }),
        );

        resolveLate?.({ kind: "approved" });
        yield* Effect.yieldNow;

        expect(
          yield* Effect.flip(auth.evaluatePolicy(DEFAULT_REQUEST)),
        ).toEqual(new OfflineUnlockRejected({ reason: "unavailable" }));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "integrates with AuthSession.unlockOffline and ignores late approval after interruption",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseEnteredServerOrigin(
          "https://read.example.org",
        );
        const server = yield* parseMobileServerConfig(origin, {
          version: 1,
          authBaseUrl: `${origin}/api/auth`,
          convexUrl: "https://convex.example.org",
          convexSiteUrl: "https://convex.example.org",
          capabilities: {
            password: true,
            passkey: true,
            twoFactor: true,
            browserPasskeySignIn: false,
            convexJwt: true,
            mobileProtocolVersions: [1],
          },
        });
        const handle = sessionHandleFor(server);
        const snapshot = OfflineReaderSnapshot.make(
          {
            serverOrigin: server.serverOrigin,
            sessionHandle: handle,
            readerId: ReaderId.make("reader-1"),
            isOwner: true,
            lastVerifiedAtMs: 1_700_000_000_000,
          },
          { disableChecks: true },
        );

        const transport: PrivateAuthTransportInterface = {
          send: () => Effect.die("unexpected network call"),
          clearCredentials: () => Effect.void,
          resolveReader: () => Effect.die("unexpected reader resolution"),
          readOfflineReader: (requestedHandle) =>
            Effect.succeed(
              requestedHandle === handle
                ? Option.some(snapshot)
                : Option.none(),
            ),
          writeOfflineReader: () => Effect.void,
          clearOfflineReader: () => Effect.void,
        };
        const privateTransport = Layer.succeed(PrivateAuthTransport, transport);

        const firstStarted = yield* Deferred.make<string>();
        const cancelled: Array<string> = [];
        let resolveFirst: ((value: unknown) => void) | undefined;
        let attempt = 0;

        const nativeModule = {
          evaluatePolicy(
            requestId: string,
            policy: string,
            localizedReason: string,
          ) {
            expect(policy).toBe("deviceOwnerAuthentication");
            expect(localizedReason).toBe(DEFAULT_REQUEST.localizedReason);
            attempt += 1;
            if (attempt === 1) {
              Deferred.doneUnsafe(firstStarted, Effect.succeed(requestId));
              return new Promise<unknown>((resolve) => {
                resolveFirst = resolve;
              });
            }
            return Promise.resolve({ kind: "approved" });
          },
          cancelRequest(requestId: string) {
            cancelled.push(requestId);
          },
        };

        const authLayer = makeAuthSessionLayer(server).pipe(
          Layer.provide(privateTransport),
          Layer.provide(nativeAuthLayer(nativeModule)),
        );

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const pending = yield* Effect.forkScoped(auth.unlockOffline);
          const firstId = yield* Deferred.await(firstStarted);
          yield* Fiber.interrupt(pending);

          expect(cancelled).toEqual([firstId]);
          resolveFirst?.({ kind: "approved" });
          yield* Effect.yieldNow;

          expect(yield* auth.currentState).toMatchObject({
            _tag: "SignedOut",
            reason: "initial",
          });

          const unlocked = yield* auth.unlockOffline;
          expect(unlocked._tag).toBe("LocallyUnlockedOffline");
          expect(unlocked.reader).toEqual(snapshot);
        }).pipe(Effect.provide(authLayer));
      }).pipe(Effect.scoped),
  );
});
