import { Native } from "@effect/ui-native";
import { Button, Linking } from "@effect/ui-native/kit";
import { Effect, Redacted, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { sameStoryId } from "../reader/GuestLibraryCommand";
import { GuestReaderEvents } from "../reader/GuestReaderCommand";
import { GuestReaderScreen } from "../reader/GuestReaderScreen";
import { SafeLinkUrl } from "../reader/ParagraphView";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import {
  GuestSelection,
  SelectGuestStory,
  watchGuestSelection,
} from "./GuestReadingHost";
import { AppRoute } from "./Routes";
import { SafeArea } from "../ui/safeArea";

const OpenGuestLink = Command.make(
  "App.openGuestLink",
  { args: { url: Schema.Redacted(SafeLinkUrl) } },
  ({ url }) => Effect.result(Linking.openURL(Redacted.value(url))),
);

const RouteState = UiSchema.TaggedEnum({
  Loading: {},
  Missing: {},
  Ready: { storyId: Schema.Redacted(StoryId) },
});

const Message = UiSchema.TaggedEnum({
  ActiveChanged: { active: Schema.Boolean },
  SelectionObserved: { selection: GuestSelection },
  ReaderEvent: { event: Schema.Redacted(GuestReaderEvents) },
  NavigationBlocked: { attempt: Schema.Redacted(Router.Attempt) },
  RetrySettled: {},
  OpenLibrary: {},
});

const Model = Schema.Struct({
  routeState: RouteState,
  hostSelection: GuestSelection,
  guardStoryId: Schema.NullOr(Schema.Redacted(StoryId)),
  pending: Schema.NullOr(Schema.Redacted(Router.Attempt)),
  retrying: Schema.Boolean,
  closeRequestId: NonNegativeInt,
});

export const GuestReaderRoute = Native.component({
  name: "GuestReaderRoute",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: () => ({
    routeState: RouteState.Loading(),
    hostSelection: null,
    guardStoryId: null,
    pending: null,
    retrying: false,
    closeRequestId: 0,
  }),
  onPropsChange: (props, previous) =>
    props.active !== previous.active
      ? Message.ActiveChanged({ active: props.active })
      : undefined,
  update: {
    ActiveChanged: ($, { active }) =>
      active
        ? $
        : $.evolve({ pending: null, retrying: false })
            .run(Command.interrupt(SelectGuestStory))
            .run(Command.interrupt(Router.Retry)),
    SelectionObserved: ($, { selection }) => {
      if (!$.props.active) return $;
      if (selection === null) {
        if ($.model.guardStoryId !== null) {
          return $.evolve({ hostSelection: null });
        }
        return $.evolve({
          routeState: RouteState.Missing(),
          hostSelection: null,
          pending: null,
          retrying: false,
        });
      }
      if ($.model.guardStoryId !== null && $.model.pending !== null) {
        return $.evolve({ hostSelection: selection });
      }
      return $.evolve({
        routeState: RouteState.Ready({ storyId: selection }),
        hostSelection: selection,
      });
    },
    NavigationBlocked: ($, { attempt }) =>
      $.props.active &&
      $.model.guardStoryId !== null &&
      $.model.pending === null
        ? $.evolve({
            pending: attempt,
            closeRequestId: $.model.closeRequestId + 1,
          })
        : $,
    RetrySettled: ($) => $.evolve({ retrying: false }),
    ReaderEvent: ($, { event }) =>
      GuestReaderEvents.match(Redacted.value(event), {
        DismissGuardChanged: ({ storyId, blocked }) => {
          if (blocked) {
            if (
              $.model.routeState._tag !== "Ready" ||
              !sameStoryId(Redacted.value($.model.routeState.storyId), storyId)
            ) {
              return $;
            }
            return $.evolve({ guardStoryId: Redacted.make(storyId) });
          }
          if (
            $.model.guardStoryId === null ||
            !sameStoryId(Redacted.value($.model.guardStoryId), storyId)
          ) {
            return $;
          }
          const pending = $.model.pending;
          if ($.props.active && pending !== null) {
            return $.evolve({
              guardStoryId: null,
              pending: null,
              retrying: true,
            }).run(
              Router.Retry.make({ attempt: Redacted.value(pending) }).pipe(
                Command.map(() => Message.RetrySettled()),
              ),
            );
          }
          return $.evolve({ guardStoryId: null, pending: null });
        },
        CloseCancelled: ({ storyId }) => {
          if (
            $.model.guardStoryId === null ||
            !sameStoryId(Redacted.value($.model.guardStoryId), storyId)
          ) {
            return $;
          }
          const restored = Redacted.make(storyId);
          const needsHostRestore =
            $.props.active &&
            ($.model.hostSelection === null ||
              !sameStoryId(Redacted.value($.model.hostSelection), storyId));
          const step = $.evolve({
            routeState: RouteState.Ready({ storyId: restored }),
            hostSelection: needsHostRestore ? restored : $.model.hostSelection,
            pending: null,
          });
          return needsHostRestore
            ? step.run(
                SelectGuestStory.make({ storyId: restored }).pipe(
                  Command.asNoop,
                ),
              )
            : step;
        },
        BackRequested: ({ storyId }) => {
          if (
            !$.props.active ||
            $.model.guardStoryId !== null ||
            $.model.retrying ||
            $.model.routeState._tag !== "Ready" ||
            !sameStoryId(Redacted.value($.model.routeState.storyId), storyId)
          ) {
            return $;
          }
          return $.run(
            ($.props.canGoBack
              ? Router.Back.make()
              : Router.replace(AppRoute, AppRoute.GuestLibrary())
            ).pipe(Command.asNoop),
          );
        },
        NoteSaved: () => $,
        LinkActivated: ({ storyId, url }) =>
          $.props.active &&
          $.model.routeState._tag === "Ready" &&
          sameStoryId(Redacted.value($.model.routeState.storyId), storyId)
            ? $.run(OpenGuestLink.make({ url }).pipe(Command.asNoop))
            : $,
      }),
    OpenLibrary: ($) =>
      $.props.active
        ? $.run(
            Router.replace(AppRoute, AppRoute.GuestLibrary()).pipe(
              Command.asNoop,
            ),
          )
        : $,
  },
  subscriptions: ({ model, props }) => [
    props.active &&
      watchGuestSelection("guest-reader-selection", (selection) =>
        Message.SelectionObserved({ selection }),
      ),
    props.active &&
      model.guardStoryId !== null &&
      Router.blocked("guest-reader-margin", (attempt) =>
        Message.NavigationBlocked({ attempt: Redacted.make(attempt) }),
      ),
  ],
  view: (h, model) =>
    RouteState.match(model.routeState, {
      Loading: () => SafeArea(h).style({ flex: 1, backgroundColor: "#f6f3ec" }),
      Missing: () =>
        SafeArea(h)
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
          ),
      Ready: ({ storyId }) =>
        GuestReaderScreen(h, {
          key: "guest-reader",
          props: {
            storyId: Redacted.value(storyId),
            canGoBack: h.props.canGoBack,
            active: h.props.active,
            closeRequestId: model.closeRequestId,
          },
          onEmit: (event) =>
            Message.ReaderEvent({ event: Redacted.make(event) }),
        }),
    }),
});
