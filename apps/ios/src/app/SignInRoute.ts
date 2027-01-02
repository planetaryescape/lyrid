import { Native } from "@effect/ui-native";
import { nativeButtons } from "../ui/native";
import { filledButton, screen, text, title } from "../ui/pieces";
import { theme } from "../ui/theme";
import { type } from "../ui/type";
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
    screen(h).children(
      h.view.style({ paddingHorizontal: 16, paddingTop: 6 }).children(
        h.view.style({ width: 88 }).children(
          nativeButtons(h, {
            id: "sign-in-unavailable-back",
            items: [{ id: "close", title: "Close", label: "Close" }],
            onPress: () => UnavailableMessage.Back(),
          }),
        ),
      ),
      h.view
        .style({ paddingHorizontal: 24, paddingVertical: 32, gap: 20 })
        .children(
          title(h, "Choose a server first", type.largeTitle).prop(
            "testID",
            "sign-in-unavailable-heading",
          ),
          text(
            h,
            "Verify a Lyrid server before signing in.",
            type.subheadline,
            theme.pencil,
          ),
          filledButton(h, {
            label: "Choose a server",
            onPress: UnavailableMessage.ChooseServer(),
          }).prop("testID", "sign-in-choose-server"),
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
      Loading: () => screen(h),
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
