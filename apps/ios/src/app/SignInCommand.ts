import { Effect, Equal, Match, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import type {
  AuthProtocolError,
  AuthState,
  SignInError,
  SignInInput,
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
  const sessionState = Match.value(state).pipe(
    Match.tagsExhaustive({
      SignedOut: () => "signed_out" as const,
      Authenticating: ({ stage }) =>
        stage === "awaiting_two_factor"
          ? ("awaiting_two_factor" as const)
          : ("other" as const),
      Authenticated: () => "authenticated" as const,
      RenewalNeeded: () => "other" as const,
      LocallyUnlockedOffline: () => "other" as const,
    }),
  );
  return SignInServerSnapshot.make({
    serverOrigin: Redacted.make(state.server.serverOrigin),
    serverBinding: serverBindingFor(state.server),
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
  TwoFactorTotp: {
    code: Schema.Redacted(Schema.String),
  },
  TwoFactorBackupCode: {
    code: Schema.Redacted(Schema.String),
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
]);
export type SignInFailureReason = typeof SignInFailureReason.Type;

export const signInResultFields = {
  SignedIn: { serverBinding: Schema.Redacted(Schema.String) },
  TwoFactorRequired: {},
  Refused: {},
  Failed: {
    reason: SignInFailureReason,
    challengeActive: Schema.Boolean,
  },
};

export const SignInResult = UiSchema.TaggedEnum(signInResultFields);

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

function classifySignInError(
  isTwoFactor: boolean,
  error: SignInError,
  challengeActive: boolean,
): typeof SignInResult.Type {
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
            SignInResult.Failed({ reason: "service", challengeActive: false }),
          ),
          Match.when("handoff_disabled", () =>
            SignInResult.Failed({ reason: "service", challengeActive: false }),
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
          reason: protocolFailureReason[reason],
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
          TwoFactorTotp: ({ code }): SignInInput => ({
            _tag: "TwoFactorTotp",
            code,
          }),
          TwoFactorBackupCode: ({ code }): SignInInput => ({
            _tag: "TwoFactorBackupCode",
            code,
          }),
        });
        return yield* session.signIn(input).pipe(
          Effect.matchEffect({
            onSuccess: (outcome) =>
              Match.value(outcome).pipe(
                Match.tagsExhaustive({
                  Authenticated: () =>
                    session.currentState.pipe(
                      Effect.map((after) => {
                        const serverBinding = serverBindingFor(after.server);
                        return Equal.equals(
                          serverBinding,
                          expectedServerBinding,
                        )
                          ? SignInResult.SignedIn({ serverBinding })
                          : SignInResult.Failed({
                              reason: "server_changed",
                              challengeActive: false,
                            });
                      }),
                    ),
                  TwoFactorRequired: () =>
                    Effect.succeed(SignInResult.TwoFactorRequired()),
                }),
              ),
            onFailure: (error) =>
              session.currentState.pipe(
                Effect.map((state) =>
                  classifySignInError(
                    submission._tag !== "EmailPassword",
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
    storage: "Could not save your sign-in session on this device. Try again.",
  };
