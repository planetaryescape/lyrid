import { Native } from "@effect/ui-native";
import { Alert, Keyboard } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { firstText } from "../../firstText";
import { AccountApi } from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import {
  alert,
  body,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  scrollBody,
  section,
} from "../kit";
import {
  clipText,
  postSiteEndpoint,
  splitParagraphs,
} from "../ask/AskTransport";

const Turn = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String,
});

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
  },
  LoadFailed: { message: Schema.String },
  DraftChanged: { text: Schema.String },
  SubmitAsk: {},
  Asked: {
    thread: SavedThread,
    saveProblem: Schema.NullOr(Schema.String),
  },
  AskFailed: { question: Schema.String, message: Schema.String },
  RetryAsk: {},
  SelectThread: { threadId: Schema.String },
  FollowUpChanged: { text: Schema.String },
  SubmitFollowUp: { threadId: Schema.String },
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
  RequestDeleteThread: { threadId: Schema.String },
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

class LoadArticleAsk extends Command.Service<LoadArticleAsk>()(
  "ArticleAsk.load",
  {
    args: { articleId: Schema.String },
    success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }: { readonly articleId: string }) =>
          Effect.gen(function* () {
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
              });
            }
            const isBook = article.bookUnitCount !== undefined;
            let unitIndex: number | null = null;
            let content = article.content ?? "";
            if (isBook && !content) {
              const book = yield* api
                .query("books:get", { articleId }, Schema.NullOr(BookInfo))
                .pipe(Effect.orElseSucceed(() => null));
              unitIndex = book?.nextUnit ?? 0;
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
  success: Schema.Union([Message.cases.Asked, Message.cases.AskFailed]),
  mode: "switch",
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
        Effect.gen(function* () {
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
          const reply = yield* postSiteEndpoint("/api/companion", payload);
          const turns: Array<typeof Turn.Type> = [
            { role: "assistant", content: reply.text },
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
                ...(reply.model !== null ? { model: reply.model } : {}),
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
            thread: {
              _id: saved.id,
              mode: "article",
              selection: "",
              question,
              ...(unitIndex !== null ? { unitIndex } : {}),
              turns,
              ...(reply.model !== null ? { model: reply.model } : {}),
              answerId,
              updatedAt: Date.now(),
            },
            saveProblem: saved.saveProblem,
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
      Message.cases.FollowedUp,
      Message.cases.FollowUpFailed,
    ]),
    mode: "switch",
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
      }) =>
        Effect.gen(function* () {
          const nextHistory: Array<typeof Turn.Type> = [
            ...thread.turns,
            { role: "user", content: question },
          ];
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
          const reply = yield* postSiteEndpoint("/api/companion", payload);
          const updatedTurns: Array<typeof Turn.Type> = [
            ...nextHistory,
            { role: "assistant", content: reply.text },
          ];
          const saveProblem = yield* api
            .mutation(
              "companionThreads:updateTurns",
              {
                threadId: thread._id,
                turns: updatedTurns,
                ...(reply.model !== null ? { model: reply.model } : {}),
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
            model: reply.model,
            saveProblem,
          });
        }).pipe(
          Effect.provideService(AccountSessionHost, host),
          Effect.catch((error) =>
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
          title,
          paragraphs,
          expectedSummaryId,
        }: {
          readonly articleId: string;
          readonly title: string;
          readonly paragraphs: ReadonlyArray<string>;
          readonly expectedSummaryId: string | null;
        }) =>
          Effect.gen(function* () {
            yield* api.action(
              "actions/summarize:generate",
              {
                articleId,
                title,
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

const ArticleAskView = Native.component({
  name: "ArticleAskView",
  props: Schema.Struct({ articleId: Schema.String, canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loadProblem: Schema.NullOr(Schema.String),
    articleTitle: Schema.NullOr(Schema.String),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Finite),
    paragraphs: Schema.Array(Schema.String),
    threads: Schema.Array(SavedThread),
    selectedThreadId: Schema.NullOr(Schema.String),
    draft: Schema.String,
    asking: Schema.Boolean,
    waitingQuestion: Schema.NullOr(Schema.String),
    askProblem: Schema.NullOr(Schema.String),
    lastFailedQuestion: Schema.NullOr(Schema.String),
    followUpDraft: Schema.String,
    followingUpId: Schema.NullOr(Schema.String),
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
      loadProblem: null,
      articleTitle: null,
      isBook: false,
      unitIndex: null,
      paragraphs: [],
      threads: [],
      selectedThreadId: null,
      draft: "",
      asking: false,
      waitingQuestion: null,
      askProblem: null,
      lastFailedQuestion: null,
      followUpDraft: "",
      followingUpId: null,
      followUpProblem: null,
      deletingId: null,
      deleteProblem: null,
      summaryId: null,
      summaryThesis: null,
      summaryGist: null,
      summarising: false,
      summaryProblem: null,
      nextAnswer: 1,
    }).run(LoadArticleAsk.make({ articleId: $.props.articleId })),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Load: ($) =>
      $.model.loading
        ? $
        : $.evolve({ loading: true, loadProblem: null }).run(
            LoadArticleAsk.make({ articleId: $.props.articleId }),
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
      },
    ) =>
      $.evolve({
        loading: false,
        loadProblem: null,
        articleTitle,
        isBook,
        unitIndex,
        paragraphs,
        threads,
        selectedThreadId: threads[0]?._id ?? null,
        summaryId,
        summaryThesis,
        summaryGist,
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({ loading: false, loadProblem: message }),
    DraftChanged: ($, { text }) => $.evolve({ draft: text }),
    SubmitAsk: ($) => {
      if ($.model.asking || $.model.articleTitle === null) return $;
      const question = clipText($.model.draft.trim(), 2000);
      if (!question) return $;
      const answerId = `ios-${$.props.articleId}-${Date.now()}-${$.model.nextAnswer}`;
      return $.evolve({
        draft: "",
        asking: true,
        waitingQuestion: question,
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
    Asked: ($, { thread, saveProblem }) =>
      $.evolve({
        asking: false,
        waitingQuestion: null,
        askProblem: saveProblem,
        lastFailedQuestion: null,
        threads: [thread, ...$.model.threads],
        selectedThreadId: thread._id,
        followUpDraft: "",
        followUpProblem: null,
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
      if ($.model.asking || $.model.articleTitle === null) return $;
      const question = clipText(
        firstText($.model.draft.trim(), $.model.lastFailedQuestion).trim(),
        2000,
      );
      if (!question) return $;
      const answerId = `ios-${$.props.articleId}-${Date.now()}-${$.model.nextAnswer}`;
      return $.evolve({
        draft: "",
        asking: true,
        waitingQuestion: question,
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
    FollowUpChanged: ($, { text }) => $.evolve({ followUpDraft: text }),
    SubmitFollowUp: ($, { threadId }) => {
      if ($.model.followingUpId !== null || $.model.articleTitle === null) {
        return $;
      }
      const thread = $.model.threads.find((item) => item._id === threadId);
      if (!thread) return $;
      const question = clipText($.model.followUpDraft.trim(), 2000);
      if (!question) return $;
      return $.evolve({
        followUpDraft: "",
        followingUpId: threadId,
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
    FollowedUp: ($, { threadId, turns, model, saveProblem }) =>
      $.evolve({
        followingUpId: null,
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
        followUpProblem: message,
        followUpDraft:
          $.model.followUpDraft.trim().length > 0
            ? $.model.followUpDraft
            : question,
      }),
    RequestDeleteThread: ($, { threadId }) => {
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
    },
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
        $.model.paragraphs.length === 0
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
    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, `Ask the ${noun}`),
        model.articleTitle !== null && caption(h, model.articleTitle),
        model.loading && caption(h, "Loading conversations..."),
        model.loadProblem !== null &&
          h.view
            .style({ gap: 8 })
            .children(
              alert(h, model.loadProblem),
              button(h, "Try again", Message.Load()),
            ),
        !model.loading &&
          model.loadProblem === null &&
          model.articleTitle === null &&
          caption(h, "This article is no longer in your library."),
        !model.loading &&
          model.loadProblem === null &&
          model.articleTitle !== null &&
          h.view.style({ gap: 20 }).children(
            h.view.style({ gap: 10 }).children(
              h.input
                .prop("testID", "article-ask-input")
                .prop("accessibilityLabel", `Ask about this ${noun}`)
                .prop("placeholder", `Ask about the whole ${noun}`)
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
              button(
                h,
                model.asking ? "Asking..." : "Ask",
                Message.SubmitAsk(),
                {
                  primary: true,
                  disabled: model.asking || model.draft.trim().length === 0,
                },
              ),
              model.waitingQuestion !== null &&
                h.view
                  .style({ gap: 6 })
                  .children(
                    section(h, model.waitingQuestion),
                    caption(h, `Reading this ${noun}...`),
                  ),
              model.askProblem !== null &&
                h.view
                  .style({ gap: 8 })
                  .children(
                    alert(h, model.askProblem),
                    model.lastFailedQuestion !== null &&
                      button(h, "Try again", Message.RetryAsk()),
                  ),
            ),
            !model.isBook &&
              h.view
                .style({
                  gap: 10,
                  paddingTop: 14,
                  borderTopWidth: 1,
                  borderColor: colors.line,
                })
                .children(
                  section(h, "Summary"),
                  model.summarising && caption(h, "Reading..."),
                  model.summaryThesis !== null && body(h, model.summaryThesis),
                  model.summaryGist !== null && body(h, model.summaryGist),
                  model.summaryProblem !== null &&
                    alert(h, model.summaryProblem),
                  !model.summarising &&
                    model.paragraphs.length > 0 &&
                    button(
                      h,
                      model.summaryGist === null ? "Summarise" : "Redo summary",
                      Message.Summarise(),
                    ),
                ),
            h.view
              .style({
                gap: 14,
                paddingTop: 14,
                borderTopWidth: 1,
                borderColor: colors.line,
              })
              .children(
                section(h, "Saved conversations"),
                model.deleteProblem !== null && alert(h, model.deleteProblem),
                model.threads.length === 0 &&
                  caption(
                    h,
                    `No saved conversations yet. Ask a question about this ${noun} above.`,
                  ),
                ...model.threads.map((thread) => {
                  const expanded = model.selectedThreadId === thread._id;
                  const busy = model.followingUpId === thread._id;
                  const deleting = model.deletingId === thread._id;
                  return h.view
                    .key(thread._id)
                    .style({
                      gap: 12,
                      paddingTop: 14,
                      borderTopWidth: 1,
                      borderColor: colors.line,
                    })
                    .children(
                      h.view
                        .style({
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                        })
                        .children(
                          h.view
                            .style({ flex: 1, gap: 4 })
                            .children(
                              section(h, threadTitle(thread)),
                              thread.selection.trim().length > 0 &&
                                caption(h, `"${thread.selection.trim()}"`),
                            ),
                          button(
                            h,
                            expanded ? "Hide" : "Open",
                            Message.SelectThread({ threadId: thread._id }),
                            { disabled: model.followingUpId !== null },
                          ),
                        ),
                      expanded &&
                        h.view.style({ gap: 12 }).children(
                          ...thread.turns.map((turn, index) =>
                            h.view
                              .key(`${thread._id}-turn-${index}`)
                              .style(
                                turn.role === "assistant"
                                  ? {
                                      paddingLeft: 14,
                                      borderLeftWidth: 2,
                                      borderColor: colors.line,
                                      gap: 4,
                                    }
                                  : { gap: 4 },
                              )
                              .children(
                                caption(
                                  h,
                                  turn.role === "assistant"
                                    ? "Answer"
                                    : "Follow-up",
                                ),
                                body(h, turn.content),
                              ),
                          ),
                          h.input
                            .prop("testID", `followup-${thread._id}`)
                            .prop("accessibilityLabel", "Ask a follow-up")
                            .prop("placeholder", "Ask a follow-up")
                            .prop("placeholderTextColor", colors.soft)
                            .prop("value", model.followUpDraft)
                            .prop("multiline", true)
                            .prop("editable", !busy)
                            .style({
                              ...inputStyle,
                              minHeight: 56,
                              textAlignVertical: "top",
                            })
                            .on("input", ({ value }) =>
                              Message.FollowUpChanged({ text: value }),
                            ),
                          model.followUpProblem !== null &&
                            alert(h, model.followUpProblem),
                          h.view
                            .style({
                              flexDirection: "row",
                              gap: 12,
                              flexWrap: "wrap",
                            })
                            .children(
                              button(
                                h,
                                busy ? "Sending..." : "Ask follow-up",
                                Message.SubmitFollowUp({
                                  threadId: thread._id,
                                }),
                                {
                                  primary: true,
                                  disabled:
                                    busy ||
                                    model.followingUpId !== null ||
                                    model.followUpDraft.trim().length === 0,
                                },
                              ),
                              button(
                                h,
                                deleting ? "Deleting..." : "Delete",
                                Message.RequestDeleteThread({
                                  threadId: thread._id,
                                }),
                                {
                                  danger: true,
                                  disabled:
                                    deleting ||
                                    model.deletingId !== null ||
                                    model.followingUpId !== null,
                                },
                              ),
                            ),
                        ),
                    );
                }),
              ),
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
