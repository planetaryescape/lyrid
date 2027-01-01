import { Native } from "@effect/ui-native";
import { Keyboard } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { firstText } from "../../firstText";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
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
import {
  clipText,
  extractCitedArticleIds,
  formatAnswerText,
  postSiteEndpoint,
} from "./AskTransport";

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
  Started: { status: AccountStatus },
  LoadPast: {},
  PastLoaded: { items: Schema.Array(PastConversation) },
  PastFailed: { message: Schema.String },
  DraftChanged: { text: Schema.String },
  Submit: {},
  SubmitStarter: { question: Schema.String },
  Answered: { exchange: LibraryExchange },
  AskFailed: { question: Schema.String, message: Schema.String },
  RetryAsk: {},
  NewConversation: {},
  OpenArticle: { articleId: Schema.String },
  OpenArticleAsk: { articleId: Schema.String },
  OpenSignIn: {},
  OpenServer: {},
  RetryStart: {},
});

class StartAsk extends Command.Service<StartAsk>()("Ask.start", {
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

class LoadPastConversations extends Command.Service<LoadPastConversations>()(
  "Ask.loadPast",
  {
    success: Schema.Union([Message.cases.PastLoaded, Message.cases.PastFailed]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const result = yield* api.query(
            "companionThreads:listKeptPreviews",
            { paginationOpts: { numItems: 20, cursor: null } },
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
          return Message.PastLoaded({ items });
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
  success: Schema.Union([Message.cases.Answered, Message.cases.AskFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const host = yield* AccountSessionHost;
      return ({
        question,
        history,
        exchangeId,
      }: {
        readonly question: string;
        readonly history: ReadonlyArray<typeof HistoryTurn.Type>;
        readonly exchangeId: string;
      }) =>
        Effect.gen(function* () {
          const reply = yield* postSiteEndpoint("/api/library", {
            question,
            history,
          });
          const ids = extractCitedArticleIds(reply.text);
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
              answer: formatAnswerText(reply.text),
              rawAnswer: reply.text,
              articles,
            },
          });
        }).pipe(
          Effect.provideService(AccountSessionHost, host),
          Effect.catch((error) =>
            Effect.succeed(
              Message.AskFailed({ question, message: error.message }),
            ),
          ),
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
    loadingPast: Schema.Boolean,
    past: Schema.Array(PastConversation),
    pastProblem: Schema.NullOr(Schema.String),
    draft: Schema.String,
    asking: Schema.Boolean,
    waitingQuestion: Schema.NullOr(Schema.String),
    askProblem: Schema.NullOr(Schema.String),
    lastFailedQuestion: Schema.NullOr(Schema.String),
    exchanges: Schema.Array(LibraryExchange),
    nextExchange: Schema.Finite,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      loadingPast: false,
      past: [],
      pastProblem: null,
      draft: "",
      asking: false,
      waitingQuestion: null,
      askProblem: null,
      lastFailedQuestion: null,
      exchanges: [],
      nextExchange: 1,
    }).run(StartAsk.make({})),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Started: ($, { status }) =>
      status === "signed_in"
        ? $.evolve({ status, loadingPast: true, pastProblem: null }).run(
            LoadPastConversations.make({}),
          )
        : $.evolve({ status, loadingPast: false }),
    LoadPast: ($) =>
      $.model.loadingPast
        ? $
        : $.evolve({ loadingPast: true, pastProblem: null }).run(
            LoadPastConversations.make({}),
          ),
    PastLoaded: ($, { items }) =>
      $.evolve({ loadingPast: false, past: items, pastProblem: null }),
    PastFailed: ($, { message }) =>
      $.evolve({ loadingPast: false, pastProblem: message }),
    DraftChanged: ($, { text }) => $.evolve({ draft: text }),
    Submit: ($) => {
      if ($.model.asking || $.model.status !== "signed_in") return $;
      const trimmed = clipText($.model.draft.trim(), 2000);
      if (!trimmed) return $;
      const exchangeId = `ex-${$.model.nextExchange}`;
      return $.evolve({
        draft: "",
        asking: true,
        waitingQuestion: trimmed,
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
      if (!trimmed) return $;
      const exchangeId = `ex-${$.model.nextExchange}`;
      return $.evolve({
        draft: "",
        asking: true,
        waitingQuestion: trimmed,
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
    Answered: ($, { exchange }) =>
      $.evolve({
        asking: false,
        waitingQuestion: null,
        askProblem: null,
        lastFailedQuestion: null,
        exchanges: [...$.model.exchanges, exchange],
      }),
    AskFailed: ($, { question, message }) =>
      $.evolve({
        asking: false,
        waitingQuestion: null,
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
      if (!question) return $;
      const exchangeId = `ex-${$.model.nextExchange}`;
      return $.evolve({
        draft: "",
        asking: true,
        waitingQuestion: question,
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
    NewConversation: ($) =>
      $.model.asking
        ? $
        : $.evolve({
            exchanges: [],
            askProblem: null,
            lastFailedQuestion: null,
            waitingQuestion: null,
          }),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenArticleAsk: ($, { articleId }) =>
      $.run(
        Router.push(
          AppRoute,
          AppRoute.ArticleAsk({ params: { articleId } }),
        ).pipe(Command.asNoop),
      ),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    RetryStart: ($) =>
      $.evolve({ status: null, pastProblem: null }).run(StartAsk.make({})),
  },
  view: (h, model) =>
    page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Ask your library"),
        model.status === null && caption(h, "Opening your library..."),
        model.status === "no_server" &&
          button(h, "Connect your account", Message.OpenServer(), {
            primary: true,
          }),
        model.status === "signed_out" &&
          button(h, "Sign in", Message.OpenSignIn(), { primary: true }),
        model.status === "offline" &&
          h.view
            .style({ gap: 12 })
            .children(
              alert(
                h,
                "Could not reach your server. Check your connection and try again.",
              ),
              button(h, "Try again", Message.RetryStart()),
            ),
        model.status === "signed_in" &&
          h.view.style({ gap: 18 }).children(
            caption(h, "Ask about what you saved, read, rated and noted."),
            h.view.style({ gap: 10 }).children(
              h.input
                .prop("testID", "ask-library-input")
                .prop("accessibilityLabel", "Your question")
                .prop("placeholder", "Your question")
                .prop("placeholderTextColor", colors.soft)
                .prop("value", model.draft)
                .prop("multiline", true)
                .prop("editable", !model.asking)
                .style({
                  ...inputStyle,
                  minHeight: 72,
                  textAlignVertical: "top",
                })
                .on("input", ({ value }) =>
                  Message.DraftChanged({ text: value }),
                ),
              h.view
                .style({ flexDirection: "row", gap: 12, flexWrap: "wrap" })
                .children(
                  button(
                    h,
                    model.asking ? "Asking..." : "Ask",
                    Message.Submit(),
                    {
                      primary: true,
                      disabled: model.asking || model.draft.trim().length === 0,
                    },
                  ),
                  model.exchanges.length > 0 &&
                    button(h, "New conversation", Message.NewConversation(), {
                      disabled: model.asking,
                    }),
                ),
            ),
            model.exchanges.length === 0 &&
              !model.asking &&
              h.view
                .style({ gap: 8 })
                .children(
                  caption(h, "Try asking:"),
                  ...STARTERS.map((starter) =>
                    button(
                      h,
                      starter,
                      Message.SubmitStarter({ question: starter }),
                    ).key(starter),
                  ),
                ),
            ...model.exchanges.map((exchange) =>
              h.view
                .key(exchange.id)
                .style({
                  gap: 12,
                  paddingTop: 14,
                  borderTopWidth: 1,
                  borderColor: colors.line,
                })
                .children(
                  section(h, exchange.question),
                  h.view
                    .style({
                      paddingLeft: 14,
                      borderLeftWidth: 2,
                      borderColor: colors.line,
                    })
                    .children(body(h, exchange.answer)),
                  exchange.articles.length > 0 &&
                    h.view.style({ gap: 4 }).children(
                      caption(h, "Sources"),
                      ...exchange.articles.map((article) => {
                        const note = citedNote(article);
                        return row(h, {
                          id: `${exchange.id}-${article.articleId}`,
                          title: article.title,
                          ...(note !== undefined ? { note } : {}),
                          onPress: Message.OpenArticle({
                            articleId: article.articleId,
                          }),
                        });
                      }),
                    ),
                ),
            ),
            model.waitingQuestion !== null &&
              h.view
                .style({
                  gap: 8,
                  paddingTop: 14,
                  borderTopWidth: 1,
                  borderColor: colors.line,
                })
                .children(
                  section(h, model.waitingQuestion),
                  caption(h, "Looking through your library..."),
                ),
            model.askProblem !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  alert(h, model.askProblem),
                  button(h, "Try again", Message.RetryAsk()),
                ),
            h.view
              .style({
                gap: 10,
                paddingTop: 18,
                borderTopWidth: 1,
                borderColor: colors.line,
              })
              .children(
                section(h, "Past conversations"),
                model.loadingPast &&
                  caption(h, "Loading past conversations..."),
                model.pastProblem !== null &&
                  h.view
                    .style({ gap: 8 })
                    .children(
                      alert(h, model.pastProblem),
                      button(h, "Try again", Message.LoadPast()),
                    ),
                !model.loadingPast &&
                  model.pastProblem === null &&
                  model.past.length === 0 &&
                  caption(h, "No saved conversations yet."),
                ...model.past.map((item) => {
                  const noteParts: Array<string> = [];
                  if (item.articleTitle) noteParts.push(item.articleTitle);
                  if (item.questionCount > 1) {
                    noteParts.push(`${item.questionCount} questions`);
                  }
                  const note =
                    noteParts.length > 0 ? noteParts.join(" · ") : undefined;
                  return row(h, {
                    id: item.id,
                    title: item.title,
                    ...(note !== undefined ? { note } : {}),
                    ...(item.preview ? { detail: item.preview } : {}),
                    onPress: Message.OpenArticleAsk({
                      articleId: item.articleId,
                    }),
                  });
                }),
              ),
          ),
      ),
    ),
});

export const AskScreen = Component.provide(
  AskView,
  Layer.mergeAll(StartAsk.layer, LoadPastConversations.layer, AskLibrary.layer),
);
