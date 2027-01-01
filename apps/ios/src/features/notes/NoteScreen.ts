import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  scrollBody,
} from "../kit";
import {
  ArticleHeader,
  fetchArticleHeaders,
  hostOf,
  plainToHtml,
  shortDate,
} from "./noteText";

const NoteDoc = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  selectedText: Schema.String,
  prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contentPlain: Schema.String,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
});

const Message = UiSchema.TaggedEnum({
  Load: { noteId: Schema.String },
  Loaded: {
    note: Schema.NullOr(NoteDoc),
    header: Schema.NullOr(ArticleHeader),
  },
  LoadFailed: { message: Schema.String },
  ChangeDraft: { value: Schema.String },
  Save: {},
  Saved: { contentPlain: Schema.String, updatedAt: Schema.Finite },
  SaveFailed: { message: Schema.String },
  AskDelete: {},
  DeleteDecision: { confirmed: Schema.Boolean },
  Deleted: {},
  DeleteFailed: { message: Schema.String },
  OpenArticle: { articleId: Schema.String },
  Back: {},
  DiscardDecision: { discard: Schema.Boolean },
});

class LoadNote extends Command.Service<LoadNote>()("Note.load", {
  args: { noteId: Schema.String },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ noteId }) =>
          Effect.gen(function* () {
            const note = yield* api.query(
              "userNotes:getById",
              { noteId },
              Schema.NullOr(NoteDoc),
            );
            if (note === null) {
              return Message.Loaded({ note: null, header: null });
            }
            const headers = yield* fetchArticleHeaders([note.articleId]).pipe(
              Effect.provideService(AccountApi, api),
              Effect.orElseSucceed(() => []),
            );
            return Message.Loaded({
              note,
              header: headers[0] ?? null,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(Message.LoadFailed({ message: error.message })),
            ),
          ),
    ),
  );
}

class SaveNote extends Command.Service<SaveNote>()("Note.save", {
  args: {
    noteId: Schema.String,
    contentPlain: Schema.String,
  },
  success: Schema.Union([Message.cases.Saved, Message.cases.SaveFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ noteId, contentPlain }) =>
          api
            .mutation(
              "userNotes:update",
              {
                noteId,
                content: plainToHtml(contentPlain),
                contentPlain,
              },
              Schema.Null,
            )
            .pipe(
              Effect.match({
                onSuccess: () =>
                  Message.Saved({
                    contentPlain,
                    updatedAt: Date.now(),
                  }),
                onFailure: ({ message }) => Message.SaveFailed({ message }),
              }),
            ),
    ),
  );
}

class DeleteNote extends Command.Service<DeleteNote>()("Note.delete", {
  args: { noteId: Schema.String },
  success: Schema.Union([Message.cases.Deleted, Message.cases.DeleteFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ noteId }) =>
          api.mutation("userNotes:remove", { noteId }, Schema.Null).pipe(
            Effect.match({
              onSuccess: () => Message.Deleted(),
              onFailure: ({ message }) => Message.DeleteFailed({ message }),
            }),
          ),
    ),
  );
}

const NoteView = Native.component({
  name: "NoteView",
  props: Schema.Struct({ noteId: Schema.String, canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loaded: Schema.Boolean,
    note: Schema.NullOr(NoteDoc),
    header: Schema.NullOr(ArticleHeader),
    draft: Schema.String,
    savedText: Schema.String,
    saving: Schema.Boolean,
    deleting: Schema.Boolean,
    deleted: Schema.Boolean,
    justSaved: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    actionProblem: Schema.NullOr(Schema.String),
    lastFailedAction: Schema.NullOr(Schema.Literals(["save", "delete"])),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      loaded: false,
      note: null,
      header: null,
      draft: "",
      savedText: "",
      saving: false,
      deleting: false,
      deleted: false,
      justSaved: false,
      problem: null,
      actionProblem: null,
      lastFailedAction: null,
    }).run(LoadNote.make({ noteId: $.props.noteId })),
  onPropsChange: (props, previous) =>
    props.noteId !== previous.noteId
      ? Message.Load({ noteId: props.noteId })
      : undefined,
  update: {
    Load: ($, { noteId }) =>
      $.evolve({
        loading: true,
        problem: null,
        actionProblem: null,
        lastFailedAction: null,
        deleted: false,
        justSaved: false,
      }).run(LoadNote.make({ noteId })),
    Loaded: ($, { note, header }) =>
      $.evolve({
        loading: false,
        loaded: true,
        note,
        header,
        draft: note ? note.contentPlain : "",
        savedText: note ? note.contentPlain : "",
        problem: null,
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({
        loading: false,
        problem: message,
      }),
    ChangeDraft: ($, { value }) =>
      $.evolve({
        draft: value,
        justSaved: false,
        actionProblem: null,
      }),
    Save: ($) => {
      if ($.model.saving || $.model.deleting || $.model.note === null) return $;
      const trimmed = $.model.draft.trim();
      if (trimmed.length === 0) return $;
      return $.evolve({
        saving: true,
        actionProblem: null,
        lastFailedAction: null,
        justSaved: false,
      }).run(
        SaveNote.make({
          noteId: $.model.note._id,
          contentPlain: trimmed,
        }),
      );
    },
    Saved: ($, { contentPlain, updatedAt }) =>
      $.evolve({
        saving: false,
        draft: contentPlain,
        savedText: contentPlain,
        justSaved: true,
        actionProblem: null,
        lastFailedAction: null,
        note: $.model.note
          ? { ...$.model.note, contentPlain, updatedAt }
          : null,
      }),
    SaveFailed: ($, { message }) =>
      $.evolve({
        saving: false,
        actionProblem: message,
        lastFailedAction: "save",
      }),
    AskDelete: ($) => {
      if ($.model.saving || $.model.deleting || $.model.note === null) return $;
      return $.run(
        Alert.Alert.make({
          title: "Delete this note?",
          message: "This removes the note from your account.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "delete", text: "Delete", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.DeleteDecision({
              confirmed: Result.getOrUndefined(pressed) === "delete",
            }),
          ),
        ),
      );
    },
    DeleteDecision: ($, { confirmed }) => {
      if (!confirmed || $.model.deleting || $.model.note === null) return $;
      return $.evolve({
        deleting: true,
        actionProblem: null,
        lastFailedAction: null,
      }).run(DeleteNote.make({ noteId: $.model.note._id }));
    },
    Deleted: ($) => {
      const next = $.evolve({
        deleting: false,
        deleted: true,
        note: null,
        actionProblem: null,
        lastFailedAction: null,
      });
      return $.props.canGoBack
        ? next.run(Router.Back.make().pipe(Command.asNoop))
        : next;
    },
    DeleteFailed: ($, { message }) =>
      $.evolve({
        deleting: false,
        actionProblem: message,
        lastFailedAction: "delete",
      }),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    Back: ($) => {
      if ($.model.saving || $.model.deleting) return $;
      const dirty =
        $.model.note !== null && $.model.draft.trim() !== $.model.savedText;
      if (!dirty) {
        return $.run(Router.Back.make().pipe(Command.asNoop));
      }
      return $.run(
        Alert.Alert.make({
          title: "Discard your changes?",
          message: "Your edits have not been saved yet.",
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
      discard ? $.run(Router.Back.make().pipe(Command.asNoop)) : $,
  },
  view: (h, model) => {
    const busy = model.saving || model.deleting;
    const trimmed = model.draft.trim();
    const changed = trimmed !== model.savedText.trim();
    const article = model.header?.article ?? null;
    const host = article ? hostOf(article.url) : null;

    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack &&
          button(h, "Back", Message.Back(), { disabled: busy }),
        heading(h, "Your note"),
        model.loading && caption(h, "Loading note..."),
        model.problem !== null && alert(h, model.problem),
        model.problem !== null &&
          button(h, "Try again", Message.Load({ noteId: h.props.noteId })),
        model.deleted && caption(h, "This note was deleted."),
        model.loaded &&
          !model.loading &&
          !model.deleted &&
          model.problem === null &&
          model.note === null &&
          caption(h, "This note is no longer available."),
        model.note !== null &&
          h.view.style({ gap: 14 }).children(
            article !== null
              ? h.view
                  .style({
                    gap: 6,
                    paddingBottom: 12,
                    borderBottomWidth: 1,
                    borderColor: colors.line,
                  })
                  .children(
                    caption(
                      h,
                      [host, shortDate(model.note.updatedAt)]
                        .filter((part): part is string => part !== null)
                        .join(" · "),
                    ),
                    h.text
                      .style({
                        color: colors.ink,
                        fontSize: 18,
                        fontWeight: "600",
                      })
                      .children(article.title),
                    button(
                      h,
                      "Open article",
                      Message.OpenArticle({ articleId: model.note.articleId }),
                      { disabled: busy },
                    ),
                  )
              : h.view
                  .style({
                    gap: 4,
                    paddingBottom: 12,
                    borderBottomWidth: 1,
                    borderColor: colors.line,
                  })
                  .children(
                    caption(h, "Article no longer in your library"),
                    caption(h, shortDate(model.note.updatedAt)),
                  ),
            model.note.prompt !== undefined &&
              model.note.prompt !== null &&
              model.note.prompt.length > 0 &&
              caption(h, model.note.prompt),
            model.note.selectedText.length > 0 &&
              h.view
                .style({
                  paddingLeft: 12,
                  borderLeftWidth: 2,
                  borderColor: colors.soft,
                })
                .children(
                  h.text
                    .style({
                      color: colors.soft,
                      fontSize: 15,
                      lineHeight: 22,
                      fontStyle: "italic",
                    })
                    .children(model.note.selectedText),
                ),
            h.input
              .value(model.draft)
              .placeholder("Write your note")
              .prop("multiline", true)
              .prop("editable", !busy)
              .prop("accessibilityLabel", "Your note")
              .style({
                ...inputStyle,
                minHeight: 160,
                textAlignVertical: "top",
              })
              .on("input", ({ value }) => Message.ChangeDraft({ value })),
            model.saving && caption(h, "Saving..."),
            model.deleting && caption(h, "Deleting..."),
            model.justSaved && caption(h, "Saved."),
            model.actionProblem !== null && alert(h, model.actionProblem),
            model.actionProblem !== null &&
              model.lastFailedAction === "save" &&
              button(h, "Try again", Message.Save(), { disabled: busy }),
            model.actionProblem !== null &&
              model.lastFailedAction === "delete" &&
              button(
                h,
                "Try again",
                Message.DeleteDecision({ confirmed: true }),
                { disabled: busy, danger: true },
              ),
            h.view
              .style({ flexDirection: "row", flexWrap: "wrap", gap: 12 })
              .children(
                button(h, "Save", Message.Save(), {
                  primary: true,
                  disabled: busy || trimmed.length === 0 || !changed,
                }),
                button(h, "Delete note", Message.AskDelete(), {
                  danger: true,
                  disabled: busy,
                }),
              ),
          ),
      ),
    );
  },
});

export const NoteScreen = Component.provide(
  NoteView,
  Layer.mergeAll(LoadNote.layer, SaveNote.layer, DeleteNote.layer),
);
