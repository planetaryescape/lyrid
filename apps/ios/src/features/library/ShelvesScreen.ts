import { Native } from "@effect/ui-native";
import { RefreshControl, Segmented } from "@effect/ui-native/kit";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import { UploadStage } from "../../library/DocumentUpload";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  loading,
  problem,
  screenScroll,
  tabBarClearance,
  text,
  textButton,
  topBar,
  edgeScreen,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { uploadStatus, watchUpload } from "./ImportFileButton";
import { articleRow, iconButton, pillSearch } from "./libraryPieces";
import { PassageShelf } from "./PassageShelf";
import {
  Action,
  ActOnRow,
  countFields,
  Details,
  InspectRow,
  loadFields,
  LoadCounts,
  LoadOffline,
  LoadShelf,
  OfflineCopy,
  offlineFields,
  panelFields,
  PreviewDeletion,
  UndoArchive,
  undoFields,
} from "./ShelfCommands";
import { Counts, Row, Shelf, shelfEmpty, shelfNames } from "./shelfData";
import { rowSheet } from "./ShelfPanel";

const Message = UiSchema.TaggedEnum({
  Back: {},
  Bar: { item: Schema.String },
  ShelfMenu: { item: Schema.String },
  Chosen: {},
  Passages: { empty: Schema.Boolean },
  Undo: {},
  Dismiss: {},
  Observed: { stage: UploadStage },
  Open: { articleId: Schema.String },
  Search: { text: Schema.String },
  ByTopic: { byTopic: Schema.Boolean },
  Refresh: {},
  Resumed: {},
  More: {},
  Options: { id: Schema.String, title: Schema.String },
  Close: {},
  Confirm: { action: Action },
  Cancel: {},
  AskDelete: {},
  Act: { action: Action },
  ...loadFields,
  ...panelFields,
  ...countFields,
  ...undoFields,
  ...offlineFields,
});

function emptyMessage(
  term: string,
  byTopic: boolean,
  loaded: number,
  emptyShelf: string,
): string {
  if (term.length === 1 && !byTopic) return "Enter at least two characters.";
  if (term.length > 2000 && !byTopic) return "Try a shorter search.";
  if (loaded > 0) return "Nothing loaded is that short.";
  return term !== "" ? `No results for “${term}”` : emptyShelf;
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
  leftover: Schema.Boolean,
  selected: Schema.NullOr(
    Schema.Struct({ id: Schema.String, title: Schema.String }),
  ),
  details: Schema.NullOr(Details),
  busy: Schema.Boolean,
  panelProblem: Schema.NullOr(Schema.String),
  warning: Schema.NullOr(Schema.String),
  confirming: Schema.NullOr(Action),
  counts: Counts,
  upload: UploadStage,
  offline: Schema.Array(OfflineCopy),
  attempt: Schema.Int,
  passagesEmpty: Schema.Boolean,
  archived: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      finishedAt: Schema.Finite,
    }),
  ),
  undoing: Schema.Boolean,
  undoError: Schema.NullOr(Schema.String),
});

const closed = {
  selected: null,
  details: null,
  busy: false,
  panelProblem: null,
  warning: null,
  confirming: null,
};

const reset = {
  loading: true,
  loadingMore: false,
  refreshing: false,
  problem: null,
};

const fresh = {
  ...closed,
  ...reset,
  rows: [],
  cursor: null,
};

function load(
  model: {
    readonly shelf: Shelf;
    readonly search: string;
    readonly byTopic: boolean;
  },
  cursor: string | null = null,
  counts = false,
) {
  return LoadShelf.make({
    request: {
      shelf: model.shelf,
      term: model.search.trim(),
      byTopic: model.byTopic,
      cursor,
    },
    ...(counts ? { counts: true } : {}),
  });
}

const mergeCounts = (
  current: (typeof Model.Type)["counts"],
  loaded: (typeof Model.Type)["counts"],
) => ({
  upNext: loaded.upNext ?? current.upNext,
  saved: loaded.saved ?? current.saved,
  loved: loaded.loved ?? current.loved,
  finished: loaded.finished ?? current.finished,
});

const lengths = [null, 5, 10, 20];

const push = (route: Parameters<typeof Router.push<typeof AppRoute>>[1]) =>
  Router.push(AppRoute, route).pipe(Command.asNoop);

const article = (articleId: string) =>
  push(AppRoute.Article({ params: { articleId } }));

const isShelf = Schema.is(Shelf);

const ShelvesView = Native.component({
  name: "ShelvesScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean, active: Schema.Boolean }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Resumed() : undefined,
  init: ($) =>
    $.set({
      ...fresh,
      shelf: "upNext",
      search: "",
      byTopic: false,
      limit: null,
      counts: { upNext: null, saved: null, loved: null, finished: null },
      upload: UploadStage.Idle(),
      offline: [],
      attempt: 0,
      passagesEmpty: false,
      leftover: false,
      archived: null,
      undoing: false,
      undoError: null,
    }).run(
      load({ shelf: "upNext", search: "", byTopic: false }, null, true),
      LoadOffline.make({}),
    ),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Bar: ($, { item }) => {
      if (item === "ask") return $.run(push(AppRoute.Ask()));
      if (item === "downloads") return $.run(push(AppRoute.Downloads()));
      return item === "sources" ? $.run(push(AppRoute.Sources())) : $;
    },
    ShelfMenu: ($, { item }) => {
      if (isShelf(item)) {
        return $.model.busy
          ? $
          : $.evolve({
              ...fresh,
              shelf: item,
              passagesEmpty: false,
            }).run(
              load({ ...$.model, shelf: item }, null, true),
              LoadOffline.make({}),
            );
      }
      const minutes = lengths.find((value) => `length-${value}` === item);
      return minutes === undefined ? $ : $.evolve({ limit: minutes });
    },
    Chosen: ($) => $,
    Passages: ($, { empty }) => $.evolve({ passagesEmpty: empty }),
    Offline: ($, { copies }) => $.evolve({ offline: copies }),
    Dismiss: ($) => $.evolve({ archived: null, undoError: null }),
    Undo: ($) => {
      const { archived, undoing } = $.model;
      return archived === null || undoing
        ? $
        : $.evolve({ undoing: true, undoError: null }).run(
            UndoArchive.make({
              id: archived.id,
              finishedAt: archived.finishedAt,
            }),
          );
    },
    Undone: ($) =>
      $.evolve({
        archived: null,
        undoing: false,
        refreshing: true,
        attempt: $.model.attempt + 1,
      }).run(load($.model, null, true)),
    UndoFailed: ($, { message }) =>
      $.evolve({ undoing: false, undoError: message, refreshing: true }).run(
        load($.model, null, true),
      ),
    Observed: ($, { stage }) => $.evolve({ upload: stage }),
    Counted: ($, { counts }) =>
      $.evolve({ counts: mergeCounts($.model.counts, counts) }),
    Open: ($, { articleId }) => $.run(article(articleId)),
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
    Resumed: ($) =>
      $.model.busy || $.model.refreshing
        ? $
        : $.evolve({
            attempt: $.model.attempt + 1,
            loading: true,
            problem: null,
          }).run(load($.model, null, true), LoadOffline.make({})),
    Refresh: ($) =>
      $.model.busy || $.model.refreshing
        ? $
        : $.evolve({
            refreshing: true,
            loadingMore: false,
            problem: null,
            attempt: $.model.attempt + 1,
          }).run(load($.model, null, true), LoadOffline.make({})),
    More: ($) =>
      $.model.loadingMore || $.model.refreshing || $.model.cursor === null
        ? $
        : $.evolve({ loadingMore: true, problem: null }).run(
            load($.model, $.model.cursor),
          ),
    Loaded: ($, { rows, cursor, append, partial, counts }) => {
      const seen = new Set(append ? $.model.rows.map((item) => item.id) : []);
      return $.evolve({
        rows: [
          ...(append ? $.model.rows : []),
          ...rows.filter((item) => !seen.has(item.id)),
        ],
        ...(counts === undefined
          ? {}
          : { counts: mergeCounts($.model.counts, counts) }),
        cursor,
        loading: false,
        loadingMore: false,
        refreshing: false,
        problem: partial
          ? "Some searches failed. Results may be incomplete."
          : null,
      });
    },
    Failed: ($, { message, counts }) =>
      $.evolve({
        problem: message,
        ...(counts === undefined
          ? {}
          : { counts: mergeCounts($.model.counts, counts) }),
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
          }).run(
            PreviewDeletion.make({
              id: $.model.details.id,
              book: $.model.details.book,
            }),
          ),
    Previewed: ($, { warning }) => $.evolve({ warning }),
    Act: ($, { action }) =>
      $.model.busy || $.model.undoing || $.model.details === null
        ? $
        : $.evolve({ busy: true, panelProblem: null }).run(
            ActOnRow.make({
              id: $.model.details.id,
              action:
                action === "finish" && $.model.details.book
                  ? "archive"
                  : action,
              finishedAt: $.model.details.finishedAt,
            }),
          ),
    Acted: ($, { archivedAt, leftover }) => {
      const { selected, archived, confirming } = $.model;
      const gone =
        archived?.id === selected?.id &&
        (confirming === "restore" || confirming === "delete");
      const undoChange = () => {
        if (archivedAt !== null && selected !== null) {
          return {
            archived: { ...selected, finishedAt: archivedAt },
            undoError: null,
          };
        }
        return gone ? { archived: null, undoError: null } : {};
      };
      return $.evolve({
        ...closed,
        leftover,
        loadingMore: false,
        refreshing: true,
        attempt: $.model.attempt + 1,
        ...undoChange(),
      }).run(load($.model, null, true));
    },
    PanelFailed: ($, { message }) =>
      $.evolve({ busy: false, panelProblem: message }),
  },
  subscriptions: () => [watchUpload((stage) => Message.Observed({ stage }))],
  view: (h, model) => {
    const term = model.search.trim();
    const limit = model.limit;
    const shown =
      limit === null
        ? model.rows
        : model.rows.filter(
            (item) => item.minutes !== null && item.minutes <= limit,
          );
    const label = (shelf: Shelf) => {
      const count =
        shelf === "upNext" ||
        shelf === "saved" ||
        shelf === "loved" ||
        shelf === "finished"
          ? model.counts[shelf]
          : null;
      return count === null
        ? shelfNames[shelf]
        : `${shelfNames[shelf]} · ${count}`;
    };
    const offline = new Map(model.offline.map((copy) => [copy.id, copy]));
    const listed =
      model.shelf === "books" && term === "" && !model.loading
        ? [
            ...shown,
            ...model.offline
              .filter(
                (copy) =>
                  copy.book && !shown.some((item) => item.id === copy.id),
              )
              .map((copy) => ({
                id: copy.id,
                title: copy.title,
                detail: "",
                rating: null,
                note: "",
                book: true,
              })),
          ]
        : shown;
    const passages = model.shelf === "saved" && term === "";
    const empty =
      !model.loading &&
      model.problem === null &&
      listed.length === 0 &&
      (!passages || model.passagesEmpty);

    return edgeScreen(h).children(
      topBar(h, {
        title: "Library",
        large: true,
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        leading: [
          { id: "ask", symbol: "text.bubble", label: "Ask your library" },
        ],
        trailing: [
          {
            id: "downloads",
            symbol: "arrow.down.circle",
            label: "Downloads",
          },
        ],
        onPress: (item) => Message.Bar({ item }),
      }),
      screenScroll(h)
        .prop("contentContainerStyle", {
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: tabBarClearance,
        })
        .children(
          RefreshControl(h)
            .refreshing(model.refreshing)
            .on("refresh", Message.Refresh()),
          h.view.style({ gap: 12 }).children(
            pillSearch(h, {
              id: "library-search",
              value: model.search,
              placeholder: "Title, text or topic",
              onInput: (value) => Message.Search({ text: value }),
              onClear: Message.Search({ text: "" }),
            }),
            uploadStatus(h, model.upload, (articleId) =>
              Message.Open({ articleId }),
            ),
            model.archived !== null &&
              h.view
                .style({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  borderBottomWidth: 1,
                  borderColor: theme.separator,
                })
                .children(
                  text(h, `Archived “${model.archived.title}”`, {
                    ...type.subheadline,
                    flex: 1,
                  }).prop("numberOfLines", 2),
                  textButton(h, {
                    label: "Undo",
                    onPress: Message.Undo(),
                    disabled: model.undoing,
                  }),
                  iconButton(h, {
                    symbol: "xmark",
                    label: "Dismiss",
                    onPress: Message.Dismiss(),
                  }),
                ),
            model.undoError !== null &&
              text(h, model.undoError, type.footnote, theme.muted),
            term === ""
              ? h.view
                  .style({
                    minHeight: 64,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  })
                  .children(
                    text(h, "Shelf"),
                    nativeButtons(h, {
                      id: "shelf-menu",
                      look: "text",
                      items: [
                        {
                          id: "shelf",
                          title: label(model.shelf),
                          label: "Shelf",
                          menu: [
                            {
                              items: Shelf.literals.map((shelf) => ({
                                id: shelf,
                                title: label(shelf),
                                checked: shelf === model.shelf,
                              })),
                            },
                            {
                              title: "Reading time",
                              items: lengths.map((minutes) => ({
                                id: `length-${minutes}`,
                                title:
                                  minutes === null
                                    ? "Any length"
                                    : `${minutes} min or less`,
                                checked: minutes === model.limit,
                              })),
                            },
                          ],
                        },
                      ],
                      onSelect: (item) => Message.ShelfMenu({ item }),
                    }),
                  )
              : Segmented(h, {
                  props: {
                    segments: ["All matches", "Exact topic"],
                    selected: model.byTopic ? 1 : 0,
                  },
                  onChange: ({ index }) =>
                    Message.ByTopic({ byTopic: index === 1 }),
                })
                  .prop("testID", "library-match")
                  .prop("accessibilityLabel", "Match"),
          ),
          model.leftover &&
            problem(
              h,
              "It’s deleted from your account, but this device couldn’t remove its copy.",
            ),
          model.problem !== null &&
            problem(h, model.problem, { onPress: Message.Refresh() }),
          model.loading &&
            model.rows.length === 0 &&
            loading(
              h,
              term === "" ? `Loading ${shelfNames[model.shelf]}` : "Searching",
            ),
          h.view.children(
            ...listed.map((item) =>
              articleRow(h, {
                id: item.id,
                title: item.title,
                detail: item.detail,
                rating: item.rating,
                note: item.note,
                book: item.book || offline.get(item.id)?.book === true,
                offline: offline.get(item.id)?.label,
                onPress: Message.Open({ articleId: item.id }),
                onOptions: Message.Options({
                  id: item.id,
                  title: item.title,
                }),
              }),
            ),
          ),
          passages &&
            PassageShelf(h, {
              key: "passages",
              props: { attempt: model.attempt },
              onEmit: (event) => Message.Passages({ empty: event.empty }),
            }),
          empty &&
            emptyState(h, {
              symbol: term === "" ? "books.vertical" : "magnifyingglass",
              title:
                term === ""
                  ? "Nothing here yet"
                  : emptyMessage(
                      term,
                      model.byTopic,
                      model.rows.length,
                      shelfEmpty[model.shelf],
                    ),
              detail:
                term === ""
                  ? emptyMessage(
                      term,
                      model.byTopic,
                      model.rows.length,
                      shelfEmpty[model.shelf],
                    )
                  : "Check the spelling, or try other words.",
              ...(term === ""
                ? {
                    action: {
                      label:
                        model.shelf === "upNext"
                          ? "Manage sources"
                          : "See what’s up next",
                      onPress:
                        model.shelf === "upNext"
                          ? Message.Bar({ item: "sources" })
                          : Message.ShelfMenu({ item: "upNext" }),
                    },
                  }
                : {}),
            }),
          model.cursor !== null &&
            !model.loading &&
            textButton(h, {
              label: model.loadingMore ? "Loading…" : "More articles",
              onPress: Message.More(),
              disabled: model.loadingMore || model.refreshing,
            }),
          model.shelf === "books" &&
            term === "" &&
            !model.loading &&
            text(
              h,
              "This shelf shows your five newest unfinished books and books with downloaded chapters. Search for a title to find another book.",
              type.footnote,
            ),
        ),
      model.selected !== null &&
        rowSheet(
          h,
          {
            title: model.selected.title,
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
        ),
    );
  },
});

export const ShelvesScreen = Component.provide(
  ShelvesView,
  Layer.mergeAll(
    LoadShelf.layer,
    LoadCounts.layer,
    LoadOffline.layer,
    UndoArchive.layer,
    InspectRow.layer,
    PreviewDeletion.layer,
    ActOnRow.layer,
  ),
);
