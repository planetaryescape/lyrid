import { Native } from "@effect/ui-native";
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
} from "@effect/ui-native/kit";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import {
  AccountApi,
  AccountApiError,
  AccountStatus,
} from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import { AppRoute } from "../../app/Routes";
import { firstText } from "../../firstText";
import { Downloads } from "../../downloads/Downloads";
import { ReadingLibrary } from "../../library/ReadingLibrary";
import {
  answerLocally,
  LocalModelFailure,
  localModelsAvailable,
} from "../../localModels/LocalModels";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  hairlineRow,
  loading,
  problem,
  quietButton,
  sheetScreen,
  screenScroll,
  text,
  title,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { answerView } from "./AnswerView";
import {
  clipText,
  extractCitedArticleIds,
  streamSiteEndpoint,
} from "./AskTransport";
import { bestLocalSources, localReadingInstructions } from "./LocalAnswers";
import { deviceOnlyMessage, loadDeviceOnly } from "../settings/askPreferences";

const CitedArticle = Schema.Struct({
  articleId: Schema.String,
  title: Schema.String,
  source: Schema.optionalKey(Schema.NullOr(Schema.String)),
  minutes: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

const LibraryExchange = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  answer: Schema.String,
  rawAnswer: Schema.String,
  articles: Schema.Array(CitedArticle),
});

const PastConversation = Schema.Struct({
  id: Schema.String,
  articleId: Schema.String,
  articleTitle: Schema.NullOr(Schema.String),
  title: Schema.String,
  preview: Schema.String,
  questionCount: Schema.Finite,
});

const KeptPreviewRow = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  mode: Schema.String,
  selection: Schema.String,
  question: Schema.optionalKey(Schema.String),
  preview: Schema.String,
  questionCount: Schema.Finite,
});

const KeptPreviewPage = Schema.Struct({
  page: Schema.Array(KeptPreviewRow),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const ArticleHeaderRow = Schema.Struct({
  articleId: Schema.String,
  article: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
    }),
  ),
});

const HistoryTurn = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String,
});

const STARTERS: ReadonlyArray<string> = [
  "What did I love recently?",
  "What should I read next, and why?",
  "Help me find something I half remember",
];

function modeLabel(mode: string): string {
  switch (mode) {
    case "explain":
      return "Explain";
    case "simplify":
      return "Simplify";
    case "define":
      return "Define";
    case "article":
      return "Ask the article";
    default:
      return "Ask";
  }
}

function citedNote(article: typeof CitedArticle.Type): string | undefined {
  const parts: Array<string> = [];
  if (article.source) parts.push(article.source);
  if (article.minutes !== undefined && article.minutes !== null) {
    const mins = Math.max(1, Math.round(article.minutes));
    parts.push(`${mins} min`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

const Message = UiSchema.TaggedEnum({
  Back: {},
  Started: {
    status: AccountStatus,
    deviceOnly: Schema.Boolean,
    localAvailable: Schema.Boolean,
  },
  LoadPast: {},
  LoadMorePast: {},
  PastLoaded: {
    items: Schema.Array(PastConversation),
    after: Schema.NullOr(Schema.String),
    next: Schema.NullOr(Schema.String),
  },
  PastFailed: { message: Schema.String },
  DraftChanged: { text: Schema.String },
  Submit: {},
  SubmitStarter: { question: Schema.String },
  StopAsking: {},
  AnswerProgress: { exchangeId: Schema.String, text: Schema.String },
  Answered: { exchange: LibraryExchange },
  AskFailed: {
    exchangeId: Schema.String,
    question: Schema.String,
    message: Schema.String,
  },
  RetryAsk: {},
  MenuChosen: { item: Schema.String },
  ClosePast: {},
  OpenArticle: { articleId: Schema.String },
  OpenArticleAsk: { articleId: Schema.String, thread: Schema.String },
  OpenSignIn: {},
  OpenServer: {},
  RetryStart: {},
});

const AskLibraryResult = Schema.Union([
  Message.cases.AnswerProgress,
  Message.cases.Answered,
  Message.cases.AskFailed,
]);
type AskLibraryResult = typeof AskLibraryResult.Type;

class StartAsk extends Command.Service<StartAsk>()("Ask.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      return () =>
        Effect.gen(function* () {
          const status = yield* api.start;
          const deviceOnly = yield* loadDeviceOnly;
          const localAvailable = deviceOnly
            ? yield* localModelsAvailable
            : false;
          return Message.Started({ status, deviceOnly, localAvailable });
        });
    }),
  );
}

class LoadPastConversations extends Command.Service<LoadPastConversations>()(
  "Ask.loadPast",
  {
    args: { cursor: Schema.NullOr(Schema.String) },
    success: Schema.Union([Message.cases.PastLoaded, Message.cases.PastFailed]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ cursor }) =>
          Effect.gen(function* () {
            const result = yield* api.query(
              "companionThreads:listKeptPreviews",
              { paginationOpts: { numItems: 20, cursor } },
              KeptPreviewPage,
            );
            const uniqueIds: Array<string> = [];
            for (const item of result.page) {
              if (!uniqueIds.includes(item.articleId)) {
                uniqueIds.push(item.articleId);
              }
            }
            const titles = new Map<string, string>();
            for (let offset = 0; offset < uniqueIds.length; offset += 8) {
              const chunk = uniqueIds.slice(offset, offset + 8);
              const headers = yield* api
                .query(
                  "articleMetadata:headers",
                  { articleIds: chunk },
                  Schema.Array(ArticleHeaderRow),
                )
                .pipe(Effect.orElseSucceed(() => []));
              for (const entry of headers) {
                if (entry.article !== null) {
                  titles.set(entry.articleId, entry.article.title);
                }
              }
            }
            const items = result.page.map((item) => ({
              id: item._id,
              articleId: item.articleId,
              articleTitle: titles.get(item.articleId) ?? null,
              title: firstText(
                item.question?.trim(),
                item.mode === "define" ? item.selection.trim() : "",
                modeLabel(item.mode),
              ),
              preview: item.preview,
              questionCount: item.questionCount,
            }));
            return Message.PastLoaded({
              items,
              after: cursor,
              next: result.isDone ? null : result.continueCursor,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(Message.PastFailed({ message: error.message })),
            ),
          ),
    ),
  );
}

class AskLibrary extends Command.Service<AskLibrary>()("Ask.library", {
  args: {
    question: Schema.String,
    history: Schema.Array(HistoryTurn),
    exchangeId: Schema.String,
  },
  success: AskLibraryResult,
  mode: "switch",
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const host = yield* AccountSessionHost;
      const library = yield* Effect.serviceOption(ReadingLibrary);
      const downloads = yield* Effect.serviceOption(Downloads);
      return ({
        question,
        history,
        exchangeId,
      }: {
        readonly question: string;
        readonly history: ReadonlyArray<typeof HistoryTurn.Type>;
        readonly exchangeId: string;
      }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const deviceOnly = yield* loadDeviceOnly;
            if (!deviceOnly) {
              return streamSiteEndpoint("/api/library", {
                question,
                history,
              }).pipe(
                Stream.provideService(AccountSessionHost, host),
                Stream.flatMap(
                  (update): Stream.Stream<AskLibraryResult, never, never> => {
                    if (update._tag === "Progress") {
                      return Stream.succeed(
                        Message.AnswerProgress({
                          exchangeId,
                          text: update.text,
                        }),
                      );
                    }
                    return Stream.fromEffect(
                      Effect.gen(function* () {
                        const ids = extractCitedArticleIds(update.text);
                        const articles =
                          ids.length > 0
                            ? yield* api
                                .query(
                                  "citedArticles:byIds",
                                  { ids: [...ids] },
                                  Schema.Array(CitedArticle),
                                )
                                .pipe(Effect.orElseSucceed(() => []))
                            : [];
                        return Message.Answered({
                          exchange: {
                            id: exchangeId,
                            question,
                            answer: update.text,
                            rawAnswer: update.text,
                            articles,
                          },
                        });
                      }),
                    );
                  },
                ),
                Stream.catch((error: AccountApiError) =>
                  Stream.succeed(
                    Message.AskFailed({
                      exchangeId,
                      question,
                      message: error.message,
                    }),
                  ),
                ),
              );
            }
            return Stream.fromEffect(
              Effect.gen(function* () {
                if (!(yield* localModelsAvailable)) {
                  return Message.AskFailed({
                    exchangeId,
                    question,
                    message: deviceOnlyMessage,
                  });
                }
                const owner = Option.isSome(downloads)
                  ? yield* downloads.value.owner.pipe(
                      Effect.orElseSucceed(() => Option.none()),
                    )
                  : Option.none();
                const copies =
                  Option.isSome(owner) && Option.isSome(library)
                    ? yield* library.value
                        .accountCopies(owner.value)
                        .pipe(Effect.orElseSucceed(() => []))
                    : [];
                const sources = bestLocalSources(copies, question);
                if (sources.length === 0) {
                  return Message.AskFailed({
                    exchangeId,
                    question,
                    message:
                      "I couldn’t find that in your downloads. Try a word from the piece.",
                  });
                }
                const evidence = sources
                  .map((source) => source.evidence)
                  .join("\n\n");
                const prior = history
                  .slice(-2)
                  .map((turn) => `${turn.role}: ${clipText(turn.content, 500)}`)
                  .join("\n");
                const instructions =
                  localReadingInstructions +
                  " These are the reader’s downloaded texts. Give the title of each work you use. No links.";
                const input =
                  (prior ? prior + "\n" : "") +
                  "Excerpts:\n" +
                  evidence +
                  "\nQuestion: " +
                  question;
                return yield* answerLocally({ instructions, input }).pipe(
                  Effect.map((reply) =>
                    Message.Answered({
                      exchange: {
                        id: exchangeId,
                        question,
                        answer: reply.text,
                        rawAnswer: reply.text,
                        articles: sources.map((source) => ({
                          articleId: source.articleId,
                          title: source.title,
                          ...(source.author !== undefined
                            ? { source: source.author }
                            : {}),
                          minutes: null,
                        })),
                      },
                    }),
                  ),
                  Effect.catch((error: LocalModelFailure) =>
                    Effect.succeed(
                      Message.AskFailed({
                        exchangeId,
                        question,
                        message: error.message,
                      }),
                    ),
                  ),
                );
              }),
            );
          }),
        );
    }),
  );
}

function buildHistory(
  exchanges: ReadonlyArray<typeof LibraryExchange.Type>,
): Array<typeof HistoryTurn.Type> {
  const turns: Array<typeof HistoryTurn.Type> = [];
  for (const exchange of exchanges.slice(-10)) {
    turns.push({ role: "user", content: exchange.question });
    turns.push({
      role: "assistant",
      content: clipText(exchange.rawAnswer, 12_000),
    });
  }
  return turns;
}

const AskView = Native.component({
  name: "AskView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    deviceOnly: Schema.Boolean,
    localAvailable: Schema.Boolean,
    loadingPast: Schema.Boolean,
    past: Schema.Array(PastConversation),
    pastProblem: Schema.NullOr(Schema.String),
    pastCursor: Schema.NullOr(Schema.String),
    showingPast: Schema.Boolean,
    draft: Schema.String,
    asking: Schema.Boolean,
    activeExchangeId: Schema.NullOr(Schema.String),
    waitingQuestion: Schema.NullOr(Schema.String),
    askProblem: Schema.NullOr(Schema.String),
    lastFailedQuestion: Schema.NullOr(Schema.String),
    exchanges: Schema.Array(LibraryExchange),
    streamingAnswer: Schema.NullOr(Schema.String),
    nextExchange: Schema.Finite,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      deviceOnly: false,
      localAvailable: false,
      loadingPast: false,
      past: [],
      pastProblem: null,
      pastCursor: null,
      showingPast: false,
      draft: "",
      asking: false,
      activeExchangeId: null,
      waitingQuestion: null,
      askProblem: null,
      lastFailedQuestion: null,
      exchanges: [],
      streamingAnswer: null,
      nextExchange: 1,
    }).run(StartAsk.make({})),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Started: ($, { status, deviceOnly, localAvailable }) =>
      status === "signed_in"
        ? $.evolve({
            status,
            deviceOnly,
            localAvailable,
            loadingPast: true,
            pastProblem: null,
          }).run(LoadPastConversations.make({ cursor: null }))
        : $.evolve({ status, deviceOnly, localAvailable, loadingPast: false }),
    LoadPast: ($) =>
      $.model.loadingPast
        ? $
        : $.evolve({ loadingPast: true, pastProblem: null }).run(
            LoadPastConversations.make({ cursor: null }),
          ),
    LoadMorePast: ($) =>
      $.model.loadingPast || $.model.pastCursor === null
        ? $
        : $.evolve({ loadingPast: true, pastProblem: null }).run(
            LoadPastConversations.make({ cursor: $.model.pastCursor }),
          ),
    PastLoaded: ($, { items, after, next }) =>
      $.evolve({
        loadingPast: false,
        past: after === null ? items : [...$.model.past, ...items],
        pastCursor: next,
        pastProblem: null,
      }),
    PastFailed: ($, { message }) =>
      $.evolve({ loadingPast: false, pastProblem: message }),
    DraftChanged: ($, { text: value }) => $.evolve({ draft: value }),
    Submit: ($) => {
      if ($.model.asking || $.model.status !== "signed_in") return $;
      const trimmed = clipText($.model.draft.trim(), 2000);
      if (!trimmed || ($.model.deviceOnly && !$.model.localAvailable)) return $;
      const exchangeId = `ex-${$.model.nextExchange}`;
      return $.evolve({
        draft: "",
        asking: true,
        activeExchangeId: exchangeId,
        waitingQuestion: trimmed,
        streamingAnswer: null,
        askProblem: null,
        lastFailedQuestion: null,
        nextExchange: $.model.nextExchange + 1,
      }).run(
        Keyboard.Dismiss.make().pipe(Command.asNoop),
        AskLibrary.make({
          question: trimmed,
          history: buildHistory($.model.exchanges),
          exchangeId,
        }),
      );
    },
    SubmitStarter: ($, { question }) => {
      if ($.model.asking || $.model.status !== "signed_in") return $;
      const trimmed = clipText(question.trim(), 2000);
      if (!trimmed || ($.model.deviceOnly && !$.model.localAvailable)) return $;
      const exchangeId = `ex-${$.model.nextExchange}`;
      return $.evolve({
        draft: "",
        asking: true,
        activeExchangeId: exchangeId,
        waitingQuestion: trimmed,
        streamingAnswer: null,
        askProblem: null,
        lastFailedQuestion: null,
        nextExchange: $.model.nextExchange + 1,
      }).run(
        Keyboard.Dismiss.make().pipe(Command.asNoop),
        AskLibrary.make({
          question: trimmed,
          history: buildHistory($.model.exchanges),
          exchangeId,
        }),
      );
    },
    StopAsking: ($) =>
      !$.model.asking
        ? $
        : $.evolve({
            asking: false,
            activeExchangeId: null,
            waitingQuestion: null,
            streamingAnswer: null,
            draft:
              $.model.draft.trim().length > 0
                ? $.model.draft
                : ($.model.waitingQuestion ?? ""),
          }).run(Command.interrupt(AskLibrary)),
    AnswerProgress: ($, { exchangeId, text }) =>
      exchangeId !== $.model.activeExchangeId || !$.model.asking
        ? $
        : $.evolve({ streamingAnswer: text }),
    Answered: ($, { exchange }) =>
      exchange.id !== $.model.activeExchangeId
        ? $
        : $.evolve({
            asking: false,
            activeExchangeId: null,
            waitingQuestion: null,
            streamingAnswer: null,
            askProblem: null,
            lastFailedQuestion: null,
            exchanges: [...$.model.exchanges, exchange],
          }),
    AskFailed: ($, { exchangeId, question, message }) =>
      exchangeId !== $.model.activeExchangeId
        ? $
        : $.evolve({
            asking: false,
            activeExchangeId: null,
            waitingQuestion: null,
            streamingAnswer: null,
            askProblem: message,
            lastFailedQuestion: question,
            draft: $.model.draft.trim().length > 0 ? $.model.draft : question,
          }),
    RetryAsk: ($) => {
      if ($.model.asking || $.model.status !== "signed_in") return $;
      const question = clipText(
        firstText($.model.draft.trim(), $.model.lastFailedQuestion).trim(),
        2000,
      );
      if (!question || ($.model.deviceOnly && !$.model.localAvailable))
        return $;
      const exchangeId = `ex-${$.model.nextExchange}`;
      return $.evolve({
        draft: "",
        asking: true,
        activeExchangeId: exchangeId,
        waitingQuestion: question,
        streamingAnswer: null,
        askProblem: null,
        lastFailedQuestion: null,
        nextExchange: $.model.nextExchange + 1,
      }).run(
        AskLibrary.make({
          question,
          history: buildHistory($.model.exchanges),
          exchangeId,
        }),
      );
    },
    MenuChosen: ($, { item }) => {
      if (item === "past") {
        const opened = $.evolve({ showingPast: true });
        return $.model.past.length === 0 && !$.model.loadingPast
          ? opened
              .evolve({ loadingPast: true, pastProblem: null })
              .run(LoadPastConversations.make({ cursor: null }))
          : opened;
      }
      if (item === "new" && !$.model.asking) {
        return $.evolve({
          exchanges: [],
          askProblem: null,
          lastFailedQuestion: null,
          waitingQuestion: null,
        });
      }
      return $;
    },
    ClosePast: ($) => $.evolve({ showingPast: false }),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.replace(
          AppRoute,
          AppRoute.Article({ params: { articleId } }),
        ).pipe(Command.asNoop),
      ),
    OpenArticleAsk: ($, { articleId, thread }) =>
      $.evolve({ showingPast: false }).run(
        Router.replace(
          AppRoute,
          AppRoute.ArticleAsk({
            params: { articleId },
            search: { thread },
          }),
        ).pipe(Command.asNoop),
      ),
    OpenSignIn: ($) =>
      $.run(Router.replace(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.replace(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    RetryStart: ($) =>
      $.evolve({ status: null, pastProblem: null }).run(StartAsk.make({})),
  },
  view: (h, model) => {
    const signedIn = model.status === "signed_in";
    const local = !model.deviceOnly || model.localAvailable;
    const canSend = !model.asking && local && model.draft.trim().length > 0;

    return sheetScreen(h).children(
      h.view.style({ paddingTop: 14 }).children(
        topBar(h, {
          title: "Ask your library",
          ...(h.props.canGoBack
            ? {
                leading: [{ id: "close", title: "Close", label: "Close" }],
                onPress: () => Message.Back(),
              }
            : {}),
          ...(signedIn
            ? {
                trailing: [
                  {
                    id: "ask-menu",
                    symbol: "ellipsis",
                    label: "More options",
                    menu: [
                      {
                        items: [
                          {
                            id: "past",
                            title: "Past conversations",
                            symbol: "clock",
                          },
                          {
                            id: "new",
                            title: "New conversation",
                            symbol: "square.and.pencil",
                            disabled:
                              model.exchanges.length === 0 || model.asking,
                          },
                        ],
                      },
                    ],
                  },
                ],
                onSelect: (item) => Message.MenuChosen({ item }),
              }
            : {}),
        }),
      ),
      KeyboardAvoidingView(h, {
        props: { behavior: "padding" },
        view: (avoiding) =>
          avoiding.root(h.view.style({ flex: 1 })).children(
            h.scroll
              .keyboardShouldPersistTaps("handled")
              .prop("keyboardDismissMode", "interactive")
              .prop("contentContainerStyle", {
                padding: 24,
                gap: 28,
              })
              .style({ flex: 1 })
              .children(
                model.status === null && loading(h, "Opening your library…"),
                model.status === "no_server" &&
                  emptyState(h, {
                    symbol: "person.crop.circle",
                    title: "Connect your account",
                    detail: "Connect your account to ask about your library.",
                    action: {
                      label: "Connect your account",
                      onPress: Message.OpenServer(),
                    },
                  }),
                model.status === "signed_out" &&
                  emptyState(h, {
                    symbol: "person.crop.circle",
                    title: "You’re signed out.",
                    detail: "Sign in to ask about your library.",
                    action: {
                      label: "Sign in",
                      onPress: Message.OpenSignIn(),
                    },
                  }),
                model.status === "offline" &&
                  problem(
                    h,
                    "Could not reach your server. Check your connection and try again.",
                    { onPress: Message.RetryStart() },
                  ),
                signedIn &&
                  model.deviceOnly &&
                  !model.localAvailable &&
                  problem(h, deviceOnlyMessage),
                signedIn &&
                  model.exchanges.length === 0 &&
                  model.waitingQuestion === null &&
                  h.view.style({ gap: 18, alignItems: "flex-start" }).children(
                    title(h, "What are you\nlooking for?", type.largeTitle),
                    text(
                      h,
                      "Ask about what you saved, read, rated and noted.",
                      type.subheadline,
                      theme.pencil,
                    ),
                    local &&
                      STARTERS.map((starter) =>
                        quietButton(h, {
                          label: starter,
                          onPress: Message.SubmitStarter({ question: starter }),
                        }).key(starter),
                      ),
                  ),
                ...model.exchanges.map((exchange) =>
                  h.view
                    .key(exchange.id)
                    .style({ gap: 14 })
                    .children(
                      title(h, exchange.question, {
                        fontFamily: serif,
                        fontSize: 20,
                        lineHeight: 26,
                      }),
                      h.view
                        .style({
                          paddingLeft: 14,
                          borderLeftWidth: 2,
                          borderColor: theme.rule,
                        })
                        .children(
                          answerView(h, {
                            id: exchange.id,
                            text: exchange.answer,
                            lead: false,
                          }),
                        ),
                      ...exchange.articles.map((article) => {
                        const note = citedNote(article);
                        return Pressable(h, {
                          props: { pressedStyle: { opacity: 0.55 } },
                          onPress: Message.OpenArticle({
                            articleId: article.articleId,
                          }),
                        })
                          .key(`${exchange.id}-${article.articleId}`)
                          .prop("accessible", true)
                          .prop("role", "button")
                          .prop(
                            "accessibilityLabel",
                            [article.title, note].filter(Boolean).join(", "),
                          )
                          .style({
                            minHeight: 44,
                            justifyContent: "center",
                            gap: 4,
                          })
                          .children(
                            text(
                              h,
                              article.title,
                              {
                                fontFamily: serif,
                                fontSize: 17,
                                fontWeight: "600",
                                lineHeight: 22,
                              },
                              theme.ink,
                            ),
                            note !== undefined &&
                              text(h, note, type.footnote, theme.muted),
                          );
                      }),
                    ),
                ),
                model.waitingQuestion !== null &&
                  h.view.style({ gap: 12 }).children(
                    title(h, model.waitingQuestion, {
                      fontFamily: serif,
                      fontSize: 20,
                      lineHeight: 26,
                    }),
                    model.streamingAnswer !== null &&
                      model.streamingAnswer.trim().length > 0
                      ? h.view
                          .style({
                            paddingLeft: 14,
                            borderLeftWidth: 2,
                            borderColor: theme.rule,
                          })
                          .children(
                            answerView(h, {
                              id: "ask-streaming-answer",
                              text: model.streamingAnswer,
                              lead: false,
                            }),
                          )
                      : loading(h, "Looking through your library"),
                  ),
                model.askProblem !== null &&
                  problem(h, model.askProblem, { onPress: Message.RetryAsk() }),
              ),
            signedIn &&
              local &&
              h.view
                .style({
                  paddingHorizontal: 24,
                  paddingTop: 8,
                  paddingBottom: 10,
                  backgroundColor: theme.page,
                })
                .children(
                  h.view
                    .style({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingLeft: 16,
                      paddingRight: 8,
                      minHeight: 50,
                      borderRadius: 10,
                      backgroundColor: theme.surface,
                      borderWidth: 1,
                      borderColor: theme.rule,
                    })
                    .children(
                      h.input
                        .prop("testID", "ask-library-input")
                        .prop("accessibilityLabel", "Ask about your reading")
                        .prop("placeholder", "Your question")
                        .prop("placeholderTextColor", theme.muted)
                        .prop("value", model.draft)
                        .prop("multiline", true)
                        .prop("editable", !model.asking)
                        .prop("returnKeyType", "send")
                        .style({
                          flex: 1,
                          minHeight: 44,
                          maxHeight: 112,
                          paddingVertical: 10,
                          color: theme.ink,
                          fontSize: 17,
                        })
                        .on("input", ({ value }) =>
                          Message.DraftChanged({ text: value }),
                        )
                        .on("submit", () => Message.Submit()),
                      model.asking
                        ? Pressable(h, {
                            props: { pressedStyle: { opacity: 0.55 } },
                            onPress: Message.StopAsking(),
                          })
                            .prop("accessible", true)
                            .prop("role", "button")
                            .prop("accessibilityLabel", "Stop")
                            .style({
                              minHeight: 44,
                              minWidth: 52,
                              paddingHorizontal: 8,
                              alignItems: "center",
                              justifyContent: "center",
                            })
                            .children(
                              text(h, "Stop", type.subheadline, theme.ink),
                            )
                        : Pressable(h, {
                            props: {
                              disabled: !canSend,
                              pressedStyle: { opacity: 0.55 },
                            },
                            onPress: Message.Submit(),
                          })
                            .prop("accessible", true)
                            .prop("role", "button")
                            .prop("accessibilityLabel", "Ask")
                            .style({
                              minHeight: 44,
                              minWidth: 52,
                              paddingHorizontal: 8,
                              alignItems: "center",
                              justifyContent: "center",
                            })
                            .children(
                              text(
                                h,
                                "Ask",
                                type.button,
                                canSend ? theme.ink : theme.muted,
                              ),
                            ),
                    ),
                ),
          ),
      }),
      model.showingPast &&
        Modal(h, {
          presentationStyle: "pageSheet",
          animationType: "slide",
          allowSwipeDismissal: true,
          onRequestClose: Message.ClosePast(),
        }).children(
          h.view.style({ flex: 1, backgroundColor: theme.page }).children(
            h.view.style({
              alignSelf: "center",
              marginTop: 6,
              width: 36,
              height: 5,
              borderRadius: 3,
              backgroundColor: theme.rule,
            }),
            h.view
              .style({
                minHeight: 60,
                paddingHorizontal: 16,
                flexDirection: "row",
                alignItems: "center",
              })
              .children(
                h.view.style({ width: 72 }),
                h.view
                  .style({ flex: 1, alignItems: "center" })
                  .children(title(h, "Past conversations", type.headline)),
                h.view.style({ width: 72, alignItems: "flex-end" }).children(
                  nativeButtons(h, {
                    id: "sheet-done",
                    items: [{ id: "done", title: "Done", label: "Done" }],
                    onPress: () => Message.ClosePast(),
                  }),
                ),
              ),
            screenScroll(h, { gap: 16 }).children(
              model.loadingPast &&
                model.past.length === 0 &&
                loading(h, "Loading past conversations…"),
              model.past.length === 0 &&
                model.pastProblem !== null &&
                problem(h, model.pastProblem, { onPress: Message.LoadPast() }),
              !model.loadingPast &&
                model.pastProblem === null &&
                model.past.length === 0 &&
                emptyState(h, {
                  symbol: "text.bubble",
                  title: "No saved conversations yet.",
                }),
              ...model.past.map((item) => {
                const meta: Array<string> = [];
                if (item.articleTitle) meta.push(item.articleTitle);
                if (item.questionCount > 1) {
                  meta.push(`${item.questionCount} questions`);
                }
                const detailParts = [
                  meta.length > 0 ? meta.join(" · ") : undefined,
                  item.preview || undefined,
                ].filter((part): part is string => part !== undefined);
                return hairlineRow(h, {
                  id: item.id,
                  title: item.title,
                  ...(detailParts.length > 0
                    ? { detail: detailParts.join("\n") }
                    : {}),
                  onPress: Message.OpenArticleAsk({
                    articleId: item.articleId,
                    thread: item.id,
                  }),
                });
              }),
              model.pastCursor !== null &&
                quietButton(h, {
                  label: "Show more",
                  onPress: Message.LoadMorePast(),
                  disabled: model.loadingPast,
                }),
              model.past.length > 0 &&
                model.loadingPast &&
                loading(h, "Loading past conversations…"),
              model.past.length > 0 &&
                model.pastProblem !== null &&
                problem(h, model.pastProblem, { onPress: Message.LoadPast() }),
            ),
          ),
        ),
    );
  },
});

export const AskScreen = Component.provide(
  AskView,
  Layer.mergeAll(StartAsk.layer, LoadPastConversations.layer, AskLibrary.layer),
);
