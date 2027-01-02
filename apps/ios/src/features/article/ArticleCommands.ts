import { Native } from "@effect/ui-native";
import { Linking, Share } from "@effect/ui-native/kit";
import { Effect, Schema, Record } from "effect";
import { Command } from "effect/ui";
import { AccountApi, type AccountApiError } from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import { Downloads } from "../../downloads/Downloads";
import {
  AnswerDepth,
  AnswerLength,
  AnswerLevel,
  AnswerWeb,
} from "../../reader/appearance/ReadingAppearance";
import { loadAppearance } from "../../reader/appearance/ReadingAppearanceSession";
import { clipText, postSiteEndpoint } from "../ask/AskTransport";
import { articleBlocks } from "./ArticleContent";
import {
  Answer,
  ArticleNote,
  Change,
  Chapter,
  LoadedArticle,
  Mark,
  Remark,
  Thread,
} from "./ArticleData";
import { Message } from "./ArticleMessage";
import { sourceName } from "./ArticlePlace";
import { Bootstrap, uuid } from "./ArticleSource";
import {
  cancelQueuedLocal,
  enqueueOperations,
  flushAccountWrites,
  isQueuedMarkId,
  queuedMarkId,
  queuedNoteId,
  queuedOperations,
  recolorQueuedMark,
  resolveQueuedMark,
  type QueuedOperation,
} from "../../sync/AccountWriteQueue";

const splitDrafts = (
  kept: Readonly<Record<string, { words: string; clientKey: string }>>,
) => ({
  drafts: Record.map(kept, (draft) => draft.words),
  noteKeys: Record.map(kept, (draft) => draft.clientKey),
});

const failedLoad = (message: string) =>
  Message.Answered({ outcome: { _tag: "Failed", message } });

const applyQueued = (
  article: LoadedArticle,
  operations: ReadonlyArray<QueuedOperation>,
  scope: { readonly articleId: string; readonly unitIndex: number | null },
): LoadedArticle => {
  let marks = [...article.marks];
  let notes = [...article.notes];
  let loved = article.loved;
  let saved = article.saved;
  let finished = article.finished;
  for (const operation of operations) {
    let related = false;
    if ("scope" in operation) {
      related =
        operation.scope.articleId === scope.articleId &&
        operation.scope.unitIndex === scope.unitIndex;
    } else if (operation._tag === "Love" || operation._tag === "Save") {
      related = operation.articleId === scope.articleId;
    } else if (operation._tag === "Lifecycle") {
      related =
        operation.articleId === scope.articleId &&
        operation.unitIndex === scope.unitIndex;
    }
    if (!related) continue;
    switch (operation._tag) {
      case "MarkCreate":
        if (!marks.some((mark) => mark._id === operation.localId)) {
          marks = [
            ...marks,
            {
              _id: operation.localId,
              text: operation.passage.text,
              kind: operation.kind,
              paragraphIndex: operation.passage.paragraphIndex,
              occurrence: operation.passage.occurrence ?? 0,
              ...(operation.color === undefined
                ? {}
                : { color: operation.color }),
            },
          ];
        }
        break;
      case "HighlightRemove":
        marks = marks.filter((mark) => mark._id !== operation.highlightId);
        break;
      case "HighlightColor":
        marks = marks.map((mark) =>
          mark._id === operation.highlightId
            ? { ...mark, color: operation.color }
            : mark,
        );
        break;
      case "NoteCreate":
        if (operation.paragraphIndex !== undefined) {
          const note: ArticleNote = {
            _id: operation.localId,
            selectedText: operation.input.selectedText,
            contentPlain: operation.input.contentPlain,
            paragraphIndex: operation.paragraphIndex,
          };
          notes = [...notes.filter((held) => held._id !== note._id), note];
        }
        break;
      case "Love":
        loved = operation.loved;
        break;
      case "Save":
        saved = operation.saved;
        break;
      case "Lifecycle":
        finished = operation.finished;
        break;
      case "NoteUpdate":
      case "NoteRemove":
      case "ThreadRemove":
      case "Reflection":
      case "Impression":
        break;
    }
  }
  return { ...article, marks, notes, loved, saved, finished };
};

const downloadedArticle = (
  downloads: Downloads["Service"],
  api: typeof AccountApi.Service,
  articleId: string,
  unitIndex: number | null,
) =>
  Effect.gen(function* () {
    const found = yield* downloads.read(articleId, unitIndex);
    if (found._tag === "Locked")
      return Message.Answered({ outcome: { _tag: "Locked" } });
    if (found._tag === "None")
      return Message.Answered({
        outcome: { _tag: "Unavailable", status: "offline" },
      });
    const { copy } = found;
    const pending = yield* queuedOperations(api);
    const article: LoadedArticle = {
      title: copy.title,
      author: copy.author ?? null,
      url: null,
      source: copy.author ?? null,
      minutes: null,
      chapters: [],
      saved: false,
      remarks: [],
      blocks: copy.paragraphs.map((text, index) => ({
        kind: "text" as const,
        index,
        text,
        look: copy.looks[String(index)] ?? {
          block: { _tag: "body" as const },
          spans: [],
          before: [],
          after: [],
        },
      })),
      unitIndex: found.unitIndex,
      unitKey: null,
      unitCount: found.unitCount,
      unitTitle: copy.unitTitle ?? null,
      finished: false,
      loved: false,
      marks: [],
      notes: [],
      threads: [],
      resumeAt: 0,
      percent: 0,
      visitId: uuid(),
      startedAt: Date.now(),
      offline: true,
      scripture: false,
    };
    return Message.Answered({
      outcome: {
        _tag: "Loaded",
        article: applyQueued(article, pending, {
          articleId,
          unitIndex: found.unitIndex,
        }),
        downloaded: true,
        ...splitDrafts(yield* downloads.drafts(articleId)),
      },
    });
  }).pipe(Effect.catch(({ message }) => Effect.succeed(failedLoad(message))));

export class UnlockDownloads extends Command.Service<UnlockDownloads>()(
  "Article.unlock",
  {
    success: Schema.Union([Message.cases.Retry, Message.cases.Answered]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) => () =>
        downloads.unlock.pipe(
          Effect.match({
            onSuccess: () => Message.Retry(),
            onFailure: ({ message }) => failedLoad(message),
          }),
        ),
    ),
  );
}

export class KeepDownload extends Command.Service<KeepDownload>()(
  "Article.download",
  {
    args: { articleId: Schema.String, keep: Schema.Boolean },
    success: Message.cases.Downloaded,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) =>
        ({ articleId, keep }) =>
          (keep ? downloads.keep(articleId) : downloads.remove(articleId)).pipe(
            Effect.match({
              onSuccess: () => Message.Downloaded({ keep, problem: null }),
              onFailure: ({ message }) =>
                Message.Downloaded({ keep, problem: message }),
            }),
          ),
    ),
  );
}

export class KeepDraft extends Command.Service<KeepDraft>()("Article.draft", {
  args: {
    articleId: Schema.String,
    unitIndex: Schema.NullOr(Schema.Finite),
    paragraphIndex: Schema.Finite,
    words: Schema.String,
    clientKey: Schema.String,
  },
  success: Message.cases.DraftKept,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) =>
        ({ words, clientKey, ...place }) =>
          downloads.keepDraft(place, words, clientKey).pipe(
            Effect.match({
              onSuccess: () => Message.DraftKept({ ok: true }),
              onFailure: () => Message.DraftKept({ ok: false }),
            }),
          ),
    ),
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
      Effect.all([AccountApi, Downloads]),
      ([api, downloads]) =>
        ({ articleId, unitIndex }) => {
          const fromDevice = downloadedArticle(
            downloads,
            api,
            articleId,
            unitIndex,
          );
          return Effect.gen(function* () {
            const status = yield* api.start;
            if (status === "offline") return yield* fromDevice;
            if (status !== "signed_in")
              return Message.Answered({
                outcome: { _tag: "Unavailable", status },
              });
            yield* flushAccountWrites(api);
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
                threads: api
                  .query(
                    "companionThreads:listByArticle",
                    { articleId, unitIndex: unit ?? undefined },
                    Schema.Array(Thread),
                  )
                  .pipe(Effect.orElseSucceed(() => [])),
                saved: api
                  .query("savedArticles:isSaved", { articleId }, Schema.Boolean)
                  .pipe(Effect.orElseSucceed(() => false)),
                remarks: api
                  .query(
                    "annotations:listByArticle",
                    { articleId, unitIndex: unit ?? undefined },
                    Schema.Array(Remark),
                  )
                  .pipe(Effect.orElseSucceed(() => [])),
                chapters: source.isBook
                  ? api
                      .query(
                        "books:get",
                        { articleId },
                        Schema.NullOr(
                          Schema.Struct({ outline: Schema.Array(Chapter) }),
                        ),
                      )
                      .pipe(
                        Effect.map((book) => book?.outline ?? []),
                        Effect.orElseSucceed(() => []),
                      )
                  : Effect.succeed([]),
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
            const pending = yield* queuedOperations(api);
            const loaded: LoadedArticle = {
              title: article.title,
              author: article.author ?? null,
              url: article.url ?? null,
              source: sourceName(source.feed?.title, article.url ?? null),
              minutes: article.estimatedReadMinutes ?? null,
              chapters: extras.chapters,
              saved: extras.saved,
              remarks: extras.remarks,
              blocks: articleBlocks(
                article.contentHtml ?? undefined,
                article.content ?? undefined,
                article.url ?? "",
              ),
              unitIndex: source.isBook ? unit : null,
              unitKey: source.unitKey ?? null,
              unitCount: article.bookUnitCount ?? 0,
              unitTitle: source.unitTitle,
              finished: article.finishedAt !== undefined,
              loved: extras.loved,
              marks: extras.marks,
              notes: extras.notes,
              threads: extras.threads,
              resumeAt: extras.place?.paragraphIndex ?? 0,
              percent: extras.place?.percent ?? 0,
              visitId: uuid(),
              startedAt: Date.now(),
              offline: false,
              scripture: article.bible !== undefined && article.bible !== null,
            };
            return Message.Answered({
              outcome: {
                _tag: "Loaded",
                article: applyQueued(loaded, pending, {
                  articleId,
                  unitIndex: source.isBook ? unit : null,
                }),
                downloaded: yield* downloads.read(articleId, unit).pipe(
                  Effect.map((found) => found._tag === "Copy"),
                  Effect.orElseSucceed(() => false),
                ),
                ...splitDrafts(
                  yield* downloads
                    .drafts(articleId)
                    .pipe(Effect.orElseSucceed(() => ({}))),
                ),
              },
            });
          }).pipe(
            Effect.catch((error) =>
              error._tag === "Account.ApiError" && error.reason === "offline"
                ? fromDevice
                : Effect.succeed(failedLoad(error.message)),
            ),
          );
        },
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

const offlineChange = (
  api: typeof AccountApi.Service,
  input: {
    readonly visit: typeof Visit.Type;
    readonly unitIndex: number | null;
    readonly percent: number;
    readonly paragraphIndex: number;
    readonly activeMs: number;
    readonly change: Change;
  },
) =>
  Effect.gen(function* () {
    const { visit, unitIndex, percent, paragraphIndex, activeMs, change } =
      input;
    const { articleId } = visit;
    const unit = unitIndex ?? undefined;
    const scope = { articleId, unitIndex };
    const operations: Array<QueuedOperation> = [];
    switch (change._tag) {
      case "Mark": {
        const localMarks: Array<Mark> = [];
        for (const passage of change.passages) {
          const clientKey = uuid();
          const localId = queuedMarkId(clientKey);
          operations.push({
            _tag: "MarkCreate",
            id: `mark:${clientKey}`,
            scope,
            localId,
            clientKey,
            kind: change.kind,
            ...(change.color === undefined ? {} : { color: change.color }),
            passage,
          });
          localMarks.push({
            _id: localId,
            text: passage.text,
            kind: change.kind,
            paragraphIndex: passage.paragraphIndex,
            occurrence: passage.occurrence ?? 0,
            ...(change.color === undefined ? {} : { color: change.color }),
          });
        }
        const queued = yield* enqueueOperations(api, operations);
        return queued ? { queued, localMarks } : { queued };
      }
      case "Clear": {
        const remoteIds: Array<string> = [];
        let cancelled = false;
        for (const id of change.highlightIds) {
          if (!isQueuedMarkId(id)) {
            remoteIds.push(id);
            continue;
          }
          const remote = yield* resolveQueuedMark(api, id);
          if (remote === null) {
            {
              const removed = yield* cancelQueuedLocal(api, "mark", id);
              cancelled ||= removed;
            }
          } else {
            remoteIds.push(remote);
          }
        }
        const removes = [...new Set(remoteIds)].map(
          (highlightId): QueuedOperation => ({
            _tag: "HighlightRemove",
            id: `remove:${highlightId}`,
            scope,
            highlightId,
          }),
        );
        const queued = (yield* enqueueOperations(api, removes)) || cancelled;
        return { queued };
      }
      case "Recolor": {
        const remoteIds: Array<string> = [];
        let updated = false;
        for (const id of change.highlightIds) {
          if (!isQueuedMarkId(id)) {
            remoteIds.push(id);
            continue;
          }
          const remote = yield* resolveQueuedMark(api, id);
          if (remote === null) {
            {
              const changed = yield* recolorQueuedMark(api, id, change.color);
              updated ||= changed;
            }
          } else {
            remoteIds.push(remote);
          }
        }
        const colors = [...new Set(remoteIds)].map(
          (highlightId): QueuedOperation => ({
            _tag: "HighlightColor",
            id: `color:${highlightId}`,
            scope,
            highlightId,
            color: change.color,
          }),
        );
        const queued = (yield* enqueueOperations(api, colors)) || updated;
        return { queued };
      }
      case "Note": {
        const localId = queuedNoteId(change.clientKey);
        const operation: QueuedOperation = {
          _tag: "NoteCreate",
          id: `note:${change.clientKey}`,
          scope,
          localId,
          input: {
            articleId,
            selectedText: change.selectedText,
            content: `<p>${escapeHtml(change.words).replace(/\n/g, "<br>")}</p>`,
            contentPlain: change.words,
            clientKey: change.clientKey,
            ...(unit === undefined ? {} : { unitIndex: unit }),
          },
          paragraphIndex: change.paragraphIndex,
        };
        const queued = yield* enqueueOperations(api, [operation]);
        return queued
          ? {
              queued,
              localNotes: [
                {
                  _id: localId,
                  selectedText: change.selectedText,
                  contentPlain: change.words,
                  paragraphIndex: change.paragraphIndex,
                },
              ],
            }
          : { queued };
      }
      case "Love":
        return {
          queued: yield* enqueueOperations(api, [
            {
              _tag: "Love",
              id: `love:${articleId}`,
              articleId,
              loved: change.loved,
            },
          ]),
        };
      case "Save":
        return {
          queued: yield* enqueueOperations(api, [
            {
              _tag: "Save",
              id: `save:${articleId}`,
              articleId,
              saved: change.saved,
            },
          ]),
        };
      case "Finish":
        return {
          queued: yield* enqueueOperations(api, [
            {
              _tag: "Lifecycle",
              id: `finish:${articleId}:${unitIndex ?? "article"}`,
              articleId,
              unitIndex,
              path: "readingActivity:checkpoint",
              args: {
                ...checkpoint(visit, activeMs, percent, paragraphIndex),
                finished: true,
              },
              finished: true,
            },
          ]),
        };
      case "Archive":
        return {
          queued: yield* enqueueOperations(api, [
            {
              _tag: "Lifecycle",
              id: `archive:${articleId}:${unitIndex ?? "article"}`,
              articleId,
              unitIndex,
              path: "articles:archive",
              args: { articleId },
              finished: true,
            },
          ]),
        };
      case "Restore":
        return {
          queued: yield* enqueueOperations(api, [
            {
              _tag: "Lifecycle",
              id: `restore:${articleId}:${unitIndex ?? "article"}`,
              articleId,
              unitIndex,
              path: "articles:restore",
              args: { articleId },
              finished: false,
            },
          ]),
        };
    }
  });

const resolveChange = (api: typeof AccountApi.Service, change: Change) =>
  change._tag !== "Clear" && change._tag !== "Recolor"
    ? Effect.succeed(change)
    : Effect.forEach(change.highlightIds, (id) =>
        isQueuedMarkId(id)
          ? resolveQueuedMark(api, id).pipe(
              Effect.map((remote) => remote ?? id),
            )
          : Effect.succeed(id),
      ).pipe(
        Effect.map((highlightIds): Change => ({ ...change, highlightIds })),
      );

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
        ({ visit, unitIndex, percent, paragraphIndex, activeMs, change }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const resolved = yield* resolveChange(api, change);
            const { articleId } = visit;
            const unit = unitIndex ?? undefined;
            const write = (
              path: string,
              args: Parameters<typeof api.query>[1],
            ) => api.mutation(path, args, Anything);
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
              switch (resolved._tag) {
                case "Mark":
                  return Effect.forEach(resolved.passages, (passage) =>
                    write("highlights:create", {
                      articleId,
                      kind: resolved.kind,
                      ...(resolved.color === undefined
                        ? {}
                        : { color: resolved.color }),
                      text: passage.text,
                      paragraphIndex: passage.paragraphIndex,
                      occurrence: passage.occurrence ?? 0,
                      clientKey: uuid(),
                      unitIndex: unit,
                    }),
                  );
                case "Clear":
                  return Effect.forEach(resolved.highlightIds, (highlightId) =>
                    write("highlights:remove", { highlightId }),
                  );
                case "Recolor":
                  return Effect.forEach(resolved.highlightIds, (highlightId) =>
                    write("highlights:setColor", {
                      highlightId,
                      color: resolved.color,
                    }),
                  );
                case "Note":
                  return write("userNotes:create", {
                    articleId,
                    selectedText: resolved.selectedText,
                    content: `<p>${escapeHtml(resolved.words).replace(/\n/g, "<br>")}</p>`,
                    contentPlain: resolved.words,
                    clientKey: resolved.clientKey,
                    unitIndex: unit,
                  });
                case "Love":
                  return write(
                    resolved.loved
                      ? "lovedArticles:love"
                      : "lovedArticles:unlove",
                    { articleId },
                  );
                case "Save":
                  return write(
                    resolved.saved
                      ? "savedArticles:save"
                      : "savedArticles:unsave",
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
            const outcome = yield* act.pipe(
              Effect.andThen(
                Effect.all({
                  marks:
                    resolved._tag === "Mark" ||
                    resolved._tag === "Clear" ||
                    resolved._tag === "Recolor"
                      ? marks.pipe(Effect.orElseSucceed(() => null))
                      : Effect.succeed(null),
                  notes:
                    resolved._tag === "Note"
                      ? notes.pipe(Effect.orElseSucceed(() => null))
                      : Effect.succeed(null),
                }),
              ),
              Effect.match({
                onSuccess: (fresh) => ({
                  _tag: "Done" as const,
                  fresh,
                }),
                onFailure: (error) => ({
                  _tag: "Failed" as const,
                  error,
                }),
              }),
            );
            if (outcome._tag === "Done") {
              return Message.Changed({
                result: { change, problem: null, ...outcome.fresh },
              });
            }
            if (outcome.error.reason === "offline") {
              const queued = yield* offlineChange(api, {
                visit,
                unitIndex,
                percent,
                paragraphIndex,
                activeMs,
                change,
              });
              if (queued.queued) {
                return Message.Changed({
                  result: {
                    change,
                    problem: null,
                    marks: null,
                    notes: null,
                    queued: true,
                    ...(queued.localMarks === undefined
                      ? {}
                      : { localMarks: [...queued.localMarks] }),
                    ...(queued.localNotes === undefined
                      ? {}
                      : { localNotes: [...queued.localNotes] }),
                  },
                });
              }
            }
            return Message.Changed({
              result: {
                change,
                problem: outcome.error.message,
                marks: null,
                notes: null,
              },
            });
          }),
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
      return Effect.gen(function* () {
        yield* flushAccountWrites(api);
        return yield* Effect.all(
          {
            marks: api
              .query("highlights:listByArticle", args, Schema.Array(Mark))
              .pipe(Effect.orElseSucceed(() => null)),
            notes: api
              .query("userNotes:listByArticle", args, Schema.Array(ArticleNote))
              .pipe(Effect.orElseSucceed(() => null)),
            threads: api
              .query(
                "companionThreads:listByArticle",
                args,
                Schema.Array(Thread),
              )
              .pipe(Effect.orElseSucceed(() => null)),
          },
          { concurrency: "unbounded" },
        );
      }).pipe(Effect.map((fresh) => Message.Reloaded({ unitIndex, ...fresh })));
    }),
  );
}

export class SavePlace extends Command.Service<SavePlace>()("Article.save", {
  args: {
    visit: Visit,
    unitIndex: Schema.NullOr(Schema.Finite),
    unitKey: Schema.NullOr(Schema.String),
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
        ({ visit, unitIndex, unitKey, percent, paragraphIndex, activeMs }) =>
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
                  ...(unitKey === null ? {} : { unitKey }),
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

export const OpenLink = (url: string) =>
  Linking.Open.make({ url }).pipe(Command.asNoop);

export class AskPassage extends Command.Service<AskPassage>()(
  "Article.askPassage",
  {
    args: {
      key: Schema.String,
      articleId: Schema.String,
      title: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
      paragraphs: Schema.Array(Schema.String),
      paragraphIndex: Schema.Finite,
      selection: Schema.String,
      mode: Answer.fields.mode,
      question: Schema.NullOr(Schema.String),
      length: AnswerLength,
      level: AnswerLevel,
      depth: AnswerDepth,
      web: AnswerWeb,
    },
    success: Message.cases.Asked,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const host = yield* AccountSessionHost;
      return ({
        key,
        articleId,
        title,
        unitIndex,
        paragraphs,
        paragraphIndex,
        selection,
        mode,
        question,
        length,
        level,
        depth,
        web,
      }) =>
        Effect.gen(function* () {
          const unit = unitIndex === null ? {} : { unitIndex };
          const asked = question === null ? {} : { question };
          const reply = yield* postSiteEndpoint("/api/companion", {
            mode,
            articleId,
            ...unit,
            title: clipText(title, 500),
            paragraphs,
            selection: clipText(selection, 4000),
            paragraphIndex,
            ...asked,
            length,
            level,
            depth,
            web: web === "always" || (web === "deep" && depth === "deep"),
            history: [],
          });
          yield* api
            .mutation(
              "companionThreads:keep",
              {
                articleId,
                answerId: uuid(),
                mode,
                selection: clipText(selection, 4000),
                paragraphIndex,
                ...unit,
                ...asked,
                turns: [{ role: "assistant", content: reply.text }],
                ...(reply.model === null ? {} : { model: reply.model }),
              },
              Schema.Unknown,
            )
            .pipe(Effect.ignore);
          return Message.Asked({
            key,
            answer: { mode, question, text: reply.text },
            problem: null,
          });
        }).pipe(
          Effect.provideService(AccountSessionHost, host),
          Effect.catch(({ message }) =>
            Effect.succeed(
              Message.Asked({ key, answer: null, problem: message }),
            ),
          ),
        );
    }),
  );
}

function isClipboard(
  value: unknown,
): value is { setString: (text: string) => void } {
  return (
    typeof value === "object" &&
    value !== null &&
    "setString" in value &&
    typeof value.setString === "function"
  );
}

const putOnClipboard = (text: string) =>
  Native.Device.use((device) =>
    Effect.sync(() => {
      const clipboard: unknown = device.module("Clipboard");
      if (!isClipboard(clipboard))
        return Message.Sent({ problem: "Could not copy that." });
      clipboard.setString(text);
      return Message.Sent({ problem: null });
    }),
  );

export const CopyText = Command.make(
  "Article.copy",
  { args: { text: Schema.String } },
  ({ text }) => putOnClipboard(text),
);

export class CopyLink extends Command.Service<CopyLink>()("Article.copyLink", {
  args: { articleId: Schema.String },
  success: Message.cases.Sent,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }) =>
          api.origin.pipe(
            Effect.flatMap((origin) =>
              putOnClipboard(`${origin.replace(/\/$/, "")}/read/${articleId}`),
            ),
            Effect.catch(({ message }) =>
              Effect.succeed(Message.Sent({ problem: message })),
            ),
          ),
    ),
  );
}

export const ShareText = (message: string) =>
  Share.Share.make({ message }).pipe(Command.asNoop);

export const RestoreAppearance = Command.make(
  "Article.restoreAppearance",
  {},
  () =>
    Effect.map(loadAppearance, (appearance) =>
      Message.AppearanceObserved({ appearance }),
    ),
);
