import { Native, NativeRouter } from "@effect/ui-native";
import { Stack } from "@effect/ui-native/kit";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Layer,
  PubSub,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { Command, Route, Router, RouterStack, UiSchema } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import {
  AuthCredentialsRejected,
  type AuthState,
  INITIAL_SESSION_EPOCH,
  nextSessionEpoch,
  type SessionEvent,
  SessionRequired,
} from "../src/auth/AuthModels";
import { AuthSession } from "../src/auth/AuthSession";
import {
  type DiscoveredServer,
  parseMobileServerConfig,
} from "../src/discovery/MobileServerConfig";
import {
  DEFAULT_SERVER_ORIGIN,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import {
  SignInResult,
  SignInSubmission,
  SubmitSignIn,
} from "../src/app/SignInCommand";
import { SignInScreen } from "../src/app/SignInScreen";

const SYNTHETIC_EMAIL = "reader@example.test";
const SYNTHETIC_PASSWORD = "synthetic-password-secret-1234";
const SYNTHETIC_TOTP = "654321";
const SYNTHETIC_RECOVERY = "SYNTH-RECOV-9876";

const secret = (value: Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.value(value);

const makeServer = (
  originInput: string = DEFAULT_SERVER_ORIGIN,
  options: { readonly password?: boolean } = {},
): Effect.Effect<DiscoveredServer> =>
  parseServerOrigin(originInput).pipe(
    Effect.flatMap((origin) =>
      parseMobileServerConfig(origin, {
        version: 1,
        authBaseUrl: `${origin}/api/auth`,
        convexUrl: "https://fixture-reader.convex.cloud",
        convexSiteUrl: "https://fixture-reader.convex.site",
        capabilities: {
          password: options.password ?? true,
          passkey: false,
          twoFactor: true,
          browserPasskeySignIn: false,
          convexJwt: true,
          mobileProtocolVersions: [1],
        },
      }),
    ),
    Effect.orDie,
  );

const makeSessionHarness = (initial: AuthState) =>
  Effect.gen(function* () {
    const stateRef = yield* Ref.make(initial);
    const events = yield* PubSub.sliding<SessionEvent>(64);
    yield* Effect.addFinalizer(() => PubSub.shutdown(events));

    const emitState = (next: AuthState) =>
      Ref.set(stateRef, next).pipe(
        Effect.andThen(
          PubSub.publish(events, { _tag: "StateChanged", state: next }),
        ),
      );

    const layer = Layer.succeed(AuthSession, {
      currentState: Ref.get(stateRef),
      currentScope: Effect.fail(new SessionRequired({ reason: "signed_out" })),
      changes: Stream.fromPubSub(events),
      restore: Effect.die("Unexpected restore"),
      unlockOffline: Effect.die("Unexpected unlockOffline"),
      signIn: () => Effect.die("Unexpected direct AuthSession.signIn"),
      acquireToken: () => Effect.die("Unexpected acquireToken"),
      invalidateToken: () => Effect.die("Unexpected invalidateToken"),
      signOut: Effect.die("Unexpected signOut"),
      switchServer: () => Effect.die("Unexpected switchServer"),
    });

    return { layer, emitState };
  });

const TestRoute = Route.union({
  Home: Route.make("/"),
  SignIn: Route.make("/sign-in"),
});

function screenLayer(
  sessionLayer: Layer.Layer<AuthSession>,
  submit: (args: {
    readonly submission: typeof SignInSubmission.Type;
  }) => Effect.Effect<typeof SignInResult.Type>,
) {
  return Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    NativeRouter.layer({ routes: TestRoute, prefixes: ["lyrid-effect://"] }),
    sessionLayer,
    SubmitSignIn.toLayer(submit),
  );
}

describe("SignInScreen", () => {
  it.effect(
    "shows the selected server, enforces secure and accessible inputs, and redacts credentials from logs",
    () =>
      Effect.gen(function* () {
        const customServer = yield* makeServer(
          "https://private.example.test:8443",
        );
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: customServer,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(SignInScreen, {});

          yield* play
            .expect(Locator.testId("sign-in-server"))
            .toHaveText("Selected server: https://private.example.test:8443");

          const heading = play.root.get(Locator.testId("sign-in-heading"));
          expect(heading.props?.role).toBe("heading");

          const emailInput = play.root.get(Locator.testId("sign-in-email"));
          expect(emailInput.props?.accessibilityLabel).toBe("Email");
          expect(emailInput.props?.keyboardType).toBe("email-address");
          expect(emailInput.props?.autoCapitalize).toBe("none");
          expect(emailInput.props?.autoCorrect).toBe(false);
          expect(emailInput.props?.textContentType).toBe("username");

          const passwordInput = play.root.get(
            Locator.testId("sign-in-password"),
          );
          expect(passwordInput.props?.accessibilityLabel).toBe("Password");
          expect(passwordInput.props?.secureTextEntry).toBe(true);
          expect(passwordInput.props?.autoCapitalize).toBe("none");
          expect(passwordInput.props?.autoCorrect).toBe(false);
          expect(passwordInput.props?.textContentType).toBe("password");

          expect(
            play.root.get(Locator.testId("sign-in-submit")).props?.disabled,
          ).toBe(true);

          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          expect(
            play.root.get(Locator.testId("sign-in-submit")).props?.disabled,
          ).toBe(true);

          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          expect(
            play.root.get(Locator.testId("sign-in-submit")).props?.disabled,
          ).toBe(false);

          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");

          // Credentials are cleared from the model after sign-in.
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");
          expect(secret(play.root.model()?.code)).toBe("");

          const serialized = JSON.stringify({
            log: play.root.log(),
            device: device.log(),
          });
          expect(serialized).not.toContain(SYNTHETIC_EMAIL);
          expect(serialized).not.toContain(SYNTHETIC_PASSWORD);
          expect(serialized).not.toContain("private.example.test");
          expect(serialized).not.toContain("fixture-reader.convex");
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, () =>
              Effect.succeed(
                SignInResult.SignedIn({
                  serverOrigin: Redacted.make(customServer.serverOrigin),
                }),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "completes password -> TOTP -> recovery continuation and clears secrets between steps",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const tags = yield* Ref.make<ReadonlyArray<string>>([]);

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(SignInScreen, {});

          yield* play
            .expect(Locator.testId("sign-in-server"))
            .toHaveText(`Hosted server: ${DEFAULT_SERVER_ORIGIN}`);

          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});

          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          // Password is cleared immediately upon entering second factor.
          expect(secret(play.root.model()?.password)).toBe("");

          const totpInput = play.root.get(Locator.testId("sign-in-code"));
          expect(totpInput.props?.accessibilityLabel).toBe(
            "Authenticator code",
          );
          expect(totpInput.props?.keyboardType).toBe("number-pad");
          expect(totpInput.props?.textContentType).toBe("oneTimeCode");

          // Retryable TOTP error stays on TOTP step and clears bad code.
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Try a fresh code or a recovery code/);
          expect(secret(play.root.model()?.code)).toBe("");

          // Switch to recovery code, verify keyboard/label, and finish sign-in.
          yield* play.fire(
            Locator.testId("sign-in-use-recovery"),
            "activate",
            {},
          );
          const recoveryInput = play.root.get(Locator.testId("sign-in-code"));
          expect(recoveryInput.props?.accessibilityLabel).toBe("Recovery code");
          expect(recoveryInput.props?.keyboardType).toBe("ascii-capable");

          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_RECOVERY,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");

          expect(yield* Ref.get(tags)).toEqual([
            "EmailPassword",
            "TwoFactorTotp",
            "TwoFactorBackupCode",
          ]);
          const serialized = JSON.stringify({
            log: play.root.log(),
            device: device.log(),
          });
          expect(serialized).not.toContain(SYNTHETIC_PASSWORD);
          expect(serialized).not.toContain(SYNTHETIC_TOTP);
          expect(serialized).not.toContain(SYNTHETIC_RECOVERY);
          expect(serialized).not.toContain(SYNTHETIC_EMAIL);
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, ({ submission }) =>
              Ref.update(tags, (prev) => [...prev, submission._tag]).pipe(
                Effect.as(
                  SignInSubmission.match(submission, {
                    EmailPassword: () => SignInResult.TwoFactorRequired(),
                    TwoFactorTotp: () =>
                      SignInResult.Failed({
                        reason: "two_factor_code",
                        challengeActive: true,
                      }),
                    TwoFactorBackupCode: () =>
                      SignInResult.SignedIn({
                        serverOrigin: Redacted.make(hosted.serverOrigin),
                      }),
                  }),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "returns to password step when a 2FA challenge expires and handles refused accounts",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const harness = yield* makeSessionHarness({
          _tag: "Authenticating",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          stage: "awaiting_two_factor",
        });

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(SignInScreen, {});

          // Starts on 2FA when AuthSession is already awaiting two-factor.
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");

          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});

          // Lost challenge returns to Password step with clear guidance.
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/sign-in check expired/);

          // Reader refusal moves to Refused step and announces it.
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("No access right now");
          expect(secret(play.root.model()?.password)).toBe("");
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Announce" &&
                  entry.announcement.includes("can't open the reader"),
              ),
          ).toBe(true);

          yield* play.fire(
            Locator.testId("sign-in-try-another"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, ({ submission }) =>
              Effect.succeed(
                submission._tag === "TwoFactorTotp"
                  ? SignInResult.Failed({
                      reason: "challenge_expired",
                      challengeActive: false,
                    })
                  : SignInResult.Refused(),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "prevents duplicate submissions and ignores stale replies on cancel and background",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const attempts = yield* Ref.make(0);
        const cancellations = yield* Ref.make(0);
        const releaseFirst = yield* Deferred.make<void>();
        const firstInterrupted = yield* Deferred.make<void>();

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(SignInScreen, {});

          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });

          // First submit starts work; a second keyboard submit while busy does not start another run.
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signing in…");
          yield* play.fire(Locator.testId("sign-in-password"), "submit", {
            value: SYNTHETIC_PASSWORD,
          });
          expect(yield* Ref.get(attempts)).toBe(1);

          // Explicit cancel interrupts and ignores late completion.
          yield* play.fire(Locator.testId("sign-in-cancel"), "activate", {});
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* Deferred.await(firstInterrupted);
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Sign-in cancelled/);
          expect(secret(play.root.model()?.password)).toBe("");

          // Background while submitting cancels without retrying on foreground.
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          expect(yield* Ref.get(attempts)).toBe(2);
          device.setAppState("background");
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Sign-in cancelled/);
          device.setAppState("active");
          yield* TestHost.settle;
          expect(yield* Ref.get(attempts)).toBe(2);
          expect(yield* Ref.get(cancellations)).toBe(2);
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, () =>
              Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
                Effect.flatMap((n) =>
                  n === 0
                    ? Effect.uninterruptible(Deferred.await(releaseFirst)).pipe(
                        Effect.as(
                          SignInResult.SignedIn({
                            serverOrigin: Redacted.make(hosted.serverOrigin),
                          }),
                        ),
                        Effect.onInterrupt(() =>
                          Ref.update(cancellations, (c) => c + 1).pipe(
                            Effect.andThen(
                              Deferred.succeed(firstInterrupted, undefined),
                            ),
                          ),
                        ),
                      )
                    : Effect.never.pipe(
                        Effect.onInterrupt(() =>
                          Ref.update(cancellations, (c) => c + 1),
                        ),
                      ),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps 2FA step open when backgrounded idle for an authenticator app while clearing secrets",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const harness = yield* makeSessionHarness({
          _tag: "Authenticating",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          stage: "awaiting_two_factor",
        });

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(SignInScreen, {});

          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: "123",
          });
          device.setAppState("background");
          yield* TestHost.settle;
          device.setAppState("active");
          yield* TestHost.settle;

          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          expect(secret(play.root.model()?.code)).toBe("");
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, () =>
              Effect.die("Must not submit automatically"),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "cancels and clears credentials on server switch and disables sign-in when password is unsupported",
    () =>
      Effect.gen(function* () {
        const serverA = yield* makeServer("https://a.example.test");
        const serverB = yield* makeServer("https://b.example.test", {
          password: false,
        });
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: serverA,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const cancellations = yield* Ref.make(0);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(SignInScreen, {});

          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signing in…");

          yield* harness.emitState({
            _tag: "SignedOut",
            server: serverB,
            epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
            reason: "server_switched",
          });
          yield* TestHost.settle;

          expect(yield* Ref.get(cancellations)).toBe(1);
          yield* play
            .expect(Locator.testId("sign-in-server"))
            .toHaveText("Selected server: https://b.example.test");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Password sign-in is disabled/);
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");
          expect(
            play.root.get(Locator.testId("sign-in-submit")).props?.disabled,
          ).toBe(true);
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, () =>
              Effect.never.pipe(
                Effect.onInterrupt(() =>
                  Ref.update(cancellations, (c) => c + 1),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaving via Back interrupts in-flight sign-in, clears secrets, and does not replay on return",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const cancellations = yield* Ref.make(0);
        const attempts = yield* Ref.make(0);

        const HomeMsg = UiSchema.TaggedEnum({ OpenSignIn: {} });
        const HomeScreen = Native.component({
          name: "TestSignInHome",
          model: Schema.Null,
          message: HomeMsg,
        }).make({
          init: () => null,
          update: {
            OpenSignIn: ($) =>
              $.run(
                Router.push(TestRoute, TestRoute.SignIn()).pipe(Command.asNoop),
              ),
          },
          view: (h) =>
            h.view.children(
              h.text
                .prop("testID", "home-open")
                .on("press", HomeMsg.OpenSignIn())
                .children("Open sign in"),
            ),
        });

        const HostMsg = UiSchema.TaggedEnum({
          Navigated: { navigation: RouterStack.Navigation(TestRoute) },
        });
        const TestHostRoot = Native.component({
          name: "TestSignInHost",
          props: Schema.Struct({ stack: RouterStack.Stack(TestRoute) }),
          model: RouterStack.Stack(TestRoute),
          message: HostMsg,
        }).make({
          init: ($) => $.props.stack,
          update: {
            Navigated: ($, { navigation }) =>
              $.set(RouterStack.follow(TestRoute, $.model, navigation)),
          },
          subscriptions: ({ model }) => [
            RouterStack.subscription(TestRoute, model, (navigation) =>
              HostMsg.Navigated({ navigation }),
            ),
          ],
          view: (h, entries) =>
            Stack(h, {
              entries,
              screen: (
                screen,
                { route },
              ): Native.NoTextInput<
                never,
                Router.Push | Router.Back | SubmitSignIn | AuthSession
              > =>
                TestRoute.match(route, {
                  Home: () => HomeScreen(screen, { key: "home" }),
                  SignIn: () => SignInScreen(screen, { key: "sign-in" }),
                }),
            }),
        });

        yield* Effect.gen(function* () {
          const props = yield* RouterStack.props(TestRoute);
          const play = yield* Play.make(TestHostRoot, props);

          yield* play.fire(Locator.testId("home-open"), "press", {});
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          expect(yield* Ref.get(attempts)).toBe(1);

          yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
          yield* play.expect(Locator.testId("home-open")).toExist();
          expect(yield* Ref.get(cancellations)).toBe(1);

          yield* play.fire(Locator.testId("home-open"), "press", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Enter your email and password/);
          expect(yield* Ref.get(attempts)).toBe(1);
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, () =>
              Ref.update(attempts, (n) => n + 1).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Ref.update(cancellations, (c) => c + 1),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "wires SubmitSignIn.layer with AuthSession and preserves error feedback on credential rejection",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "SignedOut",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const events = yield* PubSub.sliding<SessionEvent>(64);
        yield* Effect.addFinalizer(() => PubSub.shutdown(events));

        const sessionLayer = Layer.succeed(AuthSession, {
          currentState: Ref.get(stateRef),
          currentScope: Effect.fail(
            new SessionRequired({ reason: "signed_out" }),
          ),
          changes: Stream.fromPubSub(events),
          restore: Effect.die("Unexpected restore"),
          unlockOffline: Effect.die("Unexpected unlockOffline"),
          signIn: () =>
            PubSub.publish(events, {
              _tag: "StateChanged",
              state: {
                _tag: "SignedOut",
                server: hosted,
                epoch: INITIAL_SESSION_EPOCH,
                reason: "initial",
              },
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new AuthCredentialsRejected({
                    reason: "invalid_credentials",
                  }),
                ),
              ),
            ),
          acquireToken: () => Effect.die("Unexpected acquireToken"),
          invalidateToken: () => Effect.die("Unexpected invalidateToken"),
          signOut: Effect.die("Unexpected signOut"),
          switchServer: () => Effect.die("Unexpected switchServer"),
        });

        yield* Effect.gen(function* () {
          const play = yield* Play.make(SignInScreen, {});
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Couldn't sign in. Check your email and password.");
          expect(
            play.root.get(Locator.testId("sign-in-status")).props?.role,
          ).toBe("alert");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              TestDevice.layer("ios"),
              NativeRouter.layer({
                routes: TestRoute,
                prefixes: ["lyrid-effect://"],
              }),
              sessionLayer,
              SubmitSignIn.layer.pipe(Layer.provide(sessionLayer)),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );
});
