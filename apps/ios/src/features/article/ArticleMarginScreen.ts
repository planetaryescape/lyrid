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
  scrollBody,
  section,
} from "../kit";
import {
  ArticleHeader,
  annotationInvitation,
  annotationPlace,
  fetchArticleHeaders,
  marginKindInfo,
  plainToHtml,
  shortDate,
} from "../notes/noteText";
import { uuid } from "./ArticleCommands";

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
  Load: { articleId: Schema.String },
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
  ReplySaved: { annotationId: Schema.String },
  ReplyFailed: { annotationId: Schema.String, message: Schema.String },
  StartNewNote: {
    quote: Schema.String,
    unitIndex: Schema.NullOr(Schema.Finite),
  },
  CancelNewNote: {},
  ChangeNewQuote: { value: Schema.String },
  ChangeNewDraft: { value: Schema.String },
  SaveNewNote: {},
  NewNoteSaved: {},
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
  args: { articleId: Schema.String },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }) =>
          Effect.gen(function* () {
            const [headers, rawAnnotations, highlights, notes, part] =
              yield* Effect.all(
                [
                  fetchArticleHeaders([articleId]).pipe(
                    Effect.provideService(AccountApi, api),
                    Effect.orElseSucceed(() => []),
                  ),
                  api.query(
                    "annotations:listByArticle",
                    { articleId },
                    Schema.Array(MarginAnnotation),
                  ),
                  api.query(
                    "highlights:listByArticle",
                    { articleId },
                    Schema.Array(MarginHighlight),
                  ),
                  api.query(
                    "userNotes:listByArticle",
                    { articleId },
                    Schema.Array(MarginNote),
                  ),
                  api.query("readerBootstrap:get", { articleId }, CurrentPart),
                ],
                { concurrency: 5 },
              );
            const annotations = rawAnnotations
              .filter((row) => row.wasDismissed !== true)
              .sort((a, b) => a.anchorStartOffset - b.anchorStartOffset);
            return Message.Loaded({
              header: headers[0] ?? null,
              annotations,
              highlights,
              notes,
              unitIndex: part?.unitIndex ?? null,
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
          api.mutation("savedArticles:save", { articleId }, Schema.String).pipe(
            Effect.match({
              onSuccess: () => Message.RefSaved({ articleId }),
              onFailure: ({ message }) => Message.RefSaveFailed({ message }),
            }),
          ),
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
          api
            .mutation(
              "userNotes:create",
              {
                articleId,
                selectedText,
                annotationId: annotationId ?? undefined,
                unitIndex: unitIndex ?? undefined,
                clientKey,
                content: plainToHtml(contentPlain),
                contentPlain,
              },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: () =>
                  isReply
                    ? Message.ReplySaved({
                        annotationId: annotationId ?? "",
                      })
                    : Message.NewNoteSaved(),
                onFailure: ({ message }) =>
                  isReply
                    ? Message.ReplyFailed({
                        annotationId: annotationId ?? "",
                        message,
                      })
                    : Message.NewNoteFailed({ message }),
              }),
            ),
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
    Effect.map(AccountApi, (api) => ({ target }) => {
      const call =
        target.kind === "note"
          ? api.mutation("userNotes:remove", { noteId: target.id }, Schema.Null)
          : api.mutation(
              "highlights:remove",
              { highlightId: target.id },
              Schema.Null,
            );
      return call.pipe(
        Effect.match({
          onSuccess: () => Message.Deleted({ target }),
          onFailure: ({ message }) => Message.DeleteFailed({ message }),
        }),
      );
    }),
  );
}

const ArticleMarginView = Native.component({
  name: "ArticleMarginView",
  props: Schema.Struct({
    articleId: Schema.String,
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
      savingNew: false,
      newProblem: null,
      busyAction: false,
      actionProblem: null,
    }).run(LoadMargin.make({ articleId: $.props.articleId })),
  onPropsChange: (props, previous) =>
    props.articleId !== previous.articleId || (props.active && !previous.active)
      ? Message.Load({ articleId: props.articleId })
      : undefined,
  update: {
    Load: ($, { articleId }) =>
      $.evolve({
        loading: true,
        problem: null,
        actionProblem: null,
      }).run(LoadMargin.make({ articleId })),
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
    ReplySaved: ($, { annotationId }) =>
      $.evolve({
        savingReplyId: null,
        replyDrafts: { ...$.model.replyDrafts, [annotationId]: "" },
        replyKeys: { ...$.model.replyKeys, [annotationId]: "" },
        replyProblem: null,
      }).run(LoadMargin.make({ articleId: $.props.articleId })),
    ReplyFailed: ($, { annotationId, message }) =>
      $.evolve({
        savingReplyId: null,
        replyProblem: { annotationId, message },
      }),
    StartNewNote: ($, { quote, unitIndex }) =>
      $.evolve({
        composing: true,
        newQuote: quote,
        newUnitIndex: unitIndex,
        newKey: "",
        newProblem: null,
      }),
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
          unitIndex: $.model.newUnitIndex ?? $.model.unitIndex,
          clientKey,
        }),
      );
    },
    NewNoteSaved: ($) =>
      $.evolve({
        savingNew: false,
        composing: false,
        newQuote: "",
        newDraft: "",
        newKey: "",
        newUnitIndex: null,
        newProblem: null,
      }).run(LoadMargin.make({ articleId: $.props.articleId })),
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
    const totalCount =
      model.annotations.length + model.highlights.length + model.notes.length;

    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "In the margin"),
        model.header?.article !== undefined &&
          model.header.article !== null &&
          caption(h, model.header.article.title),
        h.view
          .style({ flexDirection: "row", flexWrap: "wrap", gap: 10 })
          .children(
            button(
              h,
              model.composing ? "Close new note" : "New note",
              model.composing
                ? Message.CancelNewNote()
                : Message.StartNewNote({ quote: "", unitIndex: null }),
              { primary: !model.composing, disabled: model.savingNew },
            ),
            button(
              h,
              "Open article",
              Message.OpenArticle({ articleId: h.props.articleId }),
            ),
            button(
              h,
              "Refresh",
              Message.Load({ articleId: h.props.articleId }),
              { disabled: model.loading },
            ),
          ),
        model.composing &&
          h.view
            .style({
              gap: 10,
              padding: 16,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: 10,
            })
            .children(
              section(h, "New note"),
              h.input
                .value(model.newQuote)
                .placeholder("Passage or quote (optional)")
                .prop("editable", !model.savingNew)
                .prop("accessibilityLabel", "Passage or quote")
                .style(inputStyle)
                .on("input", ({ value }) => Message.ChangeNewQuote({ value })),
              h.input
                .value(model.newDraft)
                .placeholder("Write your note")
                .prop("multiline", true)
                .prop("editable", !model.savingNew)
                .prop("accessibilityLabel", "New note text")
                .style({
                  ...inputStyle,
                  minHeight: 110,
                  textAlignVertical: "top",
                })
                .on("input", ({ value }) => Message.ChangeNewDraft({ value })),
              model.savingNew && caption(h, "Saving note..."),
              model.newProblem !== null && alert(h, model.newProblem),
              model.newProblem !== null &&
                button(h, "Try again", Message.SaveNewNote(), {
                  disabled: model.savingNew,
                }),
              h.view.style({ flexDirection: "row", gap: 10 }).children(
                button(h, "Save note", Message.SaveNewNote(), {
                  primary: true,
                  disabled:
                    model.savingNew || model.newDraft.trim().length === 0,
                }),
                button(h, "Cancel", Message.CancelNewNote(), {
                  disabled: model.savingNew,
                }),
              ),
            ),
        model.loading && !model.loaded && caption(h, "Loading margin..."),
        model.problem !== null && alert(h, model.problem),
        model.problem !== null &&
          button(
            h,
            "Try again",
            Message.Load({ articleId: h.props.articleId }),
          ),
        model.actionProblem !== null && alert(h, model.actionProblem),
        model.loaded &&
          model.problem === null &&
          Segmented(h, {
            props: {
              segments: [
                `All (${totalCount})`,
                `AI (${model.annotations.length})`,
                `Highlights (${model.highlights.length})`,
                `Notes (${model.notes.length})`,
              ],
              selected: model.tab,
            },
            onChange: ({ index }) => Message.SetTab({ tab: index }),
          }),
        model.loaded &&
          !model.loading &&
          model.problem === null &&
          totalCount === 0 &&
          caption(
            h,
            "Nothing in the margin yet. Write a note or highlight a passage while reading.",
          ),
        model.loaded &&
          showAnnotations &&
          model.annotations.length > 0 &&
          h.view.style({ gap: 12 }).children(
            section(h, "Margin notes"),
            ...model.annotations.map((annotation) => {
              const info = marginKindInfo(
                annotation.type,
                annotation.fallacyName,
              );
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
              const invitation = annotationInvitation(
                annotation.type,
                info.family,
              );

              return h.view
                .key(`ann-${annotation._id}`)
                .style({
                  gap: 8,
                  padding: 14,
                  borderWidth: 1,
                  borderColor: colors.line,
                  borderRadius: 10,
                })
                .children(
                  Pressable(h, {
                    props: { pressedStyle: { opacity: 0.7 } },
                    onPress: Message.ToggleAnnotation({
                      annotationId: annotation._id,
                    }),
                  })
                    .prop("role", "button")
                    .style({ gap: 6 })
                    .children(
                      caption(
                        h,
                        [
                          info.label,
                          place,
                          replies.length > 0
                            ? `${replies.length} ${replies.length === 1 ? "reply" : "replies"}`
                            : "",
                        ]
                          .filter((part) => part.length > 0)
                          .join(" · "),
                      ),
                      h.text
                        .prop("numberOfLines", expanded ? undefined : 2)
                        .style({
                          color: colors.soft,
                          fontSize: 14,
                          lineHeight: 20,
                          fontStyle: "italic",
                        })
                        .children(annotation.anchorText),
                      h.text
                        .prop("numberOfLines", expanded ? undefined : 4)
                        .style({
                          color: colors.ink,
                          fontSize: 16,
                          lineHeight: 23,
                        })
                        .children(annotation.content),
                      caption(h, expanded ? "Hide details" : "Open note"),
                    ),
                  expanded &&
                    h.view.style({ gap: 12, paddingTop: 6 }).children(
                      annotation.noteExcerpt !== undefined &&
                        annotation.noteExcerpt !== null &&
                        h.view.style({ gap: 4 }).children(
                          caption(h, "From your notes"),
                          h.text
                            .style({
                              color: colors.soft,
                              fontSize: 15,
                              lineHeight: 21,
                              fontStyle: "italic",
                            })
                            .children(annotation.noteExcerpt),
                          annotation.notePath !== undefined &&
                            annotation.notePath !== null &&
                            caption(h, annotation.notePath),
                        ),
                      model.refArticle !== null &&
                        h.view
                          .style({
                            gap: 6,
                            padding: 12,
                            borderWidth: 1,
                            borderColor: colors.line,
                            borderRadius: 8,
                          })
                          .children(
                            caption(h, "In your library"),
                            body(h, model.refArticle.title),
                            caption(
                              h,
                              [
                                model.refArticle.estimatedReadMinutes !== null
                                  ? `${Math.ceil(model.refArticle.estimatedReadMinutes)} min`
                                  : "",
                                model.refArticle.read ? "read" : "unread",
                              ]
                                .filter((part) => part.length > 0)
                                .join(" · "),
                            ),
                            h.view
                              .style({
                                flexDirection: "row",
                                flexWrap: "wrap",
                                gap: 10,
                              })
                              .children(
                                model.refArticle.saved
                                  ? caption(h, "Saved for later")
                                  : button(
                                      h,
                                      "Save for later",
                                      Message.SaveRefArticle({
                                        articleId: model.refArticle._id,
                                      }),
                                      { disabled: model.busyAction },
                                    ),
                                button(
                                  h,
                                  "Open article",
                                  Message.OpenArticle({
                                    articleId: model.refArticle._id,
                                  }),
                                ),
                              ),
                          ),
                      h.view
                        .style({
                          flexDirection: "row",
                          flexWrap: "wrap",
                          gap: 10,
                        })
                        .children(
                          kept
                            ? caption(h, "Kept in your notes")
                            : button(
                                h,
                                "Keep in your notes",
                                Message.KeepAnnotation({
                                  annotationId: annotation._id,
                                }),
                                { disabled: model.busyAction },
                              ),
                          button(
                            h,
                            "Hide this note",
                            Message.AskHideAnnotation({
                              annotationId: annotation._id,
                            }),
                            { danger: true, disabled: model.busyAction },
                          ),
                        ),
                      replies.length > 0 &&
                        h.view.style({ gap: 8 }).children(
                          caption(
                            h,
                            annotation.type === "question"
                              ? "Your reflection"
                              : "Your thoughts",
                          ),
                          ...replies.map((reply) =>
                            h.view
                              .key(`reply-${reply._id}`)
                              .style({
                                gap: 6,
                                paddingLeft: 12,
                                borderLeftWidth: 2,
                                borderColor: colors.ink,
                              })
                              .children(
                                body(h, reply.contentPlain),
                                h.view
                                  .style({ flexDirection: "row", gap: 10 })
                                  .children(
                                    button(
                                      h,
                                      "Edit",
                                      Message.OpenNote({ noteId: reply._id }),
                                    ),
                                    button(
                                      h,
                                      "Delete",
                                      Message.AskDelete({
                                        target: { kind: "note", id: reply._id },
                                      }),
                                      {
                                        danger: true,
                                        disabled: model.busyAction,
                                      },
                                    ),
                                  ),
                              ),
                          ),
                        ),
                      h.input
                        .value(model.replyDrafts[annotation._id] ?? "")
                        .placeholder(invitation)
                        .prop("multiline", true)
                        .prop(
                          "editable",
                          model.savingReplyId !== annotation._id,
                        )
                        .prop("accessibilityLabel", invitation)
                        .style({
                          ...inputStyle,
                          minHeight: 88,
                          textAlignVertical: "top",
                        })
                        .on("input", ({ value }) =>
                          Message.ChangeReplyDraft({
                            annotationId: annotation._id,
                            value,
                          }),
                        ),
                      model.savingReplyId === annotation._id &&
                        caption(h, "Saving..."),
                      model.replyProblem?.annotationId === annotation._id &&
                        alert(h, model.replyProblem.message),
                      model.replyProblem?.annotationId === annotation._id &&
                        button(
                          h,
                          "Try again",
                          Message.SaveReply({
                            annotationId: annotation._id,
                            anchorText: annotation.anchorText,
                          }),
                          { disabled: model.savingReplyId !== null },
                        ),
                      button(
                        h,
                        "Save reply",
                        Message.SaveReply({
                          annotationId: annotation._id,
                          anchorText: annotation.anchorText,
                        }),
                        {
                          primary: true,
                          disabled:
                            model.savingReplyId !== null ||
                            (model.replyDrafts[annotation._id] ?? "").trim()
                              .length === 0,
                        },
                      ),
                    ),
                );
            }),
          ),
        model.loaded &&
          model.tab === 1 &&
          model.annotations.length === 0 &&
          caption(h, "No AI margin notes on this article yet."),
        model.loaded &&
          showHighlights &&
          model.highlights.length > 0 &&
          h.view.style({ gap: 12 }).children(
            section(h, "Highlights"),
            ...model.highlights.map((mark) =>
              h.view
                .key(`hl-${mark._id}`)
                .style({
                  gap: 6,
                  paddingLeft: 12,
                  paddingBottom: 12,
                  borderLeftWidth: 2,
                  borderColor: colors.soft,
                  borderBottomWidth: 1,
                })
                .children(
                  body(h, mark.text),
                  caption(
                    h,
                    [
                      mark.kind === "underline" ? "Underline" : "Highlight",
                      mark.color ?? "",
                      shortDate(mark.createdAt),
                    ]
                      .filter((part) => part.length > 0)
                      .join(" · "),
                  ),
                  h.view.style({ flexDirection: "row", gap: 10 }).children(
                    button(
                      h,
                      "Add note",
                      Message.StartNewNote({
                        quote: mark.text,
                        unitIndex: mark.unitIndex ?? null,
                      }),
                    ),
                    button(
                      h,
                      "Delete",
                      Message.AskDelete({
                        target: { kind: "highlight", id: mark._id },
                      }),
                      { danger: true, disabled: model.busyAction },
                    ),
                  ),
                ),
            ),
          ),
        model.loaded &&
          model.tab === 2 &&
          model.highlights.length === 0 &&
          caption(h, "No highlights on this article yet."),
        model.loaded &&
          showNotes &&
          (model.tab === 3 ? model.notes : standaloneNotes).length > 0 &&
          h.view.style({ gap: 12 }).children(
            section(h, "Your notes"),
            ...(model.tab === 3 ? model.notes : standaloneNotes).map((note) =>
              h.view
                .key(`un-${note._id}`)
                .style({
                  gap: 6,
                  paddingLeft: 12,
                  paddingBottom: 12,
                  borderLeftWidth: 2,
                  borderColor: colors.ink,
                })
                .children(
                  note.selectedText.length > 0 &&
                    h.text
                      .prop("numberOfLines", 2)
                      .style({
                        color: colors.soft,
                        fontSize: 14,
                        lineHeight: 20,
                        fontStyle: "italic",
                      })
                      .children(note.selectedText),
                  Pressable(h, {
                    props: { pressedStyle: { opacity: 0.7 } },
                    onPress: Message.OpenNote({ noteId: note._id }),
                  })
                    .prop("role", "button")
                    .children(body(h, note.contentPlain)),
                  caption(h, shortDate(note.updatedAt)),
                  h.view.style({ flexDirection: "row", gap: 10 }).children(
                    button(h, "Edit", Message.OpenNote({ noteId: note._id })),
                    button(
                      h,
                      "Delete",
                      Message.AskDelete({
                        target: { kind: "note", id: note._id },
                      }),
                      { danger: true, disabled: model.busyAction },
                    ),
                  ),
                ),
            ),
          ),
        model.loaded &&
          model.tab === 3 &&
          model.notes.length === 0 &&
          caption(h, "No notes on this article yet."),
      ),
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
