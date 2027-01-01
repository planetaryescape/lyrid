import { Native } from "@effect/ui-native";
import { RefreshControl } from "@effect/ui-native/kit";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import { alert, button, caption, heading, inputStyle, page, row } from "../kit";
import {
  Action,
  ActOnRow,
  Details,
  InspectRow,
  loadFields,
  LoadShelf,
  panelFields,
  PreviewDeletion,
} from "./ShelfCommands";
import { ImportFileButton } from "./ImportFileButton";
import { Row, Shelf, shelfEmpty, shelfNames } from "./shelfData";
import { rowPanel } from "./ShelfPanel";

const Message = UiSchema.TaggedEnum({
  Back: {},
  Add: {},
  Saved: {},
  Open: { articleId: Schema.String },
  Choose: { shelf: Shelf },
  Search: { text: Schema.String },
  ByTopic: { byTopic: Schema.Boolean },
  Limit: { minutes: Schema.NullOr(Schema.Finite) },
  Refresh: {},
  More: {},
  Options: { id: Schema.String, title: Schema.String },
  Close: {},
  Confirm: { action: Action },
  Cancel: {},
  AskDelete: {},
  Act: { action: Action },
  ...loadFields,
  ...panelFields,
});

function emptyMessage(
  term: string,
  byTopic: boolean,
  loaded: number,
  emptyShelf: string,
): string {
  if (term.length === 1 && !byTopic) return "Enter at least two characters.";
  if (loaded > 0) return "Nothing loaded is that short.";
  return term !== "" ? "No matches." : emptyShelf;
}

const Model = Schema.Struct({
  shelf: Shelf,
  search: Schema.String,
  byTopic: Schema.Boolean,
  limit: Schema.NullOr(Schema.Finite),
  rows: Schema.Array(Row),
  cursor: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  loadingMore: Schema.Boolean,
  refreshing: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  selected: Schema.NullOr(
    Schema.Struct({ id: Schema.String, title: Schema.String }),
  ),
  details: Schema.NullOr(Details),
  busy: Schema.Boolean,
  panelProblem: Schema.NullOr(Schema.String),
  warning: Schema.NullOr(Schema.String),
  confirming: Schema.NullOr(Action),
});

const closed = {
  selected: null,
  details: null,
  busy: false,
  panelProblem: null,
  warning: null,
  confirming: null,
};

const fresh = {
  ...closed,
  rows: [],
  cursor: null,
  loading: true,
  loadingMore: false,
  refreshing: false,
  problem: null,
};

function load(
  model: {
    readonly shelf: Shelf;
    readonly search: string;
    readonly byTopic: boolean;
  },
  cursor: string | null = null,
) {
  return LoadShelf.make({
    request: {
      shelf: model.shelf,
      term: model.search.trim(),
      byTopic: model.byTopic,
      cursor,
    },
  });
}

const ShelvesView = Native.component({
  name: "ShelvesScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      ...fresh,
      shelf: "upNext",
      search: "",
      byTopic: false,
      limit: null,
    }).run(load({ shelf: "upNext", search: "", byTopic: false })),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Add: ($) =>
      $.run(Router.push(AppRoute, AppRoute.AddLink()).pipe(Command.asNoop)),
    Saved: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Downloads()).pipe(Command.asNoop)),
    Open: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    Choose: ($, { shelf }) =>
      $.model.busy
        ? $
        : $.evolve({ ...fresh, shelf }).run(load({ ...$.model, shelf })),
    Search: ($, { text }) =>
      $.model.busy || text === $.model.search
        ? $
        : $.evolve({ ...fresh, search: text }).run(
            load({ ...$.model, search: text }),
          ),
    ByTopic: ($, { byTopic }) =>
      $.model.busy
        ? $
        : $.evolve({ ...fresh, byTopic }).run(load({ ...$.model, byTopic })),
    Limit: ($, { minutes }) => $.evolve({ limit: minutes }),
    Refresh: ($) =>
      $.model.busy || $.model.refreshing
        ? $
        : $.evolve({ refreshing: true, loadingMore: false, problem: null }).run(
            load($.model),
          ),
    More: ($) =>
      $.model.loadingMore || $.model.refreshing || $.model.cursor === null
        ? $
        : $.evolve({ loadingMore: true, problem: null }).run(
            load($.model, $.model.cursor),
          ),
    Loaded: ($, { rows, cursor, append }) => {
      const seen = new Set(append ? $.model.rows.map((item) => item.id) : []);
      return $.evolve({
        rows: [
          ...(append ? $.model.rows : []),
          ...rows.filter((item) => !seen.has(item.id)),
        ],
        cursor,
        loading: false,
        loadingMore: false,
        refreshing: false,
        problem: null,
      });
    },
    Failed: ($, { message }) =>
      $.evolve({
        problem: message,
        loading: false,
        loadingMore: false,
        refreshing: false,
      }),
    Options: ($, { id, title }) =>
      $.model.busy
        ? $
        : $.evolve({ ...closed, selected: { id, title } }).run(
            InspectRow.make({ id, title }),
          ),
    Close: ($) => ($.model.busy ? $ : $.evolve(closed)),
    Inspected: ($, { details }) =>
      details.id === $.model.selected?.id ? $.evolve({ details }) : $,
    Confirm: ($, { action }) => $.evolve({ confirming: action }),
    Cancel: ($) =>
      $.evolve({ confirming: null, warning: null, panelProblem: null }),
    AskDelete: ($) =>
      $.model.details === null
        ? $
        : $.evolve({
            confirming: "delete",
            warning: null,
            panelProblem: null,
          }).run(PreviewDeletion.make({ id: $.model.details.id })),
    Previewed: ($, { warning }) => $.evolve({ warning }),
    Act: ($, { action }) =>
      $.model.busy || $.model.details === null
        ? $
        : $.evolve({ busy: true, panelProblem: null }).run(
            ActOnRow.make({
              id: $.model.details.id,
              action,
              finishedAt: $.model.details.finishedAt,
            }),
          ),
    Acted: ($) =>
      $.evolve({ ...closed, loadingMore: false, refreshing: true }).run(
        load($.model),
      ),
    PanelFailed: ($, { message }) =>
      $.evolve({ busy: false, panelProblem: message }),
  },
  view: (h, model) => {
    const term = model.search.trim();
    const limit = model.limit;
    const shown =
      limit === null
        ? model.rows
        : model.rows.filter(
            (item) => item.minutes !== null && item.minutes <= limit,
          );
    const chip = (
      label: string,
      selected: boolean,
      message: typeof Message.Type,
    ) => button(h, label, message, { primary: selected });
    const chips = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;
    return page(h).children(
      h.scroll
        .prop("automaticallyAdjustKeyboardInsets", true)
        .keyboardShouldPersistTaps("handled")
        .style({ flex: 1 })
        .children(
          RefreshControl(h)
            .refreshing(model.refreshing)
            .on("refresh", Message.Refresh()),
          h.view.style({ padding: 24, gap: 18 }).children(
            h.props.canGoBack && button(h, "Back", Message.Back()),
            heading(h, "Library"),
            button(h, "Add", Message.Add(), { primary: true }),
            ImportFileButton(h, { key: "import", props: {} }),
            h.input
              .prop("accessibilityLabel", "Search your library")
              .prop("placeholder", "Title, text or tag")
              .prop("placeholderTextColor", "#5e6659")
              .prop("value", model.search)
              .prop("autoCorrect", false)
              .prop("returnKeyType", "search")
              .style(inputStyle)
              .on("input", ({ value }) => Message.Search({ text: value })),
            h.view
              .style(chips)
              .children(
                ...(model.search === ""
                  ? Shelf.literals.map((shelf) =>
                      chip(
                        shelfNames[shelf],
                        model.shelf === shelf,
                        Message.Choose({ shelf }),
                      ),
                    )
                  : [
                      chip(
                        "All matches",
                        !model.byTopic,
                        Message.ByTopic({ byTopic: false }),
                      ),
                      chip(
                        "Exact tag",
                        model.byTopic,
                        Message.ByTopic({ byTopic: true }),
                      ),
                      chip("Clear", false, Message.Search({ text: "" })),
                    ]),
              ),
            h.view
              .style(chips)
              .children(
                ...[null, 5, 10, 20].map((minutes) =>
                  chip(
                    minutes === null ? "Any length" : `${minutes} min or less`,
                    model.limit === minutes,
                    Message.Limit({ minutes }),
                  ),
                ),
              ),
            model.problem !== null && alert(h, model.problem),
            model.problem !== null && button(h, "Try again", Message.Refresh()),
            button(h, "Downloaded articles", Message.Saved(), {
              primary: model.problem !== null,
            }),
            model.loading && caption(h, "Loading…"),
            !model.loading &&
              model.problem === null &&
              shown.length === 0 &&
              caption(
                h,
                emptyMessage(
                  term,
                  model.byTopic,
                  model.rows.length,
                  shelfEmpty[model.shelf],
                ),
              ),
            ...shown.flatMap((item) => [
              row(h, {
                id: item.id,
                title: item.title,
                ...(item.detail ? { note: item.detail } : {}),
                ...(item.note ? { detail: item.note } : {}),
                onPress: Message.Open({ articleId: item.id }),
              }),
              model.selected?.id === item.id
                ? rowPanel(
                    h,
                    {
                      details: model.details,
                      busy: model.busy,
                      problem: model.panelProblem,
                      warning: model.warning,
                      confirming: model.confirming,
                    },
                    {
                      act: (action) => Message.Act({ action }),
                      confirm: (action) => Message.Confirm({ action }),
                      cancel: Message.Cancel(),
                      askDelete: Message.AskDelete(),
                      retry: Message.Options(model.selected),
                      close: Message.Close(),
                    },
                  ).key(`panel-${item.id}`)
                : button(
                    h,
                    "Options",
                    Message.Options({ id: item.id, title: item.title }),
                  ).key(`options-${item.id}`),
            ]),
            model.cursor !== null &&
              !model.loading &&
              button(
                h,
                model.loadingMore ? "Loading…" : "Load more",
                Message.More(),
                { disabled: model.loadingMore || model.refreshing },
              ),
          ),
        ),
    );
  },
});

export const ShelvesScreen = Component.provide(
  ShelvesView,
  Layer.mergeAll(
    LoadShelf.layer,
    InspectRow.layer,
    PreviewDeletion.layer,
    ActOnRow.layer,
  ),
);
