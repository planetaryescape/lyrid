import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Button,
  Keyboard,
  SafeArea,
} from "@effect/ui-native/kit";
import { Effect, Match, Redacted, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { StoryGeneration } from "../library/LibraryModels";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import {
  LoadMarginNote,
  loadMarginNoteResultFields,
  MARGIN_NOTE_AUTOSAVE_DELAY,
  MarginNoteEvents,
  MarginNoteFailureReason,
  marginNoteFailureText,
  marginNoteLoadFailureText,
  MarginNoteTarget,
  NoteWriteState,
  SaveMarginNote,
  saveMarginNoteResultFields,
} from "./MarginNoteCommand";

const INPUT_STYLE = {
  minHeight: 120,
  padding: 14,
  borderWidth: 1,
  borderColor: "#5e6659",
  borderRadius: 8,
  color: "#252b22",
  fontSize: 17,
  lineHeight: 24,
  textAlignVertical: "top",
} as const;

const DISCARD_PROMPT_TEXT =
  "Your note hasn't been saved. Leave without saving your changes?";

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const dismissKeyboard = () => Keyboard.Dismiss.make().pipe(Command.asNoop);

const EditorPhase = UiSchema.TaggedEnum({
  Loading: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
  },
  LoadFailed: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    reason: MarginNoteFailureReason,
  },
  Loaded: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
    passage: Schema.Redacted(Schema.String),
    committedText: Schema.Redacted(Schema.String),
    committedGeneration: StoryGeneration,
    draftText: Schema.Redacted(Schema.String),
    draftRevision: NonNegativeInt,
    writeState: NoteWriteState,
    flushAfterSave: Schema.Boolean,
    closeAfterSave: Schema.Boolean,
    confirmingDiscard: Schema.Boolean,
    hasSaved: Schema.Boolean,
  },
});
type EditorPhase = typeof EditorPhase.Type;
type LoadedEditorPhase = Extract<EditorPhase, { readonly _tag: "Loaded" }>;

const Model = Schema.Struct({
  loadAttemptId: NonNegativeInt,
  nextSaveAttemptId: NonNegativeInt,
  phase: EditorPhase,
});

const Message = UiSchema.TaggedEnum({
  TargetChanged: { target: MarginNoteTarget },
  RetryLoad: {},
  DraftChanged: { text: Schema.Redacted(Schema.String) },
  AutosaveDue: { draftRevision: NonNegativeInt },
  FlushIfEditing: {},
  SaveRequested: {},
  RetrySave: {},
  CloseRequested: {},
  KeepEditing: {},
  ConfirmDiscardAndClose: {},
  AppActivated: {},
  ...loadMarginNoteResultFields,
  ...saveMarginNoteResultFields,
});

function hasUnsavedChanges(phase: LoadedEditorPhase): boolean {
  return (
    Redacted.value(phase.draftText) !== Redacted.value(phase.committedText)
  );
}

function isDirtyDuringSave(phase: LoadedEditorPhase): boolean {
  return (
    phase.writeState._tag === "SavingOnDevice" &&
    phase.draftRevision !== phase.writeState.savingDraftRevision &&
    Redacted.value(phase.draftText) !==
      Redacted.value(phase.writeState.savingText)
  );
}

function beginSave(
  phase: LoadedEditorPhase,
  attemptId: number,
  closeAfterSave: boolean,
) {
  return {
    nextPhase: EditorPhase.Loaded({
      ...phase,
      writeState: NoteWriteState.SavingOnDevice({
        attemptId,
        savingDraftRevision: phase.draftRevision,
        savingText: phase.draftText,
      }),
      flushAfterSave: false,
      closeAfterSave,
      confirmingDiscard: false,
    }),
    command: SaveMarginNote.make({
      attemptId,
      storyId: phase.storyId,
      paragraphIndex: phase.paragraphIndex,
      expectedGeneration: phase.committedGeneration,
      text: phase.draftText,
    }),
  };
}

function loadedStatusText(phase: LoadedEditorPhase): string {
  return NoteWriteState.match(phase.writeState, {
    Editing: () => {
      if (hasUnsavedChanges(phase)) return "Unsaved changes.";
      return Redacted.value(phase.committedText).length > 0
        ? "No unsaved changes."
        : "Ready to write.";
    },
    SavingOnDevice: () => "Saving on this device…",
    SavedOnDevice: () => "Saved on this device.",
    SaveFailed: ({ reason }) => marginNoteFailureText[reason],
  });
}

/** Focused Effect UI margin note editor for a single guest story paragraph. */
export const MarginNoteEditor = Native.component({
  name: "MarginNoteEditor",
  props: MarginNoteTarget,
  model: Model,
  message: Message,
  events: MarginNoteEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loadAttemptId: 1,
      nextSaveAttemptId: 1,
      phase: EditorPhase.Loading({
        storyId: $.props.storyId,
        paragraphIndex: $.props.paragraphIndex,
      }),
    }).run(
      LoadMarginNote.make({
        loadAttemptId: 1,
        storyId: $.props.storyId,
        paragraphIndex: $.props.paragraphIndex,
        reload: false,
      }),
    ),
  onPropsChange: (props, previous) =>
    props.storyId.toLowerCase() !== previous.storyId.toLowerCase() ||
    props.paragraphIndex !== previous.paragraphIndex
      ? Message.TargetChanged({ target: props })
      : undefined,
  update: {
    TargetChanged: ($, { target }) => {
      const loadAttemptId = $.model.loadAttemptId + 1;
      return $.evolve({
        loadAttemptId,
        phase: EditorPhase.Loading({
          storyId: target.storyId,
          paragraphIndex: target.paragraphIndex,
        }),
      }).run(
        LoadMarginNote.make({
          loadAttemptId,
          storyId: target.storyId,
          paragraphIndex: target.paragraphIndex,
          reload: false,
        }),
      );
    },
    RetryLoad: ($) => {
      if ($.model.phase._tag !== "LoadFailed") return $;
      const { storyId, paragraphIndex } = $.model.phase;
      const loadAttemptId = $.model.loadAttemptId + 1;
      return $.evolve({
        loadAttemptId,
        phase: EditorPhase.Loading({ storyId, paragraphIndex }),
      }).run(
        LoadMarginNote.make({
          loadAttemptId,
          storyId,
          paragraphIndex,
          reload: true,
        }),
      );
    },
    Loaded: ($, loaded) => {
      if (
        loaded.loadAttemptId !== $.model.loadAttemptId ||
        $.model.phase._tag !== "Loading"
      ) {
        return $;
      }
      return $.evolve({
        phase: EditorPhase.Loaded({
          storyId: loaded.storyId,
          paragraphIndex: loaded.paragraphIndex,
          passage: loaded.passage,
          committedText: loaded.note,
          committedGeneration: loaded.generation,
          draftText: loaded.note,
          draftRevision: 0,
          writeState: NoteWriteState.Editing(),
          flushAfterSave: false,
          closeAfterSave: false,
          confirmingDiscard: false,
          hasSaved: false,
        }),
      });
    },
    LoadFailed: ($, { loadAttemptId, reason }) => {
      if (
        loadAttemptId !== $.model.loadAttemptId ||
        $.model.phase._tag !== "Loading"
      ) {
        return $;
      }
      const { storyId, paragraphIndex } = $.model.phase;
      return $.evolve({
        phase: EditorPhase.LoadFailed({ storyId, paragraphIndex, reason }),
      }).run(announce(marginNoteLoadFailureText[reason]));
    },
    DraftChanged: ($, { text }) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      if (Redacted.value(text) === Redacted.value(phase.draftText)) return $;
      const draftRevision = phase.draftRevision + 1;
      const resetToEditing = () =>
        $.evolve({
          phase: EditorPhase.Loaded({
            ...phase,
            draftText: text,
            draftRevision,
            writeState: NoteWriteState.Editing(),
            flushAfterSave: false,
            closeAfterSave: false,
            confirmingDiscard: false,
          }),
        });
      return NoteWriteState.match(phase.writeState, {
        SavingOnDevice: () =>
          $.evolve({
            phase: EditorPhase.Loaded({
              ...phase,
              draftText: text,
              draftRevision,
              closeAfterSave: false,
              confirmingDiscard: false,
            }),
          }),
        Editing: resetToEditing,
        SavedOnDevice: resetToEditing,
        SaveFailed: resetToEditing,
      });
    },
    AutosaveDue: ($, { draftRevision }) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      if (
        phase.writeState._tag !== "Editing" ||
        phase.draftRevision !== draftRevision ||
        !hasUnsavedChanges(phase)
      ) {
        return $;
      }
      const attemptId = $.model.nextSaveAttemptId;
      const { nextPhase, command } = beginSave(phase, attemptId, false);
      return $.evolve({
        nextSaveAttemptId: attemptId + 1,
        phase: nextPhase,
      }).run(command);
    },
    AppActivated: ($) => $,
    FlushIfEditing: ($) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      return NoteWriteState.match(phase.writeState, {
        SavingOnDevice: () =>
          isDirtyDuringSave(phase)
            ? $.evolve({
                phase: EditorPhase.Loaded({ ...phase, flushAfterSave: true }),
              })
            : $,
        Editing: () => {
          if (!hasUnsavedChanges(phase)) return $;
          const attemptId = $.model.nextSaveAttemptId;
          const { nextPhase, command } = beginSave(phase, attemptId, false);
          return $.evolve({
            nextSaveAttemptId: attemptId + 1,
            phase: nextPhase,
          }).run(command);
        },
        SavedOnDevice: () => $,
        SaveFailed: () => $,
      });
    },
    SaveRequested: ($) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      const startExplicitSave = () => {
        if (!hasUnsavedChanges(phase)) return $;
        const attemptId = $.model.nextSaveAttemptId;
        const { nextPhase, command } = beginSave(phase, attemptId, false);
        return $.evolve({
          nextSaveAttemptId: attemptId + 1,
          phase: nextPhase,
        }).run(command);
      };
      return NoteWriteState.match(phase.writeState, {
        SavingOnDevice: () =>
          isDirtyDuringSave(phase)
            ? $.evolve({
                phase: EditorPhase.Loaded({ ...phase, flushAfterSave: true }),
              })
            : $,
        Editing: startExplicitSave,
        SaveFailed: startExplicitSave,
        SavedOnDevice: () => $,
      });
    },
    RetrySave: ($) => {
      if (
        $.model.phase._tag !== "Loaded" ||
        $.model.phase.writeState._tag !== "SaveFailed"
      ) {
        return $;
      }
      const attemptId = $.model.nextSaveAttemptId;
      const { nextPhase, command } = beginSave($.model.phase, attemptId, false);
      return $.evolve({
        nextSaveAttemptId: attemptId + 1,
        phase: nextPhase,
      }).run(command);
    },
    CloseRequested: ($) =>
      EditorPhase.match($.model.phase, {
        Loading: ({ storyId, paragraphIndex }) =>
          $.run(dismissKeyboard()).emit(
            MarginNoteEvents.Closed({
              storyId,
              paragraphIndex,
              outcome: "clean",
            }),
          ),
        LoadFailed: ({ storyId, paragraphIndex }) =>
          $.run(dismissKeyboard()).emit(
            MarginNoteEvents.Closed({
              storyId,
              paragraphIndex,
              outcome: "clean",
            }),
          ),
        Loaded: (phase) =>
          NoteWriteState.match(phase.writeState, {
            SavingOnDevice: () =>
              $.evolve({
                phase: EditorPhase.Loaded({
                  ...phase,
                  closeAfterSave: true,
                  flushAfterSave:
                    phase.flushAfterSave || isDirtyDuringSave(phase),
                  confirmingDiscard: false,
                }),
              }).run(dismissKeyboard()),
            SaveFailed: () =>
              $.evolve({
                phase: EditorPhase.Loaded({
                  ...phase,
                  confirmingDiscard: true,
                }),
              })
                .run(dismissKeyboard())
                .run(announce(DISCARD_PROMPT_TEXT)),
            Editing: () => {
              if (!hasUnsavedChanges(phase)) {
                return $.run(dismissKeyboard()).emit(
                  MarginNoteEvents.Closed({
                    storyId: phase.storyId,
                    paragraphIndex: phase.paragraphIndex,
                    outcome: phase.hasSaved ? "saved" : "clean",
                  }),
                );
              }
              const attemptId = $.model.nextSaveAttemptId;
              const { nextPhase, command } = beginSave(phase, attemptId, true);
              return $.evolve({
                nextSaveAttemptId: attemptId + 1,
                phase: nextPhase,
              })
                .run(dismissKeyboard())
                .run(command);
            },
            SavedOnDevice: () =>
              $.run(dismissKeyboard()).emit(
                MarginNoteEvents.Closed({
                  storyId: phase.storyId,
                  paragraphIndex: phase.paragraphIndex,
                  outcome: "saved",
                }),
              ),
          }),
      }),
    KeepEditing: ($) => {
      if ($.model.phase._tag !== "Loaded" || !$.model.phase.confirmingDiscard) {
        return $;
      }
      return $.evolve({
        phase: EditorPhase.Loaded({
          ...$.model.phase,
          confirmingDiscard: false,
        }),
      });
    },
    ConfirmDiscardAndClose: ($) => {
      if ($.model.phase._tag !== "Loaded" || !$.model.phase.confirmingDiscard) {
        return $;
      }
      const { storyId, paragraphIndex } = $.model.phase;
      return $.evolve({
        phase: EditorPhase.Loaded({
          ...$.model.phase,
          confirmingDiscard: false,
        }),
      })
        .run(dismissKeyboard())
        .emit(
          MarginNoteEvents.Closed({
            storyId,
            paragraphIndex,
            outcome: "discarded",
          }),
        );
    },
    SaveSucceeded: ($, { attemptId, revision, generation }) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      if (
        phase.writeState._tag !== "SavingOnDevice" ||
        phase.writeState.attemptId !== attemptId
      ) {
        return $;
      }
      const savedText = phase.writeState.savingText;
      const savedEvent = MarginNoteEvents.Saved({
        storyId: phase.storyId,
        paragraphIndex: phase.paragraphIndex,
        revision,
        generation,
      });
      const updatedBase = EditorPhase.Loaded({
        ...phase,
        committedText: savedText,
        committedGeneration: generation,
        hasSaved: true,
      });
      if (Redacted.value(phase.draftText) === Redacted.value(savedText)) {
        const settled = $.evolve({
          phase: EditorPhase.Loaded({
            ...updatedBase,
            writeState: NoteWriteState.SavedOnDevice({ revision, generation }),
            flushAfterSave: false,
            closeAfterSave: false,
            confirmingDiscard: false,
          }),
        }).emit(savedEvent);
        return phase.closeAfterSave
          ? settled.emit(
              MarginNoteEvents.Closed({
                storyId: phase.storyId,
                paragraphIndex: phase.paragraphIndex,
                outcome: "saved",
              }),
            )
          : settled.run(announce("Saved on this device."));
      }
      if (phase.closeAfterSave || phase.flushAfterSave) {
        const nextAttemptId = $.model.nextSaveAttemptId;
        const { nextPhase, command } = beginSave(
          updatedBase,
          nextAttemptId,
          phase.closeAfterSave,
        );
        return $.evolve({
          nextSaveAttemptId: nextAttemptId + 1,
          phase: nextPhase,
        })
          .emit(savedEvent)
          .run(command);
      }
      return $.evolve({
        phase: EditorPhase.Loaded({
          ...updatedBase,
          writeState: NoteWriteState.Editing(),
          flushAfterSave: false,
          closeAfterSave: false,
          confirmingDiscard: false,
        }),
      }).emit(savedEvent);
    },
    SaveFailed: ($, { attemptId, reason }) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      if (
        phase.writeState._tag !== "SavingOnDevice" ||
        phase.writeState.attemptId !== attemptId
      ) {
        return $;
      }
      return $.evolve({
        phase: EditorPhase.Loaded({
          ...phase,
          writeState: NoteWriteState.SaveFailed({ reason }),
          flushAfterSave: false,
          closeAfterSave: false,
          confirmingDiscard: false,
        }),
      }).run(announce(marginNoteFailureText[reason]));
    },
  },
  subscriptions: ({ model }) => {
    const autosave =
      model.phase._tag === "Loaded" &&
      model.phase.writeState._tag === "Editing" &&
      hasUnsavedChanges(model.phase)
        ? Subscription.make(
            "margin-note-autosave",
            [
              model.phase.storyId,
              model.phase.paragraphIndex,
              model.phase.draftRevision,
            ],
            ([_storyId, _paragraphIndex, draftRevision]) =>
              Stream.fromEffect(
                Effect.sleep(MARGIN_NOTE_AUTOSAVE_DELAY).pipe(
                  Effect.as(Message.AutosaveDue({ draftRevision })),
                ),
              ),
          )
        : false;
    return [
      autosave,
      AppState.onChange((state) =>
        Match.value(state).pipe(
          Match.when("active", () => Message.AppActivated()),
          Match.when("inactive", () => Message.FlushIfEditing()),
          Match.when("background", () => Message.FlushIfEditing()),
          Match.when("unknown", () => Message.FlushIfEditing()),
          Match.exhaustive,
        ),
      ),
    ];
  },
  view: (h, model) =>
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.scroll
          .prop("automaticallyAdjustKeyboardInsets", true)
          .prop("keyboardDismissMode", "interactive")
          .keyboardShouldPersistTaps("handled")
          .children(
            h.view.style({ padding: 24, gap: 18 }).children(
              h.text
                .prop("testID", "margin-note-heading")
                .prop("role", "heading")
                .style({ color: "#252b22", fontSize: 26 })
                .children("In the margin"),
              EditorPhase.match(model.phase, {
                Loading: () =>
                  h.view
                    .style({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    })
                    .children(
                      ActivityIndicator(h, {
                        props: { animating: true, color: "#252b22" },
                      }).prop("testID", "margin-note-busy"),
                      h.text
                        .prop("testID", "margin-note-status")
                        .prop("role", "status")
                        .prop("accessibilityLiveRegion", "polite")
                        .style({ color: "#252b22", fontSize: 16 })
                        .children("Opening margin note…"),
                    ),
                LoadFailed: ({ reason }) =>
                  h.view.style({ gap: 16 }).children(
                    h.text
                      .prop("testID", "margin-note-status")
                      .prop("role", "alert")
                      .prop("accessibilityLiveRegion", "polite")
                      .style({ color: "#8c2d19", fontSize: 16, lineHeight: 22 })
                      .children(marginNoteLoadFailureText[reason]),
                    h.view.style({ flexDirection: "row", gap: 12 }).children(
                      Button(h, {
                        props: {
                          label: "Retry",
                          accessibilityLabel: "Retry opening margin note",
                        },
                        onActivate: Message.RetryLoad(),
                      }).prop("testID", "margin-note-retry-load"),
                      Button(h, {
                        props: { label: "Close", bezel: "plain" },
                        onActivate: Message.CloseRequested(),
                      }).prop("testID", "margin-note-close"),
                    ),
                  ),
                Loaded: (phase) => {
                  const isSaving = phase.writeState._tag === "SavingOnDevice";
                  const isFailed = phase.writeState._tag === "SaveFailed";
                  const isDirty = hasUnsavedChanges(phase);
                  const canSave = isSaving
                    ? isDirtyDuringSave(phase) && !phase.flushAfterSave
                    : isDirty;
                  const saveLabel = isSaving ? "Saving…" : "Save";
                  const closeLabel = phase.closeAfterSave ? "Saving…" : "Close";
                  return h.view.style({ gap: 16 }).children(
                    h.text
                      .prop("testID", "margin-note-passage")
                      .prop("numberOfLines", 3)
                      .prop("ellipsizeMode", "tail")
                      .style({
                        color: "#5e6659",
                        fontSize: 15,
                        lineHeight: 22,
                      })
                      .children(Redacted.value(phase.passage)),
                    h.text
                      .style({ color: "#252b22", fontSize: 14 })
                      .children("Your note"),
                    h.input
                      .prop("testID", "margin-note-input")
                      .prop("accessibilityLabel", "Margin note")
                      .prop(
                        "accessibilityHint",
                        "Writes a note beside this paragraph on this device",
                      )
                      .prop("accessibilityState", { busy: isSaving })
                      .prop("value", Redacted.value(phase.draftText))
                      .prop("placeholder", "Write a margin note")
                      .prop("multiline", true)
                      .prop("autoCapitalize", "sentences")
                      .prop("autoCorrect", true)
                      .prop("editable", true)
                      .prop("submitBehavior", "newline")
                      .style(INPUT_STYLE)
                      .on("input", ({ value }) =>
                        Message.DraftChanged({ text: Redacted.make(value) }),
                      )
                      .on("blur", () => Message.FlushIfEditing()),
                    h.view
                      .style({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                      })
                      .children(
                        isSaving &&
                          ActivityIndicator(h, {
                            props: { animating: true, color: "#252b22" },
                          }).prop("testID", "margin-note-busy"),
                        h.text
                          .prop("testID", "margin-note-status")
                          .prop("role", isFailed ? "alert" : "status")
                          .prop("accessibilityLiveRegion", "polite")
                          .style({
                            color: isFailed ? "#8c2d19" : "#252b22",
                            fontSize: 15,
                            lineHeight: 21,
                            flexShrink: 1,
                          })
                          .children(loadedStatusText(phase)),
                      ),
                    phase.confirmingDiscard &&
                      h.view
                        .prop("testID", "margin-note-discard-confirm")
                        .style({ gap: 12, paddingTop: 4 })
                        .children(
                          h.text
                            .prop("testID", "margin-note-discard-prompt")
                            .prop("role", "alert")
                            .style({
                              color: "#8c2d19",
                              fontSize: 15,
                              lineHeight: 21,
                            })
                            .children(DISCARD_PROMPT_TEXT),
                          h.view
                            .style({ flexDirection: "row", gap: 12 })
                            .children(
                              Button(h, {
                                props: {
                                  label: "Keep writing",
                                  bezel: "plain",
                                },
                                onActivate: Message.KeepEditing(),
                              }).prop("testID", "margin-note-keep-editing"),
                              Button(h, {
                                props: {
                                  label: "Leave without saving",
                                  tint: "#8c2d19",
                                },
                                onActivate: Message.ConfirmDiscardAndClose(),
                              }).prop("testID", "margin-note-discard-close"),
                            ),
                        ),
                    h.view.style({ flexDirection: "row", gap: 12 }).children(
                      isFailed
                        ? Button(h, {
                            props: {
                              label: "Retry",
                              accessibilityLabel: "Retry saving margin note",
                            },
                            onActivate: Message.RetrySave(),
                          }).prop("testID", "margin-note-retry")
                        : Button(h, {
                            props: {
                              label: saveLabel,
                              accessibilityLabel: "Save margin note",
                              disabled: !canSave,
                            },
                            onActivate: Message.SaveRequested(),
                          }).prop("testID", "margin-note-save"),
                      Button(h, {
                        props: {
                          label: closeLabel,
                          bezel: "plain",
                          accessibilityLabel: "Close margin note",
                          disabled: phase.closeAfterSave,
                        },
                        onActivate: Message.CloseRequested(),
                      }).prop("testID", "margin-note-close"),
                    ),
                  );
                },
              }),
            ),
          ),
      ),
});
