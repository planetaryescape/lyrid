import { Native } from "@effect/ui-native";
import { Button, SafeArea } from "@effect/ui-native/kit";
import { Redacted, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { GuestLibraryEvents } from "../reader/GuestLibraryCommand";
import { GuestLibraryScreen } from "../reader/GuestLibraryScreen";
import {
  SelectGuestStory,
  GuestSelection,
  watchGuestSelection,
} from "./GuestReadingHost";
import { AppRoute } from "./Routes";

const Message = UiSchema.TaggedEnum({
  SelectionObserved: { selection: GuestSelection },
  LibraryEvent: { event: Schema.Redacted(GuestLibraryEvents) },
  OpenReader: {},
  Back: {},
});

export const GuestLibraryRoute = Native.component({
  name: "GuestLibraryRoute",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: GuestSelection,
  message: Message,
  restore: false,
}).make({
  init: () => null,
  update: {
    SelectionObserved: ($, { selection }) => $.set(selection),
    LibraryEvent: ($, { event }) =>
      GuestLibraryEvents.match(Redacted.value(event), {
        StorySelected: ({ storyId }) =>
          $.run(
            SelectGuestStory.make({ storyId: Redacted.make(storyId) }).pipe(
              Command.map(() => Message.OpenReader()),
            ),
          ),
      }),
    OpenReader: ($) =>
      $.run(Router.push(AppRoute, AppRoute.GuestReader()).pipe(Command.asNoop)),
    Back: ($) =>
      $.run(
        ($.props.canGoBack
          ? Router.Back.make()
          : Router.replace(AppRoute, AppRoute.Runtime())
        ).pipe(Command.asNoop),
      ),
  },
  subscriptions: () => [
    watchGuestSelection("guest-library-selection", (selection) =>
      Message.SelectionObserved({ selection }),
    ),
  ],
  view: (h, selection) =>
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        Button(h, {
          props: { label: "Back", bezel: "plain", tint: "#252b22" },
          onActivate: Message.Back(),
        }).prop("testID", "guest-library-back"),
        GuestLibraryScreen(h, {
          key: "guest-library",
          props:
            selection === null
              ? {}
              : { lastReadStoryId: Redacted.value(selection) },
          onEmit: (event) =>
            Message.LibraryEvent({ event: Redacted.make(event) }),
        }),
      ),
});
