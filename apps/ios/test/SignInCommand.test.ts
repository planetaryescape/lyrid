import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import {
  Effect,
  Equal,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { UiSchema } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import {
  AccountScope,
  AuthCredentialsRejected,
  AuthOffline,
  AuthProtocolError,
  AuthScopeChanged,
  AuthStorageError,
  type AuthState,
  AuthUserId,
  INITIAL_SESSION_EPOCH,
  nextSessionEpoch,
  ReaderId,
  SessionEpoch,
  SessionId,
  SessionRequired,
  SessionRevoked,
  sessionHandleFor,
  type SignInError,
  type SignInInput,
  type SignInOutcome,
  type SignOutError,
} from "../src/auth/AuthModels";
import { AuthSession } from "../src/auth/AuthSession";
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
  cancelTwoFactorResultFields,
  serverBindingFor,
  type SignInFailureReason,
  signInFailureText,
  SignInResult,
  signInResultFields,
  signInServerSnapshotFrom,
  SignInSubmission,
  SubmitSignIn,
} from "../src/app/SignInCommand";

const SYNTHETIC_EMAIL = "reader@example.test";
const SYNTHETIC_PASSWORD = "synthetic-password-value-1234";
const SYNTHETIC_TOTP = "654321";
const SYNTHETIC_RECOVERY = "SYNTH-RECOV-1234";

const RunnerMessage = UiSchema.TaggedEnum({
  Run: {
    expectedServerBinding: Schema.Redacted(Schema.String),
    submission: SignInSubmission,
  },
  ...signInResultFields,
});

const CommandRunner = Native.component({
  name: "SignInCommandRunner",
  model: Schema.NullOr(SignInResult),
  message: RunnerMessage,
  restore: false,
}).make({
  init: () => null,
  update: {
    Run: ($, { expectedServerBinding, submission }) =>
      $.run(SubmitSignIn.make({ expectedServerBinding, submission })),
    SignedIn: ($, { serverBinding }) =>
      $.set(SignInResult.SignedIn({ serverBinding })),
    TwoFactorRequired: ($, { serverBinding, epoch }) =>
      $.set(SignInResult.TwoFactorRequired({ serverBinding, epoch })),
    Refused: ($) => $.set(SignInResult.Refused()),
    Failed: ($, { reason, challengeActive }) =>
      $.set(SignInResult.Failed({ reason, challengeActive })),
  },
  view: (h) => h.view.prop("testID", "runner"),
});

const makeServer = (
  originInput: string = DEFAULT_SERVER_ORIGIN,
  overrides: {
    readonly authBaseUrl?: string;
    readonly convexUrl?: string;
    readonly convexSiteUrl?: string;
  } = {},
): Effect.Effect<DiscoveredServer> =>
  parseServerOrigin(originInput).pipe(
    Effect.flatMap((origin) =>
      parseMobileServerConfig(origin, {
        version: 1,
        authBaseUrl: overrides.authBaseUrl ?? `${origin}/api/auth`,
        convexUrl: overrides.convexUrl ?? "https://fixture-reader.convex.cloud",
        convexSiteUrl:
          overrides.convexSiteUrl ?? "https://fixture-reader.convex.site",
        capabilities: {
          password: true,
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

const makeScope = (server: DiscoveredServer): AccountScope =>
  AccountScope.make({
    serverOrigin: server.serverOrigin,
    sessionHandle: sessionHandleFor(server),
    authUserId: AuthUserId.make("synthetic_user"),
    readerId: ReaderId.make("synthetic_reader"),
    sessionId: SessionId.make("synthetic_session"),
    isOwner: false,
    epoch: INITIAL_SESSION_EPOCH,
  });

function commandTestLayer(
  stateRef: Ref.Ref<AuthState>,
  onSignIn: (input: SignInInput) => Effect.Effect<SignInOutcome, SignInError>,
  onCancelTwoFactor: (expected: {
    readonly serverOrigin: ServerOrigin;
    readonly epoch: SessionEpoch;
  }) => Effect.Effect<boolean, SignOutError> = () =>
    Effect.die("Unexpected cancelTwoFactor"),
) {
  const sessionLayer = Layer.succeed(AuthSession, {
    currentState: Ref.get(stateRef),
    currentScope: Effect.fail(new SessionRequired({ reason: "signed_out" })),
    changes: Stream.never,
    restore: Effect.die("Unexpected restore"),
    unlockOffline: Effect.die("Unexpected unlockOffline"),
    signIn: onSignIn,
    cancelTwoFactor: onCancelTwoFactor,
    acquireToken: () => Effect.die("Unexpected acquireToken"),
    invalidateToken: () => Effect.die("Unexpected invalidateToken"),
    signOut: Effect.die("Unexpected signOut"),
    switchServer: () => Effect.die("Unexpected switchServer"),
  });
  return Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    SubmitSignIn.layer.pipe(Layer.provide(sessionLayer)),
    CancelTwoFactor.layer.pipe(Layer.provide(sessionLayer)),
  );
}

describe("SubmitSignIn", () => {
  it.effect(
    "forwards password, TOTP, and recovery submissions to AuthSession.signIn and redacts args and outcomes",
    () =>
      Effect.gen(function* () {
        const origin: ServerOrigin = yield* parseServerOrigin(
          "https://read.example.test:8443",
        );
        const server = yield* makeServer(origin);
        const expectedServerBinding = serverBindingFor(server);
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "SignedOut",
          server,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const calls = yield* Ref.make<ReadonlyArray<SignInInput>>([]);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          yield* play.expect(Locator.testId("runner")).toExist();

          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.EmailPassword({
                email: Redacted.make(SYNTHETIC_EMAIL),
                password: Redacted.make(SYNTHETIC_PASSWORD),
              }),
            }),
          );
          yield* TestHost.settle;
          const twoFactorResult = play.root.model();
          expect(twoFactorResult?._tag).toBe("TwoFactorRequired");
          if (twoFactorResult?._tag === "TwoFactorRequired") {
            expect(twoFactorResult.epoch).toBe(
              nextSessionEpoch(INITIAL_SESSION_EPOCH),
            );
            expect(
              Equal.equals(
                twoFactorResult.serverBinding,
                expectedServerBinding,
              ),
            ).toBe(true);
          }

          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorTotp({
                code: Redacted.make(SYNTHETIC_TOTP),
              }),
            }),
          );
          yield* TestHost.settle;
          const totpResult = play.root.model();
          expect(totpResult?._tag).toBe("SignedIn");
          if (totpResult?._tag === "SignedIn") {
            expect(
              Equal.equals(totpResult.serverBinding, expectedServerBinding),
            ).toBe(true);
          }

          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorBackupCode({
                code: Redacted.make(SYNTHETIC_RECOVERY),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("SignedIn");

          const log = JSON.stringify(play.root.log());
          expect(log).not.toContain(SYNTHETIC_EMAIL);
          expect(log).not.toContain(SYNTHETIC_PASSWORD);
          expect(log).not.toContain(SYNTHETIC_TOTP);
          expect(log).not.toContain(SYNTHETIC_RECOVERY);
          expect(log).not.toContain("read.example.test");
          expect(log).not.toContain("fixture-reader.convex");
        }).pipe(
          Effect.provide(
            commandTestLayer(stateRef, (input) =>
              Ref.update(calls, (prev) => [...prev, input]).pipe(
                Effect.as(
                  input._tag === "EmailPassword"
                    ? ({
                        _tag: "TwoFactorRequired",
                        epoch: nextSessionEpoch(INITIAL_SESSION_EPOCH),
                      } satisfies SignInOutcome)
                    : ({
                        _tag: "Authenticated",
                        scope: makeScope(server),
                      } satisfies SignInOutcome),
                ),
              ),
            ),
          ),
        );

        const seen = yield* Ref.get(calls);
        expect(seen).toHaveLength(3);
        expect(seen[0]?._tag).toBe("EmailPassword");
        if (seen[0]?._tag === "EmailPassword") {
          expect(seen[0].email).toBe(SYNTHETIC_EMAIL);
          expect(Redacted.value(seen[0].password)).toBe(SYNTHETIC_PASSWORD);
        }
        expect(seen[1]?._tag).toBe("TwoFactorTotp");
        if (seen[1]?._tag === "TwoFactorTotp") {
          expect(Redacted.value(seen[1].code)).toBe(SYNTHETIC_TOTP);
        }
        expect(seen[2]?._tag).toBe("TwoFactorBackupCode");
        if (seen[2]?._tag === "TwoFactorBackupCode") {
          expect(Redacted.value(seen[2].code)).toBe(SYNTHETIC_RECOVERY);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "forwards sign-up submissions to AuthSession.signIn and keeps personal details out of logs",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer();
        const expectedServerBinding = serverBindingFor(server);
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "SignedOut",
          server,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });
        const calls = yield* Ref.make<ReadonlyArray<SignInInput>>([]);
        const syntheticName = "Synthetic New Reader";

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.EmailSignUp({
                name: Redacted.make(syntheticName),
                email: Redacted.make(SYNTHETIC_EMAIL),
                password: Redacted.make(SYNTHETIC_PASSWORD),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("SignedIn");
          const log = JSON.stringify(play.root.log());
          expect(log).not.toContain(syntheticName);
          expect(log).not.toContain(SYNTHETIC_EMAIL);
          expect(log).not.toContain(SYNTHETIC_PASSWORD);
          expect(log).not.toContain("fixture-reader.convex");
        }).pipe(
          Effect.provide(
            commandTestLayer(stateRef, (input) =>
              Ref.update(calls, (prev) => [...prev, input]).pipe(
                Effect.as({
                  _tag: "Authenticated",
                  scope: makeScope(server),
                } satisfies SignInOutcome),
              ),
            ),
          ),
        );
        const seen = yield* Ref.get(calls);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
          _tag: "EmailSignUp",
          name: syntheticName,
          email: SYNTHETIC_EMAIL,
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "maps sign-up rejections and protocol failures to account-creation messages",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer();
        const expectedServerBinding = serverBindingFor(server);
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "SignedOut",
          server,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "signed_out",
        });
        const errors: ReadonlyArray<
          readonly [SignInError, SignInFailureReason]
        > = [
          [
            new AuthCredentialsRejected({ reason: "email_taken" }),
            "email_taken",
          ],
          [
            new AuthCredentialsRejected({ reason: "sign_up_closed" }),
            "sign_up_closed",
          ],
          [
            new AuthCredentialsRejected({ reason: "invalid_email" }),
            "invalid_email",
          ],
          [
            new AuthCredentialsRejected({ reason: "password_too_short" }),
            "password_too_short",
          ],
          [
            new AuthCredentialsRejected({ reason: "password_too_long" }),
            "password_too_long",
          ],
          [
            new AuthCredentialsRejected({ reason: "sign_up_rate_limited" }),
            "sign_up_rate_limited",
          ],
          [
            new AuthCredentialsRejected({ reason: "sign_up_failed" }),
            "sign_up_failed",
          ],
          [
            new AuthProtocolError({ reason: "http_status", status: 500 }),
            "sign_up_failed",
          ],
        ];
        let current: SignInError = new AuthCredentialsRejected({
          reason: "email_taken",
        });
        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          for (const [error, expected] of errors) {
            current = error;
            play.root.send(
              RunnerMessage.Run({
                expectedServerBinding,
                submission: SignInSubmission.EmailSignUp({
                  name: Redacted.make("Sam"),
                  email: Redacted.make(SYNTHETIC_EMAIL),
                  password: Redacted.make(SYNTHETIC_PASSWORD),
                }),
              }),
            );
            yield* TestHost.settle;
            expect(play.root.model()).toEqual({
              _tag: "Failed",
              reason: expected,
              challengeActive: false,
            });
            expect(signInFailureText[expected]).not.toBe("");
          }
        }).pipe(
          Effect.provide(
            commandTestLayer(stateRef, () => Effect.fail(current)),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses submission before calling AuthSession.signIn when same-origin backend binding changed",
    () =>
      Effect.gen(function* () {
        const origin = "https://read.example.test";
        const serverA = yield* makeServer(origin, {
          convexUrl: "https://a.convex.cloud",
          convexSiteUrl: "https://a.convex.site",
        });
        const serverB = yield* makeServer(origin, {
          convexUrl: "https://b.convex.cloud",
          convexSiteUrl: "https://b.convex.site",
        });
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "SignedOut",
          server: serverB,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "server_switched",
        });

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding: serverBindingFor(serverA),
              submission: SignInSubmission.EmailPassword({
                email: Redacted.make(SYNTHETIC_EMAIL),
                password: Redacted.make(SYNTHETIC_PASSWORD),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: "server_changed",
            challengeActive: false,
          });
        }).pipe(
          Effect.provide(
            commandTestLayer(stateRef, () =>
              Effect.die(
                "Must not call AuthSession.signIn on mismatched binding",
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "maps reader_refused to Refused and distinguishes retryable 2FA errors from lost challenges",
    () =>
      Effect.gen(function* () {
        const server = yield* makeServer();
        const expectedServerBinding = serverBindingFor(server);
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "Authenticating",
          server,
          epoch: INITIAL_SESSION_EPOCH,
          stage: "awaiting_two_factor",
        });
        const nextError = yield* Ref.make<Option.Option<SignInError>>(
          Option.none(),
        );

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});

          yield* Ref.set(
            nextError,
            Option.some(new SessionRevoked({ reason: "reader_refused" })),
          );
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.EmailPassword({
                email: Redacted.make(SYNTHETIC_EMAIL),
                password: Redacted.make(SYNTHETIC_PASSWORD),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("Refused");

          // Retryable 2FA failures keep challengeActive: true while AuthSession awaits 2FA.
          yield* Ref.set(
            nextError,
            Option.some(
              new AuthCredentialsRejected({
                reason: "invalid_two_factor_code",
              }),
            ),
          );
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorTotp({
                code: Redacted.make(SYNTHETIC_TOTP),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: "two_factor_code",
            challengeActive: true,
          });

          yield* Ref.set(
            nextError,
            Option.some(
              new AuthCredentialsRejected({ reason: "rate_limited" }),
            ),
          );
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorTotp({
                code: Redacted.make(SYNTHETIC_TOTP),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: "rate_limited",
            challengeActive: true,
          });

          // Challenge lost: AuthSession returned to SignedOut.
          yield* Ref.set(stateRef, {
            _tag: "SignedOut",
            server,
            epoch: INITIAL_SESSION_EPOCH,
            reason: "initial",
          });
          yield* Ref.set(
            nextError,
            Option.some(
              new AuthCredentialsRejected({
                reason: "invalid_two_factor_code",
              }),
            ),
          );
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorTotp({
                code: Redacted.make(SYNTHETIC_TOTP),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: "challenge_expired",
            challengeActive: false,
          });

          yield* Ref.set(
            nextError,
            Option.some(new AuthOffline({ reason: "network" })),
          );
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorBackupCode({
                code: Redacted.make(SYNTHETIC_RECOVERY),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: "network",
            challengeActive: false,
          });

          yield* Ref.set(
            nextError,
            Option.some(
              new AuthProtocolError({ reason: "http_status", status: 500 }),
            ),
          );
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding,
              submission: SignInSubmission.TwoFactorBackupCode({
                code: Redacted.make(SYNTHETIC_RECOVERY),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: "service",
            challengeActive: false,
          });
        }).pipe(
          Effect.provide(
            commandTestLayer(stateRef, () =>
              Ref.get(nextError).pipe(
                Effect.flatMap((err) =>
                  Option.isSome(err)
                    ? Effect.fail(err.value)
                    : Effect.die("Expected error"),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  const errorCases: ReadonlyArray<{
    readonly label: string;
    readonly error: SignInError;
    readonly expected: SignInFailureReason;
  }> = [
    {
      label: "invalid credentials",
      error: new AuthCredentialsRejected({ reason: "invalid_credentials" }),
      expected: "credentials",
    },
    {
      label: "rate limited",
      error: new AuthCredentialsRejected({ reason: "rate_limited" }),
      expected: "rate_limited",
    },
    {
      label: "session expired",
      error: new SessionRevoked({ reason: "expired" }),
      expected: "session_expired",
    },
    {
      label: "session required",
      error: new SessionRequired({ reason: "signed_out" }),
      expected: "challenge_expired",
    },
    {
      label: "network offline",
      error: new AuthOffline({ reason: "network" }),
      expected: "network",
    },
    {
      label: "timeout offline",
      error: new AuthOffline({ reason: "timeout" }),
      expected: "timeout",
    },
    {
      label: "redirect refused",
      error: new AuthProtocolError({ reason: "redirect_refused", status: 302 }),
      expected: "redirect",
    },
    {
      label: "transport unavailable",
      error: new AuthProtocolError({ reason: "transport_unavailable" }),
      expected: "transport",
    },
    {
      label: "protocol http status",
      error: new AuthProtocolError({ reason: "http_status", status: 503 }),
      expected: "service",
    },
    {
      label: "server switched",
      error: new AuthScopeChanged({ reason: "server_switched" }),
      expected: "server_changed",
    },
    {
      label: "epoch stale",
      error: new AuthScopeChanged({ reason: "epoch_stale" }),
      expected: "interrupted",
    },
    {
      label: "storage error",
      error: new AuthStorageError({ reason: "unavailable" }),
      expected: "storage",
    },
  ];

  for (const { label, error, expected } of errorCases) {
    it.effect(`classifies ${label} without leaking secrets`, () =>
      Effect.gen(function* () {
        const server = yield* makeServer();
        const stateRef = yield* Ref.make<AuthState>({
          _tag: "SignedOut",
          server,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        });

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CommandRunner, {});
          play.root.send(
            RunnerMessage.Run({
              expectedServerBinding: serverBindingFor(server),
              submission: SignInSubmission.EmailPassword({
                email: Redacted.make(SYNTHETIC_EMAIL),
                password: Redacted.make(SYNTHETIC_PASSWORD),
              }),
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()).toEqual({
            _tag: "Failed",
            reason: expected,
            challengeActive: false,
          });
        }).pipe(
          Effect.provide(commandTestLayer(stateRef, () => Effect.fail(error))),
        );

        const text = signInFailureText[expected];
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toContain(SYNTHETIC_EMAIL);
        expect(text).not.toContain(SYNTHETIC_PASSWORD);
      }).pipe(Effect.scoped),
    );
  }
});

const CancelRunnerMessage = UiSchema.TaggedEnum({
  Run: {
    expectedServerBinding: Schema.Redacted(Schema.String),
    epoch: SessionEpoch,
  },
  ...cancelTwoFactorResultFields,
});

const CancelRunner = Native.component({
  name: "CancelTwoFactorRunner",
  model: Schema.NullOr(CancelTwoFactorResult),
  message: CancelRunnerMessage,
  restore: false,
}).make({
  init: () => null,
  update: {
    Run: ($, { expectedServerBinding, epoch }) =>
      $.run(CancelTwoFactor.make({ expectedServerBinding, epoch })),
    TwoFactorCancelled: ($) =>
      $.set(CancelTwoFactorResult.TwoFactorCancelled()),
    TwoFactorCancelFailed: ($) =>
      $.set(CancelTwoFactorResult.TwoFactorCancelFailed()),
  },
  view: (h) => h.view.prop("testID", "cancel-runner"),
});

describe("CancelTwoFactor", () => {
  it.effect(
    "carries epoch in SignInServerSnapshot, forwards fenced cancelTwoFactor, redacts server binding, and maps errors",
    () =>
      Effect.gen(function* () {
        const origin = "https://cancel.example.test:8443";
        const serverA = yield* makeServer(origin, {
          convexUrl: "https://a.convex.cloud",
          convexSiteUrl: "https://a.convex.site",
        });
        const serverB = yield* makeServer(origin, {
          convexUrl: "https://b.convex.cloud",
          convexSiteUrl: "https://b.convex.site",
        });
        const challengeEpoch = nextSessionEpoch(INITIAL_SESSION_EPOCH);
        const snapshot = signInServerSnapshotFrom({
          _tag: "Authenticating",
          server: serverA,
          epoch: challengeEpoch,
          stage: "awaiting_two_factor",
        });
        expect(snapshot.epoch).toBe(challengeEpoch);
        expect(snapshot.sessionState).toBe("awaiting_two_factor");

        const stateRef = yield* Ref.make<AuthState>({
          _tag: "Authenticating",
          server: serverA,
          epoch: challengeEpoch,
          stage: "awaiting_two_factor",
        });
        const calls = yield* Ref.make<
          ReadonlyArray<{
            readonly serverOrigin: ServerOrigin;
            readonly epoch: SessionEpoch;
          }>
        >([]);
        const mode = yield* Ref.make<"ok" | "scope_changed" | "storage">("ok");

        yield* Effect.gen(function* () {
          const play = yield* Play.make(CancelRunner, {});
          yield* play.expect(Locator.testId("cancel-runner")).toExist();

          // Matching server binding forwards { serverOrigin, epoch } and returns TwoFactorCancelled.
          play.root.send(
            CancelRunnerMessage.Run({
              expectedServerBinding: serverBindingFor(serverA),
              epoch: challengeEpoch,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("TwoFactorCancelled");

          // AuthScopeChanged maps cleanly to TwoFactorCancelled.
          yield* Ref.set(mode, "scope_changed");
          play.root.send(
            CancelRunnerMessage.Run({
              expectedServerBinding: serverBindingFor(serverA),
              epoch: challengeEpoch,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("TwoFactorCancelled");

          // AuthStorageError maps to TwoFactorCancelFailed.
          yield* Ref.set(mode, "storage");
          play.root.send(
            CancelRunnerMessage.Run({
              expectedServerBinding: serverBindingFor(serverA),
              epoch: challengeEpoch,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("TwoFactorCancelFailed");

          // Same-origin reconfigured backend skips AuthSession.cancelTwoFactor completely.
          yield* Ref.set(stateRef, {
            _tag: "Authenticating",
            server: serverB,
            epoch: challengeEpoch,
            stage: "awaiting_two_factor",
          });
          play.root.send(
            CancelRunnerMessage.Run({
              expectedServerBinding: serverBindingFor(serverA),
              epoch: challengeEpoch,
            }),
          );
          yield* TestHost.settle;
          expect(play.root.model()?._tag).toBe("TwoFactorCancelled");

          const log = JSON.stringify(play.root.log());
          expect(log).not.toContain("cancel.example.test");
          expect(log).not.toContain("a.convex");
          expect(log).not.toContain("b.convex");
        }).pipe(
          Effect.provide(
            commandTestLayer(
              stateRef,
              () => Effect.die("Unexpected signIn"),
              (expected) =>
                Effect.gen(function* () {
                  yield* Ref.update(calls, (prev) => [...prev, expected]);
                  const current = yield* Ref.get(mode);
                  if (current === "ok") return true;
                  if (current === "scope_changed") {
                    return yield* new AuthScopeChanged({
                      reason: "epoch_stale",
                    });
                  }
                  return yield* new AuthStorageError({
                    reason: "unavailable",
                  });
                }),
            ),
          ),
        );

        const seen = yield* Ref.get(calls);
        expect(seen).toHaveLength(3);
        expect(seen[0]).toEqual({
          serverOrigin: serverA.serverOrigin,
          epoch: challengeEpoch,
        });
      }).pipe(Effect.scoped),
  );
});
