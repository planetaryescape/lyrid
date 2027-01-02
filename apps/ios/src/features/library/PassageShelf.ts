import { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  loading,
  problem,
  quietButton,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { iconButton } from "./libraryPieces";

const Origin = Schema.Struct({
  sourceArticleId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sourceReference: Schema.String,
  reason: Schema.String,
});
const Passage = Schema.Struct({
  _id: Schema.String,
  reference: Schema.String,
  estimatedReadMinutes: Schema.Finite,
  origins: Schema.Array(Origin),
});
type Passage = typeof Passage.Type;

const Page = Schema.Struct({
  page: Schema.Array(Passage),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const Failure = Schema.Struct({ id: Schema.String, removing: Schema.Boolean });

const Message = UiSchema.TaggedEnum({
  Reload: {},
  More: {},
  Loaded: {
    items: Schema.Array(Passage),
    cursor: Schema.NullOr(Schema.String),
    append: Schema.Boolean,
  },
  LoadFailed: { append: Schema.Boolean },
  Ask: { id: Schema.NullOr(Schema.String) },
  Remove: { id: Schema.String },
  Removed: { id: Schema.String },
  Read: { id: Schema.String },
  Opened: { articleId: Schema.String },
  ActFailed: { id: Schema.String, removing: Schema.Boolean },
  Visit: { articleId: Schema.String },
});

class Load extends Command.Service<Load>()("Passages.load", {
  args: { cursor: Schema.NullOr(Schema.String) },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(AccountApi, (api) => ({ cursor }) => {
      const append = cursor !== null;
      return api
        .query(
          "scriptureKeeps:page",
          { paginationOpts: { numItems: 12, cursor } },
          Page,
        )
        .pipe(
          Effect.match({
            onSuccess: ({ page, isDone, continueCursor }) =>
              Message.Loaded({
                items: page,
                cursor: isDone ? null : continueCursor,
                append,
              }),
            onFailure: () => Message.LoadFailed({ append }),
          }),
        );
    }),
  );
}

class Remove extends Command.Service<Remove>()("Passages.remove", {
  args: { id: Schema.String },
  success: Schema.Union([Message.cases.Removed, Message.cases.ActFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ id }) =>
          api
            .mutation("scriptureKeeps:remove", { keepId: id }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => Message.Removed({ id }),
                onFailure: () => Message.ActFailed({ id, removing: true }),
              }),
            ),
    ),
  );
}

class Open extends Command.Service<Open>()("Passages.open", {
  args: { id: Schema.String, reference: Schema.String },
  success: Schema.Union([Message.cases.Opened, Message.cases.ActFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ id, reference }) =>
          api
            .action("actions/bible:openReading", { reference }, Schema.String)
            .pipe(
              Effect.match({
                onSuccess: (articleId) => Message.Opened({ articleId }),
                onFailure: () => Message.ActFailed({ id, removing: false }),
              }),
            ),
    ),
  );
}

export const PassageEvents = UiSchema.TaggedEnum({
  Settled: { empty: Schema.Boolean },
});

const Model = Schema.Struct({
  items: Schema.Array(Passage),
  cursor: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  failed: Schema.Boolean,
  retryMore: Schema.Boolean,
  busy: Schema.NullOr(Schema.String),
  asking: Schema.NullOr(Schema.String),
  actionFailed: Schema.NullOr(Failure),
});

const article = (articleId: string) =>
  Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
    Command.asNoop,
  );

const starting = {
  loading: true,
  failed: false,
  retryMore: false,
};

const View = Native.component({
  name: "PassageShelf",
  props: Schema.Struct({ attempt: Schema.Int }),
  model: Model,
  message: Message,
  events: PassageEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      ...starting,
      items: [],
      cursor: null,
      busy: null,
      asking: null,
      actionFailed: null,
    }).run(Load.make({ cursor: null })),
  onPropsChange: (props, previous) =>
    props.attempt === previous.attempt ? undefined : Message.Reload(),
  update: {
    Reload: ($) => $.evolve(starting).run(Load.make({ cursor: null })),
    More: ($) =>
      $.model.loading || $.model.cursor === null
        ? $
        : $.evolve({ ...starting, retryMore: true }).run(
            Load.make({ cursor: $.model.cursor }),
          ),
    Loaded: ($, { items, cursor, append }) => {
      const seen = new Set(append ? $.model.items.map((item) => item._id) : []);
      const next = [
        ...(append ? $.model.items : []),
        ...items.filter((item) => !seen.has(item._id)),
      ];
      return $.evolve({ items: next, cursor, loading: false }).emit(
        PassageEvents.Settled({ empty: next.length === 0 && cursor === null }),
      );
    },
    LoadFailed: ($, { append }) =>
      $.evolve({ loading: false, failed: true, retryMore: append }),
    Ask: ($, { id }) => $.evolve({ asking: id }),
    Remove: ($, { id }) =>
      $.model.busy === null
        ? $.evolve({ busy: id, asking: null, actionFailed: null }).run(
            Remove.make({ id }),
          )
        : $,
    Removed: ($, { id }) => {
      const items = $.model.items.filter((item) => item._id !== id);
      const next = $.evolve({ items, busy: null });
      if (items.length > 0) return next;
      return $.model.cursor === null
        ? next.emit(PassageEvents.Settled({ empty: true }))
        : next
            .evolve({ ...starting, cursor: null })
            .run(Load.make({ cursor: null }));
    },
    Read: ($, { id }) => {
      const item = $.model.items.find((passage) => passage._id === id);
      return item === undefined || $.model.busy !== null
        ? $
        : $.evolve({ busy: id, actionFailed: null }).run(
            Open.make({ id, reference: item.reference }),
          );
    },
    Opened: ($, { articleId }) =>
      $.evolve({ busy: null }).run(article(articleId)),
    ActFailed: ($, { id, removing }) =>
      $.evolve({ busy: null, actionFailed: { id, removing } }),
    Visit: ($, { articleId }) => $.run(article(articleId)),
  },
  view: (h, model) => {
    const busy = model.busy !== null;
    const row = (item: Passage) => {
      const failure =
        model.actionFailed?.id === item._id ? model.actionFailed : null;
      return h.view
        .key(item._id)
        .style({
          gap: 8,
          paddingVertical: 14,
          borderBottomWidth: 1,
          borderColor: theme.separator,
        })
        .children(
          h.view
            .style({ flexDirection: "row", alignItems: "center", gap: 8 })
            .children(
              Pressable(h, {
                props: { disabled: busy, pressedStyle: { opacity: 0.55 } },
                onPress: Message.Read({ id: item._id }),
              })
                .prop("accessible", true)
                .prop("role", "button")
                .prop("accessibilityLabel", item.reference)
                .style({ flex: 1, minHeight: 44, justifyContent: "center" })
                .children(
                  text(h, item.reference, { fontFamily: serif, fontSize: 20 }),
                ),
              model.busy === item._id && loading(h, ""),
              iconButton(h, {
                symbol: "bookmark.slash",
                label: `Remove ${item.reference} from saved passages`,
                onPress: Message.Ask({ id: item._id }),
              }),
            ),
          model.asking === item._id &&
            h.view.style({ gap: 4 }).children(
              text(h, `Remove ${item.reference} from saved passages?`),
              quietButton(h, {
                label: "Remove",
                onPress: Message.Remove({ id: item._id }),
                disabled: busy,
                danger: true,
              }),
              textButton(h, {
                label: "Cancel",
                onPress: Message.Ask({ id: null }),
              }),
            ),
          text(
            h,
            `About ${Math.ceil(item.estimatedReadMinutes)} min in your chosen edition`,
            type.footnote,
            theme.muted,
          ),
          ...item.origins.map((origin, at) => {
            const words = `Kept while reading ${origin.sourceReference}`;
            const source = origin.sourceArticleId;
            return h.view
              .key(`origin-${at}`)
              .style({ gap: 8 })
              .children(
                source
                  ? Pressable(h, {
                      onPress: Message.Visit({ articleId: source }),
                    })
                      .prop("accessible", true)
                      .prop("role", "link")
                      .prop("accessibilityLabel", words)
                      .children(
                        text(h, words, {
                          ...type.subheadline,
                          textDecorationLine: "underline",
                        }),
                      )
                  : text(h, words, type.subheadline),
                text(h, origin.reason, type.subheadline, theme.muted),
              );
          }),
          failure !== null &&
            problem(
              h,
              failure.removing
                ? `Couldn’t remove ${item.reference}.`
                : `Couldn’t open ${item.reference} in your chosen edition.`,
              {
                onPress: failure.removing
                  ? Message.Remove({ id: item._id })
                  : Message.Read({ id: item._id }),
              },
            ),
        );
    };
    return h.view.children(
      (model.items.length > 0 || model.loading || model.failed) &&
        title(h, "Kept Bible passages", {
          ...type.headline,
          paddingTop: 20,
        }),
      ...model.items.map(row),
      model.loading && loading(h, "Loading passages"),
      model.failed &&
        problem(h, "Couldn’t load your saved Bible passages.", {
          onPress: model.retryMore ? Message.More() : Message.Reload(),
        }),
      !model.loading &&
        !model.failed &&
        model.cursor !== null &&
        textButton(h, { label: "More passages", onPress: Message.More() }),
    );
  },
});

export const PassageShelf = Component.provide(
  View,
  Layer.mergeAll(Load.layer, Remove.layer, Open.layer),
);
