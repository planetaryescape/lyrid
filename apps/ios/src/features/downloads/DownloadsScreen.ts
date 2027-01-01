import { Native } from "@effect/ui-native";
import { Effect, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { Downloads, DownloadShelf } from "../../downloads/Downloads";
import { alert, button, caption, heading, page, row, scrollBody } from "../kit";

const Message = UiSchema.TaggedEnum({
  Back: {},
  Retry: {},
  Unlock: {},
  Loaded: { shelf: DownloadShelf },
  Failed: { message: Schema.String },
  Open: { articleId: Schema.String },
  Remove: { articleId: Schema.String },
});

const outcomes = Schema.Union([Message.cases.Loaded, Message.cases.Failed]);

const Change = Schema.Union([
  Schema.TaggedStruct("Load", {}),
  Schema.TaggedStruct("Unlock", {}),
  Schema.TaggedStruct("Remove", { articleId: Schema.String }),
]);

class Run extends Command.Service<Run>()("Downloads.run", {
  args: { change: Change },
  success: outcomes,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.all([AccountApi, Downloads]),
      ([api, downloads]) =>
        ({ change }) =>
          Effect.gen(function* () {
            if (change._tag === "Load") yield* api.start;
            if (change._tag === "Unlock") yield* downloads.unlock;
            if (change._tag === "Remove")
              yield* downloads.remove(change.articleId);
            return Message.Loaded({ shelf: yield* downloads.shelf });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(Message.Failed({ message })),
            ),
          ),
    ),
  );
}

const Model = Schema.Struct({
  shelf: Schema.NullOr(DownloadShelf),
  busy: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
});

const View = Native.component({
  name: "DownloadsScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean, active: Schema.Boolean }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({ shelf: null, busy: true, problem: null }).run(
      Run.make({ change: { _tag: "Load" } }),
    ),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Retry() : undefined,
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Retry: ($) =>
      $.evolve({ busy: true, problem: null }).run(
        Run.make({ change: { _tag: "Load" } }),
      ),
    Unlock: ($) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, problem: null }).run(
            Run.make({ change: { _tag: "Unlock" } }),
          ),
    Remove: ($, { articleId }) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, problem: null }).run(
            Run.make({ change: { _tag: "Remove", articleId } }),
          ),
    Loaded: ($, { shelf }) => $.evolve({ shelf, busy: false }),
    Failed: ($, { message }) => $.evolve({ problem: message, busy: false }),
    Open: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
  },
  view: (h, model) => {
    const { shelf } = model;
    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Downloaded articles"),
        model.busy && shelf === null && caption(h, "Opening your downloads…"),
        model.problem !== null && alert(h, model.problem),
        model.problem !== null && button(h, "Try again", Message.Retry()),
        shelf?._tag === "NoAccount" &&
          caption(h, "Sign in to see your downloads."),
        shelf?._tag === "Locked" &&
          caption(h, "Your downloads are locked while you are offline."),
        shelf?._tag === "Locked" &&
          button(h, "Unlock my downloads", Message.Unlock(), {
            primary: true,
            disabled: model.busy,
          }),
        shelf?._tag === "Ready" &&
          shelf.items.length === 0 &&
          caption(
            h,
            "Nothing is downloaded. Open an article and tap Download.",
          ),
        ...(shelf?._tag === "Ready"
          ? shelf.items.flatMap((item) => [
              row(h, {
                id: item.articleId,
                title: item.title,
                ...(item.author === null ? {} : { note: item.author }),
                onPress: Message.Open({ articleId: item.articleId }),
              }),
              button(
                h,
                "Remove download",
                Message.Remove({ articleId: item.articleId }),
                { disabled: model.busy },
              ).key(`remove-${item.articleId}`),
            ])
          : []),
      ),
    );
  },
});

export const DownloadsScreen = Component.provide(View, Run.layer);
