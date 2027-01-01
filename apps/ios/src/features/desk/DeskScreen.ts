import { Native } from "@effect/ui-native";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  button,
  caption,
  heading,
  page,
  row,
  scrollBody,
  section,
} from "../kit";

const Minutes = Schema.Literals([5, 10, 20, 30]);
type Minutes = typeof Minutes.Type;

const Kind = Schema.Literals(["all", "articles", "books"]);
type Kind = typeof Kind.Type;

const Card = Schema.Struct({
  _id: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  title: Schema.String,
  source: Schema.optionalKey(Schema.NullOr(Schema.String)),
  minutes: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  excerpt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reading: Schema.optionalKey(Schema.Boolean),
});
type Card = typeof Card.Type;

const UpNext = Schema.Struct({
  page: Schema.Array(Card),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const ContinueItem = Schema.Struct({
  article: Schema.Struct({ _id: Schema.String, title: Schema.String }),
  scrollPercent: Schema.Finite,
  remainingMinutes: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  unitIndex: Schema.optionalKey(Schema.Finite),
  part: Schema.optionalKey(
    Schema.Struct({
      number: Schema.Finite,
      count: Schema.Finite,
      title: Schema.String,
      format: Schema.optionalKey(Schema.String),
    }),
  ),
});
type ContinueItem = typeof ContinueItem.Type;

const ContinueResult = Schema.Struct({
  ready: Schema.Boolean,
  item: Schema.NullOr(ContinueItem),
});

const Counts = Schema.Struct({
  countsReady: Schema.Boolean,
  annotatedTotal: Schema.NullOr(Schema.Finite),
  waiting: Schema.NullOr(Schema.Finite),
  pending: Schema.NullOr(Schema.Finite),
  books: Schema.Finite,
  fits: Schema.Struct({
    "5": Schema.NullOr(Schema.Finite),
    "10": Schema.NullOr(Schema.Finite),
    "20": Schema.NullOr(Schema.Finite),
    "30": Schema.NullOr(Schema.Finite),
  }),
});
type Counts = typeof Counts.Type;

const timeChoices: ReadonlyArray<{
  readonly minutes: Minutes;
  readonly label: string;
}> = [
  { minutes: 5, label: "I have 5 minutes" },
  { minutes: 10, label: "I have 10 minutes" },
  { minutes: 20, label: "I have 20 minutes" },
  { minutes: 30, label: "I have 30 minutes" },
];

const kindChoices: ReadonlyArray<{
  readonly kind: Kind;
  readonly label: string;
}> = [
  { kind: "all", label: "All" },
  { kind: "articles", label: "Articles" },
  { kind: "books", label: "Books" },
];

const Message = UiSchema.TaggedEnum({
  Started: { status: AccountStatus },
  ContinueLoaded: {
    ready: Schema.Boolean,
    item: Schema.NullOr(ContinueItem),
  },
  ContinueFailed: { message: Schema.String },
  CountsLoaded: { counts: Counts },
  CountsFailed: { message: Schema.String },
  PageLoaded: {
    items: Schema.Array(Card),
    cursor: Schema.NullOr(Schema.String),
    isDone: Schema.Boolean,
    append: Schema.Boolean,
  },
  PageFailed: { message: Schema.String, append: Schema.Boolean },
  TimeChanged: { minutes: Schema.NullOr(Minutes) },
  KindChanged: { kind: Kind },
  LoadMore: {},
  RetryContinue: {},
  RetryCounts: {},
  RetryUpNext: {},
  Open: { articleId: Schema.String },
  OpenSignIn: {},
  OpenServer: {},
  OpenDownloads: {},
  OpenSaved: {},
  OpenAdd: {},
  OpenAsk: {},
  Retry: {},
});

class Start extends Command.Service<Start>()("Desk.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.map(api.start, (status) => Message.Started({ status })),
    ),
  );
}

class LoadContinue extends Command.Service<LoadContinue>()("Desk.continue", {
  success: Schema.Union([
    Message.cases.ContinueLoaded,
    Message.cases.ContinueFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.query("sessions:getContinue", {}, ContinueResult).pipe(
          Effect.match({
            onSuccess: ({ ready, item }) =>
              Message.ContinueLoaded({ ready, item }),
            onFailure: ({ message }) => Message.ContinueFailed({ message }),
          }),
        ),
    ),
  );
}

class LoadCounts extends Command.Service<LoadCounts>()("Desk.counts", {
  success: Schema.Union([
    Message.cases.CountsLoaded,
    Message.cases.CountsFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.query("home:counts", {}, Counts).pipe(
          Effect.match({
            onSuccess: (counts) => Message.CountsLoaded({ counts }),
            onFailure: ({ message }) => Message.CountsFailed({ message }),
          }),
        ),
    ),
  );
}

class LoadUpNext extends Command.Service<LoadUpNext>()("Desk.load", {
  args: {
    cursor: Schema.NullOr(Schema.String),
    kind: Kind,
    append: Schema.Boolean,
  },
  success: Schema.Union([Message.cases.PageLoaded, Message.cases.PageFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ cursor, kind, append }) =>
          api
            .query(
              "home:upNextPage",
              { paginationOpts: { numItems: 20, cursor }, kind },
              UpNext,
            )
            .pipe(
              Effect.match({
                onSuccess: ({ page, isDone, continueCursor }) =>
                  Message.PageLoaded({
                    items: page,
                    cursor: continueCursor,
                    isDone,
                    append,
                  }),
                onFailure: ({ message }) =>
                  Message.PageFailed({ message, append }),
              }),
            ),
    ),
  );
}

const Model = Schema.Struct({
  status: Schema.NullOr(AccountStatus),
  continueLoading: Schema.Boolean,
  continueReady: Schema.Boolean,
  continueItem: Schema.NullOr(ContinueItem),
  continueProblem: Schema.NullOr(Schema.String),
  counts: Schema.NullOr(Counts),
  countsLoading: Schema.Boolean,
  countsProblem: Schema.NullOr(Schema.String),
  items: Schema.Array(Card),
  itemsLoading: Schema.Boolean,
  itemsProblem: Schema.NullOr(Schema.String),
  loadingMore: Schema.Boolean,
  cursor: Schema.NullOr(Schema.String),
  isDone: Schema.Boolean,
  kind: Kind,
  time: Schema.NullOr(Minutes),
});
type Model = typeof Model.Type;

const initialModel: Model = {
  status: null,
  continueLoading: false,
  continueReady: false,
  continueItem: null,
  continueProblem: null,
  counts: null,
  countsLoading: false,
  countsProblem: null,
  items: [],
  itemsLoading: false,
  itemsProblem: null,
  loadingMore: false,
  cursor: null,
  isDone: false,
  kind: "all",
  time: null,
};

function mergeItems(
  existing: ReadonlyArray<Card>,
  incoming: ReadonlyArray<Card>,
) {
  const seen = new Set(existing.map((item) => item._id));
  return [
    ...existing,
    ...incoming.filter((item) => {
      if (seen.has(item._id)) return false;
      seen.add(item._id);
      return true;
    }),
  ];
}

function nothingWaiting(minutes: number | null, everything: boolean): string {
  if (minutes !== null && minutes !== 30) {
    return `Nothing waiting fits in ${minutes} minutes.`;
  }
  return everything && minutes === null
    ? "Nothing waiting. Add an article to get started."
    : "Nothing waiting here.";
}

const DeskView = Native.component({
  name: "DeskView",
  props: Schema.Struct({ active: Schema.Boolean }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) => $.set(initialModel).run(Start.make({})),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Retry() : undefined,
  update: {
    Started: ($, { status }) =>
      status === "signed_in"
        ? $.evolve({
            status,
            continueLoading: true,
            continueReady: false,
            continueItem: null,
            continueProblem: null,
            counts: null,
            countsLoading: true,
            countsProblem: null,
            items: [],
            itemsLoading: true,
            itemsProblem: null,
            loadingMore: false,
            cursor: null,
            isDone: false,
          }).run(
            LoadContinue.make({}),
            LoadCounts.make({}),
            LoadUpNext.make({
              cursor: null,
              kind: $.model.kind,
              append: false,
            }),
          )
        : $.evolve({
            status,
            continueLoading: false,
            continueProblem: null,
            countsLoading: false,
            countsProblem: null,
            itemsLoading: false,
            itemsProblem: null,
            loadingMore: false,
          }),
    ContinueLoaded: ($, { ready, item }) =>
      $.evolve({
        continueLoading: false,
        continueReady: ready,
        continueItem: item,
        continueProblem: null,
      }),
    ContinueFailed: ($, { message }) =>
      $.evolve({ continueLoading: false, continueProblem: message }),
    CountsLoaded: ($, { counts }) =>
      $.evolve({ counts, countsLoading: false, countsProblem: null }),
    CountsFailed: ($, { message }) =>
      $.evolve({ countsLoading: false, countsProblem: message }),
    PageLoaded: ($, { items, cursor, isDone, append }) =>
      $.evolve({
        items: append ? mergeItems($.model.items, items) : items,
        cursor,
        isDone,
        itemsLoading: false,
        loadingMore: false,
        itemsProblem: null,
      }),
    PageFailed: ($, { message, append }) =>
      $.evolve(
        append
          ? { loadingMore: false, itemsProblem: message }
          : { itemsLoading: false, loadingMore: false, itemsProblem: message },
      ),
    TimeChanged: ($, { minutes }) => $.evolve({ time: minutes }),
    KindChanged: ($, { kind }) =>
      kind === $.model.kind
        ? $
        : $.evolve({
            kind,
            items: [],
            cursor: null,
            isDone: false,
            itemsLoading: true,
            itemsProblem: null,
            loadingMore: false,
          }).run(LoadUpNext.make({ cursor: null, kind, append: false })),
    LoadMore: ($) =>
      $.model.loadingMore ||
      $.model.itemsLoading ||
      $.model.isDone ||
      $.model.cursor === null
        ? $
        : $.evolve({ loadingMore: true, itemsProblem: null }).run(
            LoadUpNext.make({
              cursor: $.model.cursor,
              kind: $.model.kind,
              append: true,
            }),
          ),
    RetryContinue: ($) =>
      $.model.continueLoading
        ? $
        : $.evolve({ continueLoading: true, continueProblem: null }).run(
            LoadContinue.make({}),
          ),
    RetryCounts: ($) =>
      $.model.countsLoading
        ? $
        : $.evolve({ countsLoading: true, countsProblem: null }).run(
            LoadCounts.make({}),
          ),
    RetryUpNext: ($) => {
      if ($.model.itemsLoading || $.model.loadingMore) return $;
      if (
        $.model.items.length > 0 &&
        $.model.cursor !== null &&
        !$.model.isDone
      ) {
        return $.evolve({ loadingMore: true, itemsProblem: null }).run(
          LoadUpNext.make({
            cursor: $.model.cursor,
            kind: $.model.kind,
            append: true,
          }),
        );
      }
      return $.evolve({
        items: [],
        cursor: null,
        isDone: false,
        itemsLoading: true,
        loadingMore: false,
        itemsProblem: null,
      }).run(
        LoadUpNext.make({ cursor: null, kind: $.model.kind, append: false }),
      );
    },
    Open: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenDownloads: ($) =>
      $.run(
        Router.push(AppRoute, AppRoute.GuestLibrary()).pipe(Command.asNoop),
      ),
    OpenSaved: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Downloads()).pipe(Command.asNoop)),
    OpenAdd: ($) =>
      $.run(Router.push(AppRoute, AppRoute.AddLink()).pipe(Command.asNoop)),
    OpenAsk: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Ask()).pipe(Command.asNoop)),
    Retry: ($) => $.evolve({}).run(Start.make({})),
  },
  view: (h, model) => {
    const visibleItems = model.items.filter(
      (item) =>
        model.time === null ||
        model.time === 30 ||
        (item.minutes != null && item.minutes <= model.time),
    );
    const counts = model.counts;
    const unreachable =
      model.status === "offline" ||
      (model.status === "signed_in" &&
        (model.itemsProblem !== null || model.continueProblem !== null));
    const saved = button(h, "Downloaded articles", Message.OpenSaved(), {
      primary: unreachable,
    });
    const continueDetail = (item: ContinueItem) => {
      const parts: Array<string> = [];
      if (item.part !== undefined) {
        parts.push(
          item.part.format === "epub"
            ? `Pick up at "${item.part.title}"`
            : `Part ${Math.round(item.part.number)} of ${Math.round(item.part.count)}`,
        );
      }
      if (item.remainingMinutes != null) {
        parts.push(`${Math.max(1, Math.ceil(item.remainingMinutes))} min left`);
      }
      parts.push(`${Math.round(item.scrollPercent)}% read`);
      return parts.join(" · ");
    };
    return page(h).children(
      scrollBody(h).children(
        heading(h, "Your desk"),
        model.status === null && caption(h, "Opening your library…"),
        model.status === "no_server" &&
          button(h, "Connect your account", Message.OpenServer(), {
            primary: true,
          }),
        model.status === "signed_out" &&
          button(h, "Sign in", Message.OpenSignIn(), { primary: true }),
        model.status === "offline" &&
          alert(h, "Could not reach your server. Your downloads still work."),
        model.status === "offline" && button(h, "Try again", Message.Retry()),
        unreachable && saved,
        model.status === "signed_in" && section(h, "Continue reading"),
        model.status === "signed_in" &&
          model.continueProblem !== null &&
          alert(h, model.continueProblem),
        model.status === "signed_in" &&
          model.continueProblem !== null &&
          button(h, "Try again", Message.RetryContinue(), {
            disabled: model.continueLoading,
          }),
        model.status === "signed_in" &&
          model.continueLoading &&
          caption(h, "Opening your progress…"),
        model.status === "signed_in" &&
          !model.continueLoading &&
          model.continueProblem === null &&
          model.continueItem !== null &&
          row(h, {
            id: `continue-${model.continueItem.article._id}`,
            title: model.continueItem.article.title,
            note: "Continue reading",
            detail: continueDetail(model.continueItem),
            onPress: Message.Open({
              articleId: model.continueItem.article._id,
            }),
          }),
        model.status === "signed_in" &&
          !model.continueLoading &&
          model.continueProblem === null &&
          model.continueItem === null &&
          caption(
            h,
            model.continueReady
              ? "Nothing in progress."
              : "Preparing your library…",
          ),
        model.status === "signed_in" &&
          model.countsLoading &&
          counts === null &&
          caption(h, "Counting your library…"),
        model.status === "signed_in" &&
          counts !== null &&
          caption(
            h,
            counts.countsReady
              ? `${counts.waiting ?? 0} waiting · ${counts.pending ?? 0} pending · ${counts.books} books`
              : "Counting your library…",
          ),
        model.status === "signed_in" &&
          model.countsProblem !== null &&
          alert(h, model.countsProblem),
        model.status === "signed_in" &&
          model.countsProblem !== null &&
          button(h, "Try again", Message.RetryCounts(), {
            disabled: model.countsLoading,
          }),
        model.status === "signed_in" &&
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
            .children(
              ...timeChoices.map(({ minutes, label }) => {
                const fit =
                  counts !== null && counts.countsReady
                    ? counts.fits[minutes]
                    : null;
                return button(
                  h,
                  fit != null ? `${label} (${fit})` : label,
                  Message.TimeChanged({
                    minutes: model.time === minutes ? null : minutes,
                  }),
                  { primary: model.time === minutes },
                );
              }),
            ),
        model.status === "signed_in" &&
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
            .children(
              ...kindChoices.map(({ kind, label }) =>
                button(h, label, Message.KindChanged({ kind }), {
                  primary: model.kind === kind,
                }),
              ),
            ),
        model.status === "signed_in" &&
          model.itemsProblem !== null &&
          alert(h, model.itemsProblem),
        model.status === "signed_in" &&
          model.itemsProblem !== null &&
          button(h, "Try again", Message.RetryUpNext(), {
            disabled: model.itemsLoading || model.loadingMore,
          }),
        model.status === "signed_in" &&
          model.itemsLoading &&
          caption(h, "Loading…"),
        model.status === "signed_in" &&
          !model.itemsLoading &&
          model.itemsProblem === null &&
          visibleItems.length === 0 &&
          caption(h, nothingWaiting(model.time, model.kind === "all")),
        ...(model.status === "signed_in"
          ? visibleItems.map((item) =>
              row(h, {
                id: item._id,
                title: item.title,
                ...(item.source != null || item.kind === "book"
                  ? {
                      note: [
                        item.kind === "book" ? "Book" : item.source,
                        item.minutes != null
                          ? `${Math.ceil(item.minutes)} min`
                          : undefined,
                        item.reading ? "Reading" : undefined,
                      ]
                        .filter((part) => part !== undefined && part !== null)
                        .join(" · "),
                    }
                  : {}),
                ...(item.excerpt != null ? { detail: item.excerpt } : {}),
                onPress: Message.Open({ articleId: item._id }),
              }),
            )
          : []),
        model.status === "signed_in" &&
          !model.itemsLoading &&
          !model.isDone &&
          model.cursor !== null &&
          visibleItems.length > 0 &&
          button(
            h,
            model.loadingMore ? "Loading more…" : "Load more",
            Message.LoadMore(),
            { disabled: model.loadingMore },
          ),
        model.status === "signed_in" &&
          !model.itemsLoading &&
          model.isDone &&
          visibleItems.length > 0 &&
          caption(h, "That is everything."),
        button(h, "Add", Message.OpenAdd()),
        button(h, "Ask your library", Message.OpenAsk()),
        !unreachable && saved,
        button(h, "On this device", Message.OpenDownloads()),
      ),
    );
  },
});

/** The signed-in home screen. Copy this file's shape for other features. */
export const DeskScreen = Component.provide(
  DeskView,
  Layer.mergeAll(
    Start.layer,
    LoadContinue.layer,
    LoadCounts.layer,
    LoadUpNext.layer,
  ),
);
