import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  loading,
  problem,
  screen,
  screenScroll,
  text,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { ArticleHeader, fetchArticleHeaders, plainToHtml } from "./noteText";
import { quoteText } from "./paper";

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
    const note = model.note;
    const article = model.header?.article ?? null;

    return screen(h).children(
      topBar(h, {
        title: "Your note",
        leading: h.props.canGoBack
          ? [{ id: "cancel", title: "Cancel", label: "Cancel", disabled: busy }]
          : [],
        trailing:
          note === null
            ? []
            : [
                ...(article === null
                  ? []
                  : [
                      {
                        id: "more",
                        symbol: "ellipsis",
                        label: "More",
                        menu: [
                          {
                            title: article.title,
                            items: [
                              {
                                id: "article",
                                title: "Open article",
                                symbol: "book.pages",
                                disabled: busy,
                              },
                            ],
                          },
                        ],
                      },
                    ]),
                {
                  id: "delete",
                  symbol: "trash",
                  label: "Delete note",
                  disabled: busy,
                },
                {
                  id: "save",
                  title: "Save",
                  label: "Save",
                  disabled: busy || trimmed.length === 0 || !changed,
                },
              ],
        onPress: (id) =>
          id === "cancel"
            ? Message.Back()
            : id === "delete"
              ? Message.AskDelete()
              : Message.Save(),
        onSelect: () =>
          note === null
            ? undefined
            : Message.OpenArticle({ articleId: note.articleId }),
      }),
      screenScroll(h, { gap: 14 })
        .prop("contentContainerStyle", {
          paddingHorizontal: 20,
          paddingVertical: 12,
          paddingBottom: 96,
          gap: 14,
        })
        .children(
          model.loading && loading(h, "Loading note"),
          model.problem !== null &&
            problem(h, model.problem, {
              onPress: Message.Load({ noteId: h.props.noteId }),
            }),
          model.deleted &&
            text(h, "This note was deleted.", type.subheadline, theme.muted),
          model.loaded &&
            !model.loading &&
            !model.deleted &&
            model.problem === null &&
            note === null &&
            text(
              h,
              "This note is no longer available.",
              type.subheadline,
              theme.muted,
            ),
          note !== null &&
            h.view.style({ gap: 14 }).children(
              model.header !== null &&
                article === null &&
                text(
                  h,
                  "Article no longer in your library",
                  type.caption,
                  theme.muted,
                ),
              typeof note.prompt === "string" &&
                note.prompt !== "" &&
                text(h, note.prompt, type.subheadline, theme.muted),
              note.selectedText !== "" && quoteText(h, note.selectedText, 3),
              model.actionProblem !== null &&
                problem(
                  h,
                  model.actionProblem,
                  model.lastFailedAction === null
                    ? undefined
                    : {
                        onPress:
                          model.lastFailedAction === "save"
                            ? Message.Save()
                            : Message.DeleteDecision({ confirmed: true }),
                        disabled: busy,
                      },
                ),
              model.saving && loading(h, "Saving…"),
              model.deleting && loading(h, "Deleting…"),
              model.justSaved && text(h, "Saved.", type.caption, theme.muted),
              h.input
                .value(model.draft)
                .prop("placeholder", "Write your note")
                .prop("placeholderTextColor", theme.muted)
                .prop("multiline", true)
                .prop("scrollEnabled", false)
                .prop("editable", !busy)
                .prop("accessibilityLabel", "Your note")
                .on("input", ({ value }) => Message.ChangeDraft({ value }))
                .style({
                  minHeight: 320,
                  fontSize: 17,
                  color: theme.ink,
                  textAlignVertical: "top",
                }),
            ),
        ),
    );
  },
});

export const NoteScreen = Component.provide(
  NoteView,
  Layer.mergeAll(LoadNote.layer, SaveNote.layer, DeleteNote.layer),
);
