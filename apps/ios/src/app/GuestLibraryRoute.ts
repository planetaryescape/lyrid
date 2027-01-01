import { Native } from "@effect/ui-native";
import { Button, Modal, SafeArea } from "@effect/ui-native/kit";
import { Redacted, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { AddTextEvents } from "../intake/AddTextCommand";
import { AddTextScreen } from "../intake/AddTextScreen";
import { GuestLibraryEvents } from "../reader/GuestLibraryCommand";
import { GuestLibraryScreen } from "../reader/GuestLibraryScreen";
import {
  GuestSelection,
  SelectGuestStory,
  watchGuestSelection,
} from "./GuestReadingHost";
import { AppRoute } from "./Routes";

const Message = UiSchema.TaggedEnum({
  ActiveChanged: { active: Schema.Boolean },
  SelectionObserved: { selection: GuestSelection },
  LibraryEvent: { event: Schema.Redacted(GuestLibraryEvents) },
  OpenReader: {},
  AddText: {},
  AddTextEvent: { event: AddTextEvents },
  KeepAddText: {},
  Back: {},
});

const Model = Schema.Struct({
  selection: GuestSelection,
  opening: Schema.Boolean,
  adding: Schema.Boolean,
});

export const GuestLibraryRoute = Native.component({
  name: "GuestLibraryRoute",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: () => ({
    selection: null,
    opening: false,
    adding: false,
  }),
  onPropsChange: (props, previous) =>
    props.active !== previous.active
      ? Message.ActiveChanged({ active: props.active })
      : undefined,
  update: {
    ActiveChanged: ($, { active }) =>
      active
        ? $
        : $.evolve({ opening: false }).run(Command.interrupt(SelectGuestStory)),
    SelectionObserved: ($, { selection }) =>
      $.props.active ? $.evolve({ selection }) : $,
    LibraryEvent: ($, { event }) => {
      if (!$.props.active || $.model.opening) return $;
      return GuestLibraryEvents.match(Redacted.value(event), {
        StorySelected: ({ storyId }) =>
          $.evolve({ opening: true }).run(
            SelectGuestStory.make({ storyId: Redacted.make(storyId) }).pipe(
              Command.map(() => Message.OpenReader()),
            ),
          ),
      });
    },
    OpenReader: ($) =>
      $.props.active && $.model.opening
        ? $.evolve({ opening: false }).run(
            Router.push(AppRoute, AppRoute.GuestReader()).pipe(Command.asNoop),
          )
        : $,
    AddText: ($) => ($.props.active ? $.evolve({ adding: true }) : $),
    AddTextEvent: ($) => $.evolve({ adding: false }),
    KeepAddText: ($) => $,
    Back: ($) => {
      if (!$.props.active) return $;
      return $.evolve({ opening: false })
        .run(Command.interrupt(SelectGuestStory))
        .run(
          ($.props.canGoBack
            ? Router.Back.make()
            : Router.replace(AppRoute, AppRoute.Runtime())
          ).pipe(Command.asNoop),
        );
    },
  },
  subscriptions: ({ props }) => [
    props.active &&
      watchGuestSelection("guest-library-selection", (selection) =>
        Message.SelectionObserved({ selection }),
      ),
  ],
  view: (h, model) =>
    h.view.style({ flex: 1, backgroundColor: "#f6f3ec" }).children(
      SafeArea(h)
        .style({ backgroundColor: "#f6f3ec" })
        .children(
          h.view
            .style({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 20,
              paddingVertical: 12,
              borderBottomWidth: 1,
              borderBottomColor: "#d8d2c5",
            })
            .children(
              Button(h, {
                props: { label: "Back", bezel: "plain", tint: "#252b22" },
                onActivate: Message.Back(),
              }).prop("testID", "guest-library-back"),
              Button(h, {
                props: { label: "Add text", bezel: "plain", tint: "#252b22" },
                onActivate: Message.AddText(),
              }).prop("testID", "guest-library-add-text"),
            ),
        ),
      GuestLibraryScreen(h, {
        key: "guest-library",
        props:
          model.selection === null
            ? {}
            : { lastReadStoryId: Redacted.value(model.selection) },
        onEmit: (event) =>
          Message.LibraryEvent({ event: Redacted.make(event) }),
      }),
      model.adding &&
        Modal(h, {
          onRequestClose: Message.KeepAddText(),
          animationType: "slide",
        }).children(
          AddTextScreen(h, {
            key: "add-text",
            onEmit: (event) => Message.AddTextEvent({ event }),
          }),
        ),
    ),
});
