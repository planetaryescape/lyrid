import { Native } from "@effect/ui-native";
import { Button, SafeArea } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AuthSession } from "../auth/AuthSession";
import {
  AccountSessionHost,
  ActiveAccountSummary,
  watchActiveAccount,
} from "./AccountSessionHost";
import { AppRoute } from "./Routes";
import { CancelTwoFactor, SubmitSignIn } from "./SignInCommand";
import { SignInScreen } from "./SignInScreen";

const UnavailableMessage = UiSchema.TaggedEnum({
  ChooseServer: {},
  Back: {},
});

const SignInUnavailableScreen = Native.component({
  name: "SignInUnavailableScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Null,
  message: UnavailableMessage,
  restore: false,
}).make({
  init: () => null,
  update: {
    ChooseServer: ($) =>
      $.run(Router.replace(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    Back: ($) =>
      $.run(
        ($.props.canGoBack
          ? Router.Back.make()
          : Router.replace(AppRoute, AppRoute.Runtime())
        ).pipe(Command.asNoop),
      ),
  },
  view: (h) =>
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.view.style({ padding: 28, gap: 20 }).children(
          h.text
            .prop("testID", "sign-in-unavailable-heading")
            .prop("role", "heading")
            .style({ color: "#252b22", fontSize: 32 })
            .children("Choose a server first"),
          h.text
            .style({ color: "#5e6659", fontSize: 16, lineHeight: 24 })
            .children("Verify a Lyrid server before signing in."),
          Button(h, {
            props: { label: "Choose a server" },
            onActivate: UnavailableMessage.ChooseServer(),
          }).prop("testID", "sign-in-choose-server"),
          Button(h, {
            props: { label: "Back", bezel: "plain" },
            onActivate: UnavailableMessage.Back(),
          }).prop("testID", "sign-in-unavailable-back"),
        ),
      ),
});

const BoundSignInMessage = UiSchema.TaggedEnum({
  Unavailable: {},
});

const BoundSignInBase = Native.component({
  name: "BoundSignIn",
  props: Schema.Struct({
    bindingId: Schema.Int,
    canGoBack: Schema.Boolean,
  }),
  model: Schema.Boolean,
  message: BoundSignInMessage,
  restore: false,
}).make({
  init: () => true,
  update: {
    Unavailable: ($) => $.set(false),
  },
  view: (h, available) =>
    available
      ? SignInScreen(h, { key: "sign-in" })
      : SignInUnavailableScreen(h, {
          key: "sign-in-unavailable",
          props: { canGoBack: h.props.canGoBack },
        }),
});

const BoundSignIn = Component.provide(
  BoundSignInBase,
  ({ bindingId }) => {
    const sessionLayer = Layer.effect(
      AuthSession,
      Effect.flatMap(AccountSessionHost, (host) => host.sessionFor(bindingId)),
    );
    return Layer.provideMerge(
      Layer.merge(SubmitSignIn.layer, CancelTwoFactor.layer),
      sessionLayer,
    );
  },
  { onFailure: () => BoundSignInMessage.Unavailable() },
);

const RouteState = UiSchema.TaggedEnum({
  Loading: {},
  Missing: {},
  Ready: { account: ActiveAccountSummary },
});

const RouteMessage = UiSchema.TaggedEnum({
  AccountObserved: { account: Schema.NullOr(ActiveAccountSummary) },
});

export const SignInRoute = Native.component({
  name: "SignInRoute",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: RouteState,
  message: RouteMessage,
  restore: false,
}).make({
  init: () => RouteState.Loading(),
  update: {
    AccountObserved: ($, { account }) =>
      $.set(
        account === null ? RouteState.Missing() : RouteState.Ready({ account }),
      ),
  },
  subscriptions: () => [
    watchActiveAccount("sign-in-route-account", (account) =>
      RouteMessage.AccountObserved({ account }),
    ),
  ],
  view: (h, state) =>
    RouteState.match(state, {
      Loading: () => SafeArea(h).style({ flex: 1, backgroundColor: "#f6f3ec" }),
      Missing: () =>
        SignInUnavailableScreen(h, {
          key: "sign-in-missing",
          props: { canGoBack: h.props.canGoBack },
        }),
      Ready: ({ account }) =>
        BoundSignIn(h, {
          key: `bound-sign-in-${account.id}`,
          props: { bindingId: account.id, canGoBack: h.props.canGoBack },
        }),
    }),
});
