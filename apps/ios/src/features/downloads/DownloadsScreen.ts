import { Native } from "@effect/ui-native";
import { Effect, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { Downloads, DownloadShelf } from "../../downloads/Downloads";
import {
  emptyState,
  filledButton,
  loading,
  problem,
  quietButton,
  screenScroll,
  tabBarClearance,
  textButton,
  topBar,
  edgeScreen,
} from "../../ui/pieces";
import { articleRow, pillSearch } from "../library/libraryPieces";

const Message = UiSchema.TaggedEnum({
  Back: {},
  Retry: {},
  Unlock: {},
  Loaded: { shelf: DownloadShelf },
  Failed: { message: Schema.String },
  Open: { articleId: Schema.String },
  Remove: { articleId: Schema.String },
  Search: { text: Schema.String },
  Choose: { articleId: Schema.NullOr(Schema.String) },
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
  search: Schema.String,
  chosen: Schema.NullOr(Schema.String),
});

const View = Native.component({
  name: "DownloadsScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean, active: Schema.Boolean }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      shelf: null,
      busy: true,
      problem: null,
      search: "",
      chosen: null,
    }).run(Run.make({ change: { _tag: "Load" } })),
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
        : $.evolve({ busy: true, problem: null, chosen: null }).run(
            Run.make({ change: { _tag: "Remove", articleId } }),
          ),
    Search: ($, { text }) => $.evolve({ search: text }),
    Choose: ($, { articleId }) => $.evolve({ chosen: articleId }),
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
    const items = shelf?._tag === "Ready" ? shelf.items : [];
    const term = model.search.trim().toLocaleLowerCase();
    const shown = items.filter((item) =>
      `${item.title} ${item.author ?? ""}`.toLocaleLowerCase().includes(term),
    );
    return edgeScreen(h).children(
      topBar(h, {
        title: "Downloads",
        large: true,
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      screenScroll(h, { gap: 12 })
        .prop("contentContainerStyle", {
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: tabBarClearance,
          gap: 12,
        })
        .children(
          (items.length > 0 || model.search !== "") &&
            pillSearch(h, {
              id: "downloads-search",
              value: model.search,
              placeholder: "Articles and authors",
              onInput: (value) => Message.Search({ text: value }),
              onClear: Message.Search({ text: "" }),
            }),
          model.busy && shelf === null && loading(h, "Opening your downloads…"),
          model.problem !== null &&
            problem(h, model.problem, { onPress: Message.Retry() }),
          shelf?._tag === "NoAccount" &&
            emptyState(h, {
              symbol: "person.crop.circle",
              title: "Sign in to see your downloads.",
            }),
          shelf?._tag === "Locked" &&
            emptyState(h, {
              symbol: "lock",
              title: "Your downloads are locked while you are offline.",
            }),
          shelf?._tag === "Locked" &&
            filledButton(h, {
              label: "Unlock my downloads",
              onPress: Message.Unlock(),
              disabled: model.busy,
            }),
          shelf?._tag === "Ready" &&
            shown.length === 0 &&
            emptyState(h, {
              symbol: "book.pages",
              title: items.length === 0 ? "A place to read" : "No matches",
              ...(items.length === 0
                ? { detail: "Open an article and choose Download." }
                : {}),
            }),
          h.view.children(
            ...shown.flatMap((item) => [
              articleRow(h, {
                id: item.articleId,
                title: item.title,
                detail: item.author ?? "",
                onPress: Message.Open({ articleId: item.articleId }),
                onOptions: Message.Choose({ articleId: item.articleId }),
              }),
              model.chosen === item.articleId &&
                h.view
                  .key(`remove-${item.articleId}`)
                  .style({ gap: 4, paddingVertical: 8 })
                  .children(
                    quietButton(h, {
                      label: "Delete offline copy",
                      onPress: Message.Remove({ articleId: item.articleId }),
                      disabled: model.busy,
                      danger: true,
                    }),
                    textButton(h, {
                      label: "Cancel",
                      onPress: Message.Choose({ articleId: null }),
                    }),
                  ),
            ]),
          ),
        ),
    );
  },
});

export const DownloadsScreen = Component.provide(View, Run.layer);
