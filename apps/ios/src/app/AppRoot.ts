import { Native } from "@effect/ui-native";
import { Stack } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { type Router, RouterStack, UiSchema } from "effect/ui";
import type { SaveGuestText } from "../intake/AddTextCommand";
import type { ReadingLibrary } from "../library/ReadingLibrary";
import type {
  LoadGuestLibrary,
  OpenGuestStory,
} from "../reader/GuestLibraryCommand";
import type { LoadGuestDocument } from "../reader/GuestReaderCommand";
import type {
  LoadMarginNote,
  SaveMarginNote,
} from "../reader/MarginNoteCommand";
import { GuestLibraryRoute } from "./GuestLibraryRoute";
import { GuestReaderRoute } from "./GuestReaderRoute";
import type { GuestReadingHost, SelectGuestStory } from "./GuestReadingHost";
import type { AccountSessionHost } from "./AccountSessionHost";
import { BuildScreen } from "./BuildScreen";
import { AppRoute } from "./Routes";
import { RuntimeScreen } from "./RuntimeScreen";
import { ServerScreen } from "./ServerScreen";
import type { CheckServer, SelectServer } from "./ServerSelection";
import type { RetrySavedServer, SavedServerHost } from "./SavedServerHost";
import { SignInRoute } from "./SignInRoute";

const Message = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
});

export const AppRoot = Native.component({
  name: "AppRoot",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: RouterStack.Stack(AppRoute),
  message: Message,
  restore: false,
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
        entry,
      ): Native.NoTextInput<
        never,
        | Router.Push
        | Router.Replace
        | Router.Back
        | CheckServer
        | SelectServer
        | SavedServerHost
        | RetrySavedServer
        | AccountSessionHost
        | GuestReadingHost
        | SelectGuestStory
        | Router.Router
        | ReadingLibrary
        | LoadGuestLibrary
        | OpenGuestStory
        | SaveGuestText
        | LoadGuestDocument
        | LoadMarginNote
        | SaveMarginNote
        | Router.Retry
      > => {
        const canGoBack = entries[0].id !== entry.id;
        const active = entries[entries.length - 1]?.id === entry.id;
        return AppRoute.match(entry.route, {
          Runtime: () => RuntimeScreen(screen, { key: "runtime" }),
          Build: () => BuildScreen(screen, { key: "build" }),
          Server: () =>
            ServerScreen(screen, { key: "server", props: { canGoBack } }),
          SignIn: () =>
            SignInRoute(screen, { key: "sign-in", props: { canGoBack } }),
          GuestLibrary: () =>
            GuestLibraryRoute(screen, {
              key: "guest-library-route",
              props: { canGoBack, active },
            }),
          GuestReader: () =>
            GuestReaderRoute(screen, {
              key: "guest-reader-route",
              props: { canGoBack, active },
            }),
        });
      },
    }),
});
