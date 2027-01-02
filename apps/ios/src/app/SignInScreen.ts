import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  Linking,
} from "@effect/ui-native/kit";
import { Effect, Equal, Match, Option, Redacted, Schema, Stream } from "effect";
import {
  Command,
  Component,
  Renderer,
  Router,
  Subscription,
  UiSchema,
} from "effect/ui";
import {
  type AuthState,
  MIN_SIGN_UP_PASSWORD_LENGTH,
  SessionEpoch,
} from "../auth/AuthModels";
import { AuthSession } from "../auth/AuthSession";
import type { ServerOrigin } from "../discovery/ServerOrigin";
import {
  CancelTwoFactor,
  cancelTwoFactorResultFields,
  SignInFailureReason,
  signInFailureText,
  signInResultFields,
  SignInServerSnapshot,
  signInServerSnapshotFrom,
  SignInSubmission,
  SubmitSignIn,
} from "./SignInCommand";
import { nativeButtons } from "../ui/native";
import { filledButton, loading, screen, text, textButton } from "../ui/pieces";
import { theme } from "../ui/theme";
import { type } from "../ui/type";
import { AppRoute } from "./Routes";

const EMPTY_SECRET = Redacted.make("");

const CLEARED_CREDENTIALS = {
  name: EMPTY_SECRET,
  email: EMPTY_SECRET,
  password: EMPTY_SECRET,
  code: EMPTY_SECRET,
} as const;

const CANCELLED_TEXT = "Sign-in cancelled. You can try again when ready.";
const REFUSED_DETAIL =
  "This account can't open the reader. It may be turned off. Ask the person who runs this server, or sign in with a different account.";

const emailInputRef = Native.ref("sign-in-email");
const passwordInputRef = Native.ref("sign-in-password");

const focusCommand = (name: string, ref: typeof passwordInputRef) =>
  Command.make(name, {}, () =>
    Effect.flatMap(
      Renderer.Refs.use((refs) => refs.lookup(ref)),
      (node) =>
        Native.Host.useSync((host) => {
          if (Option.isSome(node)) host.focus(node.value);
          return Component.noop;
        }),
    ),
  );

const FocusEmail = focusCommand("SignIn.focusEmail", emailInputRef);
const FocusPassword = focusCommand("SignIn.focusPassword", passwordInputRef);

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const Step = Schema.Literals([
  "Password",
  "Totp",
  "Recovery",
  "Join",
  "Refused",
]);
type Step = typeof Step.Type;

const Status = UiSchema.TaggedEnum({
  Idle: {},
  Passkey: {},
  Submitting: {},
  Cancelling: { after: Schema.Literals(["password", "leave"]) },
  Cancelled: {},
  Failed: { reason: SignInFailureReason },
  SignedIn: {},
});

const Message = UiSchema.TaggedEnum({
  SessionObserved: { snapshot: SignInServerSnapshot },
  NameChanged: { name: Schema.Redacted(Schema.String) },
  EmailChanged: { email: Schema.Redacted(Schema.String) },
  PasswordChanged: { password: Schema.Redacted(Schema.String) },
  CodeChanged: { code: Schema.Redacted(Schema.String) },
  FocusEmail: {},
  FocusPassword: {},
  CreateAccount: {},
  Submit: {},
  UseRecoveryCode: {},
  UseAuthenticatorCode: {},
  ReturnToPassword: {},
  Cancel: {},
  Inactive: {},
  Backgrounded: {},
  Active: {},
  Leave: {},
  ChooseServer: {},
  OpenPrivacy: {},
  Passkey: {},
  PasskeyCode: {
    code: Schema.Redacted(Schema.String),
    verifier: Schema.Redacted(Schema.String),
  },
  PasskeyCancelled: {},
  PasskeyFailed: { reason: Schema.Literals(["unavailable", "failed"]) },
  ...signInResultFields,
  ...cancelTwoFactorResultFields,
});

const NATIVE_PASSKEY_MODULE = "LyridPasskeySession";

const NativePasskeyAuthenticate = Schema.declare(
  (
    value,
  ): value is (requestId: string, serverOrigin: string) => Promise<unknown> =>
    typeof value === "function",
);
const NativePasskeyCancel = Schema.declare(
  (value): value is (requestId: string) => Promise<unknown> =>
    typeof value === "function",
);
const isNativePasskeySession = Schema.is(
  Schema.Struct({
    authenticate: NativePasskeyAuthenticate,
    cancelRequest: NativePasskeyCancel,
  }),
);
const decodePasskeyResult = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.String, verifier: Schema.String }),
);
const NativePasskeyFailure = Schema.Literals([
  "cancelled",
  "unavailable",
  "invalid",
  "failed",
]);
const decodePasskeyFailure = Schema.decodeUnknownOption(
  Schema.Struct({ code: NativePasskeyFailure }),
);

let nextPasskeyRequest = 0;

const RequestPasskey = Command.make(
  "SignIn.passkey",
  { args: { serverOrigin: Schema.Redacted(Schema.String) } },
  ({ serverOrigin }) =>
    Effect.gen(function* () {
      const device = yield* Native.Device;
      const native: unknown =
        device.os === "ios" ? device.module(NATIVE_PASSKEY_MODULE) : undefined;
      if (!isNativePasskeySession(native)) {
        return Message.PasskeyFailed({ reason: "unavailable" });
      }
      nextPasskeyRequest += 1;
      const requestId = `passkey-${nextPasskeyRequest}`;
      yield* Effect.acquireRelease(Effect.void, () =>
        Effect.promise(() =>
          native.cancelRequest(requestId).catch(() => undefined),
        ),
      );
      return yield* Effect.tryPromise({
        try: () => native.authenticate(requestId, Redacted.value(serverOrigin)),
        catch: (raw): typeof NativePasskeyFailure.Type => {
          const decoded = decodePasskeyFailure(raw);
          return Option.isSome(decoded) ? decoded.value.code : "failed";
        },
      }).pipe(
        Effect.map((raw) => {
          const decoded = decodePasskeyResult(raw);
          return Option.isSome(decoded)
            ? Message.PasskeyCode({
                code: Redacted.make(decoded.value.code),
                verifier: Redacted.make(decoded.value.verifier),
              })
            : Message.PasskeyFailed({ reason: "failed" });
        }),
        Effect.catch((code) =>
          Effect.succeed(
            code === "cancelled"
              ? Message.PasskeyCancelled()
              : Message.PasskeyFailed({
                  reason: code === "unavailable" ? "unavailable" : "failed",
                }),
          ),
        ),
      );
    }),
);

const Model = Schema.Struct({
  server: Schema.NullOr(SignInServerSnapshot),
  step: Step,
  challengeEpoch: Schema.NullOr(SessionEpoch),
  name: Schema.Redacted(Schema.String),
  email: Schema.Redacted(Schema.String),
  password: Schema.Redacted(Schema.String),
  code: Schema.Redacted(Schema.String),
  status: Status,
});
type SignInModel = typeof Model.Type;

const isBusyStatus = (status: typeof Status.Type) =>
  status._tag === "Submitting" ||
  status._tag === "Passkey" ||
  status._tag === "Cancelling";

const inputStyle = (): Native.TextStyle & Native.ViewStyle => ({
  backgroundColor: theme.surface,
  borderWidth: 1,
  borderColor: theme.rule,
  borderRadius: 6,
  paddingHorizontal: 14,
  paddingVertical: 12,
  minHeight: 48,
  color: theme.ink,
  fontSize: 17,
});

const watchAuthSession = Subscription.make(
  "sign-in-session",
  Stream.unwrap(
    Effect.gen(function* () {
      const session = yield* AuthSession;
      const pull = yield* Stream.toPull(session.changes);
      const initial = yield* session.currentState;
      let activeChallenge:
        | { readonly serverOrigin: ServerOrigin; readonly epoch: SessionEpoch }
        | undefined;

      const trackState = (state: AuthState) => {
        activeChallenge =
          state._tag === "Authenticating" &&
          state.stage === "awaiting_two_factor"
            ? { serverOrigin: state.server.serverOrigin, epoch: state.epoch }
            : undefined;
        return signInServerSnapshotFrom(state);
      };

      const initialSnapshot = trackState(initial);
      yield* Effect.addFinalizer(() =>
        activeChallenge === undefined
          ? Effect.void
          : session.cancelTwoFactor(activeChallenge).pipe(Effect.ignore),
      );

      return Stream.concat(
        Stream.make(initialSnapshot),
        Stream.fromPull(Effect.succeed(pull)).pipe(
          Stream.filter((event) => event._tag === "StateChanged"),
          Stream.map((event) => trackState(event.state)),
        ),
      );
    }),
  ).pipe(Stream.map((snapshot) => Message.SessionObserved({ snapshot }))),
);

function pendingSubmission(model: SignInModel):
  | {
      readonly expectedServerBinding: Redacted.Redacted<string>;
      readonly submission: typeof SignInSubmission.Type;
    }
  | undefined {
  const server = model.server;
  if (
    server === null ||
    isBusyStatus(model.status) ||
    model.status._tag === "SignedIn"
  ) {
    return undefined;
  }
  const submission = Match.value(model.step).pipe(
    Match.when("Password", () =>
      server.supportsPassword &&
      Redacted.value(model.email).trim().length > 0 &&
      Redacted.value(model.password).length > 0
        ? SignInSubmission.EmailPassword({
            email: model.email,
            password: model.password,
          })
        : undefined,
    ),
    Match.when("Totp", () =>
      Redacted.value(model.code).trim().length > 0
        ? SignInSubmission.TwoFactorTotp({ code: model.code })
        : undefined,
    ),
    Match.when("Recovery", () =>
      Redacted.value(model.code).trim().length > 0
        ? SignInSubmission.TwoFactorBackupCode({ code: model.code })
        : undefined,
    ),
    Match.when("Join", () =>
      server.supportsPassword &&
      Redacted.value(model.name).trim().length > 0 &&
      Redacted.value(model.email).trim().length > 0 &&
      Redacted.value(model.password).length > 0
        ? SignInSubmission.EmailSignUp({
            name: model.name,
            email: model.email,
            password: model.password,
          })
        : undefined,
    ),
    Match.when("Refused", () => undefined),
    Match.exhaustive,
  );
  if (submission === undefined) return undefined;
  return { expectedServerBinding: server.serverBinding, submission };
}

function cancelledFields(step: Step) {
  return {
    step: Match.value(step).pipe(
      Match.when("Totp", () => "Password" as const),
      Match.when("Recovery", () => "Password" as const),
      Match.when("Password", () => "Password" as const),
      Match.when("Join", () => "Join" as const),
      Match.when("Refused", () => "Refused" as const),
      Match.exhaustive,
    ),
    challengeEpoch: null,
    password: EMPTY_SECRET,
    code: EMPTY_SECRET,
    status: Status.Cancelled(),
  };
}

function headingTitle(model: SignInModel): string {
  if (model.status._tag === "SignedIn") return "Signed in";
  return Match.value(model.step).pipe(
    Match.when("Password", () => "Your reading desk"),
    Match.when("Totp", () => "One more check"),
    Match.when("Recovery", () => "One more check"),
    Match.when("Join", () => "Create your account"),
    Match.when("Refused", () => "No access right now"),
    Match.exhaustive,
  );
}

function headingDetail(model: SignInModel): string {
  if (model.status._tag === "SignedIn") {
    return "Your reading desk is connected on this device.";
  }
  return Match.value(model.step).pipe(
    Match.when(
      "Password",
      () =>
        "Signing in syncs your library, reading position, notes and ratings with Lyrid. You can read on this device without an account.",
    ),
    Match.when("Totp", () => "Enter the code from your authenticator app."),
    Match.when(
      "Recovery",
      () => "Enter one of the recovery codes you saved. Each works once.",
    ),
    Match.when("Join", () =>
      model.server?.isDefaultServer === true
        ? "Your library, reading position, notes and ratings sync across your devices. Lyrid can’t reset a password by email, so save yours in a password manager."
        : "This creates an account on your own server. Save your password in a password manager.",
    ),
    Match.when("Refused", () => REFUSED_DETAIL),
    Match.exhaustive,
  );
}

function serverLabel(server: SignInServerSnapshot | null): string {
  return server === null
    ? "Loading selected server…"
    : Redacted.value(server.serverOrigin);
}

function statusText(model: SignInModel): string | null {
  return Status.match(model.status, {
    Idle: () => {
      if (model.server === null) return "Loading selected server…";
      if (model.step === "Join" && !model.server.supportsPassword) {
        return "Creating an account is disabled on this server.";
      }
      return model.step === "Password" && !model.server.supportsPassword
        ? "Password sign-in is disabled on this server."
        : null;
    },
    Passkey: () => "Waiting for your passkey…",
    Submitting: () => {
      if (model.step === "Join") return "Creating your account…";
      if (model.step === "Password") return "Signing in…";
      return "Verifying code…";
    },
    Cancelling: () => "Cancelling sign-in…",
    Cancelled: () => CANCELLED_TEXT,
    Failed: ({ reason }) => signInFailureText[reason],
    SignedIn: () => "Signed in.",
  });
}

export const SignInScreen = Native.component({
  name: "SignInScreen",
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: () => ({
    server: null,
    step: "Password",
    challengeEpoch: null,
    ...CLEARED_CREDENTIALS,
    status: Status.Idle(),
  }),

  update: {
    SessionObserved: ($, { snapshot }) => {
      const prev = $.model.server;
      const serverChanged =
        prev !== null &&
        (!Equal.equals(prev.serverBinding, snapshot.serverBinding) ||
          snapshot.serverSwitched);
      if (prev === null || serverChanged) {
        const keepStatus =
          $.model.status._tag === "Cancelling" ||
          (serverChanged &&
            $.model.status._tag === "Failed" &&
            $.model.status.reason === "server_changed");
        const observedStatus =
          snapshot.sessionState === "authenticated"
            ? Status.SignedIn()
            : Status.Idle();
        const nextStatus = keepStatus ? $.model.status : observedStatus;
        const awaitingTwoFactor =
          snapshot.sessionState === "awaiting_two_factor";
        const next = $.evolve({
          server: snapshot,
          step: awaitingTwoFactor ? "Totp" : "Password",
          challengeEpoch: awaitingTwoFactor ? snapshot.epoch : null,
          ...CLEARED_CREDENTIALS,
          status: nextStatus,
        });
        return serverChanged
          ? next.run(
              Command.interrupt(SubmitSignIn),
              Command.interrupt(RequestPasskey),
            )
          : next;
      }
      if (isBusyStatus($.model.status)) {
        return $.evolve({ server: snapshot });
      }
      return Match.value(snapshot.sessionState).pipe(
        Match.when("authenticated", () =>
          $.model.status._tag === "SignedIn"
            ? $.evolve({ server: snapshot, challengeEpoch: null })
            : $.evolve({
                server: snapshot,
                step: "Password",
                challengeEpoch: null,
                ...CLEARED_CREDENTIALS,
                status: Status.SignedIn(),
              }),
        ),
        Match.when("signed_out", () => {
          if ($.model.status._tag === "SignedIn") {
            return $.evolve({
              server: snapshot,
              step: "Password",
              challengeEpoch: null,
              ...CLEARED_CREDENTIALS,
              status: Status.Idle(),
            });
          }
          if ($.model.step === "Totp" || $.model.step === "Recovery") {
            return $.evolve({
              server: snapshot,
              step: "Password",
              challengeEpoch: null,
              password: EMPTY_SECRET,
              code: EMPTY_SECRET,
              status: Status.Failed({ reason: "challenge_expired" }),
            }).run(announce(signInFailureText.challenge_expired));
          }
          return $.evolve({ server: snapshot, challengeEpoch: null });
        }),
        Match.when("awaiting_two_factor", () =>
          $.model.step === "Totp" || $.model.step === "Recovery"
            ? $.evolve({ server: snapshot, challengeEpoch: snapshot.epoch })
            : $.evolve({ server: snapshot }),
        ),
        Match.when("other", () => $.evolve({ server: snapshot })),
        Match.exhaustive,
      );
    },
    NameChanged: ($, { name }) => {
      if (isBusyStatus($.model.status)) return $;
      return $.evolve({ name, status: Status.Idle() });
    },
    EmailChanged: ($, { email }) => {
      if (isBusyStatus($.model.status)) return $;
      return $.evolve({ email, status: Status.Idle() });
    },
    PasswordChanged: ($, { password }) => {
      if (isBusyStatus($.model.status)) return $;
      return $.evolve({ password, status: Status.Idle() });
    },
    CodeChanged: ($, { code }) => {
      if (isBusyStatus($.model.status)) return $;
      return $.evolve({ code, status: Status.Idle() });
    },
    FocusEmail: ($) => {
      if (
        isBusyStatus($.model.status) ||
        $.model.step !== "Join" ||
        $.model.server?.supportsPassword !== true
      ) {
        return $;
      }
      return $.run(FocusEmail.make());
    },
    FocusPassword: ($) => {
      if (
        isBusyStatus($.model.status) ||
        ($.model.step !== "Password" && $.model.step !== "Join") ||
        $.model.server?.supportsPassword !== true
      ) {
        return $;
      }
      return $.run(FocusPassword.make());
    },
    CreateAccount: ($) => {
      if (
        $.model.server?.supportsPassword !== true ||
        $.model.step !== "Password" ||
        isBusyStatus($.model.status) ||
        $.model.status._tag === "SignedIn"
      ) {
        return $;
      }
      return $.evolve({
        step: "Join",
        challengeEpoch: null,
        password: EMPTY_SECRET,
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    Passkey: ($) => {
      const server = $.model.server;
      if (
        server === null ||
        $.model.step !== "Password" ||
        isBusyStatus($.model.status) ||
        $.model.status._tag === "SignedIn"
      ) {
        return $;
      }
      return $.evolve({ status: Status.Passkey() })
        .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
        .run(
          RequestPasskey.make({
            serverOrigin: Redacted.make(Redacted.value(server.serverOrigin)),
          }),
        );
    },
    PasskeyCode: ($, { code, verifier }) => {
      if ($.model.status._tag !== "Passkey" || $.model.server === null) {
        return $;
      }
      return $.evolve({ status: Status.Submitting() }).run(
        SubmitSignIn.make({
          expectedServerBinding: $.model.server.serverBinding,
          submission: SignInSubmission.BrowserPasskeyHandoff({
            code,
            verifier,
          }),
        }),
      );
    },
    PasskeyCancelled: ($) =>
      $.model.status._tag === "Passkey"
        ? $.evolve({ status: Status.Idle() })
        : $,
    PasskeyFailed: ($, { reason }) => {
      if ($.model.status._tag !== "Passkey") return $;
      const failure =
        reason === "unavailable" ? "passkey_unavailable" : "passkey";
      return $.evolve({
        status: Status.Failed({ reason: failure }),
      }).run(announce(signInFailureText[failure]));
    },
    Submit: ($) => {
      const pending = pendingSubmission($.model);
      if (pending === undefined) return $;
      if (
        $.model.step === "Join" &&
        Redacted.value($.model.password).length < MIN_SIGN_UP_PASSWORD_LENGTH
      ) {
        return $.evolve({
          status: Status.Failed({ reason: "password_too_short" }),
        }).run(announce(signInFailureText.password_too_short));
      }
      return $.evolve({ status: Status.Submitting() })
        .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
        .run(SubmitSignIn.make(pending));
    },
    UseRecoveryCode: ($) => {
      if (isBusyStatus($.model.status) || $.model.step !== "Totp") {
        return $;
      }
      return $.evolve({
        step: "Recovery",
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    UseAuthenticatorCode: ($) => {
      if (isBusyStatus($.model.status) || $.model.step !== "Recovery") {
        return $;
      }
      return $.evolve({
        step: "Totp",
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    ReturnToPassword: ($) => {
      if (isBusyStatus($.model.status)) return $;
      if (
        ($.model.step === "Totp" || $.model.step === "Recovery") &&
        $.model.server !== null &&
        $.model.challengeEpoch !== null
      ) {
        return $.evolve({
          step: "Password",
          challengeEpoch: null,
          password: EMPTY_SECRET,
          code: EMPTY_SECRET,
          status: Status.Cancelling({ after: "password" }),
        })
          .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
          .run(
            CancelTwoFactor.make({
              expectedServerBinding: $.model.server.serverBinding,
              epoch: $.model.challengeEpoch,
            }),
          );
      }
      return $.evolve({
        step: "Password",
        challengeEpoch: null,
        name: EMPTY_SECRET,
        password: EMPTY_SECRET,
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    Cancel: ($) => {
      if ($.model.status._tag === "Passkey") {
        return $.evolve({ status: Status.Idle() })
          .run(Command.interrupt(RequestPasskey))
          .run(announce(CANCELLED_TEXT));
      }
      if ($.model.status._tag !== "Submitting") return $;
      return $.evolve(cancelledFields($.model.step))
        .run(Command.interrupt(SubmitSignIn))
        .run(announce(CANCELLED_TEXT));
    },
    Inactive: ($) => {
      if ($.model.status._tag === "Passkey") {
        return $.evolve({ password: EMPTY_SECRET, code: EMPTY_SECRET });
      }
      if ($.model.status._tag !== "Submitting") return $;
      return $.evolve(cancelledFields($.model.step)).run(
        Command.interrupt(SubmitSignIn),
      );
    },
    Backgrounded: ($) => {
      if ($.model.status._tag === "Passkey") {
        return $.evolve({ password: EMPTY_SECRET, code: EMPTY_SECRET });
      }
      if ($.model.status._tag === "Submitting") {
        return $.evolve(cancelledFields($.model.step)).run(
          Command.interrupt(SubmitSignIn),
        );
      }
      return $.evolve({ password: EMPTY_SECRET, code: EMPTY_SECRET });
    },
    Active: ($) => $,
    ChooseServer: ($) => {
      if (isBusyStatus($.model.status) || $.model.step !== "Password") return $;
      return $.evolve(CLEARED_CREDENTIALS).run(
        Router.replace(
          AppRoute,
          AppRoute.Server({ search: { signIn: true } }),
        ).pipe(Command.asNoop),
      );
    },
    OpenPrivacy: ($) =>
      $.model.server === null
        ? $
        : $.run(
            Linking.Open.make({
              url: `${Redacted.value($.model.server.serverOrigin)}/privacy`,
            }).pipe(Command.asNoop),
          ),
    Leave: ($) => {
      if ($.model.status._tag === "Cancelling") {
        if ($.model.status.after === "leave") return $;
        return $.evolve({
          ...CLEARED_CREDENTIALS,
          status: Status.Cancelling({ after: "leave" }),
        }).run(Keyboard.Dismiss.make().pipe(Command.asNoop));
      }
      if ($.model.status._tag === "Submitting") {
        return $.evolve({
          step: "Password",
          challengeEpoch: null,
          ...CLEARED_CREDENTIALS,
          status: Status.Cancelled(),
        })
          .run(Command.interrupt(SubmitSignIn))
          .run(Command.interrupt(RequestPasskey))
          .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
          .run(Router.Back.make().pipe(Command.asNoop));
      }
      if (
        ($.model.step === "Totp" || $.model.step === "Recovery") &&
        $.model.server !== null &&
        $.model.challengeEpoch !== null
      ) {
        return $.evolve({
          step: "Password",
          challengeEpoch: null,
          ...CLEARED_CREDENTIALS,
          status: Status.Cancelling({ after: "leave" }),
        })
          .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
          .run(
            CancelTwoFactor.make({
              expectedServerBinding: $.model.server.serverBinding,
              epoch: $.model.challengeEpoch,
            }),
          );
      }
      return $.evolve({
        step: "Password",
        challengeEpoch: null,
        ...CLEARED_CREDENTIALS,
      })
        .run(Command.interrupt(RequestPasskey))
        .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
        .run(Router.Back.make().pipe(Command.asNoop));
    },
    TwoFactorCancelled: ($) => {
      if ($.model.status._tag !== "Cancelling") return $;
      if ($.model.status.after === "leave") {
        return $.evolve({ status: Status.Idle() }).run(
          Router.Back.make().pipe(Command.asNoop),
        );
      }
      return $.model.server?.sessionState === "authenticated"
        ? $.evolve({ ...CLEARED_CREDENTIALS, status: Status.SignedIn() })
        : $.evolve({ status: Status.Idle() });
    },
    TwoFactorCancelFailed: ($) => {
      if ($.model.status._tag !== "Cancelling") return $;
      if ($.model.status.after === "leave") {
        return $.evolve({ status: Status.Failed({ reason: "storage" }) }).run(
          Router.Back.make().pipe(Command.asNoop),
        );
      }
      return $.evolve({ status: Status.Failed({ reason: "storage" }) }).run(
        announce(signInFailureText.storage),
      );
    },
    SignedIn: ($, { serverBinding }) => {
      if ($.model.status._tag !== "Submitting") return $;
      if (
        $.model.server !== null &&
        !Equal.equals($.model.server.serverBinding, serverBinding)
      ) {
        return $;
      }
      return $.evolve({
        step: "Password",
        challengeEpoch: null,
        ...CLEARED_CREDENTIALS,
        status: Status.SignedIn(),
      }).run(announce("Signed in."));
    },
    TwoFactorRequired: ($, { serverBinding, epoch }) => {
      if ($.model.status._tag !== "Submitting") return $;
      if (
        $.model.server !== null &&
        !Equal.equals($.model.server.serverBinding, serverBinding)
      ) {
        return $;
      }
      return $.evolve({
        step: "Totp",
        challengeEpoch: epoch,
        password: EMPTY_SECRET,
        code: EMPTY_SECRET,
        status: Status.Idle(),
      }).run(
        announce("One more check. Enter the code from your authenticator app."),
      );
    },
    Refused: ($) => {
      if ($.model.status._tag !== "Submitting") return $;
      return $.evolve({
        step: "Refused",
        challengeEpoch: null,
        ...CLEARED_CREDENTIALS,
        status: Status.Idle(),
      }).run(announce(REFUSED_DETAIL));
    },
    Failed: ($, { reason, challengeActive }) => {
      if ($.model.status._tag !== "Submitting") return $;
      if (reason === "server_changed") {
        return $.evolve({
          step: "Password",
          challengeEpoch: null,
          ...CLEARED_CREDENTIALS,
          status: Status.Failed({ reason }),
        }).run(announce(signInFailureText[reason]));
      }
      const inTwoFactor =
        $.model.step === "Totp" || $.model.step === "Recovery";
      const nextStep: Step =
        inTwoFactor && !challengeActive ? "Password" : $.model.step;
      return $.evolve({
        step: nextStep,
        challengeEpoch: nextStep === "Password" ? null : $.model.challengeEpoch,
        password:
          nextStep === "Password" || nextStep === "Join"
            ? $.model.password
            : EMPTY_SECRET,
        code: EMPTY_SECRET,
        status: Status.Failed({ reason }),
      }).run(announce(signInFailureText[reason]));
    },
  },
  subscriptions: () => [
    watchAuthSession,
    AppState.onChange((state) =>
      Match.value(state).pipe(
        Match.when("active", () => Message.Active()),
        Match.when("background", () => Message.Backgrounded()),
        Match.when("inactive", () => Message.Inactive()),
        Match.when("unknown", () => Message.Inactive()),
        Match.exhaustive,
      ),
    ),
  ],
  view: (h, model) => {
    const isSubmitting = model.status._tag === "Submitting";
    const isCancelling = model.status._tag === "Cancelling";
    const isBusy = isSubmitting || isCancelling;
    const isLeaving = isCancelling && model.status.after === "leave";
    const isSignedIn = model.status._tag === "SignedIn";
    const supportsPassword = model.server?.supportsPassword === true;
    const isAlert = model.status._tag === "Failed" || model.step === "Refused";
    const isTwoFactor = model.step === "Totp" || model.step === "Recovery";
    const isJoin = model.step === "Join";
    let actionLabel = "Verify and sign in";
    if (model.step === "Password") actionLabel = "Sign in";
    else if (isJoin) actionLabel = "Create my account";

    const status = statusText(model);
    const note = (words: string) => text(h, words, type.footnote, theme.pencil);
    const label = (words: string) =>
      text(h, words, type.subheadline, theme.soft);
    const link = (
      words: string,
      onPress: typeof Message.Type,
      testID: string,
    ) =>
      textButton(h, { label: words, disabled: isBusy, onPress })
        .style({ alignSelf: "center" })
        .prop("testID", testID);

    return screen(h).children(
      h.view.style({ paddingHorizontal: 16, paddingTop: 6 }).children(
        h.view.style({ width: 88 }).children(
          nativeButtons(h, {
            id: "sign-in-back",
            items: [
              {
                id: "close",
                title: isSignedIn ? "Done" : "Close",
                label: isSignedIn ? "Done" : "Close",
                disabled: isLeaving,
              },
            ],
            onPress: () => Message.Leave(),
          }),
        ),
      ),
      h.scroll
        .prop("automaticallyAdjustKeyboardInsets", true)
        .prop("keyboardDismissMode", "interactive")
        .keyboardShouldPersistTaps("handled")
        .children(
          h.view
            .style({
              width: "100%",
              maxWidth: 420,
              alignSelf: "center",
              paddingHorizontal: 24,
              paddingVertical: 32,
              gap: 20,
            })
            .children(
              h.view
                .style({ gap: 10 })
                .children(
                  text(h, headingTitle(model), type.largeTitle)
                    .prop("testID", "sign-in-heading")
                    .prop("role", "heading"),
                  text(h, headingDetail(model), type.subheadline, theme.pencil),
                ),
              note(serverLabel(model.server)).prop("testID", "sign-in-server"),
              !isSignedIn &&
                !isBusy &&
                model.step === "Password" &&
                model.server !== null &&
                textButton(h, {
                  label: model.server.isDefaultServer
                    ? "Use your own server"
                    : "Change server",
                  onPress: Message.ChooseServer(),
                }).prop("testID", "sign-in-change-server"),
              !isSignedIn &&
                model.step === "Password" &&
                model.server !== null &&
                h.view.style({ gap: 12 }).children(
                  filledButton(h, {
                    label: "Continue with a passkey",
                    disabled: isBusy,
                    onPress: Message.Passkey(),
                  })
                    .prop("testID", "sign-in-passkey")
                    .style({ alignSelf: "stretch" }),
                  note("Or sign in with your email and password below."),
                ),
              !isSignedIn &&
                (model.step === "Password" || isJoin) &&
                h.view.style({ gap: 8 }).children(
                  isJoin &&
                    h.view.style({ gap: 8 }).children(
                      label("Your name"),
                      h.input
                        .prop("testID", "sign-in-name")
                        .prop("accessibilityLabel", "Your name")
                        .prop("accessibilityHint", "Enter your name")
                        .prop("accessibilityState", {
                          disabled: isBusy || !supportsPassword,
                        })
                        .prop("value", Redacted.value(model.name))
                        .prop("autoCapitalize", "words")
                        .prop("autoCorrect", false)
                        .prop("returnKeyType", "next")
                        .prop("editable", !isBusy && supportsPassword)
                        .prop("maxLength", 100)
                        .prop("textContentType", "name")
                        .style(inputStyle())
                        .on("input", ({ value }) =>
                          Message.NameChanged({ name: Redacted.make(value) }),
                        )
                        .on("submit", () => Message.FocusEmail()),
                    ),
                  label("Email"),
                  h.input
                    .ref(emailInputRef)
                    .prop("testID", "sign-in-email")
                    .prop("accessibilityLabel", "Email")
                    .prop(
                      "accessibilityHint",
                      isJoin
                        ? "Enter the email address for your new account"
                        : "Enter the email address for your Lyrid account",
                    )
                    .prop("accessibilityState", {
                      disabled: isBusy || !supportsPassword,
                    })
                    .prop("value", Redacted.value(model.email))
                    .prop("keyboardType", "email-address")
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .prop("returnKeyType", "next")
                    .prop("editable", !isBusy && supportsPassword)
                    .prop("maxLength", 320)
                    .prop("textContentType", "username")
                    .style(inputStyle())
                    .on("input", ({ value }) =>
                      Message.EmailChanged({ email: Redacted.make(value) }),
                    )
                    .on("submit", () => Message.FocusPassword()),
                  label("Password"),
                  h.input
                    .ref(passwordInputRef)
                    .prop("testID", "sign-in-password")
                    .prop("accessibilityLabel", "Password")
                    .prop(
                      "accessibilityHint",
                      isJoin
                        ? "Choose a password of at least 12 characters"
                        : "Enter your account password",
                    )
                    .prop("accessibilityState", {
                      disabled: isBusy || !supportsPassword,
                    })
                    .prop("value", Redacted.value(model.password))
                    .prop("secureTextEntry", true)
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .prop("returnKeyType", "go")
                    .prop("editable", !isBusy && supportsPassword)
                    .prop("maxLength", 512)
                    .prop(
                      "textContentType",
                      isJoin ? "newPassword" : "password",
                    )
                    .style(inputStyle())
                    .on("input", ({ value }) =>
                      Message.PasswordChanged({
                        password: Redacted.make(value),
                      }),
                    )
                    .on("submit", () => Message.Submit()),
                  note(
                    isJoin
                      ? `Use at least ${MIN_SIGN_UP_PASSWORD_LENGTH} characters.`
                      : "Lyrid can’t reset a password yet.",
                  ),
                ),
              !isSignedIn &&
                isTwoFactor &&
                h.view.style({ gap: 8 }).children(
                  label(
                    model.step === "Totp"
                      ? "Authenticator code"
                      : "Recovery code",
                  ),
                  h.input
                    .prop("testID", "sign-in-code")
                    .prop(
                      "accessibilityLabel",
                      model.step === "Totp"
                        ? "Authenticator code"
                        : "Recovery code",
                    )
                    .prop(
                      "accessibilityHint",
                      model.step === "Totp"
                        ? "Enter the code from your authenticator app"
                        : "Enter one of your saved recovery codes",
                    )
                    .prop("accessibilityState", { disabled: isBusy })
                    .prop("value", Redacted.value(model.code))
                    .prop(
                      "keyboardType",
                      model.step === "Totp" ? "number-pad" : "ascii-capable",
                    )
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .prop("returnKeyType", "go")
                    .prop("editable", !isBusy)
                    .prop("maxLength", 128)
                    .prop("textContentType", "oneTimeCode")
                    .style(inputStyle())
                    .on("input", ({ value }) =>
                      Message.CodeChanged({ code: Redacted.make(value) }),
                    )
                    .on("submit", () => Message.Submit()),
                ),
              isBusy &&
                loading(h, "Please wait…").prop("testID", "sign-in-busy"),
              status !== null &&
                text(
                  h,
                  status,
                  type.subheadline,
                  isAlert ? theme.loud : theme.soft,
                )
                  .prop("testID", "sign-in-status")
                  .prop("role", isAlert ? "alert" : "status")
                  .prop("accessibilityLiveRegion", "polite"),
              !isSignedIn &&
                model.step !== "Refused" &&
                filledButton(h, {
                  label: isBusy ? "Please wait…" : actionLabel,
                  disabled: pendingSubmission(model) === undefined,
                  onPress: Message.Submit(),
                }).prop("testID", "sign-in-submit"),
              !isSignedIn &&
                model.step === "Password" &&
                supportsPassword &&
                link(
                  "Create an account",
                  Message.CreateAccount(),
                  "sign-in-create-account",
                ),
              !isSignedIn &&
                isJoin &&
                link(
                  "Back to sign in",
                  Message.ReturnToPassword(),
                  "sign-in-back-to-sign-in",
                ),
              !isSignedIn &&
                model.step === "Totp" &&
                link(
                  "Use a recovery code",
                  Message.UseRecoveryCode(),
                  "sign-in-use-recovery",
                ),
              !isSignedIn &&
                model.step === "Recovery" &&
                link(
                  "Use an authenticator code",
                  Message.UseAuthenticatorCode(),
                  "sign-in-use-totp",
                ),
              !isSignedIn &&
                isTwoFactor &&
                link(
                  "Back to sign in",
                  Message.ReturnToPassword(),
                  "sign-in-back-to-password",
                ),
              !isSignedIn &&
                model.step === "Refused" &&
                filledButton(h, {
                  label: "Use another account",
                  onPress: Message.ReturnToPassword(),
                }).prop("testID", "sign-in-try-another"),
              isSubmitting &&
                textButton(h, {
                  label: isJoin ? "Cancel account creation" : "Cancel sign-in",
                  onPress: Message.Cancel(),
                })
                  .style({ alignSelf: "center" })
                  .prop("testID", "sign-in-cancel"),
              textButton(h, {
                label: "Privacy policy",
                disabled: isBusy,
                onPress: Message.OpenPrivacy(),
              }),
            ),
        ),
    );
  },
});
