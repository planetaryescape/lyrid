import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Match, Option, Redacted, Ref } from "effect";
import { Router } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import {
  AccountSessionHost,
  AccountSessionHostLive,
  ActiveAccountSummary,
} from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { ServerScreen } from "../src/app/ServerScreen";
import {
  CheckServer,
  SelectServer,
  ServerActivationResult,
} from "../src/app/ServerSelection";
import { NATIVE_AUTH_MODULE_NAME } from "../src/auth/NativeAuthTransport";
import { NativeDeviceOwnerAuthenticationLive } from "../src/auth/NativeDeviceOwnerAuthentication";
import {
  InvalidDiscoveryPayload,
  parseMobileServerConfig,
  UnsupportedServer,
} from "../src/discovery/MobileServerConfig";
import {
  DiscoveryHttpStatusError,
  DiscoveryRedirectRefused,
  DiscoveryTransportError,
  ServerDiscovery,
  type ServerDiscoveryInterface,
} from "../src/discovery/ServerDiscovery";
import {
  DEFAULT_SERVER_ORIGIN,
  parseServerOrigin,
  type ServerOrigin,
} from "../src/discovery/ServerOrigin";
import { emptySavedServerLayer } from "./SavedServerFixture";

const server = (origin: ServerOrigin = DEFAULT_SERVER_ORIGIN) =>
  parseMobileServerConfig(origin, {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: "https://example.convex.cloud",
    convexSiteUrl: "https://example.convex.site",
    capabilities: {
      password: true,
      passkey: false,
      twoFactor: true,
      browserPasskeySignIn: false,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
  }).pipe(Effect.orDie);

function testLayer(
  discover: ServerDiscoveryInterface["discover"],
  options?: { readonly withNativeAuth?: boolean },
) {
  const deviceLayer =
    options?.withNativeAuth === true
      ? Layer.effect(
          Native.Device,
          Effect.map(Native.Device, (base): Native.Device => ({
            os: base.os,
            on: base.on,
            blur: base.blur,
            color: base.color,
            module: (name): unknown => {
              if (name === NATIVE_AUTH_MODULE_NAME) {
                return {
                  sendRequest: () =>
                    Promise.reject(new Error("Unexpected auth request")),
                  cancelRequest: async () => {},
                  clearCredentials: async () => {},
                };
              }
              const fallback: unknown = base.module(name);
              return fallback;
            },
          })),
        ).pipe(Layer.provideMerge(TestDevice.layer("ios")))
      : TestDevice.layer("ios");

  const accountLayer = SelectServer.layer.pipe(
    Layer.provideMerge(AccountSessionHostLive),
    Layer.provide(NativeDeviceOwnerAuthenticationLive),
    Layer.provideMerge(deviceLayer),
  );

  return Layer.mergeAll(
    TestHost.layer(),
    accountLayer,
    emptySavedServerLayer,
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    CheckServer.layer.pipe(
      Layer.provide(
        Layer.succeed(ServerDiscovery, {
          discover,
          discoverDefault: Effect.die("Unexpected default discovery"),
          checkBrowserPasskeyHandoff: () => Effect.die("Unexpected handoff"),
        }),
      ),
    ),
  );
}

it.effect(
  "opens offline and rejects unsafe input without discovery or address logs",
  () =>
    Effect.gen(function* () {
      const play = yield* Play.make(ServerScreen, {});
      yield* play.fire(Locator.testId("use-hosted-server"), "activate", {});
      yield* play
        .expect(Locator.testId("server-status"))
        .toHaveText(/without a server/);
      yield* play.fire(Locator.testId("server-address"), "input", {
        value:
          "https://reader:synthetic-secret@example.com/private?key=synthetic-token",
      });
      yield* play.fire(Locator.testId("check-server"), "activate", {});
      yield* play
        .expect(Locator.testId("server-status"))
        .toHaveText(/without a path, password or query/);
      const log = JSON.stringify(play.root.log());
      expect(log).not.toContain("synthetic-secret");
      expect(log).not.toContain("synthetic-token");
      expect(log).not.toContain("example.com");
    }).pipe(
      Effect.provide(testLayer(() => Effect.die("Must not make a request"))),
      Effect.scoped,
    ),
);

it.effect(
  "checks a canonical entered origin, waits for explicit continuation, and activates without logging endpoints",
  () =>
    Effect.gen(function* () {
      const origins = yield* Ref.make<ReadonlyArray<string>>([]);
      const origin = yield* parseServerOrigin(
        "https://reader.example.com:8443",
      );
      const discovered = yield* server(origin);
      yield* Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const router = yield* Router.Router;
        const play = yield* Play.make(ServerScreen, {});
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: "  HTTPS://READER.EXAMPLE.COM:8443/  ",
        });
        expect(yield* Ref.get(origins)).toEqual([]);
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        expect(yield* Ref.get(origins)).toEqual([origin]);
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(`Server ready: ${origin}.`);
        expect(yield* host.currentBinding).toEqual(Option.none());
        expect(router.location().url).toBe("/");

        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        const binding = yield* host.currentBinding;
        expect(Option.isSome(binding)).toBe(true);
        if (Option.isSome(binding)) {
          expect(Redacted.value(binding.value.serverOrigin)).toBe(origin);
        }
        expect(router.location().url).toBe("/sign-in");
        expect(JSON.stringify(play.root.log())).not.toContain(
          "reader.example.com",
        );
        expect(JSON.stringify(play.root.log())).not.toContain("example.convex");
      }).pipe(
        Effect.provide(
          testLayer(
            (checkedOrigin) =>
              Ref.update(origins, (values) => [...values, checkedOrigin]).pipe(
                Effect.as(discovered),
              ),
            { withNativeAuth: true },
          ),
        ),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "reports an actionable error without navigating when a verified server cannot open native auth storage",
  () =>
    Effect.gen(function* () {
      const localOrigin = yield* parseServerOrigin("http://localhost:3000");
      const discovered = yield* server(localOrigin);
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const play = yield* Play.make(ServerScreen, {});
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: localOrigin,
        });
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(`Server ready: ${localOrigin}.`);
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/requires an HTTPS server/);
        expect(play.root.get(Locator.testId("server-status")).props?.role).toBe(
          "alert",
        );
        expect(router.location().url).toBe("/");
      }).pipe(
        Effect.provide(
          testLayer(() => Effect.succeed(discovered), { withNativeAuth: true }),
        ),
      );
    }).pipe(Effect.scoped),
);

const failures = [
  {
    error: new UnsupportedServer({ reason: "missing_config" }),
    text: /Ask its owner to update/,
  },
  {
    error: new DiscoveryTransportError({ reason: "unsupported_transport" }),
    text: /Install an updated/,
  },
  {
    error: new DiscoveryTransportError({ reason: "network" }),
    text: /Check your connection or address/,
  },
  {
    error: new DiscoveryTransportError({ reason: "timeout" }),
    text: /took too long/,
  },
  {
    error: new DiscoveryRedirectRefused({ status: 302 }),
    text: /final server address/,
  },
  {
    error: new InvalidDiscoveryPayload({ reason: "unsafe_endpoint" }),
    text: /invalid or unsafe/,
  },
  {
    error: new DiscoveryHttpStatusError({ status: 503 }),
    text: /Try again later/,
  },
];

for (const { error, text } of failures) {
  it.effect(
    `offers a working retry after ${error._tag} ${"reason" in error ? error.reason : ""}`,
    () =>
      Effect.gen(function* () {
        const attempts = yield* Ref.make(0);
        const discovered = yield* server();
        yield* Effect.gen(function* () {
          const play = yield* Play.make(ServerScreen, {});
          yield* play.fire(Locator.testId("check-server"), "activate", {});
          yield* play.expect(Locator.testId("server-status")).toHaveText(text);
          expect(
            play.root.get(Locator.testId("check-server")).props?.label,
          ).toBe("Retry");
          expect(yield* Ref.get(attempts)).toBe(1);
          yield* play.fire(Locator.testId("check-server"), "activate", {});
          yield* play
            .expect(Locator.testId("server-status"))
            .toHaveText(/Server ready/);
          expect(yield* Ref.get(attempts)).toBe(2);
        }).pipe(
          Effect.provide(
            testLayer(() =>
              Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
                Effect.flatMap((n) =>
                  n === 0 ? Effect.fail(error) : Effect.succeed(discovered),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );
}

it.effect(
  "interrupts a check on edit and ignores its late completion before checking the replacement",
  () =>
    Effect.gen(function* () {
      const completed = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      const discovered = yield* server();
      const attempts = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const play = yield* Play.make(ServerScreen, {});
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText("Checking server…");
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: "replacement.example.com",
        });
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/without a server/);
        yield* Deferred.succeed(completed, undefined);
        yield* Deferred.await(cancelled);
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/without a server/);
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/Server ready/);
        expect(yield* Ref.get(attempts)).toBe(2);
      }).pipe(
        Effect.provide(
          testLayer(() =>
            Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
              Effect.flatMap((n) =>
                n === 0
                  ? Effect.uninterruptible(Deferred.await(completed)).pipe(
                      Effect.as(discovered),
                      Effect.onInterrupt(() =>
                        Deferred.succeed(cancelled, undefined),
                      ),
                    )
                  : Effect.succeed(discovered),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "cancels pending discovery explicitly and on background without retrying on foreground",
  () =>
    Effect.gen(function* () {
      const cancellations = yield* Ref.make(0);
      const attempts = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const play = yield* Play.make(ServerScreen, {});
        const device = yield* TestDevice.TestDevice;
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play.fire(Locator.testId("cancel-server-check"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/Check cancelled/);
        expect(yield* Ref.get(cancellations)).toBe(1);
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        device.setAppState("background");
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/Check cancelled/);
        device.setAppState("active");
        yield* TestHost.settle;
        expect(yield* Ref.get(cancellations)).toBe(2);
        expect(yield* Ref.get(attempts)).toBe(2);
      }).pipe(
        Effect.provide(
          testLayer(() =>
            Ref.update(attempts, (n) => n + 1).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Ref.update(cancellations, (n) => n + 1)),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "cancels pending server activation on explicit cancel, background, edit, and leave without pushing sign-in, and retries after activation failure",
  () =>
    Effect.gen(function* () {
      const origin = yield* parseServerOrigin("https://reader.example.test");
      const discovered = yield* server(origin);
      const cancellations = yield* Ref.make(0);
      const attempts = yield* Ref.make(0);
      const lateGate = yield* Deferred.make<void>();
      const mode = yield* Ref.make<"hang" | "late" | "fail" | "succeed">(
        "late",
      );

      const activationLayer = Layer.mergeAll(
        TestHost.layer(),
        emptySavedServerLayer,
        TestDevice.layer("ios"),
        AccountSessionHostLive.pipe(
          Layer.provide(NativeDeviceOwnerAuthenticationLive),
        ),
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
        CheckServer.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerDiscovery, {
              discover: () => Effect.succeed(discovered),
              discoverDefault: Effect.die("Unexpected default discovery"),
              checkBrowserPasskeyHandoff: () =>
                Effect.die("Unexpected handoff"),
            }),
          ),
        ),
        SelectServer.toLayer(({ server: selected }) =>
          Effect.gen(function* () {
            yield* Ref.update(attempts, (n) => n + 1);
            const currentMode = yield* Ref.get(mode);
            const account = ActiveAccountSummary.make({
              id: 1,
              serverOrigin: Redacted.make(
                Redacted.value(selected).serverOrigin,
              ),
              isDefaultServer: Redacted.value(selected).isDefaultServer,
            });
            return yield* Match.value(currentMode).pipe(
              Match.when("late", () =>
                Effect.uninterruptible(Deferred.await(lateGate)).pipe(
                  Effect.as(ServerActivationResult.Activated({ account })),
                  Effect.onInterrupt(() =>
                    Ref.update(cancellations, (n) => n + 1),
                  ),
                ),
              ),
              Match.when("hang", () =>
                Effect.never.pipe(
                  Effect.onInterrupt(() =>
                    Ref.update(cancellations, (n) => n + 1),
                  ),
                ),
              ),
              Match.when("fail", () =>
                Effect.succeed(
                  ServerActivationResult.ActivationFailed({
                    reason: "corrupt",
                  }),
                ),
              ),
              Match.when("succeed", () =>
                Effect.succeed(ServerActivationResult.Activated({ account })),
              ),
              Match.exhaustive,
            );
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const device = yield* TestDevice.TestDevice;
        const router = yield* Router.Router;
        const play = yield* Play.make(ServerScreen, {});

        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(`Server ready: ${origin}.`);
        expect(play.root.get(Locator.testId("server-status")).props?.role).toBe(
          "status",
        );

        // 1) Explicit Cancel while Activating shows "Cancel" label and ignores late completion.
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        expect(
          play.root.get(Locator.testId("cancel-server-check")).props?.label,
        ).toBe("Cancel");
        yield* play.fire(Locator.testId("cancel-server-check"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(`Server ready: ${origin}.`);
        yield* Deferred.succeed(lateGate, undefined);
        yield* TestHost.settle;
        expect(router.location().url).toBe("/");
        expect(yield* Ref.get(cancellations)).toBe(1);

        // 2) Backgrounding while Activating interrupts SelectServer and stays on ServerScreen.
        yield* Ref.set(mode, "hang");
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        device.setAppState("background");
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(`Server ready: ${origin}.`);
        device.setAppState("active");
        yield* TestHost.settle;
        expect(router.location().url).toBe("/");
        expect(yield* Ref.get(cancellations)).toBe(2);

        // 3) While Activating, Use hosted server is disabled, and editing address interrupts SelectServer.
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        expect(
          play.root.get(Locator.testId("use-hosted-server")).props?.disabled,
        ).toBe(true);
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: "https://other.example.test",
        });
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/without a server/);
        expect(yield* Ref.get(cancellations)).toBe(3);

        // 4) Leaving interrupts SelectServer.
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        expect(yield* Ref.get(cancellations)).toBe(4);
        expect(router.location().url).toBe("/");

        // 5) Retrying Continue to sign in after ActivationFailed succeeds and pushes /sign-in.
        yield* Ref.set(mode, "fail");
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/secure sign-in storage/);
        expect(play.root.get(Locator.testId("server-status")).props?.role).toBe(
          "alert",
        );
        expect(router.location().url).toBe("/");

        yield* Ref.set(mode, "succeed");
        yield* play.fire(Locator.testId("continue-to-sign-in"), "activate", {});
        expect(router.location().url).toBe("/sign-in");
        expect(yield* Ref.get(attempts)).toBe(6);
      }).pipe(Effect.provide(activationLayer));
    }).pipe(Effect.scoped),
);
