import { Native } from "@effect/ui-native";
import { Button, Linking, SafeArea } from "@effect/ui-native/kit";
import { Redacted, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { GuestReaderEvents } from "../reader/GuestReaderCommand";
import { GuestReaderScreen } from "../reader/GuestReaderScreen";
import { NonNegativeInt } from "../story/SwiftPrimitives";
import { GuestSelection, watchGuestSelection } from "./GuestReadingHost";
import { AppRoute } from "./Routes";

const Message = UiSchema.TaggedEnum({
  SelectionObserved: { selection: GuestSelection },
  ReaderEvent: { event: Schema.Redacted(GuestReaderEvents) },
  NavigationBlocked: { attempt: Schema.Redacted(Router.Attempt) },
  OpenLibrary: {},
});
const Model = Schema.Struct({
  selection: GuestSelection,
  blocked: Schema.Boolean,
  pending: Schema.NullOr(Schema.Redacted(Router.Attempt)),
  closeRequestId: NonNegativeInt,
});

export const GuestReaderRoute = Native.component({
  name: "GuestReaderRoute",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: () => ({
    selection: null,
    blocked: false,
    pending: null,
    closeRequestId: 0,
  }),
  update: {
    SelectionObserved: ($, { selection }) => $.evolve({ selection }),
    NavigationBlocked: ($, { attempt }) =>
      $.model.pending === null
        ? $.evolve({
            pending: attempt,
            closeRequestId: $.model.closeRequestId + 1,
          })
        : $,
    ReaderEvent: ($, { event }) =>
      GuestReaderEvents.match(Redacted.value(event), {
        DismissGuardChanged: ({ blocked }) => {
          const pending = $.model.pending;
          const step = $.evolve({ blocked, pending: blocked ? pending : null });
          return !blocked && pending !== null
            ? step.run(
                Router.Retry.make({ attempt: Redacted.value(pending) }).pipe(
                  Command.asNoop,
                ),
              )
            : step;
        },
        CloseCancelled: () => $.evolve({ pending: null }),
        BackRequested: () =>
          $.run(
            ($.props.canGoBack
              ? Router.Back.make()
              : Router.replace(AppRoute, AppRoute.GuestLibrary())
            ).pipe(Command.asNoop),
          ),
        NoteSaved: () => $,
        LinkActivated: ({ url }) =>
          $.run(
            Linking.Open.make({ url: Redacted.value(url) }).pipe(
              Command.asNoop,
            ),
          ),
      }),
    OpenLibrary: ($) =>
      $.run(
        Router.replace(AppRoute, AppRoute.GuestLibrary()).pipe(Command.asNoop),
      ),
  },
  subscriptions: ({ model }) => [
    watchGuestSelection("guest-reader-selection", (selection) =>
      Message.SelectionObserved({ selection }),
    ),
    model.blocked &&
      Router.blocked("guest-reader-margin", (attempt) =>
        Message.NavigationBlocked({ attempt: Redacted.make(attempt) }),
      ),
  ],
  view: (h, model) =>
    model.selection === null
      ? SafeArea(h)
          .style({ flex: 1, backgroundColor: "#f6f3ec" })
          .children(
            h.view.style({ padding: 28, gap: 20 }).children(
              h.text
                .prop("testID", "guest-reader-unavailable")
                .style({ color: "#252b22", fontSize: 24 })
                .children("Choose an article from Downloads."),
              Button(h, {
                props: { label: "Downloads", tint: "#252b22" },
                onActivate: Message.OpenLibrary(),
              }).prop("testID", "guest-reader-open-library"),
            ),
          )
      : GuestReaderScreen(h, {
          key: "guest-reader",
          props: {
            storyId: Redacted.value(model.selection),
            canGoBack: h.props.canGoBack,
            closeRequestId: model.closeRequestId,
          },
          onEmit: (event) =>
            Message.ReaderEvent({ event: Redacted.make(event) }),
        }),
});
