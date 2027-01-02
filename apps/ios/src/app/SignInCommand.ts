import { Effect, Equal, Match, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import {
  type AuthProtocolError,
  type AuthState,
  MIN_SIGN_UP_PASSWORD_LENGTH,
  SessionEpoch,
  type SignInError,
  type SignInInput,
} from "../auth/AuthModels";
import { AuthSession } from "../auth/AuthSession";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import { ServerOrigin } from "../discovery/ServerOrigin";

export function serverBindingFor(
  server: DiscoveredServer,
): Redacted.Redacted<string> {
  return Redacted.make(
    JSON.stringify([
      server.serverOrigin,
      server.sessionContainerKey,
      server.authBaseUrl,
      server.convexUrl,
      server.convexSiteUrl,
    ]),
  );
}

export const SignInServerSnapshot = Schema.Struct({
  serverOrigin: Schema.Redacted(ServerOrigin),
  serverBinding: Schema.Redacted(Schema.String),
  epoch: SessionEpoch,
  isDefaultServer: Schema.Boolean,
  supportsPassword: Schema.Boolean,
  serverSwitched: Schema.Boolean,
  sessionState: Schema.Literals([
    "signed_out",
    "awaiting_two_factor",
    "authenticated",
    "other",
  ]),
});
export interface SignInServerSnapshot extends Schema.Schema.Type<
  typeof SignInServerSnapshot
> {}

export function signInServerSnapshotFrom(
  state: AuthState,
): SignInServerSnapshot {
  const { epoch, sessionState } = Match.value(state).pipe(
    Match.tagsExhaustive({
      SignedOut: ({ epoch }) => ({
        epoch,
        sessionState: "signed_out" as const,
      }),
      Authenticating: ({ epoch, stage }) => ({
        epoch,
        sessionState:
          stage === "awaiting_two_factor"
            ? ("awaiting_two_factor" as const)
            : ("other" as const),
      }),
      Authenticated: ({ scope }) => ({
        epoch: scope.epoch,
        sessionState: "authenticated" as const,
      }),
      RenewalNeeded: ({ scope }) => ({
        epoch: scope.epoch,
        sessionState: "other" as const,
      }),
      LocallyUnlockedOffline: ({ epoch }) => ({
        epoch,
        sessionState: "other" as const,
      }),
    }),
  );
  return SignInServerSnapshot.make({
    serverOrigin: Redacted.make(state.server.serverOrigin),
    serverBinding: serverBindingFor(state.server),
    epoch,
    isDefaultServer: state.server.isDefaultServer,
    supportsPassword: state.server.capabilities.password,
    serverSwitched:
      state._tag === "SignedOut" && state.reason === "server_switched",
    sessionState,
  });
}

export const SignInSubmission = UiSchema.TaggedEnum({
  EmailPassword: {
    email: Schema.Redacted(Schema.String),
    password: Schema.Redacted(Schema.String),
  },
  EmailSignUp: {
    name: Schema.Redacted(Schema.String),
    email: Schema.Redacted(Schema.String),
    password: Schema.Redacted(Schema.String),
  },
  TwoFactorTotp: {
    code: Schema.Redacted(Schema.String),
  },
  TwoFactorBackupCode: {
    code: Schema.Redacted(Schema.String),
  },
  BrowserPasskeyHandoff: {
    code: Schema.Redacted(Schema.String),
    verifier: Schema.Redacted(Schema.String),
  },
});

export const SignInFailureReason = Schema.Literals([
  "credentials",
  "two_factor_code",
  "challenge_expired",
  "rate_limited",
  "session_expired",
  "network",
  "timeout",
  "redirect",
  "transport",
  "service",
  "server_changed",
  "interrupted",
  "storage",
  "passkey",
  "passkey_unavailable",
  "handoff_disabled",
  "email_taken",
  "sign_up_closed",
  "invalid_email",
  "password_too_short",
  "password_too_long",
  "sign_up_rate_limited",
  "sign_up_failed",
]);
export type SignInFailureReason = typeof SignInFailureReason.Type;

export const signInResultFields = {
  SignedIn: { serverBinding: Schema.Redacted(Schema.String) },
  TwoFactorRequired: {
    serverBinding: Schema.Redacted(Schema.String),
    epoch: SessionEpoch,
  },
  Refused: {},
  Failed: {
    reason: SignInFailureReason,
    challengeActive: Schema.Boolean,
  },
};

export const SignInResult = UiSchema.TaggedEnum(signInResultFields);

export const cancelTwoFactorResultFields = {
  TwoFactorCancelled: {},
  TwoFactorCancelFailed: {},
};

export const CancelTwoFactorResult = UiSchema.TaggedEnum(
  cancelTwoFactorResultFields,
);

const protocolFailureReason: Readonly<
  Record<AuthProtocolError["reason"], SignInFailureReason>
> = {
  malformed: "service",
  too_large: "service",
  redirect_refused: "redirect",
  invalid_token: "service",
  token_mismatch: "service",
  http_status: "service",
  transport_unavailable: "transport",
};

const signUpProtocolFailureReason: Readonly<
  Record<AuthProtocolError["reason"], SignInFailureReason>
> = {
  malformed: "sign_up_failed",
  too_large: "sign_up_failed",
  redirect_refused: "redirect",
  invalid_token: "sign_up_failed",
  token_mismatch: "sign_up_failed",
  http_status: "sign_up_failed",
  transport_unavailable: "transport",
};

function classifySignInError(
  submissionTag: (typeof SignInSubmission.Type)["_tag"],
  error: SignInError,
  challengeActive: boolean,
): typeof SignInResult.Type {
  const isTwoFactor =
    submissionTag === "TwoFactorTotp" ||
    submissionTag === "TwoFactorBackupCode";
  const isSignUp = submissionTag === "EmailSignUp";
  const keepChallenge = isTwoFactor && challengeActive;
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      "Auth.SessionRevoked": ({ reason }) =>
        Match.value(reason).pipe(
          Match.when("reader_refused", () => SignInResult.Refused()),
          Match.when("expired", () =>
            SignInResult.Failed({
              reason: "session_expired",
              challengeActive: false,
            }),
          ),
          Match.when("revoked", () =>
            SignInResult.Failed({
              reason: "session_expired",
              challengeActive: false,
            }),
          ),
          Match.exhaustive,
        ),
      "Auth.CredentialsRejected": ({ reason }) =>
        Match.value(reason).pipe(
          Match.when("invalid_credentials", () =>
            SignInResult.Failed({
              reason: "credentials",
              challengeActive: false,
            }),
          ),
          Match.when("invalid_two_factor_code", () =>
            SignInResult.Failed({
              reason: keepChallenge ? "two_factor_code" : "challenge_expired",
              challengeActive: keepChallenge,
            }),
          ),
          Match.when("rate_limited", () =>
            SignInResult.Failed({
              reason: "rate_limited",
              challengeActive: keepChallenge,
            }),
          ),
          Match.when("invalid_handoff", () =>
            SignInResult.Failed({ reason: "passkey", challengeActive: false }),
          ),
          Match.when("handoff_disabled", () =>
            SignInResult.Failed({
              reason: "handoff_disabled",
              challengeActive: false,
            }),
          ),
          Match.when("email_taken", () =>
            SignInResult.Failed({
              reason: "email_taken",
              challengeActive: false,
            }),
          ),
          Match.when("sign_up_closed", () =>
            SignInResult.Failed({
              reason: "sign_up_closed",
              challengeActive: false,
            }),
          ),
          Match.when("invalid_email", () =>
            SignInResult.Failed({
              reason: "invalid_email",
              challengeActive: false,
            }),
          ),
          Match.when("password_too_short", () =>
            SignInResult.Failed({
              reason: "password_too_short",
              challengeActive: false,
            }),
          ),
          Match.when("password_too_long", () =>
            SignInResult.Failed({
              reason: "password_too_long",
              challengeActive: false,
            }),
          ),
          Match.when("sign_up_rate_limited", () =>
            SignInResult.Failed({
              reason: "sign_up_rate_limited",
              challengeActive: false,
            }),
          ),
          Match.when("sign_up_failed", () =>
            SignInResult.Failed({
              reason: "sign_up_failed",
              challengeActive: false,
            }),
          ),
          Match.exhaustive,
        ),
      "Auth.SessionRequired": () =>
        SignInResult.Failed({
          reason: "challenge_expired",
          challengeActive: false,
        }),
      "Auth.Offline": ({ reason }) =>
        SignInResult.Failed({
          reason,
          challengeActive: keepChallenge,
        }),
      "Auth.ProtocolError": ({ reason }) =>
        SignInResult.Failed({
          reason: isSignUp
            ? signUpProtocolFailureReason[reason]
            : protocolFailureReason[reason],
          challengeActive: keepChallenge,
        }),
      "Auth.ScopeChanged": ({ reason }) =>
        SignInResult.Failed({
          reason: Match.value(reason).pipe(
            Match.when("server_switched", () => "server_changed" as const),
            Match.when("signed_out", () => "interrupted" as const),
            Match.when("epoch_stale", () => "interrupted" as const),
            Match.exhaustive,
          ),
          challengeActive: false,
        }),
      "Auth.StorageError": () =>
        SignInResult.Failed({
          reason: "storage",
          challengeActive: false,
        }),
    }),
  );
}

export class SubmitSignIn extends Command.Service<SubmitSignIn>()(
  "App.signIn",
  {
    args: {
      expectedServerBinding: Schema.Redacted(Schema.String),
      submission: SignInSubmission,
    },
    success: SignInResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* AuthSession;
      return Effect.fnUntraced(function* ({
        expectedServerBinding,
        submission,
      }: {
        readonly expectedServerBinding: Redacted.Redacted<string>;
        readonly submission: typeof SignInSubmission.Type;
      }) {
        const before = yield* session.currentState;
        if (
          !Equal.equals(serverBindingFor(before.server), expectedServerBinding)
        ) {
          return SignInResult.Failed({
            reason: "server_changed",
            challengeActive: false,
          });
        }
        const input = SignInSubmission.match(submission, {
          EmailPassword: ({ email, password }): SignInInput => ({
            _tag: "EmailPassword",
            email: Redacted.value(email),
            password,
          }),
          EmailSignUp: ({ name, email, password }): SignInInput => ({
            _tag: "EmailSignUp",
            name: Redacted.value(name),
            email: Redacted.value(email),
            password,
          }),
          TwoFactorTotp: ({ code }): SignInInput => ({
            _tag: "TwoFactorTotp",
            code,
          }),
          TwoFactorBackupCode: ({ code }): SignInInput => ({
            _tag: "TwoFactorBackupCode",
            code,
          }),
          BrowserPasskeyHandoff: ({ code, verifier }): SignInInput => ({
            _tag: "BrowserPasskeyHandoff",
            code,
            verifier,
          }),
        });
        return yield* session.signIn(input).pipe(
          Effect.matchEffect({
            onSuccess: (outcome) =>
              session.currentState.pipe(
                Effect.map((after) => {
                  const serverBinding = serverBindingFor(after.server);
                  if (!Equal.equals(serverBinding, expectedServerBinding)) {
                    return SignInResult.Failed({
                      reason: "server_changed",
                      challengeActive: false,
                    });
                  }
                  return Match.value(outcome).pipe(
                    Match.tagsExhaustive({
                      Authenticated: () =>
                        SignInResult.SignedIn({ serverBinding }),
                      TwoFactorRequired: ({ epoch }) =>
                        SignInResult.TwoFactorRequired({
                          serverBinding,
                          epoch,
                        }),
                    }),
                  );
                }),
              ),
            onFailure: (error) =>
              session.currentState.pipe(
                Effect.map((state) =>
                  classifySignInError(
                    submission._tag,
                    error,
                    state._tag === "Authenticating" &&
                      state.stage === "awaiting_two_factor",
                  ),
                ),
              ),
          }),
        );
      });
    }),
  );
}

export class CancelTwoFactor extends Command.Service<CancelTwoFactor>()(
  "App.cancelTwoFactor",
  {
    args: {
      expectedServerBinding: Schema.Redacted(Schema.String),
      epoch: SessionEpoch,
    },
    success: CancelTwoFactorResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const session = yield* AuthSession;
      return Effect.fnUntraced(function* ({
        expectedServerBinding,
        epoch,
      }: {
        readonly expectedServerBinding: Redacted.Redacted<string>;
        readonly epoch: SessionEpoch;
      }) {
        const before = yield* session.currentState;
        if (
          !Equal.equals(serverBindingFor(before.server), expectedServerBinding)
        ) {
          return CancelTwoFactorResult.TwoFactorCancelled();
        }
        return yield* session
          .cancelTwoFactor({
            serverOrigin: before.server.serverOrigin,
            epoch,
          })
          .pipe(
            Effect.match({
              onSuccess: () => CancelTwoFactorResult.TwoFactorCancelled(),
              onFailure: (error) =>
                Match.value(error).pipe(
                  Match.tagsExhaustive({
                    "Auth.ScopeChanged": () =>
                      CancelTwoFactorResult.TwoFactorCancelled(),
                    "Auth.StorageError": () =>
                      CancelTwoFactorResult.TwoFactorCancelFailed(),
                  }),
                ),
            }),
          );
      });
    }),
  );
}

export const signInFailureText: Readonly<Record<SignInFailureReason, string>> =
  {
    credentials: "Couldn't sign in. Check your email and password.",
    two_factor_code:
      "That code wasn't accepted. Try a fresh code or a recovery code.",
    challenge_expired:
      "Your sign-in check expired. Sign in with your email and password again.",
    rate_limited: "Too many attempts. Wait a minute and try again.",
    session_expired:
      "Your sign-in session expired before sign-in finished. Try again.",
    network: "Could not reach the server. Check your connection and try again.",
    timeout:
      "The server took too long to respond. Check your connection and try again.",
    redirect:
      "The server redirected the sign-in request. Check the selected server and try again.",
    transport:
      "This build cannot sign in right now. Install an updated Lyrid Effect build, then try again.",
    service: "The server could not finish sign-in. Try again later.",
    server_changed:
      "The selected server changed before sign-in finished. Try again.",
    interrupted: "Sign-in was interrupted before it finished. Try again.",
    storage: "Could not update your sign-in session on this device. Try again.",
    passkey: "Passkey sign-in didn’t finish. Try again or use your password.",
    passkey_unavailable:
      "This build can’t sign in with a passkey. Use your email and password instead.",
    handoff_disabled:
      "Browser passkey sign-in is disabled on this server. Use your email and password instead.",
    email_taken: "This email already has an account. Sign in instead.",
    sign_up_closed: "This server isn’t accepting new accounts.",
    invalid_email: "Enter a valid email address.",
    password_too_short: `Use at least ${MIN_SIGN_UP_PASSWORD_LENGTH} characters in your password.`,
    password_too_long: "This password is too long. Choose a shorter one.",
    sign_up_rate_limited: "Too many sign-ups right now. Try again later.",
    sign_up_failed: "Couldn’t create your account. Try again.",
  };
