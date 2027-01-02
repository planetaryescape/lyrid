import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import { Downloads, DownloadStatus } from "../../downloads/Downloads";
import { problem, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { pressCell, section, switchCell } from "./rows";
import { formatDay } from "./settingsUi";

const Shelf = Schema.Literals(["Ready", "Locked", "NoAccount"]);

const Message = Schema.Union([
  Schema.TaggedStruct("Loaded", {
    shelf: Shelf,
    count: Schema.Finite,
    status: DownloadStatus,
  }),
  Schema.TaggedStruct("Failed", { message: Schema.String }),
  Schema.TaggedStruct("Open", {}),
  Schema.TaggedStruct("AskClear", {}),
  Schema.TaggedStruct("ClearAnswered", { confirmed: Schema.Boolean }),
  Schema.TaggedStruct("KeepUnread", { enabled: Schema.Boolean }),
  Schema.TaggedStruct("SyncNow", {}),
]);

const snapshot = (downloads: typeof Downloads.Service) =>
  Effect.gen(function* () {
    const shelf = yield* downloads.shelf;
    const status = yield* downloads.status;
    return {
      _tag: "Loaded" as const,
      shelf: shelf._tag,
      count: shelf._tag === "Ready" ? shelf.items.length : 0,
      status,
    };
  });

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
        Effect.gen(function* () {
          yield* downloads.sync(false);
          return yield* snapshot(downloads);
        }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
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
          yield* downloads.clear;
          return yield* snapshot(downloads);
        }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
    ),
  );
}

class ToggleDownloads extends Command.Service<ToggleDownloads>()(
  "Offline.toggle",
  {
    args: { enabled: Schema.Boolean },
    success: Message,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) =>
        ({ enabled }) =>
          Effect.gen(function* () {
            yield* downloads.turn(enabled);
            return yield* snapshot(downloads);
          }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
    ),
  );
}

class SyncDownloads extends Command.Service<SyncDownloads>()("Offline.sync", {
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) => () =>
        Effect.gen(function* () {
          yield* downloads.sync(true);
          return yield* snapshot(downloads);
        }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
    ),
  );
}

const syncedLabel = (ms: number) => {
  const date = new Date(ms);
  const hours = date.getHours();
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const suffix = hours >= 12 ? "PM" : "AM";
  return `Last synced ${formatDay(ms)} at ${hour}:${minutes} ${suffix}.`;
};

const OfflineView = Native.component({
  name: "OfflinePanel",
  props: Schema.Struct({ signedIn: Schema.Boolean }),
  model: Schema.Struct({
    shelf: Schema.NullOr(Shelf),
    count: Schema.Finite,
    status: Schema.NullOr(DownloadStatus),
    problem: Schema.NullOr(Schema.String),
    clearing: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      shelf: null,
      count: 0,
      status: null,
      problem: null,
      clearing: false,
    }).run(CountDownloads.make({})),
  update: {
    Loaded: ($, { shelf, count, status }) =>
      $.evolve({
        shelf,
        count,
        status,
        problem: status.problem,
        clearing: false,
      }),
    Failed: ($, { message }) => $.evolve({ problem: message, clearing: false }),
    Open: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Downloads()).pipe(Command.asNoop)),
    AskClear: ($) =>
      $.run(
        Alert.Alert.make({
          title: "Clear the local copy?",
          message:
            "This removes your account’s articles and books from this device. They stay in your account. Articles you keep only on this device stay here, and so does anything with changes your account doesn’t have yet." +
            ($.model.status?.enabled === true
              ? " Unread items download again the next time you open Lyrid."
              : ""),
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
    KeepUnread: ($, { enabled }) => $.run(ToggleDownloads.make({ enabled })),
    SyncNow: ($) => $.run(SyncDownloads.make({})),
  },
  view: (h, model) => {
    const status = model.status;
    const summaryLine = (() => {
      if (status === null) return null;
      if (model.shelf === "Locked") return "Your account downloads are locked.";
      return status.summary;
    })();
    return h.view.style({ gap: 22 }).children(
      section(
        h,
        {
          id: "offline",
          header: "Offline reading",
          ...(h.props.signedIn
            ? {
                footer:
                  "Lyrid keeps the text of your unread articles and unfinished books on this device. Finished items leave this device. If you turn this off, the automatic copies leave too. Articles you downloaded yourself and unsent changes stay. Licensed Bible editions need a connection.",
              }
            : {}),
        },
        [
          h.props.signedIn &&
            switchCell(h, {
              label: "Keep unread items on this device",
              checked: status?.enabled ?? true,
              disabled: status === null,
              onToggle: (enabled) => ({ _tag: "KeepUnread", enabled }),
            }),
          h.view
            .style({
              paddingVertical: 14,
              minHeight: 48,
              justifyContent: "center",
              gap: 4,
            })
            .children(
              summaryLine !== null &&
                text(h, summaryLine, type.subheadline, theme.muted),
              status !== null &&
                status.activity !== null &&
                text(h, status.activity, type.subheadline, theme.muted),
              status !== null &&
                status.enabled &&
                status.syncedAt !== null &&
                text(
                  h,
                  syncedLabel(status.syncedAt),
                  type.subheadline,
                  theme.muted,
                ),
              status !== null &&
                status.waiting > 0 &&
                text(
                  h,
                  status.waiting === 1
                    ? "1 item has changes waiting to sync."
                    : `${status.waiting} items have changes waiting to sync.`,
                  type.subheadline,
                  theme.muted,
                ),
              model.shelf === "Locked" &&
                text(
                  h,
                  "Unlock your offline downloads to clear the local copy.",
                  type.footnote,
                  theme.muted,
                ),
            ),
          h.props.signedIn &&
            status !== null &&
            status.enabled &&
            pressCell(h, {
              id: "sync",
              title: status.syncing ? "Syncing…" : "Sync now",
              symbol: "arrow.triangle.2.circlepath",
              disabled: status.syncing || !status.online,
              onPress: { _tag: "SyncNow" },
            }),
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
    );
  },
});

export const OfflinePanel = Component.provide(
  OfflineView,
  Layer.mergeAll(
    CountDownloads.layer,
    ClearDownloads.layer,
    ToggleDownloads.layer,
    SyncDownloads.layer,
  ),
);
