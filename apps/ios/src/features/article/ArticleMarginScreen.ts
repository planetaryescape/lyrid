import { Native } from "@effect/ui-native";
import { Alert, Pressable, Segmented } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  emptyState,
  loading,
  problem,
  screen,
  screenScroll,
  symbol,
  text,
  textButton,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { noteHtml } from "../notes/noteMarkup";
import { serif, type } from "../../ui/type";
import {
  ArticleHeader,
  annotationInvitation,
  annotationPlace,
  fetchArticleHeaders,
  marginKindInfo,
} from "../notes/noteText";
import {
  editorSheet,
  formSection,
  markColor,
  penned,
  quoteText,
  stamp,
  symbolLine,
} from "../notes/paper";
import { uuid } from "./ArticleSource";
import {
  cancelQueuedLocal,
  enqueueOperations,
  flushAccountWrites,
  isQueuedNoteId,
  queuedNoteId,
  resolveQueuedNote,
  type QueuedOperation,
} from "../../sync/AccountWriteQueue";

const MarginAnnotation = Schema.Struct({
  _id: Schema.String,
  type: Schema.String,
  fallacyName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  articleRefId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  anchorText: Schema.String,
  anchorStartOffset: Schema.Finite,
  unitIndex: Schema.optionalKey(Schema.Finite),
  content: Schema.String,
  notePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  noteExcerpt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  wasDismissed: Schema.optionalKey(Schema.Boolean),
});

const MarginHighlight = Schema.Struct({
  _id: Schema.String,
  kind: Schema.String,
  color: Schema.optionalKey(Schema.NullOr(Schema.String)),
  text: Schema.String,
  createdAt: Schema.Finite,
  unitIndex: Schema.optionalKey(Schema.Finite),
});

const CurrentPart = Schema.NullOr(
  Schema.Struct({ unitIndex: Schema.NullOr(Schema.Finite) }),
);

const MarginNote = Schema.Struct({
  _id: Schema.String,
  selectedText: Schema.String,
  contentPlain: Schema.String,
  annotationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
});

const ReferencedArticle = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  estimatedReadMinutes: Schema.NullOr(Schema.Finite),
  read: Schema.Boolean,
  saved: Schema.Boolean,
});

const DeleteTarget = Schema.Struct({
  kind: Schema.Literals(["note", "highlight"]),
  id: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  Load: { articleId: Schema.String, unit: Schema.NullOr(Schema.Finite) },
  Loaded: {
    header: Schema.NullOr(ArticleHeader),
    annotations: Schema.Array(MarginAnnotation),
    highlights: Schema.Array(MarginHighlight),
    notes: Schema.Array(MarginNote),
    unitIndex: Schema.NullOr(Schema.Finite),
  },
  LoadFailed: { message: Schema.String },
  SetTab: { tab: Schema.Finite },
  ToggleAnnotation: { annotationId: Schema.String },
  RefLoaded: {
    annotationId: Schema.String,
    reference: Schema.NullOr(ReferencedArticle),
  },
  SaveRefArticle: { articleId: Schema.String },
  RefSaved: { articleId: Schema.String },
  RefSaveFailed: { message: Schema.String },
  KeepAnnotation: { annotationId: Schema.String },
  AnnotationKept: { annotationId: Schema.String },
  KeepAnnotationFailed: { message: Schema.String },
  AskHideAnnotation: { annotationId: Schema.String },
  HideDecision: { annotationId: Schema.String, confirmed: Schema.Boolean },
  AnnotationHidden: { annotationId: Schema.String },
  HideFailed: { message: Schema.String },
  ChangeReplyDraft: { annotationId: Schema.String, value: Schema.String },
  SaveReply: { annotationId: Schema.String, anchorText: Schema.String },
  ReplySaved: {
    annotationId: Schema.String,
    queued: Schema.optionalKey(Schema.Boolean),
    localNote: Schema.optionalKey(MarginNote),
  },
  ReplyFailed: { annotationId: Schema.String, message: Schema.String },
  StartNewNote: {
    quote: Schema.String,
    unitIndex: Schema.NullOr(Schema.Finite),
  },
  CancelNewNote: {},
  ChangeNewQuote: { value: Schema.String },
  ChangeNewDraft: { value: Schema.String },
  SaveNewNote: {},
  NewNoteSaved: {
    queued: Schema.optionalKey(Schema.Boolean),
    localNote: Schema.optionalKey(MarginNote),
  },
  NewNoteFailed: { message: Schema.String },
  AskDelete: { target: DeleteTarget },
  DeleteDecision: { target: DeleteTarget, confirmed: Schema.Boolean },
  Deleted: { target: DeleteTarget },
  DeleteFailed: { message: Schema.String },
  OpenNote: { noteId: Schema.String },
  OpenArticle: { articleId: Schema.String },
  Back: {},
});

class LoadMargin extends Command.Service<LoadMargin>()("ArticleMargin.load", {
  args: { articleId: Schema.String, unit: Schema.NullOr(Schema.Finite) },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, unit }) =>
          Effect.gen(function* () {
            const unitIndex =
              unit ??
              (yield* api.query(
                "readerBootstrap:get",
                { articleId },
                CurrentPart,
              ))?.unitIndex ??
              null;
            const scope =
              unitIndex === null ? { articleId } : { articleId, unitIndex };
            yield* flushAccountWrites(api);
            const [headers, rawAnnotations, highlights, notes] =
              yield* Effect.all(
                [
                  fetchArticleHeaders([articleId]).pipe(
                    Effect.provideService(AccountApi, api),
                    Effect.orElseSucceed(() => []),
                  ),
                  api.query(
                    "annotations:listByArticle",
                    scope,
                    Schema.Array(MarginAnnotation),
                  ),
                  api.query(
                    "highlights:listByArticle",
                    scope,
                    Schema.Array(MarginHighlight),
                  ),
                  api.query(
                    "userNotes:listByArticle",
                    scope,
                    Schema.Array(MarginNote),
                  ),
                ],
                { concurrency: 4 },
              );
            const annotations = rawAnnotations
              .filter((row) => row.wasDismissed !== true)
              .sort((a, b) => a.anchorStartOffset - b.anchorStartOffset);
            return Message.Loaded({
              header: headers[0] ?? null,
              annotations,
              highlights,
              notes,
              unitIndex,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(Message.LoadFailed({ message: error.message })),
            ),
          ),
    ),
  );
}

class OpenAnnotationDetails extends Command.Service<OpenAnnotationDetails>()(
  "ArticleMargin.openAnnotation",
  {
    args: {
      annotationId: Schema.String,
      hasArticleRef: Schema.Boolean,
    },
    success: Message.cases.RefLoaded,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ annotationId, hasArticleRef }) =>
          Effect.gen(function* () {
            yield* api
              .mutation("annotations:markViewed", { annotationId }, Schema.Null)
              .pipe(Effect.ignore);
            if (!hasArticleRef) {
              return Message.RefLoaded({ annotationId, reference: null });
            }
            const reference = yield* api
              .query(
                "annotations:referencedArticle",
                { annotationId },
                Schema.NullOr(ReferencedArticle),
              )
              .pipe(Effect.orElseSucceed(() => null));
            return Message.RefLoaded({ annotationId, reference });
          }),
    ),
  );
}

class SaveReferencedArticle extends Command.Service<SaveReferencedArticle>()(
  "ArticleMargin.saveRef",
  {
    args: { articleId: Schema.String },
    success: Schema.Union([
      Message.cases.RefSaved,
      Message.cases.RefSaveFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }) =>
          Effect.gen(function* () {
            const outcome = yield* api
              .mutation("savedArticles:save", { articleId }, Schema.String)
              .pipe(
                Effect.match({
                  onSuccess: () => ({ _tag: "Done" as const }),
                  onFailure: (error) => ({ _tag: "Failed" as const, error }),
                }),
              );
            if (outcome._tag === "Done") return Message.RefSaved({ articleId });
            if (outcome.error.reason === "offline") {
              const queued = yield* enqueueOperations(api, [
                {
                  _tag: "Save",
                  id: `save:${articleId}`,
                  articleId,
                  saved: true,
                },
              ]);
              if (queued) return Message.RefSaved({ articleId });
            }
            return Message.RefSaveFailed({ message: outcome.error.message });
          }),
    ),
  );
}

class KeepAnnotation extends Command.Service<KeepAnnotation>()(
  "ArticleMargin.keepAnnotation",
  {
    args: { annotationId: Schema.String },
    success: Schema.Union([
      Message.cases.AnnotationKept,
      Message.cases.KeepAnnotationFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ annotationId }) =>
          api
            .mutation(
              "companionThreads:keepAnnotation",
              { annotationId },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.AnnotationKept({ annotationId }),
                onFailure: ({ message }) =>
                  Message.KeepAnnotationFailed({ message }),
              }),
            ),
    ),
  );
}

class HideAnnotation extends Command.Service<HideAnnotation>()(
  "ArticleMargin.hideAnnotation",
  {
    args: { annotationId: Schema.String },
    success: Schema.Union([
      Message.cases.AnnotationHidden,
      Message.cases.HideFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ annotationId }) =>
          api
            .mutation(
              "annotations:markDismissed",
              { annotationId },
              Schema.Null,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.AnnotationHidden({ annotationId }),
                onFailure: ({ message }) => Message.HideFailed({ message }),
              }),
            ),
    ),
  );
}

class CreateMarginNote extends Command.Service<CreateMarginNote>()(
  "ArticleMargin.createNote",
  {
    args: {
      articleId: Schema.String,
      selectedText: Schema.String,
      annotationId: Schema.NullOr(Schema.String),
      contentPlain: Schema.String,
      isReply: Schema.Boolean,
      unitIndex: Schema.NullOr(Schema.Finite),
      clientKey: Schema.String,
    },
    success: Schema.Union([
      Message.cases.ReplySaved,
      Message.cases.ReplyFailed,
      Message.cases.NewNoteSaved,
      Message.cases.NewNoteFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          articleId,
          selectedText,
          annotationId,
          contentPlain,
          isReply,
          unitIndex,
          clientKey,
        }) =>
          Effect.gen(function* () {
            const localId = queuedNoteId(clientKey);
            const success = (
              queued: boolean,
              localNote?: typeof MarginNote.Type,
            ) =>
              isReply
                ? Message.ReplySaved({
                    annotationId: annotationId ?? "",
                    ...(queued ? { queued: true } : {}),
                    ...(localNote === undefined ? {} : { localNote }),
                  })
                : Message.NewNoteSaved({
                    ...(queued ? { queued: true } : {}),
                    ...(localNote === undefined ? {} : { localNote }),
                  });
            const failure = (message: string) =>
              isReply
                ? Message.ReplyFailed({
                    annotationId: annotationId ?? "",
                    message,
                  })
                : Message.NewNoteFailed({ message });
            const content = noteHtml(contentPlain);
            const outcome = yield* api
              .mutation(
                "userNotes:create",
                {
                  articleId,
                  selectedText,
                  annotationId: annotationId ?? undefined,
                  unitIndex: unitIndex ?? undefined,
                  clientKey,
                  content,
                  contentPlain,
                },
                Schema.String,
              )
              .pipe(
                Effect.match({
                  onSuccess: () => ({ _tag: "Done" as const }),
                  onFailure: (error) => ({ _tag: "Failed" as const, error }),
                }),
              );
            if (outcome._tag === "Done") {
              yield* cancelQueuedLocal(api, "note", localId);
              yield* flushAccountWrites(api);
              return success(false);
            }
            if (outcome.error.reason === "offline") {
              const now = Date.now();
              const localNote: typeof MarginNote.Type = {
                _id: localId,
                selectedText,
                contentPlain,
                ...(annotationId === null ? {} : { annotationId }),
                createdAt: now,
                updatedAt: now,
              };
              const operation: QueuedOperation = {
                _tag: "NoteCreate",
                id: `note:${clientKey}`,
                scope: { articleId, unitIndex },
                localId,
                input: {
                  articleId,
                  selectedText,
                  content,
                  contentPlain,
                  clientKey,
                  ...(annotationId === null ? {} : { annotationId }),
                  ...(unitIndex === null ? {} : { unitIndex }),
                },
              };
              const queued = yield* enqueueOperations(api, [operation]);
              if (queued) return success(true, localNote);
            }
            return failure(outcome.error.message);
          }),
    ),
  );
}

class DeleteMarginItem extends Command.Service<DeleteMarginItem>()(
  "ArticleMargin.deleteItem",
  {
    args: { target: DeleteTarget },
    success: Schema.Union([Message.cases.Deleted, Message.cases.DeleteFailed]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ target }) =>
          Effect.gen(function* () {
            let noteId = target.id;
            if (target.kind === "note" && isQueuedNoteId(target.id)) {
              const remote = yield* resolveQueuedNote(api, target.id);
              if (remote === null) {
                yield* cancelQueuedLocal(api, "note", target.id);
                return Message.Deleted({ target });
              }
              noteId = remote;
            }
            const call =
              target.kind === "note"
                ? api.mutation("userNotes:remove", { noteId }, Schema.Null)
                : api.mutation(
                    "highlights:remove",
                    { highlightId: target.id },
                    Schema.Null,
                  );
            const outcome = yield* call.pipe(
              Effect.match({
                onSuccess: () => ({ _tag: "Done" as const }),
                onFailure: (error) => ({ _tag: "Failed" as const, error }),
              }),
            );
            if (outcome._tag === "Done") return Message.Deleted({ target });
            if (outcome.error.reason === "offline") {
              const operations: ReadonlyArray<QueuedOperation> =
                target.kind === "note"
                  ? [
                      {
                        _tag: "NoteRemove",
                        id: `remove-note:${noteId}`,
                        noteId,
                      },
                    ]
                  : [
                      {
                        _tag: "HighlightRemove",
                        id: `remove-mark:${target.id}`,
                        scope: { articleId: "", unitIndex: null },
                        highlightId: target.id,
                      },
                    ];
              const queued = yield* enqueueOperations(api, operations);
              if (queued) return Message.Deleted({ target });
            }
            return Message.DeleteFailed({ message: outcome.error.message });
          }),
    ),
  );
}

const loadMargin = (props: {
  readonly articleId: string;
  readonly unit?: number;
}) => LoadMargin.make({ articleId: props.articleId, unit: props.unit ?? null });

const ArticleMarginView = Native.component({
  name: "ArticleMarginView",
  props: Schema.Struct({
    articleId: Schema.String,
    unit: Schema.optionalKey(Schema.Finite),
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loaded: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    header: Schema.NullOr(ArticleHeader),
    annotations: Schema.Array(MarginAnnotation),
    highlights: Schema.Array(MarginHighlight),
    notes: Schema.Array(MarginNote),
    tab: Schema.Finite,
    expandedAnnotationId: Schema.NullOr(Schema.String),
    refArticle: Schema.NullOr(ReferencedArticle),
    keptAnnotationIds: Schema.Array(Schema.String),
    unitIndex: Schema.NullOr(Schema.Finite),
    replyDrafts: Schema.Record(Schema.String, Schema.String),
    replyKeys: Schema.Record(Schema.String, Schema.String),
    savingReplyId: Schema.NullOr(Schema.String),
    replyProblem: Schema.NullOr(
      Schema.Struct({ annotationId: Schema.String, message: Schema.String }),
    ),
    newUnitIndex: Schema.NullOr(Schema.Finite),
    newKey: Schema.String,
    composing: Schema.Boolean,
    newQuote: Schema.String,
    newDraft: Schema.String,
    draftPlace: Schema.String,
    heldDrafts: Schema.Record(
      Schema.String,
      Schema.Struct({
        quote: Schema.String,
        draft: Schema.String,
        clientKey: Schema.String,
      }),
    ),
    savingNew: Schema.Boolean,
    newProblem: Schema.NullOr(Schema.String),
    busyAction: Schema.Boolean,
    actionProblem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      loaded: false,
      problem: null,
      header: null,
      annotations: [],
      highlights: [],
      notes: [],
      tab: 0,
      expandedAnnotationId: null,
      refArticle: null,
      keptAnnotationIds: [],
      unitIndex: null,
      replyDrafts: {},
      replyKeys: {},
      savingReplyId: null,
      replyProblem: null,
      newUnitIndex: null,
      newKey: "",
      composing: false,
      newQuote: "",
      newDraft: "",
      draftPlace: "",
      heldDrafts: {},
      savingNew: false,
      newProblem: null,
      busyAction: false,
      actionProblem: null,
    }).run(loadMargin($.props)),
  onPropsChange: (props, previous) =>
    props.articleId !== previous.articleId ||
    props.unit !== previous.unit ||
    (props.active && !previous.active)
      ? Message.Load({
          articleId: props.articleId,
          unit: props.unit ?? null,
        })
      : undefined,
  update: {
    Load: ($, { articleId, unit }) =>
      $.evolve({
        loading: true,
        problem: null,
        actionProblem: null,
      }).run(LoadMargin.make({ articleId, unit })),
    Loaded: ($, { header, annotations, highlights, notes, unitIndex }) =>
      $.evolve({
        loading: false,
        loaded: true,
        problem: null,
        header,
        annotations,
        highlights,
        notes,
        unitIndex,
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({
        loading: false,
        problem: message,
      }),
    SetTab: ($, { tab }) => $.evolve({ tab }),
    ToggleAnnotation: ($, { annotationId }) => {
      if ($.model.expandedAnnotationId === annotationId) {
        return $.evolve({
          expandedAnnotationId: null,
          refArticle: null,
        });
      }
      const found = $.model.annotations.find(
        (item) => item._id === annotationId,
      );
      return $.evolve({
        expandedAnnotationId: annotationId,
        refArticle: null,
        actionProblem: null,
      }).run(
        OpenAnnotationDetails.make({
          annotationId,
          hasArticleRef:
            found !== undefined &&
            found.articleRefId !== undefined &&
            found.articleRefId !== null,
        }),
      );
    },
    RefLoaded: ($, { annotationId, reference }) =>
      $.model.expandedAnnotationId === annotationId
        ? $.evolve({ refArticle: reference })
        : $,
    SaveRefArticle: ($, { articleId }) =>
      $.model.busyAction
        ? $
        : $.evolve({ busyAction: true, actionProblem: null }).run(
            SaveReferencedArticle.make({ articleId }),
          ),
    RefSaved: ($, { articleId }) =>
      $.evolve({
        busyAction: false,
        refArticle:
          $.model.refArticle !== null && $.model.refArticle._id === articleId
            ? { ...$.model.refArticle, saved: true }
            : $.model.refArticle,
      }),
    RefSaveFailed: ($, { message }) =>
      $.evolve({ busyAction: false, actionProblem: message }),
    KeepAnnotation: ($, { annotationId }) =>
      $.model.busyAction
        ? $
        : $.evolve({ busyAction: true, actionProblem: null }).run(
            KeepAnnotation.make({ annotationId }),
          ),
    AnnotationKept: ($, { annotationId }) =>
      $.evolve({
        busyAction: false,
        keptAnnotationIds: $.model.keptAnnotationIds.includes(annotationId)
          ? $.model.keptAnnotationIds
          : [...$.model.keptAnnotationIds, annotationId],
      }),
    KeepAnnotationFailed: ($, { message }) =>
      $.evolve({ busyAction: false, actionProblem: message }),
    AskHideAnnotation: ($, { annotationId }) =>
      $.model.busyAction
        ? $
        : $.run(
            Alert.Alert.make({
              title: "Hide this note?",
              message:
                "It leaves this article for good. A copy you kept stays in your notes.",
              buttons: [
                { id: "cancel", text: "Cancel", style: "cancel" },
                { id: "hide", text: "Hide it", style: "destructive" },
              ],
            }).pipe(
              Command.map((pressed) =>
                Message.HideDecision({
                  annotationId,
                  confirmed: Result.getOrUndefined(pressed) === "hide",
                }),
              ),
            ),
          ),
    HideDecision: ($, { annotationId, confirmed }) =>
      !confirmed || $.model.busyAction
        ? $
        : $.evolve({ busyAction: true, actionProblem: null }).run(
            HideAnnotation.make({ annotationId }),
          ),
    AnnotationHidden: ($, { annotationId }) =>
      $.evolve({
        busyAction: false,
        annotations: $.model.annotations.filter(
          (item) => item._id !== annotationId,
        ),
        expandedAnnotationId:
          $.model.expandedAnnotationId === annotationId
            ? null
            : $.model.expandedAnnotationId,
      }),
    HideFailed: ($, { message }) =>
      $.evolve({ busyAction: false, actionProblem: message }),
    ChangeReplyDraft: ($, { annotationId, value }) =>
      $.evolve({
        replyDrafts: { ...$.model.replyDrafts, [annotationId]: value },
        replyKeys: { ...$.model.replyKeys, [annotationId]: "" },
        replyProblem:
          $.model.replyProblem?.annotationId === annotationId
            ? null
            : $.model.replyProblem,
      }),
    SaveReply: ($, { annotationId, anchorText }) => {
      if ($.model.savingReplyId !== null) return $;
      const trimmed = ($.model.replyDrafts[annotationId] ?? "").trim();
      if (trimmed.length === 0) return $;
      const held = $.model.replyKeys[annotationId] ?? "";
      const clientKey = held === "" ? uuid() : held;
      const annotation = $.model.annotations.find(
        (item) => item._id === annotationId,
      );
      return $.evolve({
        savingReplyId: annotationId,
        replyKeys: { ...$.model.replyKeys, [annotationId]: clientKey },
        replyProblem: null,
      }).run(
        CreateMarginNote.make({
          articleId: $.props.articleId,
          selectedText: anchorText,
          annotationId,
          contentPlain: trimmed,
          isReply: true,
          unitIndex: annotation?.unitIndex ?? null,
          clientKey,
        }),
      );
    },
    ReplySaved: ($, { annotationId, queued, localNote }) => {
      if (queued === true) {
        const notes =
          localNote === undefined
            ? $.model.notes
            : [
                ...$.model.notes.filter((note) => note._id !== localNote._id),
                localNote,
              ];
        return $.evolve({
          savingReplyId: null,
          replyProblem: null,
          notes,
        });
      }
      return $.evolve({
        savingReplyId: null,
        replyDrafts: { ...$.model.replyDrafts, [annotationId]: "" },
        replyKeys: { ...$.model.replyKeys, [annotationId]: "" },
        replyProblem: null,
      }).run(loadMargin($.props));
    },
    ReplyFailed: ($, { annotationId, message }) =>
      $.evolve({
        savingReplyId: null,
        replyProblem: { annotationId, message },
      }),
    StartNewNote: ($, { quote, unitIndex }) => {
      if ($.model.savingNew) return $;
      const unit = unitIndex ?? $.model.unitIndex;
      const place = JSON.stringify([unit, quote]);
      if (place === $.model.draftPlace) {
        return $.evolve({
          composing: true,
          newUnitIndex: unit,
          newProblem: null,
        });
      }
      const held = $.model.heldDrafts[place];
      return $.evolve({
        composing: true,
        heldDrafts: {
          ...$.model.heldDrafts,
          [$.model.draftPlace]: {
            quote: $.model.newQuote,
            draft: $.model.newDraft,
            clientKey: $.model.newKey,
          },
        },
        draftPlace: place,
        newQuote: held?.quote ?? quote,
        newDraft: held?.draft ?? "",
        newKey: held?.clientKey ?? "",
        newUnitIndex: unit,
        newProblem: null,
      });
    },
    CancelNewNote: ($) =>
      $.model.savingNew
        ? $
        : $.evolve({
            composing: false,
            newProblem: null,
          }),
    ChangeNewQuote: ($, { value }) =>
      $.evolve({ newQuote: value, newKey: "", newProblem: null }),
    ChangeNewDraft: ($, { value }) =>
      $.evolve({ newDraft: value, newKey: "", newProblem: null }),
    SaveNewNote: ($) => {
      if ($.model.savingNew || !$.model.loaded) return $;
      const trimmed = $.model.newDraft.trim();
      if (trimmed.length === 0) return $;
      const clientKey = $.model.newKey === "" ? uuid() : $.model.newKey;
      return $.evolve({
        savingNew: true,
        newKey: clientKey,
        newProblem: null,
      }).run(
        CreateMarginNote.make({
          articleId: $.props.articleId,
          selectedText: $.model.newQuote.trim(),
          annotationId: null,
          contentPlain: trimmed,
          isReply: false,
          unitIndex: $.model.newUnitIndex,
          clientKey,
        }),
      );
    },
    NewNoteSaved: ($, { queued, localNote }) => {
      if (queued === true) {
        return $.evolve({
          savingNew: false,
          newProblem: null,
          notes:
            localNote === undefined
              ? $.model.notes
              : [
                  ...$.model.notes.filter((note) => note._id !== localNote._id),
                  localNote,
                ],
        });
      }
      return $.evolve({
        savingNew: false,
        composing: false,
        newQuote: "",
        newDraft: "",
        newKey: "",
        draftPlace: "",
        heldDrafts: Object.fromEntries(
          Object.entries($.model.heldDrafts).filter(
            ([place]) => place !== $.model.draftPlace,
          ),
        ),
        newUnitIndex: null,
        newProblem: null,
      }).run(loadMargin($.props));
    },
    NewNoteFailed: ($, { message }) =>
      $.evolve({
        savingNew: false,
        newProblem: message,
      }),
    AskDelete: ($, { target }) =>
      $.model.busyAction
        ? $
        : $.run(
            Alert.Alert.make({
              title:
                target.kind === "highlight"
                  ? "Delete this highlight?"
                  : "Delete this note?",
              message: "This removes it from your account.",
              buttons: [
                { id: "cancel", text: "Cancel", style: "cancel" },
                { id: "delete", text: "Delete", style: "destructive" },
              ],
            }).pipe(
              Command.map((pressed) =>
                Message.DeleteDecision({
                  target,
                  confirmed: Result.getOrUndefined(pressed) === "delete",
                }),
              ),
            ),
          ),
    DeleteDecision: ($, { target, confirmed }) =>
      !confirmed || $.model.busyAction
        ? $
        : $.evolve({ busyAction: true, actionProblem: null }).run(
            DeleteMarginItem.make({ target }),
          ),
    Deleted: ($, { target }) =>
      $.evolve({
        busyAction: false,
        notes:
          target.kind === "note"
            ? $.model.notes.filter((note) => note._id !== target.id)
            : $.model.notes,
        highlights:
          target.kind === "highlight"
            ? $.model.highlights.filter((mark) => mark._id !== target.id)
            : $.model.highlights,
      }),
    DeleteFailed: ($, { message }) =>
      $.evolve({ busyAction: false, actionProblem: message }),
    OpenNote: ($, { noteId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Note({ params: { noteId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const showAnnotations = model.tab === 0 || model.tab === 1;
    const showHighlights = model.tab === 0 || model.tab === 2;
    const showNotes = model.tab === 0 || model.tab === 3;
    const standaloneNotes = model.notes.filter(
      (note) => note.annotationId === undefined || note.annotationId === null,
    );
    const shownNotes = model.tab === 3 ? model.notes : standaloneNotes;
    const totalCount =
      model.annotations.length + model.highlights.length + model.notes.length;
    const articleId = h.props.articleId;
    const reload = Message.Load({ articleId, unit: h.props.unit ?? null });

    const pressRow = (options: {
      readonly id: string;
      readonly label: string;
      readonly onPress: typeof Message.Type;
      readonly onLongPress?: typeof Message.Type;
    }) => {
      const held = options.onLongPress;
      return Pressable(h, {
        props: { pressedStyle: { opacity: 0.55 } },
        onPress: options.onPress,
        ...(held === undefined ? {} : { onLongPress: () => held }),
      })
        .key(options.id)
        .prop("accessible", true)
        .prop("role", "button")
        .prop("accessibilityLabel", options.label);
    };

    const action = (
      label: string,
      name: string,
      onPress: typeof Message.Type,
    ) =>
      pressRow({ id: label, label, onPress })
        .prop("disabled", model.busyAction)
        .style({ minHeight: 28, justifyContent: "center" })
        .children(symbolLine(h, name, label, type.body, theme.ink));

    const annotationSection = (annotation: typeof MarginAnnotation.Type) => {
      const info = marginKindInfo(annotation.type, annotation.fallacyName);
      const place = annotationPlace(
        annotation.type,
        annotation.articleRefId,
        info.family,
      );
      const expanded = model.expandedAnnotationId === annotation._id;
      const replies = model.notes.filter(
        (note) => note.annotationId === annotation._id,
      );
      const kept = model.keptAnnotationIds.includes(annotation._id);
      const invitation = annotationInvitation(annotation.type, info.family);
      const draft = model.replyDrafts[annotation._id] ?? "";
      const saving = model.savingReplyId === annotation._id;
      const save = Message.SaveReply({
        annotationId: annotation._id,
        anchorText: annotation.anchorText,
      });
      const reference = expanded ? model.refArticle : null;
      const heading = [
        info.label,
        place,
        replies.length > 0
          ? `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`
          : "",
      ]
        .filter((part) => part.length > 0)
        .join(" · ");

      return formSection(h, {
        id: `ann-${annotation._id}`,
        header: heading,
        rows: [
          Pressable(h, {
            props: { pressedStyle: { opacity: 0.7 } },
            onPress: Message.ToggleAnnotation({
              annotationId: annotation._id,
            }),
          })
            .prop("role", "button")
            .prop("accessibilityHint", expanded ? "Expanded" : "Collapsed")
            .style({ gap: 8 })
            .children(
              text(
                h,
                annotation.anchorText,
                {
                  fontFamily: serif,
                  fontSize: 17,
                  lineHeight: 23,
                  fontStyle: "italic",
                },
                theme.soft,
              ).prop("numberOfLines", expanded ? undefined : 2),
              text(h, annotation.content).prop(
                "numberOfLines",
                expanded ? undefined : 4,
              ),
            ),
          expanded &&
            (kept
              ? symbolLine(
                  h,
                  "checkmark",
                  "Kept in your notes",
                  type.body,
                  theme.soft,
                )
              : action(
                  "Keep in your notes",
                  "tray.and.arrow.down",
                  Message.KeepAnnotation({ annotationId: annotation._id }),
                )),
          reference !== null &&
            h.view.style({ gap: 6 }).children(
              text(h, "In your library", type.caption, theme.muted),
              pressRow({
                id: "reference",
                label: reference.title,
                onPress: Message.OpenArticle({ articleId: reference._id }),
              }).children(
                text(h, reference.title, { fontFamily: serif, fontSize: 17 }),
              ),
              text(
                h,
                [
                  reference.estimatedReadMinutes !== null
                    ? `${Math.ceil(reference.estimatedReadMinutes)} min`
                    : "",
                  reference.read ? "read" : "unread",
                ]
                  .filter((part) => part.length > 0)
                  .join(" · "),
                type.caption,
                theme.muted,
              ),
              reference.saved
                ? text(h, "Saved for later", type.caption, theme.muted)
                : textButton(h, {
                    label: "Save for later",
                    disabled: model.busyAction,
                    onPress: Message.SaveRefArticle({
                      articleId: reference._id,
                    }),
                  }),
            ),
          expanded &&
            typeof annotation.noteExcerpt === "string" &&
            h.view
              .style({ gap: 4 })
              .children(
                text(h, "From your notes", type.caption, theme.muted),
                quoteText(h, annotation.noteExcerpt),
                typeof annotation.notePath === "string" &&
                  text(h, annotation.notePath, type.caption, theme.muted),
              ),
          expanded &&
            replies.length > 0 &&
            h.view.style({ gap: 12 }).children(
              text(
                h,
                annotation.type === "question"
                  ? "Your reflection"
                  : "Your thoughts",
                type.caption,
                theme.muted,
              ),
              ...replies.map((reply) =>
                h.view
                  .key(`reply-${reply._id}`)
                  .style({ gap: 2 })
                  .children(
                    pressRow({
                      id: `open-reply-${reply._id}`,
                      label: `Your note: ${reply.contentPlain}`,
                      onPress: Message.OpenNote({ noteId: reply._id }),
                    }).children(
                      text(h, reply.contentPlain, {
                        fontFamily: serif,
                        fontSize: 17,
                        lineHeight: 23,
                      }),
                    ),
                    textButton(h, {
                      label: "Delete",
                      danger: true,
                      disabled: model.busyAction,
                      onPress: Message.AskDelete({
                        target: { kind: "note", id: reply._id },
                      }),
                    }),
                  ),
              ),
            ),
          expanded &&
            h.view.style({ gap: 8 }).children(
              h.input
                .value(draft)
                .prop("placeholder", invitation)
                .prop("placeholderTextColor", theme.muted)
                .prop("multiline", true)
                .prop("editable", !saving)
                .prop("accessibilityLabel", invitation)
                .on("input", ({ value }) =>
                  Message.ChangeReplyDraft({
                    annotationId: annotation._id,
                    value,
                  }),
                )
                .style({
                  minHeight: 66,
                  fontSize: 17,
                  color: theme.ink,
                  textAlignVertical: "top",
                }),
              textButton(h, {
                label: "Save",
                disabled:
                  model.savingReplyId !== null || draft.trim().length === 0,
                onPress: save,
              }),
              saving && loading(h, "Saving…"),
              model.replyProblem?.annotationId === annotation._id &&
                problem(h, model.replyProblem.message, {
                  onPress: save,
                  disabled: model.savingReplyId !== null,
                }),
            ),
          expanded &&
            action(
              "Hide this note",
              "eye.slash",
              Message.AskHideAnnotation({ annotationId: annotation._id }),
            ),
        ],
      });
    };

    const compose = () =>
      model.composing &&
      editorSheet(h, {
        title: "New note",
        closeTitle: "Cancel",
        onClose: Message.CancelNewNote(),
        dismissible: !model.savingNew && model.newDraft.trim() === "",
        save: {
          disabled: model.savingNew || model.newDraft.trim().length === 0,
          onPress: Message.SaveNewNote(),
        },
        children: [
          h.input
            .value(model.newQuote)
            .prop("placeholder", "Passage or quote (optional)")
            .prop("placeholderTextColor", theme.muted)
            .prop("multiline", true)
            .prop("editable", !model.savingNew)
            .prop("accessibilityLabel", "Passage or quote")
            .on("input", ({ value }) => Message.ChangeNewQuote({ value }))
            .style({
              fontFamily: serif,
              fontStyle: "italic",
              fontSize: 15,
              color: theme.soft,
              maxHeight: 80,
            }),
          model.savingNew && loading(h, "Saving…"),
          model.newProblem !== null &&
            problem(h, model.newProblem, {
              onPress: Message.SaveNewNote(),
              disabled: model.savingNew,
            }),
          h.input
            .value(model.newDraft)
            .prop("placeholder", "Write your note")
            .prop("placeholderTextColor", theme.muted)
            .prop("multiline", true)
            .prop("editable", !model.savingNew)
            .prop("accessibilityLabel", "New note text")
            .on("input", ({ value }) => Message.ChangeNewDraft({ value }))
            .style({
              minHeight: 200,
              fontSize: 17,
              color: theme.ink,
              textAlignVertical: "top",
            }),
        ],
      });

    const tabs = ["All", "AI", "Highlights", "Notes"];
    const counts = [
      totalCount,
      model.annotations.length,
      model.highlights.length,
      model.notes.length,
    ];

    const menuMessage = (id: string) => {
      if (id === "new") {
        return Message.StartNewNote({ quote: "", unitIndex: null });
      }
      return id === "article" ? Message.OpenArticle({ articleId }) : reload;
    };
    return screen(h).children(
      topBar(h, {
        title: "In the margin",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        trailing: [
          {
            id: "more",
            symbol: "ellipsis",
            label: "More",
            menu: [
              {
                ...(model.header?.article
                  ? { title: model.header.article.title }
                  : {}),
                items: [
                  {
                    id: "new",
                    title: "New note",
                    symbol: "square.and.pencil",
                    disabled: model.savingNew,
                  },
                  {
                    id: "article",
                    title: "Open article",
                    symbol: "book.pages",
                  },
                  {
                    id: "refresh",
                    title: "Refresh",
                    symbol: "arrow.clockwise",
                    disabled: model.loading,
                  },
                ],
              },
            ],
          },
        ],
        onSelect: (id) => menuMessage(id),
      }),
      screenScroll(h, { gap: 22 })
        .prop("contentContainerStyle", {
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: 48,
          gap: 22,
        })
        .children(
          model.loading && !model.loaded && loading(h, "Loading margin"),
          model.problem !== null &&
            problem(h, model.problem, { onPress: reload }),
          model.actionProblem !== null && problem(h, model.actionProblem),
          model.loaded &&
            model.problem === null &&
            Segmented(h, {
              props: {
                segments: tabs.map(
                  (name, at) => `${name} (${counts[at] ?? 0})`,
                ),
                selected: model.tab,
              },
              onChange: ({ index }) => Message.SetTab({ tab: index }),
            }),
          model.loaded &&
            model.problem === null &&
            totalCount === 0 &&
            emptyState(h, {
              symbol: "pencil.line",
              title: "Nothing in the margin yet",
              detail: "Write a note or highlight a passage while reading.",
            }),
          model.loaded &&
            showAnnotations &&
            model.annotations.length > 0 &&
            h.view
              .style({ gap: 22 })
              .children(...model.annotations.map(annotationSection)),
          model.loaded &&
            model.tab === 1 &&
            model.annotations.length === 0 &&
            text(
              h,
              "No AI margin notes on this article yet.",
              type.subheadline,
              theme.muted,
            ),
          model.loaded &&
            showHighlights &&
            model.highlights.length > 0 &&
            formSection(h, {
              id: "highlights",
              header: "Highlights",
              rows: model.highlights.map((mark) => {
                const underline = mark.kind === "underline";
                return h.view.style({ gap: 4 }).children(
                  text(h, mark.text, {
                    fontFamily: serif,
                    fontSize: 17,
                    lineHeight: 22,
                    alignSelf: "flex-start",
                    ...(underline
                      ? {
                          textDecorationLine: "underline",
                          textDecorationColor: markColor(mark.color, true),
                        }
                      : { backgroundColor: markColor(mark.color, false) }),
                  }),
                  text(
                    h,
                    `${underline ? "Underline" : "Highlight"} · ${stamp(mark.createdAt)}`,
                    { fontSize: 11 },
                    theme.muted,
                  ),
                  h.view.style({ flexDirection: "row", gap: 22 }).children(
                    textButton(h, {
                      label: "Add note",
                      onPress: Message.StartNewNote({
                        quote: mark.text,
                        unitIndex: mark.unitIndex ?? null,
                      }),
                    }),
                    textButton(h, {
                      label: "Delete",
                      danger: true,
                      disabled: model.busyAction,
                      onPress: Message.AskDelete({
                        target: { kind: "highlight", id: mark._id },
                      }),
                    }),
                  ),
                );
              }),
            }),
          model.loaded &&
            model.tab === 2 &&
            model.highlights.length === 0 &&
            text(
              h,
              "No highlights on this article yet.",
              type.subheadline,
              theme.muted,
            ),
          model.loaded &&
            showNotes &&
            formSection(h, {
              id: "notes",
              header: "Your notes",
              rows: [
                ...shownNotes.map((note) =>
                  pressRow({
                    id: `un-${note._id}`,
                    label: `Your note: ${note.contentPlain}`,
                    onPress: Message.OpenNote({ noteId: note._id }),
                    onLongPress: Message.AskDelete({
                      target: { kind: "note", id: note._id },
                    }),
                  })
                    .prop("accessibilityHint", "Opens your note to edit it")
                    .style({ gap: 6 })
                    .children(
                      note.selectedText.length > 0 &&
                        quoteText(h, note.selectedText, 2),
                      penned(h, note.contentPlain, {
                        fontSize: 16,
                        lineHeight: 21,
                      }),
                    ),
                ),
                pressRow({
                  id: "add-note",
                  label: "Add another note",
                  onPress: Message.StartNewNote({
                    quote: "",
                    unitIndex: null,
                  }),
                })
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    minHeight: 28,
                  })
                  .children(
                    symbol(h, "plus", { size: 15 }),
                    text(h, "Add another note"),
                  ),
              ],
            }),
        ),
      compose(),
    );
  },
});

export const ArticleMarginScreen = Component.provide(
  ArticleMarginView,
  Layer.mergeAll(
    LoadMargin.layer,
    OpenAnnotationDetails.layer,
    SaveReferencedArticle.layer,
    KeepAnnotation.layer,
    HideAnnotation.layer,
    CreateMarginNote.layer,
    DeleteMarginItem.layer,
  ),
);
