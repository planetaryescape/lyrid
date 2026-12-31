import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Button,
  Keyboard,
  SafeArea,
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
import { AuthSession } from "../auth/AuthSession";
import {
  SignInFailureReason,
  signInFailureText,
  signInResultFields,
  SignInServerSnapshot,
  signInServerSnapshotFrom,
  SignInSubmission,
  SubmitSignIn,
} from "./SignInCommand";

const EMPTY_SECRET = Redacted.make("");

const CLEARED_CREDENTIALS = {
  email: EMPTY_SECRET,
  password: EMPTY_SECRET,
  code: EMPTY_SECRET,
} as const;

const CANCELLED_TEXT = "Sign-in cancelled. You can try again when ready.";
const REFUSED_DETAIL =
  "This account can't open the reader. It may be turned off. Ask the person who runs this server, or sign in with a different account.";

const passwordInputRef = Native.ref("sign-in-password");

const FocusPassword = Command.make("SignIn.focusPassword", {}, () =>
  Effect.flatMap(
    Renderer.Refs.use((refs) => refs.lookup(passwordInputRef)),
    (node) =>
      Native.Host.useSync((host) => {
        if (Option.isSome(node)) host.focus(node.value);
        return Component.noop;
      }),
  ),
);

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const Step = Schema.Literals(["Password", "Totp", "Recovery", "Refused"]);
type Step = typeof Step.Type;

const Status = UiSchema.TaggedEnum({
  Idle: {},
  Submitting: {},
  Cancelled: {},
  Failed: { reason: SignInFailureReason },
  SignedIn: {},
});

const Message = UiSchema.TaggedEnum({
  SessionObserved: { snapshot: SignInServerSnapshot },
  EmailChanged: { email: Schema.Redacted(Schema.String) },
  PasswordChanged: { password: Schema.Redacted(Schema.String) },
  CodeChanged: { code: Schema.Redacted(Schema.String) },
  FocusPassword: {},
  Submit: {},
  UseRecoveryCode: {},
  UseAuthenticatorCode: {},
  ReturnToPassword: {},
  Cancel: {},
  Inactive: {},
  Backgrounded: {},
  Active: {},
  Leave: {},
  ...signInResultFields,
});

const Model = Schema.Struct({
  server: Schema.NullOr(SignInServerSnapshot),
  step: Step,
  email: Schema.Redacted(Schema.String),
  password: Schema.Redacted(Schema.String),
  code: Schema.Redacted(Schema.String),
  status: Status,
});
type SignInModel = typeof Model.Type;

const INPUT_STYLE = {
  padding: 14,
  borderWidth: 1,
  borderColor: "#5e6659",
  borderRadius: 8,
  color: "#252b22",
  fontSize: 18,
} as const;

const watchAuthSession = Subscription.make(
  "sign-in-session",
  Stream.unwrap(
    Effect.gen(function* () {
      const session = yield* AuthSession;
      const pull = yield* Stream.toPull(session.changes);
      const initial = yield* session.currentState;
      return Stream.concat(
        Stream.make(signInServerSnapshotFrom(initial)),
        Stream.fromPull(Effect.succeed(pull)).pipe(
          Stream.filter((event) => event._tag === "StateChanged"),
          Stream.map((event) => signInServerSnapshotFrom(event.state)),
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
    model.status._tag === "Submitting" ||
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
      Match.when("Refused", () => "Refused" as const),
      Match.exhaustive,
    ),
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
    Match.when("Refused", () => REFUSED_DETAIL),
    Match.exhaustive,
  );
}

function serverLabel(server: SignInServerSnapshot | null): string {
  if (server === null) return "Loading selected server…";
  const origin = Redacted.value(server.serverOrigin);
  return server.isDefaultServer
    ? `Hosted server: ${origin}`
    : `Selected server: ${origin}`;
}

function statusText(model: SignInModel): string {
  return Status.match(model.status, {
    Idle: () => {
      if (model.server === null) return "Loading selected server…";
      return Match.value(model.step).pipe(
        Match.when("Password", () =>
          model.server !== null && !model.server.supportsPassword
            ? "Password sign-in is disabled on this server."
            : "Enter your email and password to sign in.",
        ),
        Match.when("Totp", () => "Enter your authenticator code to finish."),
        Match.when("Recovery", () => "Enter a saved recovery code to finish."),
        Match.when(
          "Refused",
          () => "This account cannot open the reader right now.",
        ),
        Match.exhaustive,
      );
    },
    Submitting: () =>
      model.step === "Password" ? "Signing in…" : "Verifying code…",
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
        const keepServerChangedError =
          serverChanged &&
          $.model.status._tag === "Failed" &&
          $.model.status.reason === "server_changed";
        const observedStatus =
          snapshot.sessionState === "authenticated"
            ? Status.SignedIn()
            : Status.Idle();
        const nextStatus = keepServerChangedError
          ? $.model.status
          : observedStatus;
        const next = $.evolve({
          server: snapshot,
          step:
            snapshot.sessionState === "awaiting_two_factor"
              ? "Totp"
              : "Password",
          ...CLEARED_CREDENTIALS,
          status: nextStatus,
        });
        return serverChanged ? next.run(Command.interrupt(SubmitSignIn)) : next;
      }
      if ($.model.status._tag === "Submitting") {
        return $.evolve({ server: snapshot });
      }
      return Match.value(snapshot.sessionState).pipe(
        Match.when("authenticated", () =>
          $.model.status._tag === "SignedIn"
            ? $.evolve({ server: snapshot })
            : $.evolve({
                server: snapshot,
                step: "Password",
                ...CLEARED_CREDENTIALS,
                status: Status.SignedIn(),
              }),
        ),
        Match.when("signed_out", () => {
          if ($.model.status._tag === "SignedIn") {
            return $.evolve({
              server: snapshot,
              step: "Password",
              ...CLEARED_CREDENTIALS,
              status: Status.Idle(),
            });
          }
          if ($.model.step === "Totp" || $.model.step === "Recovery") {
            return $.evolve({
              server: snapshot,
              step: "Password",
              password: EMPTY_SECRET,
              code: EMPTY_SECRET,
              status: Status.Failed({ reason: "challenge_expired" }),
            }).run(announce(signInFailureText.challenge_expired));
          }
          return $.evolve({ server: snapshot });
        }),
        Match.when("awaiting_two_factor", () => $.evolve({ server: snapshot })),
        Match.when("other", () => $.evolve({ server: snapshot })),
        Match.exhaustive,
      );
    },
    EmailChanged: ($, { email }) => {
      if ($.model.status._tag === "Submitting") return $;
      return $.evolve({ email, status: Status.Idle() });
    },
    PasswordChanged: ($, { password }) => {
      if ($.model.status._tag === "Submitting") return $;
      return $.evolve({ password, status: Status.Idle() });
    },
    CodeChanged: ($, { code }) => {
      if ($.model.status._tag === "Submitting") return $;
      return $.evolve({ code, status: Status.Idle() });
    },
    FocusPassword: ($) => {
      if (
        $.model.status._tag === "Submitting" ||
        $.model.step !== "Password" ||
        $.model.server?.supportsPassword !== true
      ) {
        return $;
      }
      return $.run(FocusPassword.make());
    },
    Submit: ($) => {
      const pending = pendingSubmission($.model);
      if (pending === undefined) return $;
      return $.evolve({ status: Status.Submitting() })
        .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
        .run(SubmitSignIn.make(pending));
    },
    UseRecoveryCode: ($) => {
      if ($.model.status._tag === "Submitting" || $.model.step !== "Totp") {
        return $;
      }
      return $.evolve({
        step: "Recovery",
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    UseAuthenticatorCode: ($) => {
      if ($.model.status._tag === "Submitting" || $.model.step !== "Recovery") {
        return $;
      }
      return $.evolve({
        step: "Totp",
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    ReturnToPassword: ($) => {
      if ($.model.status._tag === "Submitting") return $;
      return $.evolve({
        step: "Password",
        password: EMPTY_SECRET,
        code: EMPTY_SECRET,
        status: Status.Idle(),
      });
    },
    Cancel: ($) => {
      if ($.model.status._tag !== "Submitting") return $;
      return $.evolve(cancelledFields($.model.step))
        .run(Command.interrupt(SubmitSignIn))
        .run(announce(CANCELLED_TEXT));
    },
    Inactive: ($) => {
      if ($.model.status._tag !== "Submitting") return $;
      return $.evolve(cancelledFields($.model.step)).run(
        Command.interrupt(SubmitSignIn),
      );
    },
    Backgrounded: ($) => {
      if ($.model.status._tag === "Submitting") {
        return $.evolve(cancelledFields($.model.step)).run(
          Command.interrupt(SubmitSignIn),
        );
      }
      return $.evolve({ password: EMPTY_SECRET, code: EMPTY_SECRET });
    },
    Active: ($) => $,
    Leave: ($) =>
      $.evolve({
        step: "Password",
        ...CLEARED_CREDENTIALS,
        status:
          $.model.status._tag === "Submitting"
            ? Status.Cancelled()
            : $.model.status,
      })
        .run(Command.interrupt(SubmitSignIn))
        .run(Keyboard.Dismiss.make().pipe(Command.asNoop))
        .run(Router.Back.make().pipe(Command.asNoop)),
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
        ...CLEARED_CREDENTIALS,
        status: Status.SignedIn(),
      }).run(announce("Signed in."));
    },
    TwoFactorRequired: ($) => {
      if ($.model.status._tag !== "Submitting") return $;
      return $.evolve({
        step: "Totp",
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
        ...CLEARED_CREDENTIALS,
        status: Status.Idle(),
      }).run(announce(REFUSED_DETAIL));
    },
    Failed: ($, { reason, challengeActive }) => {
      if ($.model.status._tag !== "Submitting") return $;
      if (reason === "server_changed") {
        return $.evolve({
          step: "Password",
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
        password: nextStep === "Password" ? $.model.password : EMPTY_SECRET,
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
    const isSignedIn = model.status._tag === "SignedIn";
    const supportsPassword = model.server?.supportsPassword === true;
    const isAlert = model.status._tag === "Failed" || model.step === "Refused";
    const isTwoFactor = model.step === "Totp" || model.step === "Recovery";
    const actionLabel =
      model.step === "Password" ? "Sign in" : "Verify and sign in";

    return SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.scroll
          .prop("automaticallyAdjustKeyboardInsets", true)
          .prop("keyboardDismissMode", "interactive")
          .keyboardShouldPersistTaps("handled")
          .children(
            h.view.style({ padding: 28, gap: 20 }).children(
              h.text
                .prop("testID", "sign-in-heading")
                .prop("role", "heading")
                .style({ color: "#252b22", fontSize: 32 })
                .children(headingTitle(model)),
              h.text
                .style({ color: "#5e6659", fontSize: 16, lineHeight: 24 })
                .children(headingDetail(model)),
              h.text
                .prop("testID", "sign-in-server")
                .style({ color: "#5e6659", fontSize: 14 })
                .children(serverLabel(model.server)),
              !isSignedIn &&
                model.step === "Password" &&
                h.view.style({ gap: 14 }).children(
                  h.text
                    .style({ color: "#252b22", fontSize: 14 })
                    .children("Email"),
                  h.input
                    .prop("testID", "sign-in-email")
                    .prop("accessibilityLabel", "Email")
                    .prop(
                      "accessibilityHint",
                      "Enter the email address for your Lyrid account",
                    )
                    .prop("accessibilityState", {
                      disabled: isSubmitting || !supportsPassword,
                    })
                    .prop("value", Redacted.value(model.email))
                    .prop("placeholder", "you@example.com")
                    .prop("keyboardType", "email-address")
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .prop("returnKeyType", "next")
                    .prop("editable", !isSubmitting && supportsPassword)
                    .prop("maxLength", 320)
                    .prop("textContentType", "username")
                    .style(INPUT_STYLE)
                    .on("input", ({ value }) =>
                      Message.EmailChanged({ email: Redacted.make(value) }),
                    )
                    .on("submit", () => Message.FocusPassword()),
                  h.text
                    .style({ color: "#252b22", fontSize: 14 })
                    .children("Password"),
                  h.input
                    .ref(passwordInputRef)
                    .prop("testID", "sign-in-password")
                    .prop("accessibilityLabel", "Password")
                    .prop("accessibilityHint", "Enter your account password")
                    .prop("accessibilityState", {
                      disabled: isSubmitting || !supportsPassword,
                    })
                    .prop("value", Redacted.value(model.password))
                    .prop("placeholder", "Password")
                    .prop("secureTextEntry", true)
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .prop("returnKeyType", "go")
                    .prop("editable", !isSubmitting && supportsPassword)
                    .prop("maxLength", 512)
                    .prop("textContentType", "password")
                    .style(INPUT_STYLE)
                    .on("input", ({ value }) =>
                      Message.PasswordChanged({
                        password: Redacted.make(value),
                      }),
                    )
                    .on("submit", () => Message.Submit()),
                  h.text
                    .style({ color: "#5e6659", fontSize: 14 })
                    .children("Lyrid cannot reset a password by email yet."),
                ),
              !isSignedIn &&
                isTwoFactor &&
                h.view.style({ gap: 14 }).children(
                  h.text
                    .style({ color: "#252b22", fontSize: 14 })
                    .children(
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
                    .prop("accessibilityState", { disabled: isSubmitting })
                    .prop("value", Redacted.value(model.code))
                    .prop(
                      "placeholder",
                      model.step === "Totp" ? "123456" : "Recovery code",
                    )
                    .prop(
                      "keyboardType",
                      model.step === "Totp" ? "number-pad" : "ascii-capable",
                    )
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .prop("returnKeyType", "go")
                    .prop("editable", !isSubmitting)
                    .prop("maxLength", 128)
                    .prop("textContentType", "oneTimeCode")
                    .style(INPUT_STYLE)
                    .on("input", ({ value }) =>
                      Message.CodeChanged({ code: Redacted.make(value) }),
                    )
                    .on("submit", () => Message.Submit()),
                ),
              h.view
                .style({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                })
                .children(
                  isSubmitting &&
                    ActivityIndicator(h, {
                      props: { animating: true, color: "#252b22" },
                    }).prop("testID", "sign-in-busy"),
                  h.text
                    .prop("testID", "sign-in-status")
                    .prop("role", isAlert ? "alert" : "status")
                    .prop("accessibilityLiveRegion", "polite")
                    .style({
                      color: isAlert ? "#8c2d19" : "#252b22",
                      fontSize: 16,
                      flexShrink: 1,
                    })
                    .children(statusText(model)),
                ),
              !isSignedIn &&
                model.step !== "Refused" &&
                Button(h, {
                  props: {
                    label: isSubmitting ? "Please wait…" : actionLabel,
                    disabled: pendingSubmission(model) === undefined,
                  },
                  onActivate: Message.Submit(),
                }).prop("testID", "sign-in-submit"),
              !isSignedIn &&
                model.step === "Totp" &&
                Button(h, {
                  props: {
                    label: "Use a recovery code",
                    bezel: "plain",
                    disabled: isSubmitting,
                  },
                  onActivate: Message.UseRecoveryCode(),
                }).prop("testID", "sign-in-use-recovery"),
              !isSignedIn &&
                model.step === "Recovery" &&
                Button(h, {
                  props: {
                    label: "Use an authenticator code",
                    bezel: "plain",
                    disabled: isSubmitting,
                  },
                  onActivate: Message.UseAuthenticatorCode(),
                }).prop("testID", "sign-in-use-totp"),
              !isSignedIn &&
                isTwoFactor &&
                Button(h, {
                  props: {
                    label: "Back to sign in",
                    bezel: "plain",
                    disabled: isSubmitting,
                  },
                  onActivate: Message.ReturnToPassword(),
                }).prop("testID", "sign-in-back-to-password"),
              !isSignedIn &&
                model.step === "Refused" &&
                Button(h, {
                  props: {
                    label: "Use another account",
                  },
                  onActivate: Message.ReturnToPassword(),
                }).prop("testID", "sign-in-try-another"),
              !isSignedIn &&
                Button(h, {
                  props: {
                    label: "Cancel sign-in",
                    disabled: !isSubmitting,
                  },
                  onActivate: Message.Cancel(),
                }).prop("testID", "sign-in-cancel"),
              Button(h, {
                props: {
                  label: isSignedIn ? "Done" : "Back",
                  bezel: "plain",
                },
                onActivate: Message.Leave(),
              }).prop("testID", "sign-in-back"),
            ),
          ),
      );
  },
});
