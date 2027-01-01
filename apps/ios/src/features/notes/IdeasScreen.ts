import { Native } from "@effect/ui-native";
import { Alert, Pressable, Segmented } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  body,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  row,
  scrollBody,
  section,
} from "../kit";
import { ideaMap } from "./ideaMap";
import { ideaKindLabel, plainToHtml, shortDate } from "./noteText";

const IdeaRef = Schema.Struct({
  key: Schema.String,
  via: Schema.NullOr(Schema.String),
});

const IdeaNode = Schema.Struct({
  key: Schema.String,
  kind: Schema.String,
  label: Schema.String,
  hop: Schema.Finite,
  createdAt: Schema.Finite,
  via: Schema.optionalKey(Schema.NullOr(Schema.String)),
  color: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const IdeaReason = Schema.Struct({
  type: Schema.String,
  text: Schema.String,
});

const IdeaEdge = Schema.Struct({
  id: Schema.String,
  a: Schema.String,
  b: Schema.String,
  reasons: Schema.Array(IdeaReason),
  needsAi: Schema.Boolean,
});

const IdeaGraphResult = Schema.Struct({
  centre: Schema.NullOr(Schema.String),
  nodes: Schema.Array(IdeaNode),
  edges: Schema.Array(IdeaEdge),
});

const IdeaDetail = Schema.Struct({
  key: Schema.String,
  kind: Schema.String,
  text: Schema.String,
  quote: Schema.optionalKey(Schema.NullOr(Schema.String)),
  prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.Finite,
  filePath: Schema.NullOr(Schema.String),
  color: Schema.NullOr(Schema.String),
  canWrite: Schema.Boolean,
  articleId: Schema.NullOr(Schema.String),
  articleTitle: Schema.NullOr(Schema.String),
});

const SearchHit = Schema.Struct({
  key: Schema.String,
  kind: Schema.String,
  label: Schema.String,
  via: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const SimilarHit = Schema.Struct({
  key: Schema.String,
  via: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const EdgeExplanationResponse = Schema.Union([
  Schema.Struct({
    source: Schema.Literal("structural"),
    reasons: Schema.Array(IdeaReason),
  }),
  Schema.Struct({
    source: Schema.Literal("generated"),
    reason: Schema.String,
    cached: Schema.Boolean,
  }),
]);

const EdgeNote = Schema.Struct({
  edgeId: Schema.String,
  text: Schema.String,
});

const EdgePair = Schema.Struct({
  edgeId: Schema.String,
  a: Schema.String,
  b: Schema.String,
  aVia: Schema.NullOr(Schema.String),
  bVia: Schema.NullOr(Schema.String),
});

const Offset = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });

const origin = { x: 0, y: 0 };

const Message = UiSchema.TaggedEnum({
  ShowMode: { map: Schema.Boolean },
  MapPanStarted: {},
  MapPanned: { dx: Schema.Finite, dy: Schema.Finite },
  ZoomMap: { factor: Schema.Finite },
  RecentreMap: {},
  Load: {
    target: Schema.NullOr(IdeaRef),
    pin: Schema.NullOr(Schema.String),
  },
  Loaded: {
    graph: IdeaGraphResult,
    detail: Schema.NullOr(IdeaDetail),
  },
  LoadFailed: { message: Schema.String },
  Focus: { target: IdeaRef },
  GoPrevious: {},
  GoNext: {},
  ChangeQuery: { value: Schema.String },
  ClearQuery: {},
  SearchDone: { query: Schema.String, hits: Schema.Array(SearchHit) },
  SearchFailed: { query: Schema.String, message: Schema.String },
  RetrySearch: {},
  ExplainEdge: { pair: EdgePair },
  EdgeExplained: { edgeId: Schema.String, text: Schema.String },
  EdgeExplainFailed: { edgeId: Schema.String, message: Schema.String },
  KeepLink: { a: Schema.String, b: Schema.String },
  AskRemoveLink: { a: Schema.String, b: Schema.String },
  RemoveLinkDecision: {
    a: Schema.String,
    b: Schema.String,
    confirmed: Schema.Boolean,
  },
  LinkChanged: {},
  LinkFailed: { message: Schema.String },
  StartCompose: { prompt: Schema.NullOr(Schema.String) },
  CancelCompose: {},
  ChangeDraft: { value: Schema.String },
  SaveConnected: {},
  ConnectedSaved: { pinnedKey: Schema.String },
  ConnectedFailed: { message: Schema.String },
  OpenArticle: { articleId: Schema.String },
  OpenNote: { noteId: Schema.String },
  OpenNotes: {},
  Back: {},
});

class LoadIdea extends Command.Service<LoadIdea>()("Ideas.load", {
  args: {
    target: Schema.NullOr(IdeaRef),
    pin: Schema.NullOr(Schema.String),
  },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ target, pin }) =>
          Effect.gen(function* () {
            let centreKey = target?.key ?? null;
            let centreVia = target?.via ?? null;
            if (centreKey === null) {
              const initial = yield* api.query(
                "ideaGraph:graph",
                {},
                IdeaGraphResult,
              );
              if (initial.centre === null) {
                return Message.Loaded({ graph: initial, detail: null });
              }
              centreKey = initial.centre;
              const node = initial.nodes.find((item) => item.key === centreKey);
              centreVia = node?.via ?? null;
            }
            const hints = yield* api
              .action(
                "actions/ideaNeighbours:similar",
                {
                  key: centreKey,
                  via: centreVia ?? undefined,
                },
                Schema.Array(SimilarHit),
              )
              .pipe(Effect.orElseSucceed(() => []));
            const similar = hints.map((hint) =>
              hint.via ? { key: hint.key, via: hint.via } : { key: hint.key },
            );
            const [graph, detail] = yield* Effect.all(
              [
                api.query(
                  "ideaGraph:graph",
                  {
                    centre: centreKey,
                    centreVia: centreVia ?? undefined,
                    similar,
                    pin: pin ?? undefined,
                  },
                  IdeaGraphResult,
                ),
                api.query(
                  "ideaGraph:node",
                  {
                    key: centreKey,
                    via: centreVia ?? undefined,
                  },
                  Schema.NullOr(IdeaDetail),
                ),
              ],
              { concurrency: 2 },
            );
            return Message.Loaded({ graph, detail });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(Message.LoadFailed({ message: error.message })),
            ),
          ),
    ),
  );
}

class SearchIdeas extends Command.Service<SearchIdeas>()("Ideas.search", {
  args: { query: Schema.String },
  success: Schema.Union([Message.cases.SearchDone, Message.cases.SearchFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ query }) =>
          Effect.sleep("220 millis").pipe(
            Effect.andThen(
              api.query("ideaGraph:search", { query }, Schema.Array(SearchHit)),
            ),
            Effect.match({
              onSuccess: (hits) => Message.SearchDone({ query, hits }),
              onFailure: ({ message }) =>
                Message.SearchFailed({ query, message }),
            }),
          ),
    ),
  );
}

class ExplainIdeaEdge extends Command.Service<ExplainIdeaEdge>()(
  "Ideas.explainEdge",
  {
    args: { pair: EdgePair },
    success: Schema.Union([
      Message.cases.EdgeExplained,
      Message.cases.EdgeExplainFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ pair }) =>
          api
            .action(
              "actions/explainIdeaEdge:explain",
              {
                a: pair.a,
                b: pair.b,
                aVia: pair.aVia ?? undefined,
                bVia: pair.bVia ?? undefined,
              },
              EdgeExplanationResponse,
            )
            .pipe(
              Effect.match({
                onSuccess: (response) => {
                  const text =
                    response.source === "generated"
                      ? response.reason
                      : response.reasons
                          .map((reason) => reason.text)
                          .join(". ");
                  return Message.EdgeExplained({
                    edgeId: pair.edgeId,
                    text: text.length > 0 ? text : "These ideas share a theme.",
                  });
                },
                onFailure: ({ message }) =>
                  Message.EdgeExplainFailed({ edgeId: pair.edgeId, message }),
              }),
            ),
    ),
  );
}

class LinkIdeas extends Command.Service<LinkIdeas>()("Ideas.link", {
  args: { from: Schema.String, to: Schema.String },
  success: Schema.Union([Message.cases.LinkChanged, Message.cases.LinkFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ from, to }) =>
          api.mutation("ideaLinks:link", { from, to }, Schema.String).pipe(
            Effect.match({
              onSuccess: () => Message.LinkChanged(),
              onFailure: ({ message }) => Message.LinkFailed({ message }),
            }),
          ),
    ),
  );
}

class UnlinkIdeas extends Command.Service<UnlinkIdeas>()("Ideas.unlink", {
  args: { a: Schema.String, b: Schema.String },
  success: Schema.Union([Message.cases.LinkChanged, Message.cases.LinkFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ a, b }) =>
          api.mutation("ideaLinks:unlink", { a, b }, Schema.Null).pipe(
            Effect.match({
              onSuccess: () => Message.LinkChanged(),
              onFailure: ({ message }) => Message.LinkFailed({ message }),
            }),
          ),
    ),
  );
}

class WriteConnectedNote extends Command.Service<WriteConnectedNote>()(
  "Ideas.writeConnected",
  {
    args: {
      from: Schema.String,
      contentPlain: Schema.String,
      prompt: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([
      Message.cases.ConnectedSaved,
      Message.cases.ConnectedFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ from, contentPlain, prompt }) =>
          api
            .mutation(
              "ideaLinks:writeConnected",
              {
                from,
                content: plainToHtml(contentPlain),
                contentPlain,
                prompt: prompt ?? undefined,
              },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: (pinnedKey) => Message.ConnectedSaved({ pinnedKey }),
                onFailure: ({ message }) =>
                  Message.ConnectedFailed({ message }),
              }),
            ),
    ),
  );
}

function currentRefOf(
  graph: typeof IdeaGraphResult.Type | null,
): typeof IdeaRef.Type | null {
  if (graph === null || graph.centre === null) return null;
  const node = graph.nodes.find((item) => item.key === graph.centre);
  return { key: graph.centre, via: node?.via ?? null };
}

function upsertEdgeNote(
  notes: ReadonlyArray<typeof EdgeNote.Type>,
  edgeId: string,
  text: string,
): Array<typeof EdgeNote.Type> {
  return [...notes.filter((item) => item.edgeId !== edgeId), { edgeId, text }];
}

const IdeasView = Native.component({
  name: "IdeasView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loaded: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    requestedTarget: Schema.NullOr(IdeaRef),
    graph: Schema.NullOr(IdeaGraphResult),
    detail: Schema.NullOr(IdeaDetail),
    history: Schema.Array(IdeaRef),
    forwardHistory: Schema.Array(IdeaRef),
    query: Schema.String,
    searching: Schema.Boolean,
    searchedQuery: Schema.String,
    searchHits: Schema.Array(SearchHit),
    searchProblem: Schema.NullOr(Schema.String),
    explainingEdgeId: Schema.NullOr(Schema.String),
    edgeNotes: Schema.Array(EdgeNote),
    edgeProblemId: Schema.NullOr(Schema.String),
    edgeProblem: Schema.NullOr(Schema.String),
    linking: Schema.Boolean,
    linkProblem: Schema.NullOr(Schema.String),
    composing: Schema.Boolean,
    composePrompt: Schema.NullOr(Schema.String),
    composeDraft: Schema.String,
    savingCompose: Schema.Boolean,
    composeProblem: Schema.NullOr(Schema.String),
    map: Schema.Boolean,
    mapPan: Offset,
    mapPanFrom: Offset,
    mapZoom: Schema.Finite,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      loaded: false,
      problem: null,
      requestedTarget: null,
      graph: null,
      detail: null,
      history: [],
      forwardHistory: [],
      query: "",
      searching: false,
      searchedQuery: "",
      searchHits: [],
      searchProblem: null,
      explainingEdgeId: null,
      edgeNotes: [],
      edgeProblemId: null,
      edgeProblem: null,
      linking: false,
      linkProblem: null,
      composing: false,
      composePrompt: null,
      composeDraft: "",
      savingCompose: false,
      composeProblem: null,
      map: false,
      mapPan: origin,
      mapPanFrom: origin,
      mapZoom: 0.8,
    }).run(LoadIdea.make({ target: null, pin: null })),
  update: {
    ShowMode: ($, { map }) => $.evolve({ map, mapPan: origin }),
    MapPanStarted: ($) => $.evolve({ mapPanFrom: $.model.mapPan }),
    MapPanned: ($, { dx, dy }) =>
      $.evolve({
        mapPan: {
          x: $.model.mapPanFrom.x + dx,
          y: $.model.mapPanFrom.y + dy,
        },
      }),
    ZoomMap: ($, { factor }) =>
      $.evolve({
        mapZoom: Math.min(1.6, Math.max(0.4, $.model.mapZoom * factor)),
      }),
    RecentreMap: ($) => $.evolve({ mapPan: origin }),
    Load: ($, { target, pin }) =>
      $.evolve({
        loading: true,
        problem: null,
        requestedTarget: target,
      }).run(LoadIdea.make({ target, pin })),
    Loaded: ($, { graph, detail }) =>
      $.evolve({
        loading: false,
        loaded: true,
        problem: null,
        graph,
        detail,
        linkProblem: null,
        mapPan:
          graph.centre === $.model.graph?.centre ? $.model.mapPan : origin,
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({
        loading: false,
        problem: message,
      }),
    Focus: ($, { target }) => {
      const current = currentRefOf($.model.graph);
      const nextHistory =
        current !== null && current.key !== target.key
          ? [...$.model.history, current]
          : $.model.history;
      return $.evolve({
        loading: true,
        problem: null,
        requestedTarget: target,
        history: nextHistory,
        forwardHistory: [],
        query: "",
        searching: false,
        searchedQuery: "",
        searchHits: [],
        searchProblem: null,
        composing: false,
        composePrompt: null,
        composeProblem: null,
        linkProblem: null,
      }).run(LoadIdea.make({ target, pin: null }));
    },
    GoPrevious: ($) => {
      if ($.model.loading || $.model.history.length === 0) return $;
      const target = $.model.history[$.model.history.length - 1];
      if (target === undefined) return $;
      const remaining = $.model.history.slice(0, -1);
      const current = currentRefOf($.model.graph);
      const nextForward =
        current !== null
          ? [current, ...$.model.forwardHistory]
          : $.model.forwardHistory;
      return $.evolve({
        loading: true,
        problem: null,
        requestedTarget: target,
        history: remaining,
        forwardHistory: nextForward,
        composing: false,
      }).run(LoadIdea.make({ target, pin: null }));
    },
    GoNext: ($) => {
      if ($.model.loading || $.model.forwardHistory.length === 0) return $;
      const target = $.model.forwardHistory[0];
      if (target === undefined) return $;
      const remaining = $.model.forwardHistory.slice(1);
      const current = currentRefOf($.model.graph);
      const nextHistory =
        current !== null ? [...$.model.history, current] : $.model.history;
      return $.evolve({
        loading: true,
        problem: null,
        requestedTarget: target,
        history: nextHistory,
        forwardHistory: remaining,
        composing: false,
      }).run(LoadIdea.make({ target, pin: null }));
    },
    ChangeQuery: ($, { value }) => {
      const trimmed = value.trim();
      if (trimmed.length < 2) {
        return $.evolve({
          query: value,
          searching: false,
          searchedQuery: trimmed,
          searchHits: [],
          searchProblem: null,
        });
      }
      return $.evolve({
        query: value,
        searching: true,
        searchProblem: null,
      }).run(SearchIdeas.make({ query: trimmed }));
    },
    ClearQuery: ($) =>
      $.evolve({
        query: "",
        searching: false,
        searchedQuery: "",
        searchHits: [],
        searchProblem: null,
      }),
    SearchDone: ($, { query, hits }) =>
      $.model.query.trim() === query
        ? $.evolve({
            searching: false,
            searchedQuery: query,
            searchHits: hits,
            searchProblem: null,
          })
        : $,
    SearchFailed: ($, { query, message }) =>
      $.model.query.trim() === query
        ? $.evolve({
            searching: false,
            searchProblem: message,
          })
        : $,
    RetrySearch: ($) => {
      const trimmed = $.model.query.trim();
      if (trimmed.length < 2 || $.model.searching) return $;
      return $.evolve({
        searching: true,
        searchProblem: null,
      }).run(SearchIdeas.make({ query: trimmed }));
    },
    ExplainEdge: ($, { pair }) => {
      if ($.model.explainingEdgeId === pair.edgeId) return $;
      return $.evolve({
        explainingEdgeId: pair.edgeId,
        edgeProblemId: null,
        edgeProblem: null,
      }).run(ExplainIdeaEdge.make({ pair }));
    },
    EdgeExplained: ($, { edgeId, text }) =>
      $.evolve({
        explainingEdgeId:
          $.model.explainingEdgeId === edgeId ? null : $.model.explainingEdgeId,
        edgeNotes: upsertEdgeNote($.model.edgeNotes, edgeId, text),
        edgeProblemId:
          $.model.edgeProblemId === edgeId ? null : $.model.edgeProblemId,
        edgeProblem:
          $.model.edgeProblemId === edgeId ? null : $.model.edgeProblem,
      }),
    EdgeExplainFailed: ($, { edgeId, message }) =>
      $.evolve({
        explainingEdgeId:
          $.model.explainingEdgeId === edgeId ? null : $.model.explainingEdgeId,
        edgeProblemId: edgeId,
        edgeProblem: message,
      }),
    KeepLink: ($, { a, b }) => {
      if ($.model.linking) return $;
      return $.evolve({
        linking: true,
        linkProblem: null,
      }).run(LinkIdeas.make({ from: a, to: b }));
    },
    AskRemoveLink: ($, { a, b }) => {
      if ($.model.linking) return $;
      return $.run(
        Alert.Alert.make({
          title: "Remove this link?",
          message: "Both ideas stay in your notes.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "remove", text: "Remove link", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.RemoveLinkDecision({
              a,
              b,
              confirmed: Result.getOrUndefined(pressed) === "remove",
            }),
          ),
        ),
      );
    },
    RemoveLinkDecision: ($, { a, b, confirmed }) => {
      if (!confirmed || $.model.linking) return $;
      return $.evolve({
        linking: true,
        linkProblem: null,
      }).run(UnlinkIdeas.make({ a, b }));
    },
    LinkChanged: ($) => {
      const target = currentRefOf($.model.graph);
      return $.evolve({
        linking: false,
        linkProblem: null,
        loading: true,
      }).run(LoadIdea.make({ target, pin: null }));
    },
    LinkFailed: ($, { message }) =>
      $.evolve({
        linking: false,
        linkProblem: message,
      }),
    StartCompose: ($, { prompt }) =>
      $.evolve({
        composing: true,
        composePrompt: prompt,
        composeProblem: null,
      }),
    CancelCompose: ($) =>
      $.model.savingCompose
        ? $
        : $.evolve({
            composing: false,
            composePrompt: null,
            composeProblem: null,
          }),
    ChangeDraft: ($, { value }) =>
      $.evolve({
        composeDraft: value,
        composeProblem: null,
      }),
    SaveConnected: ($) => {
      if ($.model.savingCompose) return $;
      const centre = $.model.graph?.centre ?? null;
      const trimmed = $.model.composeDraft.trim();
      if (centre === null || trimmed.length === 0) return $;
      return $.evolve({
        savingCompose: true,
        composeProblem: null,
      }).run(
        WriteConnectedNote.make({
          from: centre,
          contentPlain: trimmed,
          prompt: $.model.composePrompt,
        }),
      );
    },
    ConnectedSaved: ($, { pinnedKey }) => {
      const target = currentRefOf($.model.graph);
      return $.evolve({
        savingCompose: false,
        composing: false,
        composePrompt: null,
        composeDraft: "",
        composeProblem: null,
        loading: true,
      }).run(LoadIdea.make({ target, pin: pinnedKey }));
    },
    ConnectedFailed: ($, { message }) =>
      $.evolve({
        savingCompose: false,
        composeProblem: message,
      }),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenNote: ($, { noteId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Note({ params: { noteId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenNotes: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Notes()).pipe(Command.asNoop)),
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const trimmedQuery = model.query.trim();
    const graph = model.graph;
    const centreKey = graph?.centre ?? null;
    const centreNode =
      graph && centreKey !== null
        ? (graph.nodes.find((node) => node.key === centreKey) ?? null)
        : null;
    const nodeByKey = new Map(
      (graph?.nodes ?? []).map((node) => [node.key, node]),
    );
    const edgeNoteMap = new Map(
      model.edgeNotes.map((note) => [note.edgeId, note.text]),
    );
    const connectedNodes =
      graph && centreKey !== null
        ? graph.nodes
            .filter((node) => node.key !== centreKey)
            .sort((a, b) => a.hop - b.hop)
        : [];
    const centreNoteId =
      centreNode !== null && centreNode.kind === "note"
        ? centreNode.key.slice("note:".length)
        : null;

    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Idea map"),
        h.view
          .style({ flexDirection: "row", flexWrap: "wrap", gap: 10 })
          .children(
            model.history.length > 0 &&
              button(h, "Previous idea", Message.GoPrevious(), {
                disabled: model.loading,
              }),
            model.forwardHistory.length > 0 &&
              button(h, "Next idea", Message.GoNext(), {
                disabled: model.loading,
              }),
            button(h, "Notes list", Message.OpenNotes()),
          ),
        h.view.style({ gap: 8 }).children(
          h.input
            .value(model.query)
            .placeholder("Find an idea")
            .prop("returnKeyType", "search")
            .prop("autoCapitalize", "none")
            .prop("autoCorrect", false)
            .prop("accessibilityLabel", "Find an idea")
            .style(inputStyle)
            .on("input", ({ value }) => Message.ChangeQuery({ value })),
          model.query.length > 0 &&
            button(h, "Clear search", Message.ClearQuery()),
        ),
        trimmedQuery.length > 0
          ? h.view.style({ gap: 10 }).children(
              trimmedQuery.length < 2 &&
                caption(h, "Type at least two characters."),
              model.searching && caption(h, "Finding ideas..."),
              model.searchProblem !== null && alert(h, model.searchProblem),
              model.searchProblem !== null &&
                button(h, "Try again", Message.RetrySearch()),
              !model.searching &&
                model.searchProblem === null &&
                trimmedQuery.length >= 2 &&
                model.searchedQuery === trimmedQuery &&
                model.searchHits.length === 0 &&
                caption(h, "No matching ideas."),
              ...model.searchHits.map((hit) =>
                row(h, {
                  id: `idea-hit-${hit.key}`,
                  note: ideaKindLabel(hit.kind),
                  title: hit.label,
                  onPress: Message.Focus({
                    target: { key: hit.key, via: hit.via ?? null },
                  }),
                }),
              ),
            )
          : h.view.style({ gap: 16 }).children(
              centreNode !== null &&
                Segmented(h, {
                  props: {
                    segments: ["List", "Map"],
                    selected: model.map ? 1 : 0,
                  },
                  onChange: ({ index }) =>
                    Message.ShowMode({ map: index === 1 }),
                }).prop("testID", "ideas-mode"),
              model.loading && caption(h, "Opening ideas..."),
              model.problem !== null && alert(h, model.problem),
              model.problem !== null &&
                button(
                  h,
                  "Try again",
                  Message.Load({ target: model.requestedTarget, pin: null }),
                ),
              model.loaded &&
                !model.loading &&
                model.problem === null &&
                centreNode === null &&
                caption(
                  h,
                  "No ideas yet. Write a note as you read, or search for a highlight or a kept answer.",
                ),
              model.map &&
                graph !== null &&
                centreNode !== null &&
                ideaMap(h, {
                  centreKey: centreNode.key,
                  nodes: graph.nodes,
                  edges: graph.edges,
                  pan: model.mapPan,
                  zoom: model.mapZoom,
                  onSelect: (node) =>
                    node.key === centreNode.key
                      ? Message.RecentreMap()
                      : Message.Focus({
                          target: { key: node.key, via: node.via ?? null },
                        }),
                  onPanStart: Message.MapPanStarted(),
                  onPanMove: (dx, dy) => Message.MapPanned({ dx, dy }),
                  onZoomIn: Message.ZoomMap({ factor: 1.25 }),
                  onZoomOut: Message.ZoomMap({ factor: 0.8 }),
                  onRecentre: Message.RecentreMap(),
                }),
              centreNode !== null &&
                h.view
                  .style({
                    gap: 10,
                    padding: 16,
                    borderWidth: 1,
                    borderColor: colors.line,
                    borderRadius: 12,
                  })
                  .children(
                    caption(
                      h,
                      `${ideaKindLabel(centreNode.kind)} · ${shortDate(model.detail?.createdAt ?? centreNode.createdAt)}`,
                    ),
                    model.detail !== null &&
                      model.detail.prompt !== undefined &&
                      model.detail.prompt !== null &&
                      model.detail.prompt.length > 0 &&
                      caption(h, model.detail.prompt),
                    model.detail !== null &&
                      model.detail.quote !== undefined &&
                      model.detail.quote !== null &&
                      model.detail.quote.length > 0 &&
                      h.text
                        .style({
                          color: colors.soft,
                          fontSize: 15,
                          lineHeight: 22,
                          fontStyle: "italic",
                        })
                        .children(model.detail.quote),
                    body(
                      h,
                      model.detail !== null
                        ? model.detail.text
                        : centreNode.label,
                    ),
                    model.detail !== null &&
                      model.detail.filePath !== null &&
                      caption(h, model.detail.filePath),
                    h.view
                      .style({
                        flexDirection: "row",
                        flexWrap: "wrap",
                        gap: 10,
                      })
                      .children(
                        model.detail !== null &&
                          model.detail.articleId !== null &&
                          button(
                            h,
                            model.detail.articleTitle ?? "Open article",
                            Message.OpenArticle({
                              articleId: model.detail.articleId,
                            }),
                          ),
                        centreNoteId !== null &&
                          button(
                            h,
                            "Edit note",
                            Message.OpenNote({ noteId: centreNoteId }),
                          ),
                        model.detail !== null &&
                          model.detail.canWrite &&
                          centreNode.kind !== "article" &&
                          button(
                            h,
                            "Reply",
                            Message.StartCompose({
                              prompt: model.detail.text,
                            }),
                          ),
                        model.detail !== null &&
                          model.detail.canWrite &&
                          button(
                            h,
                            "New connected note",
                            Message.StartCompose({ prompt: null }),
                          ),
                      ),
                    model.detail !== null &&
                      !model.detail.canWrite &&
                      centreNode.kind === "vault" &&
                      caption(
                        h,
                        "You can write beside a vault note once it connects to an article.",
                      ),
                  ),
              model.composing &&
                centreNode !== null &&
                h.view
                  .style({
                    gap: 10,
                    padding: 16,
                    borderWidth: 1,
                    borderColor: colors.line,
                    borderRadius: 10,
                  })
                  .children(
                    section(
                      h,
                      model.composePrompt !== null ? "Reply" : "Connected note",
                    ),
                    model.composePrompt !== null &&
                      h.text
                        .prop("numberOfLines", 3)
                        .style({
                          color: colors.soft,
                          fontSize: 14,
                          lineHeight: 20,
                        })
                        .children(model.composePrompt),
                    h.input
                      .value(model.composeDraft)
                      .placeholder("Write your connected note")
                      .prop("multiline", true)
                      .prop("editable", !model.savingCompose)
                      .prop("accessibilityLabel", "Connected note")
                      .style({
                        ...inputStyle,
                        minHeight: 110,
                        textAlignVertical: "top",
                      })
                      .on("input", ({ value }) =>
                        Message.ChangeDraft({ value }),
                      ),
                    model.savingCompose && caption(h, "Saving..."),
                    model.composeProblem !== null &&
                      alert(h, model.composeProblem),
                    model.composeProblem !== null &&
                      button(h, "Try again", Message.SaveConnected(), {
                        disabled: model.savingCompose,
                      }),
                    h.view.style({ flexDirection: "row", gap: 10 }).children(
                      button(h, "Save", Message.SaveConnected(), {
                        primary: true,
                        disabled:
                          model.savingCompose ||
                          model.composeDraft.trim().length === 0,
                      }),
                      button(h, "Cancel", Message.CancelCompose(), {
                        disabled: model.savingCompose,
                      }),
                    ),
                  ),
              model.linkProblem !== null && alert(h, model.linkProblem),
              centreNode !== null &&
                connectedNodes.length === 0 &&
                !model.loading &&
                caption(
                  h,
                  "No connections yet. Write a connected note to start a thread here.",
                ),
              !model.map &&
                centreNode !== null &&
                connectedNodes.length > 0 &&
                h.view.style({ gap: 12 }).children(
                  section(h, "Connections"),
                  ...connectedNodes.map((node) => {
                    const edges = (graph?.edges ?? []).filter(
                      (edge) =>
                        (edge.a === node.key && edge.b === centreNode.key) ||
                        (edge.b === node.key && edge.a === centreNode.key) ||
                        (node.hop > 1 &&
                          (edge.a === node.key || edge.b === node.key)),
                    );
                    return h.view
                      .key(`node-${node.key}`)
                      .style({
                        gap: 8,
                        paddingBottom: 14,
                        borderBottomWidth: 1,
                        borderColor: colors.line,
                      })
                      .children(
                        Pressable(h, {
                          props: { pressedStyle: { opacity: 0.7 } },
                          onPress: Message.Focus({
                            target: { key: node.key, via: node.via ?? null },
                          }),
                        })
                          .prop("role", "button")
                          .style({ gap: 4 })
                          .children(
                            caption(
                              h,
                              node.hop > 1
                                ? `${ideaKindLabel(node.kind)} · Further out`
                                : ideaKindLabel(node.kind),
                            ),
                            h.text
                              .style({
                                color: colors.ink,
                                fontSize: 18,
                                fontWeight: "600",
                              })
                              .children(node.label),
                          ),
                        ...edges.map((edge) => {
                          const otherKey =
                            edge.a === node.key ? edge.b : edge.a;
                          const otherNode = nodeByKey.get(otherKey) ?? null;
                          const isLinked = edge.reasons.some(
                            (reason) => reason.type === "linked",
                          );
                          const explainedText =
                            edgeNoteMap.get(edge.id) ?? null;
                          const isExplaining =
                            model.explainingEdgeId === edge.id;
                          const hasExplainError =
                            model.edgeProblemId === edge.id &&
                            model.edgeProblem !== null;
                          const nodeA = nodeByKey.get(edge.a);
                          const nodeB = nodeByKey.get(edge.b);
                          const pair = {
                            edgeId: edge.id,
                            a: edge.a,
                            b: edge.b,
                            aVia: nodeA?.via ?? null,
                            bVia: nodeB?.via ?? null,
                          };
                          const reasonSummary = edge.reasons
                            .map((reason) => reason.text)
                            .join(" · ");
                          const headingLabel =
                            otherKey === centreNode.key
                              ? reasonSummary
                              : `Linked to ${otherNode?.label ?? "another idea"}${reasonSummary.length > 0 ? ` · ${reasonSummary}` : ""}`;

                          return h.view
                            .key(`edge-${edge.id}-${node.key}`)
                            .style({
                              gap: 6,
                              paddingLeft: 12,
                              borderLeftWidth: 2,
                              borderColor: colors.line,
                            })
                            .children(
                              headingLabel.length > 0 &&
                                caption(h, headingLabel),
                              explainedText !== null && body(h, explainedText),
                              isExplaining &&
                                caption(h, "Looking at both ideas..."),
                              hasExplainError &&
                                model.edgeProblem !== null &&
                                alert(h, model.edgeProblem),
                              h.view
                                .style({
                                  flexDirection: "row",
                                  flexWrap: "wrap",
                                  gap: 10,
                                })
                                .children(
                                  edge.needsAi &&
                                    explainedText === null &&
                                    button(
                                      h,
                                      hasExplainError
                                        ? "Try again"
                                        : "Why these connect",
                                      Message.ExplainEdge({ pair }),
                                      { disabled: isExplaining },
                                    ),
                                  isLinked
                                    ? button(
                                        h,
                                        "Remove link",
                                        Message.AskRemoveLink({
                                          a: edge.a,
                                          b: edge.b,
                                        }),
                                        {
                                          danger: true,
                                          disabled: model.linking,
                                        },
                                      )
                                    : button(
                                        h,
                                        "Keep this link",
                                        Message.KeepLink({
                                          a: edge.a,
                                          b: edge.b,
                                        }),
                                        { disabled: model.linking },
                                      ),
                                ),
                            );
                        }),
                      );
                  }),
                ),
            ),
      ),
    );
  },
});

export const IdeasScreen = Component.provide(
  IdeasView,
  Layer.mergeAll(
    LoadIdea.layer,
    SearchIdeas.layer,
    ExplainIdeaEdge.layer,
    LinkIdeas.layer,
    UnlinkIdeas.layer,
    WriteConnectedNote.layer,
  ),
);
