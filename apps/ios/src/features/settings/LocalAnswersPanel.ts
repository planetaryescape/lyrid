import { Native } from "@effect/ui-native";
import { Alert, Linking } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schedule, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import {
  cancelLocalModelDownload,
  loadLocalModelStatus,
  LocalModelSnapshot,
  removeLocalModelDownload,
  startLocalModelDownload,
  testBuiltInModel,
  testLocalModelDownload,
  unavailableLocalModel,
} from "../../localModels/LocalModels";
import { problem, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { cell, infoCell, pressCell, section } from "./rows";

const Action = Schema.Literals([
  "download",
  "restart",
  "cancel",
  "test",
  "remove",
]);
type Action = typeof Action.Type;

const Message = UiSchema.TaggedEnum({
  Loaded: { status: LocalModelSnapshot },
  BuiltInTested: { ok: Schema.Boolean },
  Refresh: {},
  Download: {},
  Cancel: {},
  Test: {},
  CheckBuiltIn: {},
  OpenSettings: {},
  AskRestart: {},
  RestartAnswered: { confirmed: Schema.Boolean },
  AskRemove: {},
  RemoveAnswered: { confirmed: Schema.Boolean },
});

const isPending = (state: typeof LocalModelSnapshot.Type.state) =>
  state === "downloading" ||
  state === "verifying" ||
  state === "testing" ||
  state === "removing";

const localModelPoll = Subscription.make(
  "local-models",
  Stream.fromSchedule(Schedule.spaced("1 seconds")).pipe(
    Stream.map(() => Message.Refresh()),
  ),
);

class LoadLocalModels extends Command.Service<LoadLocalModels>()(
  "LocalModels.load",
  { success: Message.cases.Loaded, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.map(loadLocalModelStatus, (status) => Message.Loaded({ status })),
    ),
  );
}

const actionChange = (action: Action) => {
  switch (action) {
    case "restart":
      return startLocalModelDownload(true);
    case "download":
      return startLocalModelDownload(false);
    case "cancel":
      return cancelLocalModelDownload;
    case "test":
      return testLocalModelDownload;
    case "remove":
      return removeLocalModelDownload;
  }
};

class ChangeLocalModels extends Command.Service<ChangeLocalModels>()(
  "LocalModels.change",
  {
    args: { action: Action },
    success: Message.cases.Loaded,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ action }: { readonly action: Action }) => {
      const change = actionChange(action);
      return Effect.map(change, (status) => Message.Loaded({ status }));
    }),
  );
}

class CheckBuiltIn extends Command.Service<CheckBuiltIn>()(
  "LocalModels.checkBuiltIn",
  { success: Message.cases.BuiltInTested, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.map(testBuiltInModel, (ok) => Message.BuiltInTested({ ok })),
    ),
  );
}

const alert = (title: string, message: string, confirm: string) =>
  Alert.Alert.make({
    title,
    message,
    buttons: [
      { id: "cancel", text: "Cancel", style: "cancel" },
      { id: "confirm", text: confirm, style: "destructive" },
    ],
  });

const confirmed = (pressed: Result.Result<string | undefined, unknown>) =>
  Result.getOrUndefined(pressed) === "confirm";

const LocalAnswersView = Native.component({
  name: "LocalAnswersPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    status: LocalModelSnapshot,
    builtInAnswer: Schema.NullOr(Schema.Boolean),
    busy: Schema.Boolean,
    checkingBuiltIn: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: unavailableLocalModel,
      builtInAnswer: null,
      busy: false,
      checkingBuiltIn: false,
    }).run(LoadLocalModels.make({})),
  subscriptions: ({ model }) => [
    ...(isPending(model.status.state) ? [localModelPoll] : []),
  ],
  update: {
    Loaded: ($, { status }) => $.evolve({ status, busy: false }),
    BuiltInTested: ($, { ok }) =>
      $.evolve({ builtInAnswer: ok, checkingBuiltIn: false }),
    Refresh: ($) => $.run(LoadLocalModels.make({})),
    Download: ($) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true }).run(
            ChangeLocalModels.make({ action: "download" }),
          ),
    Cancel: ($) =>
      $.evolve({ busy: true }).run(
        ChangeLocalModels.make({ action: "cancel" }),
      ),
    Test: ($) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true }).run(
            ChangeLocalModels.make({ action: "test" }),
          ),
    CheckBuiltIn: ($) =>
      $.model.checkingBuiltIn
        ? $
        : $.evolve({ checkingBuiltIn: true }).run(CheckBuiltIn.make({})),
    OpenSettings: ($) =>
      $.run(Linking.Open.make({ url: "app-settings:" }).pipe(Command.asNoop)),
    AskRestart: ($) =>
      $.run(
        alert(
          "Start the download again?",
          "This drops the partial file and downloads all 2.59 GB again. Your reading and notes stay on this device.",
          "Start over",
        ).pipe(
          Command.map((pressed) =>
            Message.RestartAnswered({ confirmed: confirmed(pressed) }),
          ),
        ),
      ),
    RestartAnswered: ($, { confirmed: answer }) =>
      !answer || $.model.busy
        ? $
        : $.evolve({ busy: true }).run(
            ChangeLocalModels.make({ action: "restart" }),
          ),
    AskRemove: ($) => {
      if ($.model.busy) return $;
      return $.run(
        alert(
          "Remove the offline download?",
          "You can download the 2.59 GB file again. Your notes and saved articles stay on this device.",
          "Remove 2.59 GB download",
        ).pipe(
          Command.map((pressed) =>
            Message.RemoveAnswered({ confirmed: confirmed(pressed) }),
          ),
        ),
      );
    },
    RemoveAnswered: ($, { confirmed: answer }) =>
      !answer || $.model.busy
        ? $
        : $.evolve({ busy: true }).run(
            ChangeLocalModels.make({ action: "remove" }),
          ),
  },
  view: (h, model) => {
    const status = model.status;
    if (!status.supported) {
      return section(
        h,
        {
          id: "local-answers",
          header: "On this device",
          footer:
            "On-device answer models aren’t available in this build. This device only keeps online answers off.",
        },
        [
          infoCell(h, "Built-in answers", "Unavailable"),
          infoCell(h, "Downloaded answers", "Unavailable"),
        ],
      );
    }
    const builtInLabel = () => {
      if (model.checkingBuiltIn) return "Trying an offline question…";
      if (model.builtInAnswer === true) return "Ready for offline reading";
      if (model.builtInAnswer === false) return "Couldn’t answer";
      return "Available";
    };
    const rows = [];
    if (status.appleAvailable) {
      rows.push(
        infoCell(h, "Built-in answers", builtInLabel()),
        pressCell(h, {
          id: "check-built-in",
          title: model.checkingBuiltIn
            ? "Trying an offline question…"
            : "Check built-in answers",
          disabled: model.checkingBuiltIn,
          onPress: Message.CheckBuiltIn(),
        }),
      );
      if (model.builtInAnswer === false) {
        rows.push(
          cell(h).children(
            text(
              h,
              "Your device couldn’t answer. Try again or check the offline download.",
              type.footnote,
              theme.muted,
            ),
          ),
        );
      }
    } else {
      rows.push(infoCell(h, "Built-in answers", status.appleState));
      if (status.appleNeedsSettings) {
        rows.push(
          pressCell(h, {
            id: "open-settings",
            title: "Open iOS Settings",
            onPress: Message.OpenSettings(),
          }),
        );
      }
    }
    switch (status.state) {
      case "absent":
        rows.push(
          cell(h).children(
            text(
              h,
              status.canResume
                ? "A partial 2.59 GB download is saved on this device. Keep the app open until it finishes."
                : "An optional 2.59 GB download from Hugging Face. Keep the app open until it finishes.",
              type.footnote,
              theme.muted,
            ),
          ),
          pressCell(h, {
            id: "download-local-model",
            title: status.canResume
              ? "Resume download"
              : "Download for offline reading",
            disabled: model.busy,
            onPress: Message.Download(),
          }),
        );
        if (status.canResume) {
          rows.push(
            pressCell(h, {
              id: "restart-local-model",
              title: "Start over",
              disabled: model.busy,
              onPress: Message.AskRestart(),
            }),
          );
        }
        break;
      case "downloading":
        rows.push(
          infoCell(h, "Downloaded answers", `Downloading ${status.percent}%`),
          pressCell(h, {
            id: "pause-local-model",
            title: "Pause download",
            onPress: Message.Cancel(),
          }),
        );
        break;
      case "verifying":
      case "testing":
        rows.push(
          infoCell(
            h,
            "Downloaded answers",
            status.state === "verifying"
              ? "Checking the download…"
              : "Trying an offline question…",
          ),
          pressCell(h, {
            id: "cancel-local-model",
            title: "Cancel",
            onPress: Message.Cancel(),
          }),
        );
        break;
      case "ready":
      case "installed":
        rows.push(
          infoCell(
            h,
            "Downloaded answers",
            status.state === "ready"
              ? "Ready for offline reading"
              : "Downloaded",
          ),
          pressCell(h, {
            id: "test-local-model",
            title: "Check offline reading",
            disabled: model.busy,
            onPress: Message.Test(),
          }),
          pressCell(h, {
            id: "remove-local-model",
            title: "Remove download",
            danger: true,
            disabled: model.busy,
            onPress: Message.AskRemove(),
          }),
        );
        break;
      case "removing":
        rows.push(infoCell(h, "Downloaded answers", "Removing the download…"));
        break;
    }
    const sectionView = section(
      h,
      {
        id: "local-answers",
        header: "On this device",
        footer:
          "Offline questions use the download first, then built-in answers when available. Your notes sync when you reconnect.",
      },
      rows,
    );
    return h.view
      .style({ gap: 8 })
      .children(
        sectionView,
        status.problem !== null &&
          status.state !== "testing" &&
          problem(h, status.problem),
      );
  },
});

export const LocalAnswersPanel = Component.provide(
  LocalAnswersView,
  Layer.mergeAll(
    LoadLocalModels.layer,
    ChangeLocalModels.layer,
    CheckBuiltIn.layer,
  ),
);
