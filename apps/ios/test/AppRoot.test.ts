import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { Router, RouterStack } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import {
  AccountSessionHost,
  AccountSessionHostLive,
} from "../src/app/AccountSessionHost";
import { AppRoot, Message } from "../src/app/AppRoot";
import { Downloads, type DownloadListing } from "../src/downloads/Downloads";
import { DocumentUpload, UploadStage } from "../src/library/DocumentUpload";
import { AppRoute } from "../src/app/Routes";
import { CheckServer, SelectServer } from "../src/app/ServerSelection";
import { AuthScopeChanged } from "../src/auth/AuthModels";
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
import {
  ServerDiscovery,
  type ServerDiscoveryInterface,
} from "../src/discovery/ServerDiscovery";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import { NATIVE_IDENTITY_MODULE_NAME } from "../src/identity/NativeIdentityTransport";
import {
  desk,
  noServerAccountLayer,
  accountMenu,
  openServer,
} from "./AccountApiFixture";
import { emptyGuestHostLayer } from "./GuestHostFixture";
import { emptySavedServerLayer } from "./SavedServerFixture";

const SYNTHETIC_EMAIL = "reader@example.test";
const SYNTHETIC_PASSWORD = "synthetic-app-root-password-1234";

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

function makeAppTestPlatform(options?: {
  readonly discover?: ServerDiscoveryInterface["discover"];
  readonly initialURL?: string;
  readonly twoFactorOrigins?: ReadonlySet<string>;
  readonly onAuthSend?: (record: {
    readonly id: string;
    readonly origin: string;
    readonly url: string;
  }) => Promise<unknown> | undefined;
}) {
  const events: Array<string> = [];
  const authRequests: Array<{ readonly origin: string; readonly url: string }> =
    [];
  const clearedHandles: Array<string> = [];
  const servers = new Map<
    string,
    { readonly server: DiscoveredServer; readonly label: string }
  >();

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

  const baseDeviceLayer =
    options?.initialURL === undefined
      ? TestDevice.layer("ios")
      : Layer.tap(TestDevice.layer("ios"), (context) =>
          Effect.sync(() => {
            Context.get(context, TestDevice.TestDevice).setInitialURL(
              options.initialURL,
            );
          }),
        );

  const deviceLayer = Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device => ({
      os: base.os,
      on: base.on,
      blur: base.blur,
      color: base.color,
      module: (name): unknown => {
        if (name === NATIVE_AUTH_MODULE_NAME) {
          events.push(`module:${name}`);
          return {
            async sendRequest(
              id: string,
              origin: string,
              _handle: string,
              _base: string,
              url: string,
            ) {
              authRequests.push({ origin, url });
              const custom = options?.onAuthSend?.({ id, origin, url });
              if (custom !== undefined) return custom;
              const entry = servers.get(origin);
              if (entry === undefined) {
                return jsonReply(url, 500, { error: "unknown_server" });
              }
              if (url.endsWith("/sign-in/email")) {
                if (options?.twoFactorOrigins?.has(origin)) {
                  return jsonReply(url, 200, { twoFactorRedirect: true });
                }
                return jsonReply(url, 200, {
                  token: `session-cookie-${entry.label}`,
                  user: {
                    id: `user-${entry.label}`,
                    email: SYNTHETIC_EMAIL,
                    name: "Synthetic Reader",
                  },
                });
              }
              if (url.endsWith("/two-factor/verify-backup-code")) {
                return jsonReply(url, 200, {
                  token: `session-cookie-${entry.label}`,
                  user: {
                    id: `user-${entry.label}`,
                    email: SYNTHETIC_EMAIL,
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
                    email: SYNTHETIC_EMAIL,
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
              clearedHandles.push(handle);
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
                          email: SYNTHETIC_EMAIL,
                          name: "Synthetic Reader",
                        }
                      : `reader-${match.label}`,
                }),
              };
            },
            cancelRequest() {},
          };
        }
        if (name === NATIVE_OFFLINE_READER_MODULE_NAME) {
          return {
            async readOfflineReader() {
              return {
                version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                kind: "none",
              };
            },
            async writeOfflineReader() {
              return {
                version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                kind: "ok",
              };
            },
            async clearOfflineReader() {
              return {
                version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                kind: "ok",
              };
            },
          };
        }
        if (name === NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME) {
          return {
            async evaluatePolicy() {
              return { kind: "approved" };
            },
            cancelRequest() {},
          };
        }
        const fallback: unknown = base.module(name);
        return fallback;
      },
    })),
  ).pipe(Layer.provideMerge(baseDeviceLayer));

  const accountLayer = SelectServer.layer.pipe(
    Layer.provideMerge(AccountSessionHostLive),
    Layer.provide(NativeDeviceOwnerAuthenticationLive),
  );

  const discovery =
    options?.discover ??
    ((origin) => {
      const match = servers.get(origin);
      return match === undefined
        ? Effect.die(`Unexpected discovery for ${origin}`)
        : Effect.succeed(match.server);
    });

  const layer = Layer.mergeAll(
    TestHost.layer(),
    noServerAccountLayer,
    emptyGuestHostLayer,
    emptySavedServerLayer,
    accountLayer,
    CheckServer.layer.pipe(
      Layer.provide(
        Layer.succeed(ServerDiscovery, {
          discover: discovery,
          discoverDefault: Effect.die("Unexpected default discovery"),
          checkBrowserPasskeyHandoff: () => Effect.die("Unexpected handoff"),
        }),
      ),
    ),
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
  ).pipe(Layer.provideMerge(deviceLayer));

  return { events, authRequests, clearedHandles, register, layer };
}

it.effect(
  "navigates guest screens from the desk without creating an account scope",
  () =>
    Effect.gen(function* () {
      const platform = makeAppTestPlatform({
        discover: () => Effect.die("Unexpected discovery"),
      });
      yield* Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const router = yield* Router.Router;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.expect(desk).toExist();
        yield* router.navigate("/build");
        yield* play
          .expect(Locator.text("Effect UI · Fabric · Hermes"))
          .toExist();
        yield* play.fire(Locator.testId("back-to-runtime"), "activate", {});
        yield* play.expect(desk).toExist();
        yield* play.fire(openServer, "press");
        yield* play.expect(Locator.text("Choose a server")).toExist();
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.expect(desk).toExist();
        expect(yield* host.currentBinding).toEqual(Option.none());
        expect(platform.events).toEqual([]);
      }).pipe(Effect.provide(platform.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "leaving server selection cancels its check and does not restart it on return",
  () =>
    Effect.gen(function* () {
      const cancellations = yield* Ref.make(0);
      const accountLayer = SelectServer.layer.pipe(
        Layer.provideMerge(AccountSessionHostLive),
        Layer.provide(NativeDeviceOwnerAuthenticationLive),
        Layer.provideMerge(TestDevice.layer("ios")),
      );
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(openServer, "press");
        yield* play.fire(Locator.testId("check-server"), "press");
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText("Checking server…");
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.expect(desk).toExist();
        expect(yield* Ref.get(cancellations)).toBe(1);
        yield* play.fire(openServer, "press");
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/without a server/);
        expect(yield* Ref.get(cancellations)).toBe(1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            noServerAccountLayer,
            emptyGuestHostLayer,
            emptySavedServerLayer,
            accountLayer,
            NativeRouter.layer({
              routes: AppRoute,
              prefixes: ["lyrid-effect://"],
            }),
            CheckServer.toLayer(() =>
              Effect.never.pipe(
                Effect.onInterrupt(() =>
                  Ref.update(cancellations, (n) => n + 1),
                ),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "wires verified server selection into SignInScreen and preserves the authenticated session across guest navigation",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_700_000_000_000);
      const serverA = yield* makeServer("https://reader-a.example.test");
      const platform = makeAppTestPlatform();
      platform.register(serverA, "a");

      yield* Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const router = yield* Router.Router;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);

        yield* play.fire(openServer, "press");
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: serverA.serverOrigin,
        });
        yield* play.fire(Locator.testId("check-server"), "press");
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText("Server ready.");
        expect(platform.authRequests).toEqual([]);

        yield* play.fire(Locator.testId("continue-to-sign-in"), "press");
        expect(router.location().url).toBe("/sign-in");
        yield* play
          .expect(Locator.testId("sign-in-server"))
          .toHaveText(`${serverA.serverOrigin}`);
        expect(platform.authRequests).toEqual([]);

        yield* play.fire(Locator.testId("sign-in-email"), "input", {
          value: SYNTHETIC_EMAIL,
        });
        yield* play.fire(Locator.testId("sign-in-password"), "input", {
          value: SYNTHETIC_PASSWORD,
        });
        yield* play.fire(Locator.testId("sign-in-submit"), "press");
        yield* play
          .expect(Locator.testId("sign-in-status"))
          .toHaveText("Signed in.");

        const binding = yield* host.currentBinding;
        expect(Option.isSome(binding)).toBe(true);
        const bindingId = Option.isSome(binding) ? binding.value.id : -1;
        const session = yield* host.sessionFor(bindingId);
        expect((yield* session.currentState)._tag).toBe("Authenticated");

        // Navigate back to the desk and through Build while keeping the authenticated session alive.
        yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
        yield* router.navigate("/build");
        yield* play
          .expect(Locator.text("Effect UI · Fabric · Hermes"))
          .toExist();
        yield* play.fire(Locator.testId("back-to-runtime"), "activate", {});
        yield* play.expect(desk).toExist();
        expect((yield* session.currentState)._tag).toBe("Authenticated");

        // Returning to sign-in reuses the same authenticated AuthSession without submitting credentials.
        const requestsBeforeReopen = platform.authRequests.length;
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play
          .expect(Locator.testId("guest-library-empty-title"))
          .toHaveText("A place to read");
        yield* play.fire(Locator.testId("guest-library-back"), "activate", {});
        expect(yield* host.sessionFor(bindingId)).toBe(session);
        yield* play.fire(openServer, "press");
        yield* play
          .expect(Locator.testId("active-server"))
          .toHaveText(`Current server: ${serverA.serverOrigin}`);
        yield* play.fire(Locator.testId("open-current-sign-in"), "press");
        yield* play
          .expect(Locator.testId("sign-in-status"))
          .toHaveText("Signed in.");
        expect(platform.authRequests.length).toBe(requestsBeforeReopen);

        const serializedLog = JSON.stringify(play.root.log());
        expect(serializedLog).not.toContain(SYNTHETIC_EMAIL);
        expect(serializedLog).not.toContain(SYNTHETIC_PASSWORD);
        expect(serializedLog).not.toContain("reader-a.example.test");
        expect(serializedLog).not.toContain("synthetic-a.convex");
      }).pipe(Effect.provide(platform.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "closes the old server scope before switching servers and binds SignInScreen to the replacement AuthSession",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_700_000_000_000);
      const serverA = yield* makeServer(
        "https://reader-a.example.test",
        "https://synthetic-a.convex",
      );
      const serverB = yield* makeServer(
        "https://reader-b.example.test",
        "https://synthetic-b.convex",
      );
      const stalledRequest = yield* Deferred.make<string>();
      let stallServerARestore = false;

      const platform = makeAppTestPlatform({
        onAuthSend: ({ id, origin, url }) => {
          if (
            stallServerARestore &&
            origin === serverA.serverOrigin &&
            url.endsWith("/get-session")
          ) {
            stallServerARestore = false;
            Deferred.doneUnsafe(stalledRequest, Exit.succeed(id));
            return new Promise<never>(() => {});
          }
          return undefined;
        },
      });
      platform.register(serverA, "a");
      platform.register(serverB, "b");

      yield* Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);

        yield* play.fire(openServer, "press");
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: serverA.serverOrigin,
        });
        yield* play.fire(Locator.testId("check-server"), "press");
        yield* play.fire(Locator.testId("continue-to-sign-in"), "press");
        yield* play
          .expect(Locator.testId("sign-in-server"))
          .toHaveText(`${serverA.serverOrigin}`);

        const firstBinding = yield* host.currentBinding;
        expect(Option.isSome(firstBinding)).toBe(true);
        const sessionA = yield* host.sessionFor(
          Option.isSome(firstBinding) ? firstBinding.value.id : -1,
        );

        // Leave SignInScreen back to the desk, reopen ServerScreen, start an in-flight call on Server A, then switch to Server B.
        yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
        yield* play.fire(openServer, "press");
        stallServerARestore = true;
        const restoreFiber = yield* sessionA.restore.pipe(Effect.forkChild);
        const stalledId = yield* Deferred.await(stalledRequest);

        yield* play.fire(Locator.testId("server-address"), "input", {
          value: serverB.serverOrigin,
        });
        yield* play.fire(Locator.testId("check-server"), "press");
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText("Server ready.");
        // Merely checking Server B must not close Server A yet.
        expect(platform.events).not.toContain(`cancelAuth:${stalledId}`);

        const eventsBeforeSwitch = platform.events.length;
        yield* play.fire(Locator.testId("continue-to-sign-in"), "press");

        const switchEvents = platform.events.slice(eventsBeforeSwitch);
        const cancelIdx = switchEvents.indexOf(`cancelAuth:${stalledId}`);
        const nextModuleIdx = switchEvents.indexOf(
          `module:${NATIVE_AUTH_MODULE_NAME}`,
        );
        expect(cancelIdx).toBeGreaterThanOrEqual(0);
        expect(nextModuleIdx).toBeGreaterThan(cancelIdx);

        const restoreExit = yield* Fiber.await(restoreFiber);
        expect(
          Exit.isFailure(restoreExit) &&
            Cause.hasInterruptsOnly(restoreExit.cause),
        ).toBe(true);
        expect(yield* Effect.flip(sessionA.restore)).toEqual(
          new AuthScopeChanged({ reason: "epoch_stale" }),
        );

        yield* play
          .expect(Locator.testId("sign-in-server"))
          .toHaveText(`${serverB.serverOrigin}`);
        yield* play.fire(Locator.testId("sign-in-email"), "input", {
          value: SYNTHETIC_EMAIL,
        });
        yield* play.fire(Locator.testId("sign-in-password"), "input", {
          value: SYNTHETIC_PASSWORD,
        });
        yield* play.fire(Locator.testId("sign-in-submit"), "press");
        yield* play
          .expect(Locator.testId("sign-in-status"))
          .toHaveText("Signed in.");
        expect(
          platform.authRequests
            .slice(-3)
            .every((request) => request.origin === serverB.serverOrigin),
        ).toBe(true);
      }).pipe(Effect.provide(platform.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "shows a safe server-selection prompt without creating fake sessions when /sign-in opens before a server is selected",
  () =>
    Effect.gen(function* () {
      const platform = makeAppTestPlatform({
        discover: () => Effect.die("Unexpected discovery"),
      });
      yield* Effect.gen(function* () {
        const device = yield* TestDevice.TestDevice;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);

        device.receiveURL("lyrid-effect://sign-in");
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("sign-in-unavailable-heading"))
          .toHaveText("Choose a server first");
        expect(platform.events).toEqual([]);

        yield* play.fire(Locator.testId("sign-in-choose-server"), "press");
        yield* play.expect(Locator.text("Choose a server")).toExist();
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.expect(desk).toExist();
      }).pipe(Effect.provide(platform.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "routes Back and Back to runtime cleanly to the desk after a cold deep-link launch to /sign-in",
  () =>
    Effect.gen(function* () {
      const firstPlatform = makeAppTestPlatform({
        initialURL: "lyrid-effect://sign-in",
        discover: () => Effect.die("Unexpected discovery"),
      });
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play
          .expect(Locator.testId("sign-in-unavailable-heading"))
          .toHaveText("Choose a server first");
        expect(firstPlatform.events).toEqual([]);
        yield* play.fire(
          Locator.testId("sign-in-unavailable-back"),
          "activate",
          {},
        );
        yield* play.expect(desk).toExist();
      }).pipe(Effect.provide(firstPlatform.layer));

      const secondPlatform = makeAppTestPlatform({
        initialURL: "lyrid-effect://sign-in",
        discover: () => Effect.die("Unexpected discovery"),
      });
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play
          .expect(Locator.testId("sign-in-unavailable-heading"))
          .toHaveText("Choose a server first");
        yield* play.fire(Locator.testId("sign-in-choose-server"), "press");
        yield* play.expect(Locator.text("Choose a server")).toExist();
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.expect(desk).toExist();
      }).pipe(Effect.provide(secondPlatform.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "cancels idle two-factor challenges on Back to sign in and Back through SignInRoute using the same AuthSession",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_700_000_000_000);
      const serverA = yield* makeServer("https://reader-mfa.example.test");
      const platform = makeAppTestPlatform({
        twoFactorOrigins: new Set([serverA.serverOrigin]),
      });
      platform.register(serverA, "mfa");

      yield* Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);

        yield* play.fire(openServer, "press");
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: serverA.serverOrigin,
        });
        yield* play.fire(Locator.testId("check-server"), "press");
        yield* play.fire(Locator.testId("continue-to-sign-in"), "press");

        const binding = yield* host.currentBinding;
        expect(Option.isSome(binding)).toBe(true);
        const session = yield* host.sessionFor(
          Option.isSome(binding) ? binding.value.id : -1,
        );

        // 1) Idle 2FA -> "Back to sign in" uses CancelTwoFactor on the same AuthSession,
        // clears credentials locally without /sign-out, and keeps SignInScreen mounted.
        yield* play.fire(Locator.testId("sign-in-email"), "input", {
          value: SYNTHETIC_EMAIL,
        });
        yield* play.fire(Locator.testId("sign-in-password"), "input", {
          value: SYNTHETIC_PASSWORD,
        });
        yield* play.fire(Locator.testId("sign-in-submit"), "press");
        yield* play
          .expect(Locator.testId("sign-in-heading"))
          .toHaveText("One more check");
        expect((yield* session.currentState)._tag).toBe("Authenticating");

        yield* play.fire(Locator.testId("sign-in-back-to-password"), "press");
        yield* play
          .expect(Locator.testId("sign-in-heading"))
          .toHaveText("Your reading desk");
        expect((yield* session.currentState)._tag).toBe("SignedOut");
        expect(platform.clearedHandles).toHaveLength(1);
        expect(
          platform.authRequests.some((r) => r.url.endsWith("/sign-out")),
        ).toBe(false);

        // 2) Idle 2FA -> "Back" (Leave) also cancels locally without /sign-out and returns to the desk.
        yield* play.fire(Locator.testId("sign-in-email"), "input", {
          value: SYNTHETIC_EMAIL,
        });
        yield* play.fire(Locator.testId("sign-in-password"), "input", {
          value: SYNTHETIC_PASSWORD,
        });
        yield* play.fire(Locator.testId("sign-in-submit"), "press");
        yield* play
          .expect(Locator.testId("sign-in-heading"))
          .toHaveText("One more check");

        yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
        yield* play.expect(desk).toExist();
        expect((yield* session.currentState)._tag).toBe("SignedOut");
        expect(platform.clearedHandles).toHaveLength(2);
        expect(
          platform.authRequests.some((r) => r.url.endsWith("/sign-out")),
        ).toBe(false);

        // 3) Re-opening sign-in and completing with a recovery code still succeeds.
        yield* play.fire(openServer, "press");
        yield* play.fire(Locator.testId("open-current-sign-in"), "press");
        yield* play.fire(Locator.testId("sign-in-email"), "input", {
          value: SYNTHETIC_EMAIL,
        });
        yield* play.fire(Locator.testId("sign-in-password"), "input", {
          value: SYNTHETIC_PASSWORD,
        });
        yield* play.fire(Locator.testId("sign-in-submit"), "press");
        yield* play
          .expect(Locator.testId("sign-in-heading"))
          .toHaveText("One more check");
        yield* play.fire(Locator.testId("sign-in-use-recovery"), "press");
        yield* play.fire(Locator.testId("sign-in-code"), "input", {
          value: "SYNTH-RECOV-7777",
        });
        yield* play.fire(Locator.testId("sign-in-submit"), "press");
        yield* play
          .expect(Locator.testId("sign-in-status"))
          .toHaveText("Signed in.");
        expect((yield* session.currentState)._tag).toBe("Authenticated");
      }).pipe(Effect.provide(platform.layer));
    }).pipe(Effect.scoped),
);

const margin = (saved: Array<unknown>): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: Effect.void,
  origin: Effect.succeed("https://server.example.test"),
  query: (path, args, result) =>
    Effect.sync(() => {
      if (path.endsWith(":listByArticle")) saved.push(args.unitIndex);
    }).pipe(Effect.andThen(Schema.decodeEffect(result)([])), Effect.orDie),
  mutation: (_path, args, result) =>
    Effect.sync(() => saved.push(args.unitIndex)).pipe(
      Effect.andThen(Schema.decodeEffect(result)("note")),
      Effect.orDie,
    ),
  action: () => Effect.die("Unexpected action"),
});

it.effect("keeps a chapter's margin to that chapter", () => {
  const units: Array<unknown> = [];
  const platform = makeAppTestPlatform({
    initialURL: "lyrid-effect://article/book/margin?unit=3",
  });
  return Effect.gen(function* () {
    const play = yield* Play.make(AppRoot, yield* RouterStack.props(AppRoute));
    yield* TestHost.settle;
    yield* play.fire(Locator.testId("bar-trailing"), "select", { id: "new" });
    yield* play.fire(
      Locator.make("new note text", (root) =>
        Locator.elements(root).filter(
          (node) => node.props?.accessibilityLabel === "New note text",
        ),
      ),
      "input",
      { value: "In this chapter" },
    );
    yield* play.fire(Locator.testId("sheet-save"), "activate", { id: "save" });
    yield* TestHost.settle;
    expect(units.length).toBeGreaterThan(3);
    expect(new Set(units)).toEqual(new Set([3]));
  }).pipe(
    Effect.provide(
      Layer.mergeAll(platform.layer, Layer.succeed(AccountApi, margin(units))),
    ),
    Effect.scoped,
  );
});

it.effect("leaves no old screen behind a tab", () => {
  const platform = makeAppTestPlatform();
  return Effect.gen(function* () {
    const router = yield* Router.Router;
    const play = yield* Play.make(AppRoot, yield* RouterStack.props(AppRoute));
    yield* router.navigate("/bible");
    yield* router.navigate("/settings");
    yield* TestHost.settle;
    expect(play.root.model()?.stack).toHaveLength(3);
    const tabBars = Locator.make("tab bar", (root) =>
      Locator.elements(root)
        .filter((node) => node.props?.selected === "Runtime")
        .slice(-1),
    );
    yield* play.fire(tabBars, "select", { id: "Notes" });
    yield* TestHost.settle;
    expect(play.root.model()?.stack.map((entry) => entry.route._tag)).toEqual([
      "Notes",
    ]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        platform.layer,
        Layer.succeed(AccountApi, {
          ...margin([]),
          start: Effect.succeed<"signed_out">("signed_out"),
          query: () =>
            Effect.fail(
              new AccountApiError({
                reason: "signed_out",
                message: "Sign in.",
              }),
            ),
        }),
      ),
    ),
    Effect.scoped,
  );
});

const signedOutAccount = (): typeof AccountApi.Service => ({
  ...margin([]),
  start: Effect.succeed<"signed_out">("signed_out"),
  account: Effect.succeed(null),
  signOut: Effect.void,
  origin: Effect.fail(
    new AccountApiError({ reason: "signed_out", message: "Sign in." }),
  ),
  query: () =>
    Effect.fail(
      new AccountApiError({ reason: "signed_out", message: "Sign in." }),
    ),
  mutation: () =>
    Effect.fail(
      new AccountApiError({ reason: "signed_out", message: "Sign in." }),
    ),
  action: () =>
    Effect.fail(
      new AccountApiError({ reason: "signed_out", message: "Sign in." }),
    ),
});

const accountLayers = Layer.mergeAll(
  Layer.mock(Downloads, {
    listing: Effect.succeed<DownloadListing>({ _tag: "NoAccount" }),
    drafts: () => Effect.succeed({}),
    remove: () => Effect.void,
  }),
  Layer.succeed(DocumentUpload, {
    changes: Stream.make(UploadStage.Idle()),
    choose: Effect.void,
    cancel: Effect.void,
  }),
);

const tabBar = (selected: string) =>
  Locator.make("tab bar", (root) =>
    Locator.elements(root)
      .filter((node) => node.props?.selected === selected)
      .slice(-1),
  );

const deskSearch = Locator.make("desk search", (root) =>
  Locator.elements(root).filter(
    (node) => node.props?.placeholder === "A topic, or paste a link",
  ),
);

it.effect("keeps visited tab screens and their state across switches", () => {
  const platform = makeAppTestPlatform();
  return Effect.gen(function* () {
    const play = yield* Play.make(AppRoot, yield* RouterStack.props(AppRoute));
    yield* TestHost.settle;
    yield* play.fire(deskSearch, "input", { value: "compilers" });
    yield* TestHost.settle;
    yield* play.fire(tabBar("Runtime"), "select", { id: "Shelves" });
    yield* TestHost.settle;
    expect(play.root.model()?.visited).toEqual(["Runtime", "Shelves"]);
    expect(play.root.text()).toContain("You’re signed out.");
    expect(play.root.get(deskSearch).props?.value).toBe("compilers");
    yield* play.fire(tabBar("Shelves"), "select", { id: "Runtime" });
    yield* TestHost.settle;
    expect(play.root.get(deskSearch).props?.value).toBe("compilers");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        platform.layer,
        accountLayers,
        Layer.succeed(AccountApi, signedOutAccount()),
      ),
    ),
    Effect.scoped,
  );
});

it.effect("drops kept tabs when the account changes", () => {
  const platform = makeAppTestPlatform();
  return Effect.gen(function* () {
    const play = yield* Play.make(AppRoot, yield* RouterStack.props(AppRoute));
    yield* TestHost.settle;
    play.root.send(Message.AccountChanged({ account: "first", bound: true }));
    yield* TestHost.settle;
    yield* play.fire(deskSearch, "input", { value: "draft" });
    yield* TestHost.settle;
    yield* play.fire(tabBar("Runtime"), "select", { id: "Shelves" });
    yield* TestHost.settle;
    const router = yield* Router.Router;
    yield* router.navigate("/bible");
    yield* TestHost.settle;
    expect(play.root.model()?.stack.map((entry) => entry.route._tag)).toEqual([
      "Shelves",
      "Bible",
    ]);
    expect(play.root.model()?.visited).toEqual(["Runtime", "Shelves"]);
    expect(play.root.text()).toContain("You’re signed out.");
    play.root.send(Message.AccountChanged({ account: "second", bound: true }));
    yield* TestHost.settle;
    expect(play.root.model()?.visited).toEqual(["Shelves"]);
    expect(play.root.model()?.stack.map((entry) => entry.route._tag)).toEqual([
      "Shelves",
    ]);
    expect(play.root.text()).not.toContain("You’re signed out.");
    expect(play.root.query(deskSearch)).toBeUndefined();
    const before = play.root.model()?.incarnation ?? 0;
    play.root.send(Message.AccountChanged({ account: null, bound: false }));
    yield* TestHost.settle;
    expect(play.root.model()?.account).toBeNull();
    expect(play.root.model()?.incarnation).toBe(before + 1);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        platform.layer,
        accountLayers,
        Layer.succeed(AccountApi, signedOutAccount()),
      ),
    ),
    Effect.scoped,
  );
});

it.effect(
  "opens How Deep study works from its link and returns to the desk",
  () =>
    Effect.gen(function* () {
      const platform = makeAppTestPlatform({
        discover: () => Effect.die("Unexpected discovery"),
      });
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const play = yield* Play.make(
          AppRoot,
          yield* RouterStack.props(AppRoute),
        );
        yield* TestHost.settle;
        yield* router.navigate("/help/deep-study");
        yield* TestHost.settle;
        yield* play.expect(Locator.text("What the study reads")).toExist();
        expect(router.location().url).toBe("/help/deep-study");
        const studyHelpBack = Locator.make("study help back", (root) =>
          Locator.elements(root)
            .filter((node) => node.props?.testID === "bar-leading")
            .slice(0, 1),
        );
        yield* play.fire(studyHelpBack, "activate", { id: "back" });
        yield* TestHost.settle;
        yield* play.expect(desk).toExist();
      }).pipe(Effect.provide(platform.layer));
    }).pipe(Effect.scoped),
);
