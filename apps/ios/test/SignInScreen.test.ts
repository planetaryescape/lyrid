import { Native, NativeRouter } from "@effect/ui-native";
import { Stack } from "@effect/ui-native/kit";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Layer,
  Option,
  PubSub,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { type HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { Command, Route, Router, RouterStack, UiSchema } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import {
  AccountScope,
  AdmittedReader,
  type AuthState,
  AuthStorageError,
  AuthUserId,
  INITIAL_SESSION_EPOCH,
  nextSessionEpoch,
  type OfflineReaderSnapshot,
  ReaderId,
  type SessionEpoch,
  type SessionEvent,
  SessionId,
  SessionRequired,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import { AuthSession, makeAuthSessionLayer } from "../src/auth/AuthSession";
import { AUTH_PATHS, PrivateAuthTransport } from "../src/auth/AuthTransport";
import {
  type DiscoveredServer,
  parseMobileServerConfig,
} from "../src/discovery/MobileServerConfig";
import {
  DEFAULT_SERVER_ORIGIN,
  parseServerOrigin,
  type ServerOrigin,
} from "../src/discovery/ServerOrigin";
import {
  CancelTwoFactor,
  CancelTwoFactorResult,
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

const b64url = (value: string) =>
  Buffer.from(value, "utf8").toString("base64url");

const makeSyntheticJwt = (server: DiscoveredServer, expSeconds: number) =>
  `${b64url(JSON.stringify({ alg: "EdDSA", typ: "JWT" }))}.${b64url(
    JSON.stringify({
      iss: server.convexSiteUrl,
      aud: "convex",
      sub: "synthetic_user_1",
      sessionId: "synthetic_session_1",
      exp: expSeconds,
      iat: expSeconds - 900,
    }),
  )}.synthetic-sig`;

const jsonResponse = (
  request: HttpClientRequest.HttpClientRequest,
  body: unknown,
  status = 200,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  );

const makeServer = (
  originInput: string = DEFAULT_SERVER_ORIGIN,
  options: {
    readonly password?: boolean;
    readonly passkey?: boolean;
    readonly authBaseUrl?: string;
    readonly convexUrl?: string;
    readonly convexSiteUrl?: string;
  } = {},
): Effect.Effect<DiscoveredServer> =>
  parseServerOrigin(originInput).pipe(
    Effect.flatMap((origin) =>
      parseMobileServerConfig(origin, {
        version: 1,
        authBaseUrl: options.authBaseUrl ?? `${origin}/api/auth`,
        convexUrl: options.convexUrl ?? "https://fixture-reader.convex.cloud",
        convexSiteUrl:
          options.convexSiteUrl ?? "https://fixture-reader.convex.site",
        capabilities: {
          password: options.password ?? true,
          passkey: options.passkey ?? false,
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
    const cancelCalls = yield* Ref.make<
      ReadonlyArray<{
        readonly serverOrigin: ServerOrigin;
        readonly epoch: SessionEpoch;
      }>
    >([]);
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
      cancelTwoFactor: (expected) =>
        Effect.gen(function* () {
          yield* Ref.update(cancelCalls, (prev) => [...prev, expected]);
          const cur = yield* Ref.get(stateRef);
          if (
            cur._tag === "Authenticating" &&
            cur.stage === "awaiting_two_factor" &&
            cur.epoch === expected.epoch &&
            cur.server.serverOrigin === expected.serverOrigin
          ) {
            yield* emitState({
              _tag: "SignedOut",
              server: cur.server,
              epoch: nextSessionEpoch(cur.epoch),
              reason: "initial",
            });
            return true;
          }
          return false;
        }),
      acquireToken: () => Effect.die("Unexpected acquireToken"),
      invalidateToken: () => Effect.die("Unexpected invalidateToken"),
      signOut: Effect.die("Unexpected signOut"),
      switchServer: () => Effect.die("Unexpected switchServer"),
    });

    return { layer, emitState, cancelCalls };
  });

const TestRoute = Route.union({
  Home: Route.make("/"),
  SignIn: Route.make("/sign-in"),
});

function screenLayer(
  sessionLayer: Layer.Layer<AuthSession>,
  submit: (args: {
    readonly expectedServerBinding: Redacted.Redacted<string>;
    readonly submission: typeof SignInSubmission.Type;
  }) => Effect.Effect<typeof SignInResult.Type>,
  module?: (name: string, base: Native.Device) => unknown,
) {
  const baseDevice = TestDevice.layer("ios");
  const deviceLayer =
    module === undefined
      ? baseDevice
      : Layer.effect(
          Native.Device,
          Effect.map(Native.Device, (base): Native.Device => ({
            os: base.os,
            on: base.on,
            blur: base.blur,
            color: base.color,
            module: (name) => module(name, base),
          })),
        ).pipe(Layer.provideMerge(baseDevice));
  return Layer.mergeAll(
    TestHost.layer(),
    deviceLayer,
    NativeRouter.layer({ routes: TestRoute, prefixes: ["lyrid-effect://"] }),
    sessionLayer,
    SubmitSignIn.toLayer(submit),
    CancelTwoFactor.layer.pipe(Layer.provide(sessionLayer)),
  );
}

describe("SignInScreen", () => {
  it.effect(
    "shows the selected server, supports Next keyboard focus, enforces secure/accessible inputs, and redacts logs",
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
            .toHaveText("https://private.example.test:8443");

          const heading = play.root.get(Locator.testId("sign-in-heading"));
          expect(heading.props?.role).toBe("heading");

          const emailInput = play.root.get(Locator.testId("sign-in-email"));
          expect(emailInput.props?.accessibilityLabel).toBe("Email");
          expect(emailInput.props?.keyboardType).toBe("email-address");
          expect(emailInput.props?.autoCapitalize).toBe("none");
          expect(emailInput.props?.autoCorrect).toBe(false);
          expect(emailInput.props?.returnKeyType).toBe("next");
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
            play.root.get(Locator.testId("sign-in-submit")).props
              ?.accessibilityState,
          ).toMatchObject({ disabled: true });

          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          // Pressing Next on Email focuses the Password field.
          yield* play.fire(Locator.testId("sign-in-email"), "submit", {
            value: SYNTHETIC_EMAIL,
          });
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Command" &&
                  entry.name === "focus" &&
                  entry.node === passwordInput,
              ),
          ).toBe(true);

          expect(
            play.root.get(Locator.testId("sign-in-submit")).props
              ?.accessibilityState,
          ).toMatchObject({ disabled: true });

          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          expect(
            play.root.get(Locator.testId("sign-in-submit")).props
              ?.accessibilityState,
          ).not.toMatchObject({ disabled: true });

          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");

          // Credentials are cleared from the model after sign-in.
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");
          expect(secret(play.root.model()?.code)).toBe("");

          const serialized = JSON.stringify({
            log: play.root.log(),
            device: device
              .log()
              .map((entry) =>
                entry._tag === "Command" || entry._tag === "AccessibilityEvent"
                  ? { ...entry, node: undefined }
                  : entry,
              ),
          });
          expect(serialized).not.toContain(SYNTHETIC_EMAIL);
          expect(serialized).not.toContain(SYNTHETIC_PASSWORD);
          expect(serialized).not.toContain("private.example.test");
          expect(serialized).not.toContain("fixture-reader.convex");
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, ({ expectedServerBinding }) =>
              Effect.succeed(
                SignInResult.SignedIn({ serverBinding: expectedServerBinding }),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "signs in with a browser passkey handoff and keeps the code out of logs",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer("https://passkey.example.test", {
          passkey: true,
        });
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const seen = yield* Ref.make<
          ReadonlyArray<typeof SignInSubmission.Type>
        >([]);
        const requests: Array<string> = [];
        const code = "passkey-code-0123456789abcdef0123456789";
        const verifier = "passkey-verifier-0123456789abcdef0123456";
        const deviceModule = (name: string, base: Native.Device): unknown =>
          name === "LyridPasskeySession"
            ? {
                authenticate: (requestId: string, origin: string) => {
                  requests.push(`${requestId}:${origin}`);
                  return Promise.resolve({ code, verifier });
                },
                cancelRequest: () => Promise.resolve(),
              }
            : base.module(name);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(SignInScreen, {});
          yield* play.expect(Locator.testId("sign-in-passkey")).toExist();
          yield* play.fire(Locator.testId("sign-in-passkey"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");
          const submissions = yield* Ref.get(seen);
          expect(submissions).toHaveLength(1);
          const submission = submissions[0];
          expect(submission?._tag).toBe("BrowserPasskeyHandoff");
          if (submission?._tag === "BrowserPasskeyHandoff") {
            expect(secret(submission.code)).toBe(code);
            expect(secret(submission.verifier)).toBe(verifier);
          }
          expect(requests).toHaveLength(1);
          expect(requests[0]).toContain("https://passkey.example.test");
          const log = JSON.stringify({
            app: play.root.log(),
            device: yield* TestDevice.TestDevice.pipe(
              Effect.flatMap((device) => Effect.sync(() => device.log())),
            ),
          });
          expect(log).not.toContain(code);
          expect(log).not.toContain(verifier);
          expect(log).not.toContain("passkey.example.test");
        }).pipe(
          Effect.provide(
            screenLayer(
              harness.layer,
              ({ expectedServerBinding, submission }) =>
                Ref.update(seen, (prev) => [...prev, submission]).pipe(
                  Effect.as(
                    SignInResult.SignedIn({
                      serverBinding: expectedServerBinding,
                    }),
                  ),
                ),
              deviceModule,
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "creates an account from the join step with local password validation and sign-up errors",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const syntheticName = "Synthetic New Reader";
        const syntheticEmail = "new.reader@example.test";
        const seen = yield* Ref.make<
          ReadonlyArray<typeof SignInSubmission.Type>
        >([]);

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(SignInScreen, {});
          yield* play
            .expect(Locator.testId("sign-in-create-account"))
            .toExist();
          yield* play.fire(Locator.testId("sign-in-create-account"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Create your account");
          yield* play
            .expect(Locator.text(/sync across your devices/))
            .toExist();
          yield* play
            .expect(Locator.text("Use at least 12 characters."))
            .toExist();

          const nameInput = play.root.get(Locator.testId("sign-in-name"));
          expect(nameInput.props?.accessibilityLabel).toBe("Your name");
          expect(nameInput.props?.textContentType).toBe("name");
          expect(nameInput.props?.returnKeyType).toBe("next");
          const passwordInput = play.root.get(
            Locator.testId("sign-in-password"),
          );
          expect(passwordInput.props?.textContentType).toBe("newPassword");
          expect(passwordInput.props?.secureTextEntry).toBe(true);

          yield* play.fire(Locator.testId("sign-in-name"), "input", {
            value: syntheticName,
          });
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: syntheticEmail,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: "short",
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Use at least 12 characters in your password.");
          expect(yield* Ref.get(seen)).toHaveLength(0);

          const strongPassword = "a strong enough password";
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: strongPassword,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("This email already has an account. Sign in instead.");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Create your account");
          expect(secret(play.root.model()?.password)).toBe(strongPassword);
          expect(secret(play.root.model()?.name)).toBe(syntheticName);
          const submissions = yield* Ref.get(seen);
          expect(submissions).toHaveLength(1);
          const submission = submissions[0];
          expect(submission?._tag).toBe("EmailSignUp");
          if (submission?._tag === "EmailSignUp") {
            expect(Redacted.value(submission.name)).toBe(syntheticName);
            expect(Redacted.value(submission.email)).toBe(syntheticEmail);
            expect(Redacted.value(submission.password)).toBe(strongPassword);
          }

          const serialized = JSON.stringify({
            log: play.root.log(),
            device: device
              .log()
              .map((entry) =>
                entry._tag === "Command" || entry._tag === "AccessibilityEvent"
                  ? { ...entry, node: undefined }
                  : entry,
              ),
          });
          expect(serialized).not.toContain(syntheticName);
          expect(serialized).not.toContain(syntheticEmail);
          expect(serialized).not.toContain(strongPassword);
          expect(serialized).not.toContain("reader.bhekani.com");
          expect(serialized).not.toContain("fixture-reader.convex");

          yield* play.fire(Locator.testId("sign-in-back-to-sign-in"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play
            .expect(Locator.testId("sign-in-create-account"))
            .toExist();
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, ({ submission }) =>
              Ref.update(seen, (prev) => [...prev, submission]).pipe(
                Effect.as(
                  SignInResult.Failed({
                    reason: "email_taken",
                    challengeActive: false,
                  }),
                ),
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
            .toHaveText(`${DEFAULT_SERVER_ORIGIN}`);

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
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Try a fresh code or a recovery code/);
          expect(secret(play.root.model()?.code)).toBe("");

          // Switch to recovery code, verify keyboard/label, and finish sign-in.
          yield* play.fire(Locator.testId("sign-in-use-recovery"), "press");
          const recoveryInput = play.root.get(Locator.testId("sign-in-code"));
          expect(recoveryInput.props?.accessibilityLabel).toBe("Recovery code");
          expect(recoveryInput.props?.keyboardType).toBe("ascii-capable");

          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_RECOVERY,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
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
            device: device
              .log()
              .map((entry) =>
                entry._tag === "Command" || entry._tag === "AccessibilityEvent"
                  ? { ...entry, node: undefined }
                  : entry,
              ),
          });
          expect(serialized).not.toContain(SYNTHETIC_PASSWORD);
          expect(serialized).not.toContain(SYNTHETIC_TOTP);
          expect(serialized).not.toContain(SYNTHETIC_RECOVERY);
          expect(serialized).not.toContain(SYNTHETIC_EMAIL);
        }).pipe(
          Effect.provide(
            screenLayer(
              harness.layer,
              ({ expectedServerBinding, submission }) =>
                Ref.update(tags, (prev) => [...prev, submission._tag]).pipe(
                  Effect.as(
                    SignInSubmission.match(submission, {
                      EmailPassword: () =>
                        SignInResult.TwoFactorRequired({
                          serverBinding: expectedServerBinding,
                          epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
                        }),
                      EmailSignUp: () =>
                        SignInResult.Failed({
                          reason: "sign_up_failed",
                          challengeActive: false,
                        }),
                      TwoFactorTotp: () =>
                        SignInResult.Failed({
                          reason: "two_factor_code",
                          challengeActive: true,
                        }),
                      TwoFactorBackupCode: () =>
                        SignInResult.SignedIn({
                          serverBinding: expectedServerBinding,
                        }),
                      BrowserPasskeyHandoff: () =>
                        SignInResult.Failed({
                          reason: "passkey",
                          challengeActive: false,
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
    "handles external challenge loss after a retryable 2FA error and clears email on refused accounts",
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

          // Retryable wrong code leaves step on Totp with status: Failed("two_factor_code").
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Try a fresh code or a recovery code/);

          // External SignedOut while on Totp after retryable error resets to Password.
          yield* harness.emitState({
            _tag: "SignedOut",
            server: hosted,
            epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
            reason: "signed_out",
          });
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/sign-in check expired/);

          // Reader refusal clears email, password, and code and announces refusal.
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("No access right now");
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");
          expect(secret(play.root.model()?.code)).toBe("");
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Announce" &&
                  entry.announcement.includes("can't open the reader"),
              ),
          ).toBe(true);

          yield* play.fire(Locator.testId("sign-in-try-another"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          expect(secret(play.root.model()?.email)).toBe("");
          expect(yield* Ref.get(harness.cancelCalls)).toEqual([]);
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, ({ submission }) =>
              Effect.succeed(
                submission._tag === "TwoFactorTotp"
                  ? SignInResult.Failed({
                      reason: "two_factor_code",
                      challengeActive: true,
                    })
                  : SignInResult.Refused(),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "prevents duplicate submissions, announces explicit cancel, and handles inactive/background safely",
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

          // Idle inactive (e.g. iOS AutoFill / Face ID sheet) keeps typed password intact.
          device.setAppState("inactive");
          yield* TestHost.settle;
          device.setAppState("active");
          yield* TestHost.settle;
          expect(secret(play.root.model()?.password)).toBe(SYNTHETIC_PASSWORD);

          // First submit starts work; a second keyboard submit while busy does not start another run.
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signing in…");
          yield* play.fire(Locator.testId("sign-in-password"), "submit", {
            value: SYNTHETIC_PASSWORD,
          });
          expect(yield* Ref.get(attempts)).toBe(1);

          // Explicit cancel interrupts, ignores late completion, and announces to VoiceOver.
          yield* play.fire(Locator.testId("sign-in-cancel"), "press");
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* Deferred.await(firstInterrupted);
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Sign-in cancelled/);
          expect(secret(play.root.model()?.password)).toBe("");
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Announce" &&
                  entry.announcement.includes("Sign-in cancelled"),
              ),
          ).toBe(true);

          // Inactive while submitting cancels without retrying on foreground.
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          expect(yield* Ref.get(attempts)).toBe(2);
          device.setAppState("inactive");
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Sign-in cancelled/);
          device.setAppState("background");
          yield* TestHost.settle;
          device.setAppState("active");
          yield* TestHost.settle;
          expect(yield* Ref.get(attempts)).toBe(2);
          expect(yield* Ref.get(cancellations)).toBe(2);
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, ({ expectedServerBinding }) =>
              Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
                Effect.flatMap((n) =>
                  n === 0
                    ? Effect.uninterruptible(Deferred.await(releaseFirst)).pipe(
                        Effect.as(
                          SignInResult.SignedIn({
                            serverBinding: expectedServerBinding,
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
          device.setAppState("inactive");
          yield* TestHost.settle;
          device.setAppState("background");
          yield* TestHost.settle;
          device.setAppState("active");
          yield* TestHost.settle;

          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          expect(secret(play.root.model()?.code)).toBe("");
          expect(yield* Ref.get(harness.cancelCalls)).toEqual([]);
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
    "resets and clears credentials on same-origin backend switch, server_changed failure, and disabled password capability",
    () =>
      Effect.gen(function* () {
        const sameOrigin = "https://same-origin.example.test";
        const serverA = yield* makeServer(sameOrigin, {
          convexUrl: "https://backend-a.convex.cloud",
          convexSiteUrl: "https://backend-a.convex.site",
        });
        const serverB = yield* makeServer(sameOrigin, {
          convexUrl: "https://backend-b.convex.cloud",
          convexSiteUrl: "https://backend-b.convex.site",
        });
        const serverC = yield* makeServer("https://c.example.test", {
          password: false,
        });
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: serverA,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const cancellations = yield* Ref.make(0);
        const mode = yield* Ref.make<"hang" | "server_changed">("hang");

        yield* Effect.gen(function* () {
          const play = yield* Play.make(SignInScreen, {});

          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signing in…");

          // Same-origin switch with a different Convex backend must cancel and clear credentials.
          yield* harness.emitState({
            _tag: "SignedOut",
            server: serverB,
            epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
            reason: "server_switched",
          });
          yield* TestHost.settle;
          expect(yield* Ref.get(cancellations)).toBe(1);
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");

          // Same-origin switch returning Failed("server_changed") also clears email and password.
          yield* Ref.set(mode, "server_changed");
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: SYNTHETIC_EMAIL,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/selected server changed/);
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");

          // Switching to a server with password disabled disables the submit action.
          yield* harness.emitState({
            _tag: "SignedOut",
            server: serverC,
            epoch: nextSessionEpoch(nextSessionEpoch(INITIAL_SESSION_EPOCH)),
            reason: "server_switched",
          });
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("sign-in-server"))
            .toHaveText("https://c.example.test");
          expect(
            play.root.get(Locator.testId("sign-in-submit")).props
              ?.accessibilityState,
          ).toMatchObject({ disabled: true });
          yield* play
            .expect(Locator.testId("sign-in-create-account"))
            .toBeAbsent();
        }).pipe(
          Effect.provide(
            screenLayer(harness.layer, () =>
              Ref.get(mode).pipe(
                Effect.flatMap((current) =>
                  current === "hang"
                    ? Effect.never.pipe(
                        Effect.onInterrupt(() =>
                          Ref.update(cancellations, (c) => c + 1),
                        ),
                      )
                    : Effect.succeed(
                        SignInResult.Failed({
                          reason: "server_changed",
                          challengeActive: false,
                        }),
                      ),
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
                | Router.Push
                | Router.Replace
                | Router.Back
                | SubmitSignIn
                | CancelTwoFactor
                | AuthSession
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
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          expect(yield* Ref.get(attempts)).toBe(1);

          yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
          yield* play.expect(Locator.testId("home-open")).toExist();
          expect(yield* Ref.get(cancellations)).toBe(1);

          yield* play.fire(Locator.testId("home-open"), "press", {});
          yield* play.expect(Locator.testId("sign-in-status")).toBeAbsent();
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
    "integrates SignInScreen + SubmitSignIn.layer + real makeAuthSessionLayer over synthetic transport",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://seam.example.test");
        const clears = yield* Ref.make(0);
        const offlineRef = yield* Ref.make<
          Option.Option<OfflineReaderSnapshot>
        >(Option.none());
        const totpBehavior = yield* Ref.make<
          "retryable" | "challenge_lost" | "hang"
        >("retryable");
        const hangStarted = yield* Deferred.make<void>();

        const syntheticTransport = Layer.succeed(PrivateAuthTransport, {
          send: (_handle, request) =>
            Effect.gen(function* () {
              const path = request.url.slice(server.authBaseUrl.length);
              if (path === AUTH_PATHS.signInEmail) {
                return jsonResponse(request, { twoFactorRedirect: true });
              }
              if (path === AUTH_PATHS.verifyTotp) {
                const mode = yield* Ref.get(totpBehavior);
                if (mode === "retryable") {
                  return jsonResponse(
                    request,
                    { code: "INVALID_TWO_FACTOR_CODE" },
                    400,
                  );
                }
                if (mode === "challenge_lost") {
                  return jsonResponse(
                    request,
                    { code: "INVALID_TWO_FACTOR_COOKIE" },
                    401,
                  );
                }
                yield* Deferred.succeed(hangStarted, undefined);
                return yield* Effect.never;
              }
              if (path === AUTH_PATHS.verifyBackupCode) {
                return jsonResponse(request, {
                  user: {
                    id: "synthetic_user_1",
                    email: SYNTHETIC_EMAIL,
                    name: "Synthetic Reader",
                  },
                });
              }
              if (path === AUTH_PATHS.getSession) {
                return jsonResponse(request, {
                  session: {
                    id: "synthetic_session_1",
                    userId: "synthetic_user_1",
                    expiresAt: 1_700_003_600_000,
                  },
                  user: {
                    id: "synthetic_user_1",
                    email: SYNTHETIC_EMAIL,
                    name: "Synthetic Reader",
                  },
                });
              }
              if (path === AUTH_PATHS.convexToken) {
                return jsonResponse(request, {
                  token: makeSyntheticJwt(server, 1_700_000_900),
                });
              }
              return jsonResponse(request, { error: "unexpected" }, 500);
            }),
          clearCredentials: () => Ref.update(clears, (n) => n + 1),
          resolveReader: () =>
            Effect.succeedSome(
              AdmittedReader.make({
                readerId: ReaderId.make("synthetic_reader_1"),
                isOwner: true,
              }),
            ),
          readOfflineReader: () => Ref.get(offlineRef),
          writeOfflineReader: (_handle, snapshot) =>
            Ref.set(offlineRef, Option.some(snapshot)),
          clearOfflineReader: () => Ref.set(offlineRef, Option.none()),
        });

        const sessionLayer = makeAuthSessionLayer(server).pipe(
          Layer.provide(syntheticTransport),
        );
        const fullLayer = Layer.mergeAll(
          TestHost.layer(),
          TestDevice.layer("ios"),
          NativeRouter.layer({
            routes: TestRoute,
            prefixes: ["lyrid-effect://"],
          }),
          sessionLayer,
          SubmitSignIn.layer.pipe(Layer.provide(sessionLayer)),
          CancelTwoFactor.layer.pipe(Layer.provide(sessionLayer)),
        );

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const play = yield* Play.make(SignInScreen, {});

          // 1) Password -> 2FA required -> retryable wrong TOTP keeps Totp active.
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

          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Try a fresh code or a recovery code/);
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");

          // 2) Lost 2FA cookie clears credentials in AuthSession and returns to Password.
          yield* Ref.set(totpBehavior, "challenge_lost");
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/sign-in check expired/);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(yield* Ref.get(clears)).toBeGreaterThanOrEqual(1);

          // 3) In-flight Cancel during verifying_two_factor triggers AuthSession abandonSignIn.
          const clearsBeforeCancel = yield* Ref.get(clears);
          yield* Ref.set(totpBehavior, "hang");
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* Deferred.await(hangStarted);
          yield* play.fire(Locator.testId("sign-in-cancel"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Sign-in cancelled/);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(yield* Ref.get(clears)).toBeGreaterThan(clearsBeforeCancel);

          // 4) Password -> recovery code completes Authenticated through real AuthSession.
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          yield* play.fire(Locator.testId("sign-in-use-recovery"), "press");
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_RECOVERY,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");
          expect((yield* auth.currentState)._tag).toBe("Authenticated");
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "abandons idle 2FA via Back to sign in, Back button, and external stack pop without trapping or breaking SignedIn Done",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://abandon.example.test");
        const handle = sessionHandleFor(server);
        const savedSnapshot: OfflineReaderSnapshot = {
          serverOrigin: server.serverOrigin,
          sessionHandle: handle,
          readerId: ReaderId.make("preserved_reader"),
          isOwner: true,
          lastVerifiedAtMs: 1_700_000_000_000,
        };
        const clears = yield* Ref.make(0);
        const signOuts = yield* Ref.make(0);
        const offlineRef = yield* Ref.make<
          Option.Option<OfflineReaderSnapshot>
        >(Option.some(savedSnapshot));
        const failClear = yield* Ref.make(false);
        const gateClear = yield* Ref.make<
          Option.Option<{
            readonly entered: Deferred.Deferred<void>;
            readonly release: Deferred.Deferred<void>;
          }>
        >(Option.none());

        const syntheticTransport = Layer.succeed(PrivateAuthTransport, {
          send: (_handle, request) =>
            Effect.gen(function* () {
              const path = request.url.slice(server.authBaseUrl.length);
              if (path === AUTH_PATHS.signInEmail) {
                return jsonResponse(request, { twoFactorRedirect: true });
              }
              if (path === AUTH_PATHS.verifyTotp) {
                return jsonResponse(request, {
                  token: "synthetic-session-token",
                  user: {
                    id: "synthetic_user_1",
                    email: SYNTHETIC_EMAIL,
                    name: "Synthetic Reader",
                  },
                });
              }
              if (path === AUTH_PATHS.getSession) {
                return jsonResponse(request, {
                  session: {
                    id: "synthetic_session_1",
                    userId: "synthetic_user_1",
                    expiresAt: 1_700_003_600_000,
                  },
                  user: {
                    id: "synthetic_user_1",
                    email: SYNTHETIC_EMAIL,
                    name: "Synthetic Reader",
                  },
                });
              }
              if (path === AUTH_PATHS.convexToken) {
                return jsonResponse(request, {
                  token: makeSyntheticJwt(server, 1_700_000_900),
                });
              }
              if (path === AUTH_PATHS.signOut) {
                yield* Ref.update(signOuts, (n) => n + 1);
                return jsonResponse(request, { success: true });
              }
              return jsonResponse(request, { error: "unexpected" }, 500);
            }),
          clearCredentials: () =>
            Effect.gen(function* () {
              const gate = yield* Ref.get(gateClear);
              if (Option.isSome(gate)) {
                yield* Deferred.succeed(gate.value.entered, undefined);
                yield* Deferred.await(gate.value.release);
              }
              if (yield* Ref.get(failClear)) {
                return yield* new AuthStorageError({ reason: "unavailable" });
              }
              yield* Ref.update(clears, (n) => n + 1);
            }),
          resolveReader: () =>
            Effect.succeedSome(
              AdmittedReader.make({
                readerId: ReaderId.make("synthetic_reader_1"),
                isOwner: true,
              }),
            ),
          readOfflineReader: () => Ref.get(offlineRef),
          writeOfflineReader: (_handle, snapshot) =>
            Ref.set(offlineRef, Option.some(snapshot)),
          clearOfflineReader: () => Ref.set(offlineRef, Option.none()),
        });

        const HomeMsg = UiSchema.TaggedEnum({ OpenSignIn: {} });
        const HomeScreen = Native.component({
          name: "AbandonTestHome",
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
          SwipeBack: {},
        });
        const TestHostRoot = Native.component({
          name: "AbandonTestHost",
          props: Schema.Struct({ stack: RouterStack.Stack(TestRoute) }),
          model: RouterStack.Stack(TestRoute),
          message: HostMsg,
        }).make({
          init: ($) => $.props.stack,
          update: {
            Navigated: ($, { navigation }) =>
              $.set(RouterStack.follow(TestRoute, $.model, navigation)),
            SwipeBack: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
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
                | Router.Push
                | Router.Replace
                | Router.Back
                | SubmitSignIn
                | CancelTwoFactor
                | AuthSession
              > =>
                TestRoute.match(route, {
                  Home: () => HomeScreen(screen, { key: "home" }),
                  SignIn: () => SignInScreen(screen, { key: "sign-in" }),
                }),
            }),
        });

        const sessionLayer = makeAuthSessionLayer(server).pipe(
          Layer.provide(syntheticTransport),
        );
        const fullLayer = Layer.mergeAll(
          TestHost.layer(),
          TestDevice.layer("ios"),
          NativeRouter.layer({
            routes: TestRoute,
            prefixes: ["lyrid-effect://"],
          }),
          sessionLayer,
          SubmitSignIn.layer.pipe(Layer.provide(sessionLayer)),
          CancelTwoFactor.layer.pipe(Layer.provide(sessionLayer)),
        );

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const props = yield* RouterStack.props(TestRoute);
          const play = yield* Play.make(TestHostRoot, props);

          // 1) Idle 2FA -> "Back to sign in" blocks premature submit while cancelling,
          // dismisses keyboard, clears challenge cookie, preserves offline snapshot, and settles on Password.
          yield* play.fire(Locator.testId("home-open"), "press", {});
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

          const entered1 = yield* Deferred.make<void>();
          const release1 = yield* Deferred.make<void>();
          yield* Effect.addFinalizer(() =>
            Deferred.succeed(release1, undefined).pipe(Effect.asVoid),
          );
          yield* Ref.set(
            gateClear,
            Option.some({ entered: entered1, release: release1 }),
          );
          const dismissCountBefore = play.root
            .log()
            .filter(
              (entry) =>
                entry._tag === "CommandStarted" &&
                entry.name === "Keyboard.dismiss",
            ).length;

          yield* play.fire(Locator.testId("sign-in-back-to-password"), "press");
          yield* Deferred.await(entered1);
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Cancelling sign-in…");
          expect(
            play.root.get(Locator.testId("sign-in-submit")).props
              ?.accessibilityState,
          ).toMatchObject({ disabled: true });
          expect(
            play.root
              .log()
              .filter(
                (entry) =>
                  entry._tag === "CommandStarted" &&
                  entry.name === "Keyboard.dismiss",
              ).length,
          ).toBeGreaterThan(dismissCountBefore);

          yield* Deferred.succeed(release1, undefined);
          yield* TestHost.settle;
          yield* Ref.set(gateClear, Option.none());
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play.expect(Locator.testId("sign-in-status")).toBeAbsent();
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(yield* Ref.get(clears)).toBe(1);
          expect(yield* Ref.get(signOuts)).toBe(0);
          expect(yield* Ref.get(offlineRef)).toEqual(
            Option.some(savedSnapshot),
          );

          // 2) Storage failure on "Back to sign in" stays on Password and surfaces storage error.
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          yield* Ref.set(failClear, true);
          yield* play.fire(Locator.testId("sign-in-back-to-password"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText(/Could not update your sign-in session/);
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          yield* Ref.set(failClear, false);

          // 3) Idle 2FA -> "Back" button completes CancelTwoFactor before Router.Back,
          // and reopening SignInScreen starts cleanly on Password.
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: SYNTHETIC_PASSWORD,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          const entered2 = yield* Deferred.make<void>();
          const release2 = yield* Deferred.make<void>();
          yield* Effect.addFinalizer(() =>
            Deferred.succeed(release2, undefined).pipe(Effect.asVoid),
          );
          yield* Ref.set(
            gateClear,
            Option.some({ entered: entered2, release: release2 }),
          );
          yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
          yield* Deferred.await(entered2);
          // Still on SignInScreen until CancelTwoFactor finishes.
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Cancelling sign-in…");
          yield* Deferred.succeed(release2, undefined);
          yield* TestHost.settle;
          yield* Ref.set(gateClear, Option.none());
          yield* play.expect(Locator.testId("home-open")).toExist();
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(yield* Ref.get(clears)).toBe(2);

          // Reopening starts on Password, not Totp.
          yield* play.fire(Locator.testId("home-open"), "press", {});
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");

          // 4) Idle 2FA -> "Back" still pops even when clearCredentials fails with AuthStorageError.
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
          yield* Ref.set(failClear, true);
          yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
          yield* play.expect(Locator.testId("home-open")).toExist();
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          yield* Ref.set(failClear, false);

          // 5) Idle 2FA -> external stack pop (simulating native swipe-back) cancels via unmount finalizer.
          yield* play.fire(Locator.testId("home-open"), "press", {});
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
          play.root.send(HostMsg.SwipeBack());
          yield* TestHost.settle;
          yield* play.expect(Locator.testId("home-open")).toExist();
          expect((yield* auth.currentState)._tag).toBe("SignedOut");
          expect(yield* Ref.get(clears)).toBe(3);
          expect(yield* Ref.get(signOuts)).toBe(0);
          expect(yield* Ref.get(offlineRef)).toEqual(
            Option.some(savedSnapshot),
          );

          // 6) SignedIn -> "Done" never calls cancelTwoFactor or clears session credentials.
          yield* play.fire(Locator.testId("home-open"), "press", {});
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
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: SYNTHETIC_TOTP,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");
          const clearsBeforeDone = yield* Ref.get(clears);
          yield* play.fire(Locator.testId("sign-in-back"), "activate", {});
          yield* play.expect(Locator.testId("home-open")).toExist();
          expect((yield* auth.currentState)._tag).toBe("Authenticated");
          expect(yield* Ref.get(clears)).toBe(clearsBeforeDone);
          expect(yield* Ref.get(signOuts)).toBe(0);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "completes sign-up through SignInScreen, SubmitSignIn.layer and real AuthSession with trimmed fields",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const server = yield* makeServer("https://join-seam.example.test");
        const signUpBodies: Array<unknown> = [];
        const name = "Sam Reader";
        const email = "new.reader@example.test";
        const password = "long enough password";
        const syntheticTransport = Layer.succeed(PrivateAuthTransport, {
          send: (_handle, request) => {
            const path = request.url.slice(server.authBaseUrl.length);
            if (path === AUTH_PATHS.signUpEmail) {
              signUpBodies.push(
                JSON.parse(
                  new TextDecoder().decode(
                    request.body._tag === "Uint8Array"
                      ? request.body.body
                      : new Uint8Array(),
                  ),
                ),
              );
              return Effect.succeed(
                jsonResponse(request, {
                  token: "synthetic-sign-up-token",
                  user: {
                    id: "synthetic_user_1",
                    email,
                    name,
                  },
                }),
              );
            }
            if (path === AUTH_PATHS.getSession) {
              return Effect.succeed(
                jsonResponse(request, {
                  session: {
                    id: "synthetic_session_1",
                    userId: "synthetic_user_1",
                    expiresAt: 1_700_003_600_000,
                  },
                  user: {
                    id: "synthetic_user_1",
                    email,
                    name,
                  },
                }),
              );
            }
            if (path === AUTH_PATHS.convexToken) {
              return Effect.succeed(
                jsonResponse(request, {
                  token: makeSyntheticJwt(server, 1_700_000_900),
                }),
              );
            }
            return Effect.succeed(
              jsonResponse(request, { error: "unexpected" }, 500),
            );
          },
          clearCredentials: () => Effect.void,
          resolveReader: () =>
            Effect.succeedSome(
              AdmittedReader.make({
                readerId: ReaderId.make("synthetic_reader_1"),
                isOwner: false,
              }),
            ),
          readOfflineReader: () => Effect.succeedNone,
          writeOfflineReader: () => Effect.void,
          clearOfflineReader: () => Effect.void,
        });

        const sessionLayer = makeAuthSessionLayer(server).pipe(
          Layer.provide(syntheticTransport),
        );
        const fullLayer = Layer.mergeAll(
          TestHost.layer(),
          TestDevice.layer("ios"),
          NativeRouter.layer({
            routes: TestRoute,
            prefixes: ["lyrid-effect://"],
          }),
          sessionLayer,
          SubmitSignIn.layer.pipe(Layer.provide(sessionLayer)),
          CancelTwoFactor.layer.pipe(Layer.provide(sessionLayer)),
        );

        yield* Effect.gen(function* () {
          const auth = yield* AuthSession;
          const play = yield* Play.make(SignInScreen, {});
          yield* play.fire(Locator.testId("sign-in-create-account"), "press");
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Create your account");
          yield* play
            .expect(Locator.text(/This creates an account on your own server/))
            .toExist();
          yield* play.fire(Locator.testId("sign-in-name"), "input", {
            value: `  ${name}  `,
          });
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: `  ${email}  `,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: password,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "press");
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");
          expect((yield* auth.currentState)._tag).toBe("Authenticated");
          expect(signUpBodies).toEqual([{ name, email, password }]);
          const serialized = JSON.stringify(play.root.log());
          expect(serialized).not.toContain(name);
          expect(serialized).not.toContain(email);
          expect(serialized).not.toContain(password);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "clears email when TwoFactorCancelled settles after observing an authenticated session",
    () =>
      Effect.gen(function* () {
        const hosted = yield* makeServer();
        const challengeEpoch = nextSessionEpoch(INITIAL_SESSION_EPOCH);
        const harness = yield* makeSessionHarness({
          _tag: "SignedOut",
          server: hosted,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const cancelEntered = yield* Deferred.make<void>();
        const releaseCancel = yield* Deferred.make<void>();
        yield* Effect.addFinalizer(() =>
          Deferred.succeed(releaseCancel, undefined).pipe(Effect.asVoid),
        );

        yield* Effect.gen(function* () {
          const play = yield* Play.make(SignInScreen, {});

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
          expect(secret(play.root.model()?.email)).toBe(SYNTHETIC_EMAIL);

          yield* play.fire(Locator.testId("sign-in-back-to-password"), "press");
          yield* Deferred.await(cancelEntered);

          // Another source completes authentication while CancelTwoFactor is still settling.
          yield* harness.emitState({
            _tag: "Authenticated",
            server: hosted,
            scope: AccountScope.make({
              serverOrigin: hosted.serverOrigin,
              sessionHandle: sessionHandleFor(hosted),
              authUserId: AuthUserId.make("synthetic_user_1"),
              readerId: ReaderId.make("synthetic_reader_1"),
              sessionId: SessionId.make("synthetic_session_1"),
              isOwner: false,
              epoch: nextSessionEpoch(challengeEpoch),
            }),
          });
          yield* Deferred.succeed(releaseCancel, undefined);
          yield* TestHost.settle;

          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");
          expect(secret(play.root.model()?.email)).toBe("");
          expect(secret(play.root.model()?.password)).toBe("");
          expect(secret(play.root.model()?.code)).toBe("");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              TestDevice.layer("ios"),
              NativeRouter.layer({
                routes: TestRoute,
                prefixes: ["lyrid-effect://"],
              }),
              harness.layer,
              SubmitSignIn.toLayer(({ expectedServerBinding }) =>
                Effect.succeed(
                  SignInResult.TwoFactorRequired({
                    serverBinding: expectedServerBinding,
                    epoch: challengeEpoch,
                  }),
                ),
              ),
              CancelTwoFactor.toLayer(() =>
                Deferred.succeed(cancelEntered, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseCancel)),
                  Effect.as(CancelTwoFactorResult.TwoFactorCancelled()),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );
});
