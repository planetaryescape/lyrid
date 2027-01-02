import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  Alert,
  LayoutAnimation,
  Pressable,
} from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  hairline,
  loading,
  problem,
  screenScroll,
  symbol,
  text,
  title,
  topBar,
  edgeScreen,
  tabBarClearance,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { noteHtml } from "./noteMarkup";
import { serif, type } from "../../ui/type";
import {
  edgePhrase,
  ideaDropTarget,
  ideaGeometry,
  ideaLegend,
  ideaMap,
  ideaSlots,
  rowSpan,
} from "./ideaMap";
import { ArticlePassage, articleRoute, findPassage } from "./ideaPlace";
import { ideaKindLabel, ideaSymbol } from "./noteText";
import {
  type Child,
  capsuleSearch,
  deskButton,
  editorSheet,
  iconButton,
  inkAt,
  longDate,
  penColor,
  symbolLine,
} from "./paper";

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

const Connection = Schema.Struct({
  a: Schema.String,
  b: Schema.String,
  explain: Schema.Boolean,
});

const travel = LayoutAnimation.define("idea-map", {
  duration: 440,
  create: { type: "easeInEaseOut", property: "opacity" },
  update: { type: "spring", springDamping: 0.9 },
  delete: { type: "easeInEaseOut", property: "opacity" },
});

export const IdeasEvents = UiSchema.TaggedEnum({ ShowList: {} });

const Message = UiSchema.TaggedEnum({
  Returned: {},
  CanvasSized: { width: Schema.Finite },
  OpenConnection: { connection: Connection },
  CloseConnection: {},
  AskCloseCompose: {},
  DiscardDecision: { discard: Schema.Boolean },
  ShowList: {},
  Load: {
    target: Schema.NullOr(IdeaRef),
    pin: Schema.NullOr(Schema.String),
  },
  Loaded: {
    graph: IdeaGraphResult,
    detail: Schema.NullOr(IdeaDetail),
    missing: Schema.optionalKey(Schema.Boolean),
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
  ChangeDraft: { value: Schema.String },
  SaveConnected: {},
  ConnectedSaved: { pinnedKey: Schema.String },
  ConnectedFailed: { message: Schema.String },
  OpenArticle: {
    key: Schema.String,
    kind: Schema.String,
    articleId: Schema.String,
    quote: Schema.NullOr(Schema.String),
  },
  PassageFound: { place: ArticlePassage },
  Lift: { key: Schema.String },
  Release: { key: Schema.String },
  DragStarted: {},
  DragMoved: { dx: Schema.Finite, dy: Schema.Finite },
  DragEnded: { dx: Schema.Finite, dy: Schema.Finite },
  DragCancelled: {},
  Zoomed: { zoom: Schema.Finite },
  MotionChanged: { reduce: Schema.Boolean },
  TrailEnded: {},
  OpenNote: { noteId: Schema.String },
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
            if (graph.centre !== centreKey) {
              const fallback = graph.nodes.find(
                (item) => item.key === graph.centre,
              );
              const other =
                fallback === undefined
                  ? null
                  : yield* api.query(
                      "ideaGraph:node",
                      { key: fallback.key, via: fallback.via ?? undefined },
                      Schema.NullOr(IdeaDetail),
                    );
              return Message.Loaded({ graph, detail: other, missing: true });
            }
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
                content: noteHtml(contentPlain),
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

class FindPassage extends Command.Service<FindPassage>()("Ideas.passage", {
  args: {
    key: Schema.String,
    kind: Schema.String,
    articleId: Schema.String,
    quote: Schema.NullOr(Schema.String),
  },
  success: Message.cases.PassageFound,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => (idea) =>
        findPassage(idea).pipe(
          Effect.provideService(AccountApi, api),
          Effect.map((place) => Message.PassageFound({ place })),
        ),
    ),
  );
}

const ReadMotion = Command.make("Ideas.readMotion", {}, () =>
  Effect.map(AccessibilityInfo.isEnabled("reduceMotion"), (reduce) =>
    Message.MotionChanged({ reduce }),
  ),
);

const EndTrail = Command.make("Ideas.endTrail", {}, () =>
  Effect.as(Effect.sleep("520 millis"), Message.TrailEnded()),
);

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

function edgeBetween(
  edges: ReadonlyArray<typeof IdeaEdge.Type>,
  a: string,
  b: string,
): typeof IdeaEdge.Type {
  return (
    edges.find(
      (edge) =>
        (edge.a === a && edge.b === b) || (edge.a === b && edge.b === a),
    ) ?? { id: `${a}|${b}`, a, b, reasons: [], needsAi: false }
  );
}

function pairOf(
  graph: typeof IdeaGraphResult.Type,
  edge: typeof IdeaEdge.Type,
): typeof EdgePair.Type {
  const via = (key: string) =>
    graph.nodes.find((node) => node.key === key)?.via ?? null;
  return {
    edgeId: edge.id,
    a: edge.a,
    b: edge.b,
    aVia: via(edge.a),
    bVia: via(edge.b),
  };
}

const IdeasView = Native.component({
  name: "IdeasView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.optionalKey(Schema.Boolean),
    inTab: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loaded: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    requestedTarget: Schema.NullOr(IdeaRef),
    requestedPin: Schema.NullOr(Schema.String),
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
    composeFrom: Schema.NullOr(
      Schema.Struct({ key: Schema.String, label: Schema.String }),
    ),
    composeDraft: Schema.String,
    savingCompose: Schema.Boolean,
    composeProblem: Schema.NullOr(Schema.String),
    width: Schema.Finite,
    reservedRows: Schema.Finite,
    connection: Schema.NullOr(Connection),
    opening: Schema.Boolean,
    lifted: Schema.NullOr(
      Schema.Struct({
        key: Schema.String,
        dragging: Schema.Boolean,
        dx: Schema.Finite,
        dy: Schema.Finite,
      }),
    ),
    zoom: Schema.Finite,
    reduceMotion: Schema.Boolean,
    traversed: Schema.NullOr(
      Schema.Struct({ from: Schema.String, to: Schema.String }),
    ),
  }),
  message: Message,
  events: IdeasEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      loaded: false,
      problem: null,
      requestedTarget: null,
      requestedPin: null,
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
      composeFrom: null,
      composeDraft: "",
      savingCompose: false,
      composeProblem: null,
      width: 370,
      reservedRows: 3,
      connection: null,
      opening: false,
      lifted: null,
      zoom: 1,
      reduceMotion: false,
      traversed: null,
    })
      .run(ReadMotion.make())
      .run(LoadIdea.make({ target: null, pin: null })),
  subscriptions: () => [
    AccessibilityInfo.onChange("reduceMotion", (reduce) =>
      Message.MotionChanged({ reduce }),
    ),
  ],
  onPropsChange: (props, previous) =>
    props.active === true && previous.active === false
      ? Message.Returned()
      : undefined,
  update: {
    Returned: ($) => {
      const target = currentRefOf($.model.graph);
      const hasMap = $.model.graph !== null && $.model.graph.centre !== null;
      return $.evolve({
        ...(hasMap ? {} : { loading: true, problem: null }),
        requestedTarget: target,
        requestedPin: null,
      }).run(LoadIdea.make({ target, pin: null }));
    },
    CanvasSized: ($, { width }) =>
      width > 0 && width !== $.model.width ? $.evolve({ width }) : $,
    OpenConnection: ($, { connection }) => {
      const graph = $.model.graph;
      if (graph === null) return $;
      const next = $.evolve({ connection, linkProblem: null });
      const edge = edgeBetween(graph.edges, connection.a, connection.b);
      return connection.explain && edge.needsAi
        ? next
            .evolve({
              explainingEdgeId: edge.id,
              edgeProblemId: null,
              edgeProblem: null,
            })
            .run(ExplainIdeaEdge.make({ pair: pairOf(graph, edge) }))
        : next;
    },
    CloseConnection: ($) =>
      $.model.linking ? $ : $.evolve({ connection: null, linkProblem: null }),
    AskCloseCompose: ($) => {
      if ($.model.savingCompose) return $;
      if ($.model.composeDraft.trim() === "") {
        return $.evolve({ composing: false, composeProblem: null });
      }
      return $.run(
        Alert.Alert.make({
          title: "Discard this note?",
          buttons: [
            { id: "stay", text: "Keep writing", style: "cancel" },
            { id: "discard", text: "Discard", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.DiscardDecision({
              discard: Result.getOrUndefined(pressed) === "discard",
            }),
          ),
        ),
      );
    },
    DiscardDecision: ($, { discard }) =>
      discard
        ? $.evolve({
            composing: false,
            composePrompt: null,
            composeDraft: "",
            composeProblem: null,
          })
        : $,
    ShowList: ($) =>
      $.props.inTab === true
        ? $.emit(IdeasEvents.ShowList())
        : $.run(Router.push(AppRoute, AppRoute.Notes()).pipe(Command.asNoop)),
    Load: ($, { target, pin }) =>
      $.evolve({
        loading: true,
        problem: null,
        requestedTarget: target,
        requestedPin: pin,
      }).run(LoadIdea.make({ target, pin })),
    Loaded: ($, { graph, detail, missing }) => {
      const from = $.model.graph?.centre ?? null;
      const to = graph.centre;
      const moved = from !== null && to !== null && from !== to;
      const animated = moved && !$.model.reduceMotion;
      const next = $.evolve({
        loading: false,
        loaded: true,
        problem:
          missing === true ? "That idea is no longer on your map." : null,
        requestedTarget: missing === true ? null : $.model.requestedTarget,
        graph,
        detail,
        linkProblem: null,
        lifted: null,
        traversed: animated ? { from, to } : null,
        reservedRows:
          to === null
            ? $.model.reservedRows
            : Math.max(
                $.model.reservedRows,
                rowSpan(ideaSlots(to, graph.nodes, graph.edges)),
              ),
      });
      return animated
        ? next.viewTransition([travel]).run(EndTrail.make())
        : next;
    },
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
        requestedPin: null,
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
        requestedPin: null,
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
        requestedPin: null,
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
            searchedQuery: "",
            searchHits: [],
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
        connection: null,
        requestedTarget: target,
        requestedPin: null,
      }).run(LoadIdea.make({ target, pin: null }));
    },
    LinkFailed: ($, { message }) =>
      $.evolve({
        linking: false,
        linkProblem: message,
      }),
    StartCompose: ($, { prompt }) => {
      const key = $.model.graph?.centre ?? null;
      const node = $.model.graph?.nodes.find((item) => item.key === key);
      if (key === null || node === undefined) return $;
      return $.evolve({
        composing: true,
        composePrompt: prompt,
        composeFrom: { key, label: node.label },
        composeDraft: "",
        composeProblem: null,
      });
    },
    ChangeDraft: ($, { value }) =>
      $.evolve({
        composeDraft: value,
        composeProblem: null,
      }),
    SaveConnected: ($) => {
      if ($.model.savingCompose) return $;
      const from = $.model.composeFrom?.key ?? null;
      const trimmed = $.model.composeDraft.trim();
      if (from === null || trimmed.length === 0) return $;
      return $.evolve({
        savingCompose: true,
        composeProblem: null,
      }).run(
        WriteConnectedNote.make({
          from,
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
        requestedTarget: target,
        requestedPin: pinnedKey,
      }).run(LoadIdea.make({ target, pin: pinnedKey }));
    },
    ConnectedFailed: ($, { message }) =>
      $.evolve({
        savingCompose: false,
        composeProblem: message,
      }),
    OpenArticle: ($, idea) =>
      $.model.opening
        ? $
        : $.evolve({ opening: true }).run(FindPassage.make(idea)),
    PassageFound: ($, { place }) =>
      $.evolve({ opening: false }).run(
        Router.push(AppRoute, articleRoute(place)).pipe(Command.asNoop),
      ),
    Lift: ($, { key }) =>
      $.evolve({ lifted: { key, dragging: false, dx: 0, dy: 0 } }),
    Release: ($, { key }) => {
      const lifted = $.model.lifted;
      if (lifted === null || lifted.key !== key || lifted.dragging) return $;
      const next = $.evolve({ lifted: null });
      const graph = $.model.graph;
      if (graph === null) return next;
      const choices = graph.edges.flatMap((edge) => {
        if (edge.a !== key && edge.b !== key) return [];
        const other = graph.nodes.find(
          (node) => node.key === (edge.a === key ? edge.b : edge.a),
        );
        return other === undefined
          ? []
          : [
              {
                id: other.key,
                text: `Why it connects to ${other.label || ideaKindLabel(other.kind)}`,
              },
            ];
      });
      if (choices.length === 0) return next;
      return next.run(
        Alert.Alert.make({
          title:
            graph.nodes.find((node) => node.key === key)?.label ?? "This idea",
          buttons: [
            ...choices,
            { id: "cancel", text: "Cancel", style: "cancel" },
          ],
        }).pipe(
          Command.map((pressed) => {
            const other = Result.getOrUndefined(pressed);
            return other === undefined || other === "cancel"
              ? Message.CloseConnection()
              : Message.OpenConnection({
                  connection: { a: key, b: other, explain: true },
                });
          }),
        ),
      );
    },
    DragStarted: ($) =>
      $.model.lifted === null
        ? $
        : $.evolve({ lifted: { ...$.model.lifted, dragging: true } }),
    DragMoved: ($, { dx, dy }) =>
      $.model.lifted === null
        ? $
        : $.evolve({
            lifted: {
              ...$.model.lifted,
              dx: dx / $.model.zoom,
              dy: dy / $.model.zoom,
            },
          }),
    DragEnded: ($, { dx, dy }) => {
      const lifted = $.model.lifted;
      const graph = $.model.graph;
      if (lifted === null || graph === null || graph.centre === null) {
        return $.evolve({ lifted: null });
      }
      const target = ideaDropTarget(
        ideaGeometry({
          centreKey: graph.centre,
          nodes: graph.nodes,
          edges: graph.edges,
          width: $.model.width,
          minRows: $.model.reservedRows,
        }),
        lifted.key,
        dx / $.model.zoom,
        dy / $.model.zoom,
      );
      return $.evolve({
        lifted: null,
        linkProblem: null,
        connection:
          target === undefined
            ? null
            : { a: lifted.key, b: target, explain: false },
      });
    },
    DragCancelled: ($) => $.evolve({ lifted: null }),
    Zoomed: ($, { zoom }) => (zoom === $.model.zoom ? $ : $.evolve({ zoom })),
    MotionChanged: ($, { reduce }) => $.evolve({ reduceMotion: reduce }),
    TrailEnded: ($) => $.evolve({ traversed: null }),
    OpenNote: ($, { noteId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Note({ params: { noteId } })).pipe(
          Command.asNoop,
        ),
      ),
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const trimmedQuery = model.query.trim();
    const graph = model.graph;
    const centre =
      graph?.nodes.find((node) => node.key === graph.centre) ?? null;
    const detail =
      model.detail !== null && model.detail.key === centre?.key
        ? model.detail
        : null;
    const edgeNotes = new Map(
      model.edgeNotes.map((note) => [note.edgeId, note.text]),
    );
    const labelOf = (node: typeof IdeaNode.Type) =>
      node.label === "" ? ideaKindLabel(node.kind) : node.label;
    const focus = (node: {
      readonly key: string;
      readonly via?: string | null;
    }) => Message.Focus({ target: { key: node.key, via: node.via ?? null } });

    const nodeButton = (node: {
      readonly key: string;
      readonly kind: string;
      readonly label: string;
      readonly via?: string | null;
    }) =>
      Pressable(h, {
        props: { pressedStyle: { opacity: 0.55 } },
        onPress: focus(node),
      })
        .key(`idea-${node.key}`)
        .prop("testID", `idea-${node.key}`)
        .prop("accessible", true)
        .prop("role", "button")
        .prop(
          "accessibilityLabel",
          `${ideaKindLabel(node.kind)}, ${node.label}`,
        )
        .style({
          flex: 1,
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        })
        .children(
          h.view
            .style({ flex: 1, gap: 4 })
            .children(
              symbolLine(h, ideaSymbol(node.kind), ideaKindLabel(node.kind)),
              text(h, node.label, { ...type.body, fontFamily: serif }),
            ),
          symbol(h, "chevron.right", { size: 12, color: theme.muted }),
        );

    const panel = (words: ReadonlyArray<Child<typeof Message.Type>>) =>
      h.view
        .style({
          gap: 12,
          padding: 14,
          backgroundColor: theme.surface,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: inkAt(0.14),
        })
        .children(...words);

    const heading = (node: typeof IdeaNode.Type) =>
      symbolLine(h, ideaSymbol(node.kind), ideaKindLabel(node.kind), {
        fontSize: 15,
        fontWeight: "500",
      });

    const bodyStyle = (kind: string) => ({
      fontSize: 17,
      lineHeight: 27,
      ...(kind === "answer" ? {} : { fontFamily: serif }),
    });

    const idea = (node: typeof IdeaNode.Type) => {
      if (detail === null) {
        return panel([
          heading(node),
          text(h, labelOf(node), bodyStyle(node.kind)),
          h.view.style({
            height: 14,
            maxWidth: 220,
            borderRadius: 6,
            backgroundColor: theme.chip,
          }),
        ]);
      }
      const noteId =
        node.kind === "note" ? node.key.slice("note:".length) : null;
      const words = text(h, detail.text, bodyStyle(node.kind)).prop(
        "selectable",
        true,
      );
      return panel([
        h.view
          .style({ paddingRight: noteId === null ? 0 : 36 })
          .children(heading(node)),
        noteId !== null &&
          h.view
            .key("more")
            .style({ position: "absolute", top: 2, right: 4, zIndex: 1 })
            .children(
              nativeButtons(h, {
                id: "idea-more",
                look: "plain",
                items: [
                  {
                    id: "more",
                    symbol: "ellipsis",
                    label: "More note actions",
                    menu: [
                      {
                        items: [
                          {
                            id: "edit",
                            title: "Edit note",
                            symbol: "pencil",
                          },
                        ],
                      },
                    ],
                  },
                ],
                onSelect: () => Message.OpenNote({ noteId }),
              }),
            ),
        typeof detail.prompt === "string" &&
          detail.prompt !== "" &&
          text(h, detail.prompt, { fontSize: 16 }, theme.muted),
        typeof detail.quote === "string" &&
          detail.quote !== "" &&
          text(
            h,
            detail.quote,
            { ...type.body, fontStyle: "italic" },
            theme.muted,
          ),
        node.kind === "note"
          ? h.view
              .style({
                borderLeftWidth: 2,
                borderColor: penColor(),
                paddingLeft: 10,
              })
              .children(words)
          : words,
        detail.filePath !== null &&
          text(h, detail.filePath, type.caption, theme.muted),
        text(h, longDate(detail.createdAt), type.caption, theme.muted),
        detail.articleId !== null &&
          Pressable(h, {
            props: { pressedStyle: { opacity: 0.55 } },
            onPress: Message.OpenArticle({
              key: detail.key,
              kind: detail.kind,
              articleId: detail.articleId,
              quote: detail.quote ?? null,
            }),
          })
            .prop("accessible", true)
            .prop("role", "button")
            .prop("accessibilityLabel", detail.articleTitle ?? "Open article")
            .style({ minHeight: 44, justifyContent: "center" })
            .children(
              symbolLine(
                h,
                "book.pages",
                detail.articleTitle ?? "Open article",
                type.body,
                theme.ink,
              ),
            ),
        detail.canWrite &&
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 10 })
            .children(
              node.kind !== "article" &&
                deskButton(h, {
                  label: "Reply",
                  symbol: "arrowshape.turn.up.left",
                  onPress: Message.StartCompose({ prompt: detail.text }),
                }),
              deskButton(h, {
                label: "New connected note",
                symbol: "square.and.pencil",
                onPress: Message.StartCompose({ prompt: null }),
              }),
            ),
        !detail.canWrite &&
          node.kind === "vault" &&
          text(
            h,
            "You can write beside a vault note once it connects to an article.",
            { fontSize: 16 },
            theme.muted,
          ),
        model.opening && loading(h, "Opening article"),
      ]);
    };

    const connections = (
      current: typeof IdeaNode.Type,
      map: typeof IdeaGraphResult.Type,
    ) =>
      h.view.style({ gap: 10 }).children(
        title(h, "Connections", { ...type.headline, paddingTop: 4 }),
        ...map.nodes
          .filter((node) => node.key !== current.key)
          .map((node) =>
            h.view
              .key(`node-${node.key}`)
              .style({ gap: 2 })
              .children(
                h.view
                  .style({ flexDirection: "row", alignItems: "center", gap: 8 })
                  .children(
                    nodeButton(node),
                    nativeButtons(h, {
                      id: `connect-${node.key}`,
                      items: [
                        {
                          id: "connect",
                          symbol: "link",
                          label: `Connect ${node.label} to another idea`,
                          menu: [
                            {
                              items: map.nodes
                                .filter((other) => other.key !== node.key)
                                .map((other) => ({
                                  id: other.key,
                                  title: labelOf(other),
                                })),
                            },
                          ],
                        },
                      ],
                      onSelect: (id) =>
                        Message.OpenConnection({
                          connection: { a: node.key, b: id, explain: false },
                        }),
                    }),
                  ),
                ...map.edges
                  .filter(
                    (edge) =>
                      (edge.a === current.key ? edge.b : edge.a) === node.key,
                  )
                  .map((edge) => {
                    const otherKey = edge.a === node.key ? edge.b : edge.a;
                    const other = map.nodes.find(
                      (item) => item.key === otherKey,
                    );
                    const words = [
                      otherKey === current.key
                        ? "Why these connect"
                        : `Connection to ${other?.label ?? "another idea"}`,
                      edgePhrase(edge),
                    ]
                      .filter((part) => part !== "")
                      .join(" · ");
                    return Pressable(h, {
                      props: { pressedStyle: { opacity: 0.55 } },
                      onPress: Message.OpenConnection({
                        connection: { a: edge.a, b: edge.b, explain: true },
                      }),
                    })
                      .key(`edge-${edge.id}`)
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", words)
                      .style({ minHeight: 44, justifyContent: "center" })
                      .children(
                        symbolLine(
                          h,
                          "link",
                          words,
                          type.subheadline,
                          theme.ink,
                        ),
                      );
                  }),
                hairline(h),
              ),
          ),
      );

    const results = () => {
      const hits =
        model.searching ||
        (model.searchProblem === null && model.searchedQuery === trimmedQuery)
          ? model.searchHits
          : [];
      return h.view.style({ gap: 14 }).children(
        trimmedQuery.length < 2 &&
          text(h, "Type at least two characters.", type.body, theme.muted),
        model.searching && hits.length === 0 && loading(h, "Finding ideas"),
        model.searchProblem !== null &&
          problem(h, "Couldn’t search your ideas. Check your connection.", {
            onPress: Message.RetrySearch(),
          }),
        !model.searching &&
          model.searchProblem === null &&
          trimmedQuery.length >= 2 &&
          model.searchedQuery === trimmedQuery &&
          hits.length === 0 &&
          emptyState(h, {
            symbol: "magnifyingglass",
            title: `No results for “${trimmedQuery}”`,
            detail: "Check the spelling, or try other words.",
          }),
        hits.length > 0 &&
          h.view
            .style({ gap: 10 })
            .children(
              ...hits.map((hit) =>
                h.view
                  .key(`hit-${hit.key}`)
                  .style({ flexDirection: "row" })
                  .children(nodeButton(hit)),
              ),
            ),
        model.searching && hits.length > 0 && loading(h, "Finding ideas"),
      );
    };

    const map = () => {
      if (graph === null || centre === null) {
        if (model.loading) {
          return h.view
            .style({ minHeight: 220, alignItems: "center", paddingTop: 80 })
            .children(loading(h, "Opening ideas"));
        }
        return (
          model.problem === null &&
          model.loaded &&
          emptyState(h, {
            symbol: "pencil.line",
            title: "No notes yet",
            detail:
              "Write a note as you read, or search for a highlight or a kept answer.",
          })
        );
      }
      return h.view.style({ gap: 14 }).children(
        graph.nodes.length > 1 &&
          ideaMap(h, {
            centreKey: centre.key,
            nodes: graph.nodes,
            edges: graph.edges,
            width: model.width,
            minRows: model.reservedRows,
            onSelect: (node) =>
              node.key === centre.key ? Message.CloseConnection() : focus(node),
            onSized: (width) => Message.CanvasSized({ width }),
            lifted: model.lifted,
            traversed: model.traversed,
            reduceMotion: model.reduceMotion,
            onLift: (key) => Message.Lift({ key }),
            onRelease: (key) => Message.Release({ key }),
            onDragStart: Message.DragStarted(),
            onDragMove: (dx, dy) => Message.DragMoved({ dx, dy }),
            onDragEnd: (dx, dy) => Message.DragEnded({ dx, dy }),
            onDragCancel: Message.DragCancelled(),
            onZoom: (zoom) => Message.Zoomed({ zoom }),
          }),
        idea(centre),
        detail !== null &&
          graph.nodes.length === 1 &&
          detail.canWrite &&
          text(
            h,
            "Write a connected note to start a thread here.",
            type.body,
            theme.muted,
          ),
        graph.nodes.length > 1 && connections(centre, graph),
        graph.nodes.length > 1 && ideaLegend(h, graph.nodes),
      );
    };

    const compose = () => {
      const from = model.composeFrom;
      if (!model.composing || from === null) return false;
      return editorSheet(h, {
        title: model.composePrompt === null ? "Connected note" : "Reply",
        closeTitle: "Close",
        onClose: Message.AskCloseCompose(),
        dismissible: !model.savingCompose && model.composeDraft.trim() === "",
        save: {
          disabled: model.savingCompose || model.composeDraft.trim() === "",
          onPress: Message.SaveConnected(),
        },
        children: [
          text(
            h,
            model.composePrompt ?? from.label,
            { ...type.body, fontFamily: serif },
            theme.muted,
          ).prop("numberOfLines", 6),
          h.input
            .value(model.composeDraft)
            .prop("placeholder", "Your note")
            .prop("placeholderTextColor", theme.muted)
            .prop("multiline", true)
            .prop("autoFocus", true)
            .prop("editable", !model.savingCompose)
            .prop("accessibilityLabel", "Your note")
            .on("input", ({ value }) => Message.ChangeDraft({ value }))
            .style({
              minHeight: 140,
              padding: 16,
              borderRadius: 14,
              backgroundColor: theme.chip,
              color: theme.ink,
              fontSize: 17,
              textAlignVertical: "top",
            }),
          model.savingCompose && loading(h, "Saving"),
          model.composeProblem !== null &&
            problem(h, model.composeProblem, {
              onPress: Message.SaveConnected(),
              disabled: model.savingCompose,
            }),
        ],
      });
    };

    const connect = () => {
      const chosen = model.connection;
      if (chosen === null || graph === null) return false;
      const edge = edgeBetween(graph.edges, chosen.a, chosen.b);
      const a = graph.nodes.find((node) => node.key === edge.a);
      const b = graph.nodes.find((node) => node.key === edge.b);
      if (a === undefined || b === undefined) return false;
      const linked = edge.reasons.some((reason) => reason.type === "linked");
      const explanation = edgeNotes.get(edge.id);
      const failed =
        model.edgeProblemId === edge.id && model.edgeProblem !== null;
      const asked =
        explanation !== undefined ||
        failed ||
        model.explainingEdgeId === edge.id;
      const save = linked
        ? Message.AskRemoveLink({ a: edge.a, b: edge.b })
        : Message.KeepLink({ a: edge.a, b: edge.b });
      const idea = { fontFamily: serif, fontSize: 20 };
      const explanationBlock = () => {
        if (edge.needsAi && !asked) {
          return deskButton(h, {
            label: "Why these connect",
            onPress: Message.ExplainEdge({ pair: pairOf(graph, edge) }),
          });
        }
        if (!edge.needsAi) {
          return h.view
            .style({ gap: 10 })
            .children(
              ...edge.reasons.map((reason, index) =>
                text(h, reason.text).key(`reason-${index}`),
              ),
            );
        }
        if (explanation !== undefined) {
          return text(h, explanation).prop("selectable", true);
        }
        return failed
          ? problem(h, "Couldn’t explain this link. Try again.", {
              onPress: Message.ExplainEdge({ pair: pairOf(graph, edge) }),
            })
          : loading(h, "Looking at both ideas");
      };
      return editorSheet(h, {
        title:
          chosen.explain && edge.reasons.length > 0
            ? "Why these connect"
            : "Connect ideas",
        closeTitle: "Close",
        onClose: Message.CloseConnection(),
        dismissible: !model.linking,
        children: [
          text(h, a.label, idea),
          symbol(h, "link", { color: theme.muted }),
          text(h, b.label, idea),
          hairline(h),
          deskButton(h, {
            label: linked ? "Remove link" : "Keep this link",
            ...(linked ? { danger: true } : { symbol: "link", primary: true }),
            disabled: model.linking,
            onPress: save,
          }),
          explanationBlock(),
          model.linking && loading(h, "Saving"),
          model.linkProblem !== null &&
            problem(h, model.linkProblem, { onPress: save }),
        ],
      });
    };

    const history =
      trimmedQuery === "" &&
      (model.history.length > 0 || model.forwardHistory.length > 0);
    const mapVisible = graph !== null && centre !== null;

    return edgeScreen(h).children(
      topBar(h, {
        title: "Map of ideas",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        trailing: [{ id: "list", symbol: "list.bullet", label: "Notes list" }],
        onPress: () => Message.ShowList(),
      }),
      screenScroll(h, { gap: 14 })
        .prop("scrollEnabled", model.lifted === null)
        .prop("contentContainerStyle", {
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: tabBarClearance,
          gap: 14,
        })
        .children(
          h.view
            .style({ flexDirection: "row", alignItems: "center", gap: 6 })
            .children(
              history &&
                model.history.length > 0 &&
                iconButton(h, {
                  symbol: "arrow.uturn.backward",
                  label: "Previous idea",
                  onPress: Message.GoPrevious(),
                  disabled: model.loading,
                }),
              history &&
                model.forwardHistory.length > 0 &&
                iconButton(h, {
                  symbol: "arrow.uturn.forward",
                  label: "Next idea",
                  onPress: Message.GoNext(),
                  disabled: model.loading,
                }),
              capsuleSearch(h, {
                id: "idea-search",
                value: model.query,
                placeholder: "Find an idea",
                ...(model.loading && graph !== null
                  ? { busy: "Updating map" }
                  : {}),
                onInput: (value) => Message.ChangeQuery({ value }),
                onClear: Message.ClearQuery(),
              }),
            ),
          trimmedQuery === "" &&
            !mapVisible &&
            model.problem !== null &&
            problem(h, model.problem, {
              onPress: Message.Load({
                target: model.requestedTarget,
                pin: model.requestedPin,
              }),
            }),
          trimmedQuery === "" ? map() : results(),
          trimmedQuery === "" &&
            mapVisible &&
            model.problem !== null &&
            problem(h, model.problem, {
              onPress: Message.Load({
                target: model.requestedTarget,
                pin: model.requestedPin,
              }),
            }),
        ),
      compose(),
      connect(),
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
    FindPassage.layer,
  ),
);
