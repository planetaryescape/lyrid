import { Native } from "@effect/ui-native";
import { Alert, Keyboard, Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema, Stream } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountApiError } from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import { firstText } from "../../firstText";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  hairline,
  loading,
  problem,
  screen,
  screenScroll,
  text,
  textButton,
  title,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { answerView, plainAnswer } from "../ask/AnswerView";
import {
  clipText,
  splitParagraphs,
  streamSiteEndpoint,
} from "../ask/AskTransport";
import {
  condenseForLocalModel,
  localReadingInstructions,
  localSummaryQuestion,
} from "../ask/LocalAnswers";
import {
  answerLocally,
  LocalModelFailure,
  localModelsAvailable,
} from "../../localModels/LocalModels";
import { deviceOnlyMessage, loadDeviceOnly } from "../settings/askPreferences";

const Turn = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String,
});

const MAX_TURNS = 64;

const ThreadMode = Schema.Literals([
  "explain",
  "simplify",
  "define",
  "ask",
  "article",
]);

const SavedThread = Schema.Struct({
  _id: Schema.String,
  mode: ThreadMode,
  selection: Schema.String,
  question: Schema.optionalKey(Schema.String),
  paragraphIndex: Schema.optionalKey(Schema.Finite),
  unitIndex: Schema.optionalKey(Schema.Finite),
  turns: Schema.Array(Turn),
  model: Schema.optionalKey(Schema.String),
  answerId: Schema.optionalKey(Schema.String),
  updatedAt: Schema.Finite,
});

const ThreadPlace = Schema.Struct({
  articleId: Schema.String,
  unitIndex: Schema.optionalKey(Schema.Finite),
});

const ArticleDoc = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  content: Schema.optionalKey(Schema.String),
  bookUnitCount: Schema.optionalKey(Schema.Finite),
});

const BookInfo = Schema.Struct({
  nextUnit: Schema.Finite,
});

const BookUnitDoc = Schema.Struct({
  content: Schema.String,
});

const SummaryDoc = Schema.Struct({
  _id: Schema.String,
  gist: Schema.String,
  thesis: Schema.optionalKey(Schema.String),
});

function threadTitle(thread: typeof SavedThread.Type): string {
  if (thread.question && thread.question.trim().length > 0) {
    return thread.question.trim();
  }
  if (thread.mode === "define" && thread.selection.trim().length > 0) {
    return thread.selection.trim();
  }
  switch (thread.mode) {
    case "explain":
      return "Explain";
    case "simplify":
      return "Simplify";
    case "define":
      return "Define";
    case "article":
      return "Ask the article";
    case "ask":
    default:
      return "Ask";
  }
}

function threadPreview(thread: typeof SavedThread.Type): string {
  for (let index = thread.turns.length - 1; index >= 0; index -= 1) {
    const turn = thread.turns[index];
    if (turn !== undefined && turn.role === "assistant") {
      return plainAnswer(turn.content);
    }
  }
  return "";
}

function askedQuestion(
  thread: typeof SavedThread.Type,
  question: string,
): { readonly question?: string } {
  if (thread.question !== undefined) {
    return { question: clipText(thread.question, 2000) };
  }
  return thread.mode === "article" || thread.mode === "ask" ? { question } : {};
}

const Message = UiSchema.TaggedEnum({
  Back: {},
  Load: {},
  Loaded: {
    articleTitle: Schema.NullOr(Schema.String),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Finite),
    paragraphs: Schema.Array(Schema.String),
    threads: Schema.Array(SavedThread),
    summaryId: Schema.NullOr(Schema.String),
    summaryThesis: Schema.NullOr(Schema.String),
    summaryGist: Schema.NullOr(Schema.String),
    deviceOnly: Schema.Boolean,
    localAvailable: Schema.Boolean,
  },
  LoadFailed: { message: Schema.String },
  DraftChanged: { text: Schema.String },
  SubmitAsk: {},
  StopAsk: {},
  AskProgress: { answerId: Schema.String, text: Schema.String },
  Asked: {
    answerId: Schema.String,
    thread: SavedThread,
    saveProblem: Schema.NullOr(Schema.String),
  },
  AskFailed: {
    answerId: Schema.String,
    question: Schema.String,
    message: Schema.String,
  },
  RetryAsk: {},
  SelectThread: { threadId: Schema.String },
  ThreadMenu: { threadId: Schema.String, item: Schema.String },
  FollowUpChanged: { text: Schema.String },
  SubmitFollowUp: { threadId: Schema.String },
  StopFollowUp: { threadId: Schema.String },
  FollowUpProgress: { threadId: Schema.String, text: Schema.String },
  FollowedUp: {
    threadId: Schema.String,
    turns: Schema.Array(Turn),
    model: Schema.NullOr(Schema.String),
    saveProblem: Schema.NullOr(Schema.String),
  },
  FollowUpFailed: {
    threadId: Schema.String,
    question: Schema.String,
    message: Schema.String,
  },
  DeleteConfirmed: { threadId: Schema.String, confirmed: Schema.Boolean },
  ThreadDeleted: { threadId: Schema.String },
  DeleteFailed: { message: Schema.String },
  Summarise: {},
  Summarised: {
    summaryId: Schema.NullOr(Schema.String),
    summaryThesis: Schema.NullOr(Schema.String),
    summaryGist: Schema.NullOr(Schema.String),
  },
  SummariseFailed: { message: Schema.String },
});

const AskArticleResult = Schema.Union([
  Message.cases.AskProgress,
  Message.cases.Asked,
  Message.cases.AskFailed,
]);
type AskArticleResult = typeof AskArticleResult.Type;

const FollowUpResult = Schema.Union([
  Message.cases.FollowUpProgress,
  Message.cases.FollowedUp,
  Message.cases.FollowUpFailed,
]);
type FollowUpResult = typeof FollowUpResult.Type;

class LoadArticleAsk extends Command.Service<LoadArticleAsk>()(
  "ArticleAsk.load",
  {
    args: {
      articleId: Schema.String,
      thread: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, thread }) =>
          Effect.gen(function* () {
            const deviceOnly = yield* loadDeviceOnly;
            const localAvailable = deviceOnly
              ? yield* localModelsAvailable
              : false;
            const article = yield* api.query(
              "articles:getById",
              { articleId },
              Schema.NullOr(ArticleDoc),
            );
            if (article === null) {
              return Message.Loaded({
                articleTitle: null,
                isBook: false,
                unitIndex: null,
                paragraphs: [],
                threads: [],
                summaryId: null,
                summaryThesis: null,
                summaryGist: null,
                deviceOnly,
                localAvailable,
              });
            }
            const isBook = article.bookUnitCount !== undefined;
            let unitIndex: number | null = null;
            let content = article.content ?? "";
            if (isBook && !content) {
              const book = yield* api
                .query("books:get", { articleId }, Schema.NullOr(BookInfo))
                .pipe(Effect.orElseSucceed(() => null));
              const asked =
                thread === null
                  ? null
                  : yield* api
                      .query(
                        "companionThreads:getBody",
                        { threadId: thread },
                        Schema.NullOr(ThreadPlace),
                      )
                      .pipe(Effect.orElseSucceed(() => null));
              unitIndex =
                (asked?.articleId === articleId
                  ? asked.unitIndex
                  : undefined) ??
                book?.nextUnit ??
                0;
              const unit = yield* api
                .query(
                  "books:unit",
                  { articleId, index: unitIndex },
                  Schema.NullOr(BookUnitDoc),
                )
                .pipe(Effect.orElseSucceed(() => null));
              content = unit?.content ?? "";
            }
            const [threads, summary] = yield* Effect.all([
              api.query(
                "companionThreads:listByArticle",
                unitIndex === null ? { articleId } : { articleId, unitIndex },
                Schema.Array(SavedThread),
              ),
              api
                .query(
                  "summaries:getByArticle",
                  { articleId },
                  Schema.NullOr(SummaryDoc),
                )
                .pipe(Effect.orElseSucceed(() => null)),
            ]);
            const sorted = [...threads].sort(
              (a, b) => b.updatedAt - a.updatedAt,
            );
            return Message.Loaded({
              articleTitle: article.title,
              isBook,
              unitIndex,
              paragraphs: splitParagraphs(content),
              threads: sorted,
              summaryId: summary?._id ?? null,
              summaryThesis: summary?.thesis ?? null,
              summaryGist: summary?.gist ?? null,
              deviceOnly,
              localAvailable,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(Message.LoadFailed({ message: error.message })),
            ),
          ),
    ),
  );
}

class AskArticle extends Command.Service<AskArticle>()("ArticleAsk.ask", {
  args: {
    articleId: Schema.String,
    articleTitle: Schema.String,
    unitIndex: Schema.NullOr(Schema.Finite),
    paragraphs: Schema.Array(Schema.String),
    question: Schema.String,
    answerId: Schema.String,
  },
  success: AskArticleResult,
  mode: "switch",
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const host = yield* AccountSessionHost;
      return ({
        articleId,
        articleTitle,
        unitIndex,
        paragraphs,
        question,
        answerId,
      }: {
        readonly articleId: string;
        readonly articleTitle: string;
        readonly unitIndex: number | null;
        readonly paragraphs: ReadonlyArray<string>;
        readonly question: string;
        readonly answerId: string;
      }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const deviceOnly = yield* loadDeviceOnly;
            if (deviceOnly) {
              return Stream.fromEffect(
                Effect.gen(function* () {
                  if (!(yield* localModelsAvailable)) {
                    return Message.AskFailed({
                      answerId,
                      question,
                      message: deviceOnlyMessage,
                    });
                  }
                  const input =
                    question +
                    "\n\nPassage:\n" +
                    condenseForLocalModel(paragraphs);
                  return yield* answerLocally({
                    instructions: localReadingInstructions,
                    input,
                  }).pipe(
                    Effect.map((reply) => {
                      const turns: Array<typeof Turn.Type> = [
                        { role: "assistant", content: reply.text },
                      ];
                      return Message.Asked({
                        answerId,
                        thread: {
                          _id: answerId,
                          mode: "article",
                          selection: "",
                          question,
                          ...(unitIndex !== null ? { unitIndex } : {}),
                          turns,
                          model: reply.source,
                          answerId,
                          updatedAt: Date.now(),
                        },
                        saveProblem: null,
                      });
                    }),
                    Effect.catch((error: LocalModelFailure) =>
                      Effect.succeed(
                        Message.AskFailed({
                          answerId,
                          question,
                          message: error.message,
                        }),
                      ),
                    ),
                  );
                }),
              );
            }
            const payload = {
              mode: "article",
              articleId,
              ...(unitIndex !== null ? { unitIndex } : {}),
              title: clipText(articleTitle, 500),
              paragraphs,
              selection: "",
              paragraphIndex: null,
              question,
              length: "standard",
              level: "balanced",
              depth: "quick",
              web: false,
              history: [],
            };
            return streamSiteEndpoint("/api/companion", payload).pipe(
              Stream.provideService(AccountSessionHost, host),
              Stream.flatMap(
                (update): Stream.Stream<AskArticleResult, never, never> => {
                  if (update._tag === "Progress") {
                    return Stream.succeed(
                      Message.AskProgress({
                        answerId,
                        text: update.text,
                      }),
                    );
                  }
                  return Stream.fromEffect(
                    Effect.gen(function* () {
                      const turns: Array<typeof Turn.Type> = [
                        { role: "assistant", content: update.text },
                      ];
                      const saved = yield* api
                        .mutation(
                          "companionThreads:keep",
                          {
                            articleId,
                            answerId,
                            mode: "article",
                            selection: "",
                            question,
                            ...(unitIndex !== null ? { unitIndex } : {}),
                            turns,
                            ...(update.model !== null
                              ? { model: update.model }
                              : {}),
                          },
                          Schema.String,
                        )
                        .pipe(
                          Effect.match({
                            onSuccess: (id) => ({ id, saveProblem: null }),
                            onFailure: (error) => ({
                              id: answerId,
                              saveProblem: `Answered, but could not save this thread: ${error.message}`,
                            }),
                          }),
                        );
                      return Message.Asked({
                        answerId,
                        thread: {
                          _id: saved.id,
                          mode: "article",
                          selection: "",
                          question,
                          ...(unitIndex !== null ? { unitIndex } : {}),
                          turns,
                          ...(update.model !== null
                            ? { model: update.model }
                            : {}),
                          answerId,
                          updatedAt: Date.now(),
                        },
                        saveProblem: saved.saveProblem,
                      });
                    }),
                  );
                },
              ),
              Stream.catch((error: AccountApiError) =>
                Stream.succeed(
                  Message.AskFailed({
                    answerId,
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
}

class FollowUpThread extends Command.Service<FollowUpThread>()(
  "ArticleAsk.followUp",
  {
    args: {
      articleId: Schema.String,
      articleTitle: Schema.String,
      paragraphs: Schema.Array(Schema.String),
      thread: SavedThread,
      question: Schema.String,
    },
    success: Schema.Union([
      Message.cases.FollowUpProgress,
      Message.cases.FollowedUp,
      Message.cases.FollowUpFailed,
    ]),
    mode: "switch",
    stream: true,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const host = yield* AccountSessionHost;
      return ({
        articleId,
        articleTitle,
        paragraphs,
        thread,
        question,
      }: {
        readonly articleId: string;
        readonly articleTitle: string;
        readonly paragraphs: ReadonlyArray<string>;
        readonly thread: typeof SavedThread.Type;
        readonly question: string;
      }) => {
        const nextHistory: Array<typeof Turn.Type> = [
          ...thread.turns,
          { role: "user", content: question },
        ];
        return Stream.unwrap(
          Effect.gen(function* () {
            const deviceOnly = yield* loadDeviceOnly;
            if (deviceOnly) {
              return Stream.fromEffect(
                Effect.gen(function* () {
                  if (!(yield* localModelsAvailable)) {
                    return Message.FollowUpFailed({
                      threadId: thread._id,
                      question,
                      message: deviceOnlyMessage,
                    });
                  }
                  const prior = nextHistory
                    .slice(-12)
                    .map(
                      (turn) => `${turn.role}: ${clipText(turn.content, 1200)}`,
                    )
                    .join("\n");
                  const passage =
                    thread.selection.trim().length > 0
                      ? "Selection:\n" +
                        clipText(thread.selection, 3000) +
                        "\n\nPassage:\n" +
                        condenseForLocalModel(paragraphs)
                      : "Passage:\n" + condenseForLocalModel(paragraphs);
                  const input =
                    prior + "\n\n" + passage + "\n\nQuestion: " + question;
                  return yield* answerLocally({
                    instructions: localReadingInstructions,
                    input,
                  }).pipe(
                    Effect.map((reply) => ({
                      _tag: "FollowedUp" as const,
                      threadId: thread._id,
                      turns: [
                        ...nextHistory,
                        { role: "assistant" as const, content: reply.text },
                      ],
                      model: reply.source,
                      saveProblem: null,
                    })),
                    Effect.catch((error: LocalModelFailure) =>
                      Effect.succeed(
                        Message.FollowUpFailed({
                          threadId: thread._id,
                          question,
                          message: error.message,
                        }),
                      ),
                    ),
                  );
                }),
              );
            }
            const trimmedHistory = nextHistory.slice(-30).map((turn) => ({
              role: turn.role,
              content: clipText(turn.content, 12_000),
            }));
            const payload = {
              mode: thread.mode,
              articleId,
              ...(thread.unitIndex !== undefined
                ? { unitIndex: thread.unitIndex }
                : {}),
              title: clipText(articleTitle, 500),
              paragraphs,
              selection: clipText(thread.selection, 4000),
              paragraphIndex: thread.paragraphIndex ?? null,
              ...askedQuestion(thread, question),
              length: "standard",
              level: "balanced",
              depth: "quick",
              web: false,
              history: trimmedHistory,
            };
            return streamSiteEndpoint("/api/companion", payload).pipe(
              Stream.provideService(AccountSessionHost, host),
              Stream.flatMap(
                (update): Stream.Stream<FollowUpResult, never, never> => {
                  if (update._tag === "Progress") {
                    return Stream.succeed(
                      Message.FollowUpProgress({
                        threadId: thread._id,
                        text: update.text,
                      }),
                    );
                  }
                  return Stream.fromEffect(
                    Effect.gen(function* () {
                      const updatedTurns: Array<typeof Turn.Type> = [
                        ...nextHistory,
                        { role: "assistant", content: update.text },
                      ];
                      const saveProblem = yield* api
                        .mutation(
                          "companionThreads:updateTurns",
                          {
                            threadId: thread._id,
                            turns: updatedTurns,
                            ...(update.model !== null
                              ? { model: update.model }
                              : {}),
                          },
                          Schema.Unknown,
                        )
                        .pipe(
                          Effect.match({
                            onSuccess: () => null,
                            onFailure: (error) =>
                              `Answered, but could not save follow-up: ${error.message}`,
                          }),
                        );
                      return Message.FollowedUp({
                        threadId: thread._id,
                        turns: updatedTurns,
                        model: update.model,
                        saveProblem,
                      });
                    }),
                  );
                },
              ),
              Stream.catch((error: AccountApiError) =>
                Stream.succeed(
                  Message.FollowUpFailed({
                    threadId: thread._id,
                    question,
                    message: error.message,
                  }),
                ),
              ),
            );
          }),
        );
      };
    }),
  );
}

class DeleteThread extends Command.Service<DeleteThread>()(
  "ArticleAsk.deleteThread",
  {
    args: { threadId: Schema.String },
    success: Schema.Union([
      Message.cases.ThreadDeleted,
      Message.cases.DeleteFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ threadId }: { readonly threadId: string }) =>
          api
            .mutation("companionThreads:remove", { threadId }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => Message.ThreadDeleted({ threadId }),
                onFailure: ({ message }) => Message.DeleteFailed({ message }),
              }),
            ),
    ),
  );
}

class GenerateSummary extends Command.Service<GenerateSummary>()(
  "ArticleAsk.summarise",
  {
    args: {
      articleId: Schema.String,
      title: Schema.String,
      paragraphs: Schema.Array(Schema.String),
      expectedSummaryId: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([
      Message.cases.Summarised,
      Message.cases.SummariseFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          articleId,
          title: articleTitle,
          paragraphs,
          expectedSummaryId,
        }: {
          readonly articleId: string;
          readonly title: string;
          readonly paragraphs: ReadonlyArray<string>;
          readonly expectedSummaryId: string | null;
        }) =>
          Effect.gen(function* () {
            if (yield* loadDeviceOnly) {
              if (!(yield* localModelsAvailable)) {
                return Message.SummariseFailed({ message: deviceOnlyMessage });
              }
              return yield* answerLocally({
                instructions: localReadingInstructions,
                input:
                  localSummaryQuestion +
                  "\n\nPassage:\n" +
                  condenseForLocalModel(paragraphs),
              }).pipe(
                Effect.map((reply) =>
                  Message.Summarised({
                    summaryId: null,
                    summaryThesis: null,
                    summaryGist: reply.text,
                  }),
                ),
                Effect.catch((error: LocalModelFailure) =>
                  Effect.succeed(
                    Message.SummariseFailed({ message: error.message }),
                  ),
                ),
              );
            }
            yield* api.action(
              "actions/summarize:generate",
              {
                articleId,
                title: articleTitle,
                paragraphs: [...paragraphs],
                ...(expectedSummaryId !== null ? { expectedSummaryId } : {}),
              },
              Schema.Unknown,
            );
            const summary = yield* api.query(
              "summaries:getByArticle",
              { articleId },
              Schema.NullOr(SummaryDoc),
            );
            return Message.Summarised({
              summaryId: summary?._id ?? null,
              summaryThesis: summary?.thesis ?? null,
              summaryGist: summary?.gist ?? null,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(
                Message.SummariseFailed({ message: error.message }),
              ),
            ),
          ),
    ),
  );
}

function cardStyle(): Native.ViewStyle {
  return {
    backgroundColor: theme.surface,
    borderRadius: 26,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  };
}

const ArticleAskView = Native.component({
  name: "ArticleAskView",
  props: Schema.Struct({
    articleId: Schema.String,
    canGoBack: Schema.Boolean,
    thread: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    deviceOnly: Schema.Boolean,
    localAvailable: Schema.Boolean,
    loadProblem: Schema.NullOr(Schema.String),
    articleTitle: Schema.NullOr(Schema.String),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Finite),
    paragraphs: Schema.Array(Schema.String),
    threads: Schema.Array(SavedThread),
    selectedThreadId: Schema.NullOr(Schema.String),
    draft: Schema.String,
    asking: Schema.Boolean,
    activeAnswerId: Schema.NullOr(Schema.String),
    waitingQuestion: Schema.NullOr(Schema.String),
    streamingAnswer: Schema.NullOr(Schema.String),
    askProblem: Schema.NullOr(Schema.String),
    lastFailedQuestion: Schema.NullOr(Schema.String),
    followUpDraft: Schema.String,
    followingUpId: Schema.NullOr(Schema.String),
    followUpQuestion: Schema.NullOr(Schema.String),
    streamingFollowUp: Schema.NullOr(Schema.String),
    followUpProblem: Schema.NullOr(Schema.String),
    deletingId: Schema.NullOr(Schema.String),
    deleteProblem: Schema.NullOr(Schema.String),
    summaryId: Schema.NullOr(Schema.String),
    summaryThesis: Schema.NullOr(Schema.String),
    summaryGist: Schema.NullOr(Schema.String),
    summarising: Schema.Boolean,
    summaryProblem: Schema.NullOr(Schema.String),
    nextAnswer: Schema.Finite,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      deviceOnly: false,
      localAvailable: false,
      loadProblem: null,
      articleTitle: null,
      isBook: false,
      unitIndex: null,
      paragraphs: [],
      threads: [],
      selectedThreadId: null,
      draft: "",
      asking: false,
      activeAnswerId: null,
      waitingQuestion: null,
      streamingAnswer: null,
      askProblem: null,
      lastFailedQuestion: null,
      followUpDraft: "",
      followingUpId: null,
      followUpQuestion: null,
      streamingFollowUp: null,
      followUpProblem: null,
      deletingId: null,
      deleteProblem: null,
      summaryId: null,
      summaryThesis: null,
      summaryGist: null,
      summarising: false,
      summaryProblem: null,
      nextAnswer: 1,
    }).run(
      LoadArticleAsk.make({
        articleId: $.props.articleId,
        thread: $.props.thread ?? null,
      }),
    ),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Load: ($) =>
      $.model.loading
        ? $
        : $.evolve({ loading: true, loadProblem: null }).run(
            LoadArticleAsk.make({
              articleId: $.props.articleId,
              thread: $.props.thread ?? null,
            }),
          ),
    Loaded: (
      $,
      {
        articleTitle,
        isBook,
        unitIndex,
        paragraphs,
        threads,
        summaryId,
        summaryThesis,
        summaryGist,
        deviceOnly,
        localAvailable,
      },
    ) =>
      $.evolve({
        loading: false,
        deviceOnly,
        localAvailable,
        loadProblem: null,
        articleTitle,
        isBook,
        unitIndex,
        paragraphs,
        threads,
        selectedThreadId:
          (threads.find((item) => item._id === $.props.thread) ?? threads[0])
            ?._id ?? null,
        summaryId,
        summaryThesis,
        summaryGist,
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({ loading: false, loadProblem: message }),
    DraftChanged: ($, { text: value }) => $.evolve({ draft: value }),
    SubmitAsk: ($) => {
      if (
        $.model.asking ||
        $.model.articleTitle === null ||
        ($.model.deviceOnly && !$.model.localAvailable)
      ) {
        return $;
      }
      const question = clipText($.model.draft.trim(), 2000);
      if (!question) return $;
      const answerId = `ios-${$.props.articleId}-${Date.now()}-${$.model.nextAnswer}`;
      return $.evolve({
        draft: "",
        asking: true,
        activeAnswerId: answerId,
        waitingQuestion: question,
        streamingAnswer: null,
        askProblem: null,
        lastFailedQuestion: null,
        nextAnswer: $.model.nextAnswer + 1,
      }).run(
        Keyboard.Dismiss.make().pipe(Command.asNoop),
        AskArticle.make({
          articleId: $.props.articleId,
          articleTitle: $.model.articleTitle,
          unitIndex: $.model.unitIndex,
          paragraphs: $.model.paragraphs,
          question,
          answerId,
        }),
      );
    },
    StopAsk: ($) =>
      !$.model.asking
        ? $
        : $.evolve({
            asking: false,
            activeAnswerId: null,
            waitingQuestion: null,
            streamingAnswer: null,
            draft:
              $.model.draft.trim().length > 0
                ? $.model.draft
                : ($.model.waitingQuestion ?? ""),
          }).run(Command.interrupt(AskArticle)),
    AskProgress: ($, { answerId, text }) =>
      answerId !== $.model.activeAnswerId || !$.model.asking
        ? $
        : $.evolve({ streamingAnswer: text }),
    Asked: ($, { answerId, thread, saveProblem }) =>
      answerId !== $.model.activeAnswerId
        ? $
        : $.evolve({
            asking: false,
            activeAnswerId: null,
            waitingQuestion: null,
            streamingAnswer: null,
            askProblem: saveProblem,
            lastFailedQuestion: null,
            threads: [thread, ...$.model.threads],
            selectedThreadId: thread._id,
            followUpDraft: "",
            followUpProblem: null,
          }),
    AskFailed: ($, { answerId, question, message }) =>
      answerId !== $.model.activeAnswerId
        ? $
        : $.evolve({
            asking: false,
            activeAnswerId: null,
            waitingQuestion: null,
            streamingAnswer: null,
            askProblem: message,
            lastFailedQuestion: question,
            draft: $.model.draft.trim().length > 0 ? $.model.draft : question,
          }),
    RetryAsk: ($) => {
      if (
        $.model.asking ||
        $.model.articleTitle === null ||
        ($.model.deviceOnly && !$.model.localAvailable)
      ) {
        return $;
      }
      const question = clipText(
        firstText($.model.draft.trim(), $.model.lastFailedQuestion).trim(),
        2000,
      );
      if (!question) return $;
      const answerId = `ios-${$.props.articleId}-${Date.now()}-${$.model.nextAnswer}`;
      return $.evolve({
        draft: "",
        asking: true,
        activeAnswerId: answerId,
        waitingQuestion: question,
        streamingAnswer: null,
        askProblem: null,
        lastFailedQuestion: null,
        nextAnswer: $.model.nextAnswer + 1,
      }).run(
        AskArticle.make({
          articleId: $.props.articleId,
          articleTitle: $.model.articleTitle,
          unitIndex: $.model.unitIndex,
          paragraphs: $.model.paragraphs,
          question,
          answerId,
        }),
      );
    },
    SelectThread: ($, { threadId }) =>
      $.model.followingUpId !== null
        ? $
        : $.evolve({
            selectedThreadId:
              $.model.selectedThreadId === threadId ? null : threadId,
            followUpDraft: "",
            followUpProblem: null,
          }),
    ThreadMenu: ($, { threadId, item }) => {
      if (item === "toggle") {
        if ($.model.followingUpId !== null) return $;
        return $.evolve({
          selectedThreadId:
            $.model.selectedThreadId === threadId ? null : threadId,
          followUpDraft: "",
          followUpProblem: null,
        });
      }
      if (item === "delete") {
        if ($.model.deletingId !== null || $.model.followingUpId !== null) {
          return $;
        }
        return $.run(
          Alert.Alert.make({
            title: "Delete this conversation?",
            message: "This removes the saved thread from your library.",
            buttons: [
              { id: "cancel", text: "Cancel", style: "cancel" },
              { id: "delete", text: "Delete", style: "destructive" },
            ],
          }).pipe(
            Command.map((pressed) =>
              Message.DeleteConfirmed({
                threadId,
                confirmed: Result.getOrUndefined(pressed) === "delete",
              }),
            ),
          ),
        );
      }
      return $;
    },
    FollowUpChanged: ($, { text: value }) => $.evolve({ followUpDraft: value }),
    SubmitFollowUp: ($, { threadId }) => {
      if (
        $.model.followingUpId !== null ||
        $.model.articleTitle === null ||
        ($.model.deviceOnly && !$.model.localAvailable)
      ) {
        return $;
      }
      const thread = $.model.threads.find((item) => item._id === threadId);
      if (!thread) return $;
      const question = clipText($.model.followUpDraft.trim(), 2000);
      if (!question) return $;
      if (thread.turns.length + 2 > MAX_TURNS) {
        return $.evolve({
          followUpProblem:
            "This conversation is full. Ask a new question to keep going.",
        });
      }
      return $.evolve({
        followUpDraft: "",
        followingUpId: threadId,
        followUpQuestion: question,
        streamingFollowUp: null,
        followUpProblem: null,
      }).run(
        Keyboard.Dismiss.make().pipe(Command.asNoop),
        FollowUpThread.make({
          articleId: $.props.articleId,
          articleTitle: $.model.articleTitle,
          paragraphs: $.model.paragraphs,
          thread,
          question,
        }),
      );
    },
    StopFollowUp: ($, { threadId }) =>
      $.model.followingUpId !== threadId
        ? $
        : $.evolve({
            followingUpId: null,
            followUpQuestion: null,
            streamingFollowUp: null,
            followUpProblem: null,
            followUpDraft:
              $.model.followUpDraft.trim().length > 0
                ? $.model.followUpDraft
                : ($.model.followUpQuestion ?? ""),
          }).run(Command.interrupt(FollowUpThread)),
    FollowUpProgress: ($, { threadId, text }) =>
      threadId !== $.model.followingUpId
        ? $
        : $.evolve({ streamingFollowUp: text }),
    FollowedUp: ($, { threadId, turns, model, saveProblem }) =>
      $.evolve({
        followingUpId: null,
        followUpQuestion: null,
        streamingFollowUp: null,
        followUpProblem: saveProblem,
        threads: $.model.threads.map((item) =>
          item._id === threadId
            ? {
                ...item,
                turns,
                ...(model !== null ? { model } : {}),
                updatedAt: Date.now(),
              }
            : item,
        ),
      }),
    FollowUpFailed: ($, { question, message }) =>
      $.evolve({
        followingUpId: null,
        followUpQuestion: null,
        streamingFollowUp: null,
        followUpProblem: message,
        followUpDraft:
          $.model.followUpDraft.trim().length > 0
            ? $.model.followUpDraft
            : question,
      }),
    DeleteConfirmed: ($, { threadId, confirmed }) => {
      if (!confirmed || $.model.deletingId !== null) return $;
      return $.evolve({ deletingId: threadId, deleteProblem: null }).run(
        DeleteThread.make({ threadId }),
      );
    },
    ThreadDeleted: ($, { threadId }) => {
      const remaining = $.model.threads.filter((item) => item._id !== threadId);
      return $.evolve({
        deletingId: null,
        deleteProblem: null,
        threads: remaining,
        selectedThreadId:
          $.model.selectedThreadId === threadId
            ? (remaining[0]?._id ?? null)
            : $.model.selectedThreadId,
      });
    },
    DeleteFailed: ($, { message }) =>
      $.evolve({ deletingId: null, deleteProblem: message }),
    Summarise: ($) => {
      if (
        $.model.summarising ||
        $.model.articleTitle === null ||
        $.model.paragraphs.length === 0 ||
        ($.model.deviceOnly && !$.model.localAvailable)
      ) {
        return $;
      }
      return $.evolve({ summarising: true, summaryProblem: null }).run(
        GenerateSummary.make({
          articleId: $.props.articleId,
          title: $.model.articleTitle,
          paragraphs: $.model.paragraphs,
          expectedSummaryId: $.model.summaryId,
        }),
      );
    },
    Summarised: ($, { summaryId, summaryThesis, summaryGist }) =>
      $.evolve({
        summarising: false,
        summaryProblem: null,
        summaryId,
        summaryThesis,
        summaryGist,
      }),
    SummariseFailed: ($, { message }) =>
      $.evolve({ summarising: false, summaryProblem: message }),
  },
  view: (h, model) => {
    const noun = model.isBook ? "book" : "article";
    const local = !model.deviceOnly || model.localAvailable;
    const canAsk = !model.asking && local && model.draft.trim().length > 0;
    return screen(h).children(
      topBar(h, {
        title: `Ask the ${noun}`,
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      screenScroll(h, { gap: 20 }).children(
        model.loading &&
          model.articleTitle === null &&
          loading(h, "Loading conversations…"),
        model.loadProblem !== null &&
          problem(h, model.loadProblem, { onPress: Message.Load() }),
        !model.loading &&
          model.loadProblem === null &&
          model.articleTitle === null &&
          emptyState(h, {
            symbol: "doc.text",
            title: "This article is no longer in your library.",
          }),
        model.loadProblem === null &&
          model.articleTitle !== null &&
          h.view.style({ gap: 20 }).children(
            h.view.style(cardStyle()).children(
              model.deviceOnly &&
                !model.localAvailable &&
                problem(h, deviceOnlyMessage),
              local &&
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                  })
                  .children(
                    h.input
                      .prop("testID", "article-ask-input")
                      .prop("accessibilityLabel", `Ask about this ${noun}`)
                      .prop("placeholder", `Ask about the whole ${noun}`)
                      .prop("placeholderTextColor", theme.muted)
                      .prop("value", model.draft)
                      .prop("multiline", true)
                      .prop("editable", !model.asking)
                      .prop("returnKeyType", "send")
                      .style({
                        flex: 1,
                        minHeight: 40,
                        maxHeight: 120,
                        paddingVertical: 6,
                        color: theme.ink,
                        fontSize: 17,
                      })
                      .on("input", ({ value }) =>
                        Message.DraftChanged({ text: value }),
                      )
                      .on("submit", () => Message.SubmitAsk()),
                    h.view
                      .style({
                        width: 56,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(
                        model.asking
                          ? Pressable(h, {
                              props: { pressedStyle: { opacity: 0.55 } },
                              onPress: Message.StopAsk(),
                            })
                              .prop("accessible", true)
                              .prop("role", "button")
                              .prop("accessibilityLabel", "Stop")
                              .style({
                                minHeight: 44,
                                paddingHorizontal: 8,
                                justifyContent: "center",
                              })
                              .children(
                                text(h, "Stop", type.subheadline, theme.ink),
                              )
                          : Pressable(h, {
                              props: {
                                disabled: !canAsk,
                                pressedStyle: { opacity: 0.55 },
                              },
                              onPress: Message.SubmitAsk(),
                            })
                              .prop("accessible", true)
                              .prop("role", "button")
                              .prop("accessibilityLabel", "Ask")
                              .style({
                                minHeight: 44,
                                paddingHorizontal: 8,
                                justifyContent: "center",
                              })
                              .children(
                                text(
                                  h,
                                  "Ask",
                                  type.button,
                                  canAsk ? theme.ink : theme.muted,
                                ),
                              ),
                      ),
                  ),
              model.askProblem !== null &&
                problem(
                  h,
                  model.askProblem,
                  model.lastFailedQuestion !== null
                    ? { onPress: Message.RetryAsk() }
                    : undefined,
                ),
            ),
            model.waitingQuestion !== null &&
              h.view.style(cardStyle()).children(
                title(h, model.waitingQuestion, type.rowTitle),
                model.streamingAnswer !== null &&
                  model.streamingAnswer.trim().length > 0
                  ? answerView(h, {
                      id: "article-ask-streaming",
                      text: model.streamingAnswer,
                      lead: false,
                    })
                  : loading(h, `Reading this ${noun}…`),
              ),
            !model.isBook &&
              h.view.style({ gap: 8 }).children(
                title(h, "Summary", {
                  ...type.headline,
                  paddingHorizontal: 16,
                }),
                h.view.style(cardStyle()).children(
                  model.summarising &&
                    model.summaryThesis === null &&
                    model.summaryGist === null
                    ? loading(h, "Reading")
                    : h.view.style({ gap: 12 }).children(
                        model.summaryThesis !== null &&
                          answerView(h, {
                            id: "summary-thesis",
                            text: model.summaryThesis,
                            lead: false,
                          }),
                        model.summaryGist !== null &&
                          answerView(h, {
                            id: "summary-gist",
                            text: model.summaryGist,
                            lead: false,
                          }),
                        model.paragraphs.length > 0 &&
                          local &&
                          textButton(h, {
                            label:
                              model.summaryGist === null ? "Summarise" : "Redo",
                            disabled: model.summarising,
                            onPress: Message.Summarise(),
                          }),
                      ),
                  model.summaryProblem !== null &&
                    problem(h, model.summaryProblem),
                ),
              ),
            model.deleteProblem !== null && problem(h, model.deleteProblem),
            ...model.threads.map((thread) => {
              const expanded = model.selectedThreadId === thread._id;
              const busy = model.followingUpId === thread._id;
              const deleting = model.deletingId === thread._id;
              const canFollowUp =
                !busy &&
                model.followingUpId === null &&
                model.followUpDraft.trim().length > 0;
              const preview = threadPreview(thread);
              return h.view
                .key(thread._id)
                .style(cardStyle())
                .children(
                  h.view
                    .style({
                      flexDirection: "row",
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      gap: 8,
                    })
                    .children(
                      Pressable(h, {
                        props: {
                          disabled: model.followingUpId !== null,
                          pressedStyle: { opacity: 0.6 },
                        },
                        onPress: Message.SelectThread({ threadId: thread._id }),
                      })
                        .prop("accessible", true)
                        .prop("role", "button")
                        .prop("accessibilityLabel", threadTitle(thread))
                        .style({ flex: 1, gap: 6 })
                        .children(
                          title(h, threadTitle(thread), type.rowTitle),
                          thread.selection.trim().length > 0 &&
                            h.view
                              .style({
                                paddingLeft: 10,
                                borderLeftWidth: 2,
                                borderColor: theme.rule,
                              })
                              .children(
                                text(
                                  h,
                                  `“${thread.selection.trim()}”`,
                                  type.footnote,
                                  theme.pencil,
                                ).prop("numberOfLines", expanded ? 4 : 2),
                              ),
                          !expanded &&
                            preview !== "" &&
                            text(
                              h,
                              preview,
                              type.subheadline,
                              theme.muted,
                            ).prop("numberOfLines", 2),
                        ),
                      nativeButtons(h, {
                        id: `thread-menu-${thread._id}`,
                        look: "text",
                        items: [
                          {
                            id: "thread-actions",
                            symbol: "ellipsis",
                            label: "Conversation options",
                            menu: [
                              {
                                items: [
                                  {
                                    id: "toggle",
                                    title: expanded ? "Hide" : "Open",
                                    symbol: expanded
                                      ? "chevron.up"
                                      : "chevron.down",
                                    disabled: model.followingUpId !== null,
                                  },
                                  {
                                    id: "delete",
                                    title: deleting ? "Deleting…" : "Delete",
                                    symbol: "trash",
                                    destructive: true,
                                    disabled:
                                      deleting ||
                                      model.deletingId !== null ||
                                      model.followingUpId !== null,
                                  },
                                ],
                              },
                            ],
                          },
                        ],
                        onSelect: (item) =>
                          Message.ThreadMenu({ threadId: thread._id, item }),
                      }),
                    ),
                  expanded &&
                    h.view.style({ gap: 14 }).children(
                      ...thread.turns.map((turn, index) =>
                        turn.role === "assistant"
                          ? h.view
                              .key(`${thread._id}-turn-${index}`)
                              .style({
                                paddingLeft: 14,
                                borderLeftWidth: 2,
                                borderColor: theme.rule,
                              })
                              .children(
                                answerView(h, {
                                  id: `${thread._id}-turn-${index}`,
                                  text: turn.content,
                                  lead: false,
                                }),
                              )
                          : text(
                              h,
                              turn.content,
                              {
                                fontFamily: serif,
                                fontSize: 17,
                                fontWeight: "600",
                                lineHeight: 24,
                              },
                              theme.ink,
                            ).key(`${thread._id}-turn-${index}`),
                      ),
                      busy &&
                        model.streamingFollowUp !== null &&
                        model.streamingFollowUp.trim().length > 0 &&
                        h.view
                          .style({
                            paddingLeft: 14,
                            borderLeftWidth: 2,
                            borderColor: theme.rule,
                          })
                          .children(
                            answerView(h, {
                              id: `${thread._id}-streaming`,
                              text: model.streamingFollowUp,
                              lead: false,
                            }),
                          ),
                      hairline(h),
                      local &&
                        h.view
                          .style({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 10,
                          })
                          .children(
                            h.input
                              .prop("testID", `followup-${thread._id}`)
                              .prop("accessibilityLabel", "Ask a follow-up")
                              .prop("placeholder", "Ask a follow-up")
                              .prop("placeholderTextColor", theme.muted)
                              .prop("value", model.followUpDraft)
                              .prop("multiline", true)
                              .prop("editable", !busy)
                              .prop("returnKeyType", "send")
                              .style({
                                flex: 1,
                                minHeight: 40,
                                maxHeight: 100,
                                paddingVertical: 6,
                                color: theme.ink,
                                fontSize: 17,
                              })
                              .on("input", ({ value }) =>
                                Message.FollowUpChanged({ text: value }),
                              )
                              .on("submit", () =>
                                Message.SubmitFollowUp({
                                  threadId: thread._id,
                                }),
                              ),
                            h.view
                              .style({
                                width: 48,
                                alignItems: "center",
                                justifyContent: "center",
                              })
                              .children(
                                busy
                                  ? Pressable(h, {
                                      props: {
                                        pressedStyle: { opacity: 0.55 },
                                      },
                                      onPress: Message.StopFollowUp({
                                        threadId: thread._id,
                                      }),
                                    })
                                      .prop("accessible", true)
                                      .prop("role", "button")
                                      .prop(
                                        "accessibilityLabel",
                                        "Stop follow-up",
                                      )
                                      .style({
                                        minHeight: 44,
                                        paddingHorizontal: 6,
                                        justifyContent: "center",
                                      })
                                      .children(
                                        text(
                                          h,
                                          "Stop",
                                          type.subheadline,
                                          theme.ink,
                                        ),
                                      )
                                  : Pressable(h, {
                                      props: {
                                        disabled: !canFollowUp,
                                        pressedStyle: { opacity: 0.55 },
                                      },
                                      onPress: Message.SubmitFollowUp({
                                        threadId: thread._id,
                                      }),
                                    })
                                      .prop("accessible", true)
                                      .prop("role", "button")
                                      .prop(
                                        "accessibilityLabel",
                                        "Ask follow-up",
                                      )
                                      .style({
                                        minHeight: 44,
                                        paddingHorizontal: 8,
                                        justifyContent: "center",
                                      })
                                      .children(
                                        text(
                                          h,
                                          "Ask",
                                          type.button,
                                          canFollowUp ? theme.ink : theme.muted,
                                        ),
                                      ),
                              ),
                          ),
                      model.followUpProblem !== null &&
                        problem(h, model.followUpProblem),
                    ),
                );
            }),
          ),
      ),
    );
  },
});

export const ArticleAskScreen = Component.provide(
  ArticleAskView,
  Layer.mergeAll(
    LoadArticleAsk.layer,
    AskArticle.layer,
    FollowUpThread.layer,
    DeleteThread.layer,
    GenerateSummary.layer,
  ),
);
