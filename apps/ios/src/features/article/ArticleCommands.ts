import { Linking } from "@effect/ui-native/kit";
import { Effect, Schema, SubscriptionRef } from "effect";
import { Command } from "effect/ui";
import { AccountApi, type AccountApiError } from "../../account/AccountApi";
import { ReadingAppearance } from "../../reader/appearance/ReadingAppearance";
import { ReadingAppearanceSession } from "../../reader/appearance/ReadingAppearanceSession";
import { articleBlocks } from "./ArticleContent";
import { ArticleNote, Change, Mark } from "./ArticleData";
import { Message } from "./ArticleMessage";

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

const Bootstrap = Schema.NullOr(
  Schema.Struct({
    article: Schema.NullOr(
      Schema.Struct({
        title: Schema.String,
        url: optionalText,
        author: optionalText,
        content: optionalText,
        contentHtml: optionalText,
        finishedAt: Schema.optionalKey(Schema.Finite),
        bookUnitCount: Schema.optionalKey(Schema.Finite),
      }),
    ),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Finite),
    unitTitle: Schema.NullOr(Schema.String),
  }),
);

export function uuid() {
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );
}

export class LoadArticle extends Command.Service<LoadArticle>()(
  "Article.load",
  {
    args: {
      articleId: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
    },
    success: Message.cases.Answered,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, unitIndex }) =>
          Effect.gen(function* () {
            const status = yield* api.start;
            if (status !== "signed_in")
              return Message.Answered({
                outcome: { _tag: "Unavailable", status },
              });
            const source = yield* api.query(
              "readerBootstrap:get",
              { articleId, unitIndex: unitIndex ?? undefined },
              Bootstrap,
            );
            const article = source?.article;
            if (!source || !article)
              return Message.Answered({ outcome: { _tag: "Missing" } });
            const unit = source.unitIndex;
            const extras = yield* Effect.all(
              {
                loved: api.query(
                  "lovedArticles:isLoved",
                  { articleId },
                  Schema.Boolean,
                ),
                marks: api.query(
                  "highlights:listByArticle",
                  { articleId, unitIndex: unit ?? undefined },
                  Schema.Array(Mark),
                ),
                notes: api.query(
                  "userNotes:listByArticle",
                  { articleId, unitIndex: unit ?? undefined },
                  Schema.Array(ArticleNote),
                ),
                place: source.isBook
                  ? api
                      .query(
                        "readerBootstrap:progress",
                        { articleId },
                        Schema.NullOr(
                          Schema.Struct({
                            unit: Schema.Finite,
                            scroll: Schema.Finite,
                            paragraph: Schema.optionalKey(Schema.Finite),
                          }),
                        ),
                      )
                      .pipe(
                        Effect.map((book) =>
                          book && book.unit === unit
                            ? {
                                percent: book.scroll,
                                paragraphIndex: book.paragraph,
                              }
                            : null,
                        ),
                      )
                  : api.query(
                      "readingActivity:furthestPlace",
                      { articleId },
                      Schema.NullOr(
                        Schema.Struct({
                          percent: Schema.Finite,
                          paragraphIndex: Schema.optionalKey(Schema.Finite),
                        }),
                      ),
                    ),
              },
              { concurrency: "unbounded" },
            );
            return Message.Answered({
              outcome: {
                _tag: "Loaded",
                article: {
                  title: article.title,
                  author: article.author ?? null,
                  blocks: articleBlocks(
                    article.contentHtml ?? undefined,
                    article.content ?? undefined,
                    article.url ?? "",
                  ),
                  unitIndex: source.isBook ? unit : null,
                  unitCount: article.bookUnitCount ?? 0,
                  unitTitle: source.unitTitle,
                  finished: article.finishedAt !== undefined,
                  loved: extras.loved,
                  marks: extras.marks,
                  notes: extras.notes,
                  resumeAt: extras.place?.paragraphIndex ?? 0,
                  percent: extras.place?.percent ?? 0,
                  visitId: uuid(),
                  startedAt: Date.now(),
                },
              },
            });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(
                Message.Answered({
                  outcome: { _tag: "Failed", message },
                }),
              ),
            ),
          ),
    ),
  );
}

const Anything = Schema.Unknown;

const Visit = Schema.Struct({
  articleId: Schema.String,
  visitId: Schema.String,
  startedAt: Schema.Finite,
});

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const checkpoint = (
  visit: typeof Visit.Type,
  activeMs: number,
  percent: number,
  paragraphIndex: number,
) => {
  const now = Math.max(Date.now(), visit.startedAt);
  const active = Math.min(Math.round(activeMs), now - visit.startedAt);
  const started = new Date(visit.startedAt);
  const two = (value: number) => String(value).padStart(2, "0");
  return {
    articleId: visit.articleId,
    visitId: visit.visitId,
    day: `${started.getFullYear()}-${two(started.getMonth() + 1)}-${two(started.getDate())}`,
    startedAt: visit.startedAt,
    updatedAt: now,
    activeTimeMs: active,
    visibleTimeMs: now - visit.startedAt,
    timeSpentMs: now - visit.startedAt,
    maxScrollPercent: percent,
    paragraphIndex,
    annotationsOpened: [],
  };
};

export class ChangeArticle extends Command.Service<ChangeArticle>()(
  "Article.change",
  {
    args: {
      visit: Visit,
      unitIndex: Schema.NullOr(Schema.Finite),
      percent: Schema.Finite,
      paragraphIndex: Schema.Finite,
      activeMs: Schema.Finite,
      change: Change,
    },
    success: Message.cases.Changed,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ visit, unitIndex, percent, paragraphIndex, activeMs, change }) => {
          const { articleId } = visit;
          const unit = unitIndex ?? undefined;
          const write = (path: string, args: Parameters<typeof api.query>[1]) =>
            api.mutation(path, args, Anything);
          const marks = api.query(
            "highlights:listByArticle",
            { articleId, unitIndex: unit },
            Schema.Array(Mark),
          );
          const notes = api.query(
            "userNotes:listByArticle",
            { articleId, unitIndex: unit },
            Schema.Array(ArticleNote),
          );
          const act = ((): Effect.Effect<unknown, AccountApiError> => {
            switch (change._tag) {
              case "Highlight":
                return write("highlights:create", {
                  articleId,
                  kind: "highlight",
                  text: change.text,
                  paragraphIndex: change.paragraphIndex,
                  occurrence: 0,
                  clientKey: uuid(),
                  unitIndex: unit,
                });
              case "Clear":
                return Effect.forEach(change.highlightIds, (highlightId) =>
                  write("highlights:remove", { highlightId }),
                );
              case "Note":
                return write("userNotes:create", {
                  articleId,
                  selectedText: change.selectedText,
                  content: `<p>${escapeHtml(change.words).replace(/\n/g, "<br>")}</p>`,
                  contentPlain: change.words,
                  clientKey: change.clientKey,
                  unitIndex: unit,
                });
              case "Love":
                return write(
                  change.loved ? "lovedArticles:love" : "lovedArticles:unlove",
                  { articleId },
                );
              case "Finish":
                return write("readingActivity:checkpoint", {
                  ...checkpoint(visit, activeMs, percent, paragraphIndex),
                  finished: true,
                });
              case "Archive":
                return write("articles:archive", { articleId });
              case "Restore":
                return write("articles:restore", { articleId });
            }
          })();
          return act.pipe(
            Effect.andThen(
              Effect.all({
                marks:
                  change._tag === "Highlight" || change._tag === "Clear"
                    ? marks.pipe(Effect.orElseSucceed(() => null))
                    : Effect.succeed(null),
                notes:
                  change._tag === "Note"
                    ? notes.pipe(Effect.orElseSucceed(() => null))
                    : Effect.succeed(null),
              }),
            ),
            Effect.match({
              onSuccess: (fresh) =>
                Message.Changed({
                  result: { change, problem: null, ...fresh },
                }),
              onFailure: ({ message }) =>
                Message.Changed({
                  result: {
                    change,
                    problem: message,
                    marks: null,
                    notes: null,
                  },
                }),
            }),
          );
        },
    ),
  );
}

export class ReloadMarks extends Command.Service<ReloadMarks>()(
  "Article.reloadMarks",
  {
    args: {
      articleId: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
    },
    success: Message.cases.Reloaded,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(AccountApi, (api) => ({ articleId, unitIndex }) => {
      const args = { articleId, unitIndex: unitIndex ?? undefined };
      return Effect.all(
        {
          marks: api
            .query("highlights:listByArticle", args, Schema.Array(Mark))
            .pipe(Effect.orElseSucceed(() => null)),
          notes: api
            .query("userNotes:listByArticle", args, Schema.Array(ArticleNote))
            .pipe(Effect.orElseSucceed(() => null)),
        },
        { concurrency: "unbounded" },
      ).pipe(Effect.map((fresh) => Message.Reloaded({ unitIndex, ...fresh })));
    }),
  );
}

export class SavePlace extends Command.Service<SavePlace>()("Article.save", {
  args: {
    visit: Visit,
    unitIndex: Schema.NullOr(Schema.Finite),
    percent: Schema.Finite,
    paragraphIndex: Schema.Finite,
    activeMs: Schema.Finite,
  },
  success: Message.cases.Saved,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ visit, unitIndex, percent, paragraphIndex, activeMs }) =>
          (unitIndex === null
            ? api.mutation(
                "readingActivity:checkpoint",
                checkpoint(visit, activeMs, percent, paragraphIndex),
                Anything,
              )
            : api.mutation(
                "books:recordProgress",
                {
                  articleId: visit.articleId,
                  unitIndex,
                  scrollPercent: percent,
                  paragraphIndex,
                },
                Anything,
              )
          ).pipe(
            Effect.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
    ),
  );
}

export const KeepAppearance = Command.make(
  "Article.keepAppearance",
  { args: { appearance: ReadingAppearance } },
  ({ appearance }) =>
    ReadingAppearanceSession.pipe(
      Effect.flatMap((ref) => SubscriptionRef.set(ref, appearance)),
    ),
);

export const OpenLink = (url: string) =>
  Linking.Open.make({ url }).pipe(Command.asNoop);
