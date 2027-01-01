import { Native } from "@effect/ui-native";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { alert, button, caption, heading, page, row, scrollBody } from "../kit";

const Card = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  siteName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const UpNext = Schema.Struct({ page: Schema.Array(Card) });

const Message = UiSchema.TaggedEnum({
  Started: { status: AccountStatus },
  Load: {},
  Loaded: { items: Schema.Array(Card) },
  Failed: { message: Schema.String },
  Open: { articleId: Schema.String },
  OpenSignIn: {},
  OpenServer: {},
  OpenDownloads: {},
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

class LoadUpNext extends Command.Service<LoadUpNext>()("Desk.load", {
  success: Schema.Union([Message.cases.Loaded, Message.cases.Failed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api
          .query(
            "home:upNextPage",
            { paginationOpts: { numItems: 20, cursor: null }, kind: "all" },
            UpNext,
          )
          .pipe(
            Effect.match({
              onSuccess: ({ page }) => Message.Loaded({ items: page }),
              onFailure: ({ message }) => Message.Failed({ message }),
            }),
          ),
    ),
  );
}

const DeskView = Native.component({
  name: "DeskView",
  props: Schema.Struct({ active: Schema.Boolean }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    loading: Schema.Boolean,
    items: Schema.Array(Card),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({ status: null, loading: false, items: [], problem: null }).run(
      Start.make({}),
    ),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Retry() : undefined,
  update: {
    Started: ($, { status }) =>
      status === "signed_in"
        ? $.evolve({ status, loading: true }).run(LoadUpNext.make({}))
        : $.evolve({ status, loading: false }),
    Load: ($) =>
      $.evolve({ loading: true, problem: null }).run(LoadUpNext.make({})),
    Loaded: ($, { items }) =>
      $.evolve({ loading: false, items, problem: null }),
    Failed: ($, { message }) => $.evolve({ loading: false, problem: message }),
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
    Retry: ($) => $.evolve({ problem: null }).run(Start.make({})),
  },
  view: (h, model) =>
    page(h).children(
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
        model.problem !== null && alert(h, model.problem),
        (model.status === "offline" || model.problem !== null) &&
          button(h, "Try again", Message.Retry()),
        model.loading && caption(h, "Loading…"),
        model.status === "signed_in" &&
          !model.loading &&
          model.problem === null &&
          model.items.length === 0 &&
          caption(h, "Nothing waiting. Add an article to get started."),
        ...model.items.map((item) =>
          row(h, {
            id: item._id,
            title: item.title,
            ...(item.siteName ? { note: item.siteName } : {}),
            ...(item.summary ? { detail: item.summary } : {}),
            onPress: Message.Open({ articleId: item._id }),
          }),
        ),
        button(h, "On this device", Message.OpenDownloads()),
      ),
    ),
});

/** The signed-in home screen. Copy this file's shape for other features. */
export const DeskScreen = Component.provide(
  DeskView,
  Layer.mergeAll(Start.layer, LoadUpNext.layer),
);
