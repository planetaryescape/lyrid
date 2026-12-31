import { Native } from "@effect/ui-native";
import { Stack } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { type Router, RouterStack, UiSchema } from "effect/ui";
import { BuildScreen } from "./BuildScreen";
import { AppRoute } from "./Routes";
import { RuntimeScreen } from "./RuntimeScreen";
import { CheckServer } from "./ServerSelection";
import { ServerScreen } from "./ServerScreen";

const Message = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
});

export const AppRoot = Native.component({
  name: "AppRoot",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: RouterStack.Stack(AppRoute),
  message: Message,
}).make({
  init: ($) => $.props.stack,
  update: {
    Navigated: ($, { navigation }) =>
      $.set(RouterStack.follow(AppRoute, $.model, navigation)),
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(AppRoute, model, (navigation) =>
      Message.Navigated({ navigation }),
    ),
  ],
  view: (h, entries) =>
    Stack(h, {
      entries,
      screen: (
        screen,
        { route },
      ): Native.NoTextInput<never, Router.Push | Router.Back | CheckServer> =>
        AppRoute.match(route, {
          Runtime: () => RuntimeScreen(screen, { key: "runtime" }),
          Build: () => BuildScreen(screen, { key: "build" }),
          Server: () => ServerScreen(screen, { key: "server" }),
        }),
    }),
});
