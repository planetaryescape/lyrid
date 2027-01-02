import { Native } from "@effect/ui-native";
import { Alert, KeyboardAvoidingView } from "@effect/ui-native/kit";
import { Effect, Layer, Option, Result, Schema } from "effect";
import { Command, Component, Renderer, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { loading, problem, screen, text, topBar } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { beginLine, formatTools, wrapSelection } from "./noteFormat";
import { htmlPlain, mergedNote, noteHtml, noteText } from "./noteMarkup";
import { ArticleHeader, fetchArticleHeaders } from "./noteText";
import { iconButton, quoteText } from "./paper";
import {
  enqueueOperations,
  flushAccountWrites,
} from "../../sync/AccountWriteQueue";

const draftRef = Native.ref("note-draft");

const NoteDoc = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  selectedText: Schema.String,
  prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contentPlain: Schema.String,
  content: Schema.optionalKey(Schema.String),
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
  ChangeSelection: { start: Schema.Finite, end: Schema.Finite },
  Format: { mark: Schema.String, line: Schema.Boolean },
  Save: {},
  Saved: {
    content: Schema.String,
    contentPlain: Schema.String,
    updatedAt: Schema.Finite,
  },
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
            yield* flushAccountWrites(api);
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
    text: Schema.String,
    base: Schema.String,
  },
  success: Schema.Union([Message.cases.Saved, Message.cases.SaveFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ noteId, text, base }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const outcome = yield* Effect.gen(function* () {
              const found = yield* api.query(
                "userNotes:getBody",
                { noteId },
                Schema.NullOr(Schema.Struct({ content: Schema.String })),
              );
              if (found === null) {
                return { _tag: "Missing" as const };
              }
              const words = noteHtml(text, base);
              const content =
                found.content === base
                  ? words
                  : mergedNote(words, base, found.content);
              const contentPlain = htmlPlain(content);
              if (content !== found.content) {
                yield* api.mutation(
                  "userNotes:update",
                  { noteId, content, contentPlain },
                  Schema.Null,
                );
              }
              return {
                _tag: "Saved" as const,
                message: Message.Saved({
                  content,
                  contentPlain,
                  updatedAt: Date.now(),
                }),
              };
            }).pipe(
              Effect.match({
                onSuccess: (value) => value,
                onFailure: (error) => ({
                  _tag: "Failed" as const,
                  error,
                }),
              }),
            );
            if (outcome._tag === "Saved") return outcome.message;
            if (outcome._tag === "Missing") {
              return Message.SaveFailed({
                message: "This note is no longer available.",
              });
            }
            if (outcome.error.reason === "offline") {
              const content = noteHtml(text, base);
              const contentPlain = htmlPlain(content);
              const queued = yield* enqueueOperations(api, [
                {
                  _tag: "NoteUpdate",
                  id: `note-update:${noteId}`,
                  noteId,
                  base,
                  text,
                },
              ]);
              if (queued) {
                return Message.Saved({
                  content,
                  contentPlain,
                  updatedAt: Date.now(),
                });
              }
            }
            return Message.SaveFailed({
              message: "Couldn’t save the note. Your words are still here.",
            });
          }),
    ),
  );
}

const PlaceCaret = Command.make(
  "Note.placeCaret",
  { args: { start: Schema.Finite, end: Schema.Finite } },
  ({ start, end }) =>
    Effect.flatMap(
      Renderer.Refs.use((refs) => refs.lookup(draftRef)),
      (node) =>
        Native.Host.useSync((host) => {
          if (Option.isSome(node)) {
            Native.setSelection(host, node.value, start, end);
          }
          return Component.noop;
        }),
    ),
);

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
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const outcome = yield* api
              .mutation("userNotes:remove", { noteId }, Schema.Null)
              .pipe(
                Effect.match({
                  onSuccess: () => ({ _tag: "Done" as const }),
                  onFailure: (error) => ({ _tag: "Failed" as const, error }),
                }),
              );
            if (outcome._tag === "Done") return Message.Deleted();
            if (outcome.error.reason === "offline") {
              const queued = yield* enqueueOperations(api, [
                {
                  _tag: "NoteRemove",
                  id: `note-remove:${noteId}`,
                  noteId,
                },
              ]);
              if (queued) return Message.Deleted();
            }
            return Message.DeleteFailed({ message: outcome.error.message });
          }),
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
    selection: Schema.NullOr(
      Schema.Struct({ start: Schema.Finite, end: Schema.Finite }),
    ),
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
      selection: null,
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
    Loaded: ($, { note, header }) => {
      const loadedWords = () => {
        if (note === null) return "";
        return note.content === undefined
          ? note.contentPlain
          : noteText(note.content);
      };
      const words = loadedWords();
      return $.evolve({
        loading: false,
        loaded: true,
        note,
        header,
        draft: words,
        selection: null,
        savedText: words,
        problem: null,
      });
    },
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
    ChangeSelection: ($, selection) => $.evolve({ selection }),
    Format: ($, { mark, line }) => {
      if ($.model.saving || $.model.deleting) return $;
      const end = $.model.draft.length;
      const selection = $.model.selection ?? { start: end, end };
      const edit = (line ? beginLine : wrapSelection)(
        {
          text: $.model.draft,
          start: Math.min(selection.start, end),
          end: Math.min(selection.end, end),
        },
        mark,
      );
      return $.evolve({
        draft: edit.text,
        selection: { start: edit.start, end: edit.end },
        justSaved: false,
        actionProblem: null,
      }).run(PlaceCaret.make({ start: edit.start, end: edit.end }));
    },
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
          text: trimmed,
          base: $.model.note.content ?? noteHtml($.model.note.contentPlain),
        }),
      );
    },
    Saved: ($, { content, contentPlain, updatedAt }) => {
      const words = noteText(content);
      return $.evolve({
        saving: false,
        draft: words,
        selection: null,
        savedText: words,
        justSaved: true,
        actionProblem: null,
        lastFailedAction: null,
        note: $.model.note
          ? { ...$.model.note, content, contentPlain, updatedAt }
          : null,
      });
    },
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
        $.model.note !== null &&
        $.model.draft.trim() !== $.model.savedText.trim();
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
    const note =
      model.note !== null && model.note._id === h.props.noteId
        ? model.note
        : null;
    const article = model.header?.article ?? null;
    const status = () => {
      if (model.saving) return loading(h, "Saving…");
      if (model.deleting) return loading(h, "Deleting…");
      if (model.justSaved) return text(h, "Saved.", type.caption, theme.muted);
      return false;
    };

    const barMessage = (id: string) => {
      if (id === "cancel") return Message.Back();
      return id === "delete" ? Message.AskDelete() : Message.Save();
    };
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
        onPress: (id) => barMessage(id),
        onSelect: () =>
          note === null
            ? undefined
            : Message.OpenArticle({ articleId: note.articleId }),
      }),
      KeyboardAvoidingView(h, {
        props: { behavior: "padding" },
        view: (avoiding) =>
          avoiding.root(h.view.style({ flex: 1 })).children(
            h.view
              .style({
                flex: 1,
                gap: 14,
                paddingHorizontal: 20,
                paddingVertical: 12,
              })
              .children(
                model.loading && note === null && loading(h, "Loading note"),
                model.problem !== null &&
                  problem(h, model.problem, {
                    onPress: Message.Load({ noteId: h.props.noteId }),
                  }),
                model.deleted &&
                  text(
                    h,
                    "This note was deleted.",
                    type.subheadline,
                    theme.muted,
                  ),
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
                  model.header !== null &&
                  article === null &&
                  text(
                    h,
                    "Article no longer in your library",
                    type.caption,
                    theme.muted,
                  ),
                note !== null &&
                  typeof note.prompt === "string" &&
                  note.prompt !== "" &&
                  text(h, note.prompt, type.subheadline, theme.muted),
                note !== null &&
                  note.selectedText !== "" &&
                  quoteText(h, note.selectedText, 3),
                note !== null &&
                  h.view
                    .style({ minHeight: 44, justifyContent: "center" })
                    .children(status()),
                note !== null &&
                  h.input
                    .key("draft")
                    .ref(draftRef)
                    .value(model.draft)
                    .prop("placeholder", "Write your note")
                    .prop("placeholderTextColor", theme.muted)
                    .prop("multiline", true)
                    .prop("autoFocus", true)
                    .prop("editable", !busy)
                    .prop("accessibilityLabel", "Your note")
                    .on("input", ({ value }) => Message.ChangeDraft({ value }))
                    .on("selectionChange", ({ selection }) =>
                      Message.ChangeSelection(selection),
                    )
                    .style({
                      flex: 1,
                      fontSize: 17,
                      color: theme.ink,
                      textAlignVertical: "top",
                    }),
                note !== null &&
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
                note !== null &&
                  h.view
                    .key("tools")
                    .style({
                      flexDirection: "row",
                      justifyContent: "space-between",
                    })
                    .children(
                      ...formatTools.map((tool) =>
                        iconButton(h, {
                          symbol: tool.symbol,
                          label: tool.label,
                          disabled: busy,
                          onPress: Message.Format({
                            mark: tool.mark,
                            line: tool.line,
                          }),
                        }).key(tool.label),
                      ),
                    ),
              ),
          ),
      }),
    );
  },
});

export const NoteScreen = Component.provide(
  NoteView,
  Layer.mergeAll(LoadNote.layer, SaveNote.layer, DeleteNote.layer),
);
