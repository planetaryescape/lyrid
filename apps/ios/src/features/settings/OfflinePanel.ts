import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import { Downloads } from "../../downloads/Downloads";
import { problem, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { pressCell, section, switchCell } from "./rows";

const Shelf = Schema.Literals(["Ready", "Locked", "NoAccount"]);

const Message = Schema.Union([
  Schema.TaggedStruct("Loaded", { shelf: Shelf, count: Schema.Finite }),
  Schema.TaggedStruct("Failed", { message: Schema.String }),
  Schema.TaggedStruct("Open", {}),
  Schema.TaggedStruct("AskClear", {}),
  Schema.TaggedStruct("ClearAnswered", { confirmed: Schema.Boolean }),
  Schema.TaggedStruct("KeepUnread", {}),
]);

const count = (downloads: typeof Downloads.Service) =>
  downloads.shelf.pipe(
    Effect.map((shelf) => ({
      _tag: "Loaded" as const,
      shelf: shelf._tag,
      count: shelf._tag === "Ready" ? shelf.items.length : 0,
    })),
  );

const failed = ({ message }: { message: string }) => ({
  _tag: "Failed" as const,
  message,
});

class CountDownloads extends Command.Service<CountDownloads>()(
  "Offline.count",
  { success: Message, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) => () =>
        count(downloads).pipe(
          Effect.catch((error) => Effect.succeed(failed(error))),
        ),
    ),
  );
}

class ClearDownloads extends Command.Service<ClearDownloads>()(
  "Offline.clear",
  { success: Message, mode: "queue" },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) => () =>
        Effect.gen(function* () {
          const shelf = yield* downloads.shelf;
          if (shelf._tag === "Ready") {
            yield* Effect.forEach(shelf.items, ({ articleId }) =>
              downloads.remove(articleId),
            );
          }
          return yield* count(downloads);
        }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
    ),
  );
}

const summary = (shelf: typeof Shelf.Type, items: number) => {
  if (shelf === "Locked") return "Your account downloads are locked.";
  if (shelf === "NoAccount" || items === 0) return "Nothing is downloaded yet.";
  return items === 1
    ? "1 item is on this device."
    : `${items} items are on this device.`;
};

const OfflineView = Native.component({
  name: "OfflinePanel",
  props: Schema.Struct({ signedIn: Schema.Boolean }),
  model: Schema.Struct({
    shelf: Schema.NullOr(Shelf),
    count: Schema.Finite,
    problem: Schema.NullOr(Schema.String),
    clearing: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({ shelf: null, count: 0, problem: null, clearing: false }).run(
      CountDownloads.make({}),
    ),
  update: {
    Loaded: ($, { shelf, count }) =>
      $.evolve({ shelf, count, problem: null, clearing: false }),
    Failed: ($, { message }) => $.evolve({ problem: message, clearing: false }),
    Open: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Downloads()).pipe(Command.asNoop)),
    AskClear: ($) =>
      $.run(
        Alert.Alert.make({
          title: "Clear the local copy?",
          message:
            "This removes your account’s articles and books from this device. They stay in your account. Articles you keep only on this device stay here, and so does anything with changes your account doesn’t have yet.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "confirm", text: "Clear local copy", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) => ({
            _tag: "ClearAnswered" as const,
            confirmed: Result.getOrUndefined(pressed) === "confirm",
          })),
        ),
      ),
    ClearAnswered: ($, { confirmed }) =>
      !confirmed || $.model.clearing
        ? $
        : $.evolve({ clearing: true }).run(ClearDownloads.make({})),
    KeepUnread: ($) => $,
  },
  view: (h, model) =>
    h.view.style({ gap: 22 }).children(
      section(
        h,
        {
          id: "offline",
          header: "Offline reading",
          ...(h.props.signedIn
            ? {
                footer:
                  "Download an article or book to read its text on this device without a connection. Keeping unread items automatically isn’t available yet. Licensed Bible editions need a connection.",
              }
            : {}),
        },
        [
          h.props.signedIn &&
            switchCell(h, {
              label: "Keep unread items on this device",
              checked: false,
              disabled: true,
              onToggle: () => ({ _tag: "KeepUnread" }),
            }),
          h.view
            .style({
              paddingVertical: 14,
              minHeight: 48,
              justifyContent: "center",
            })
            .children(
              model.shelf !== null &&
                text(
                  h,
                  summary(model.shelf, model.count),
                  type.subheadline,
                  theme.muted,
                ),
            ),
          pressCell(h, {
            id: "downloads",
            title: "Downloads",
            symbol: "arrow.down.circle",
            chevron: true,
            onPress: { _tag: "Open" },
          }),
          pressCell(h, {
            id: "clear",
            title: "Clear local copy",
            symbol: "trash",
            disabled:
              model.shelf !== "Ready" || model.count === 0 || model.clearing,
            onPress: { _tag: "AskClear" },
          }),
        ],
      ),
      model.problem !== null && problem(h, model.problem),
    ),
});

export const OfflinePanel = Component.provide(
  OfflineView,
  Layer.mergeAll(CountDownloads.layer, ClearDownloads.layer),
);
