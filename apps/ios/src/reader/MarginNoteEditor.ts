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
import { StoreRevision } from "../library/LibraryPersistence";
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

const BUTTON_ROW_STYLE = {
  flexDirection: "row",
  flexWrap: "wrap",
  gap: 12,
} as const;

const DISCARD_CLOSE_PROMPT =
  "Your note hasn't been saved. Leave without saving your changes?";
const DISCARD_SWITCH_PROMPT =
  "Your note hasn't been saved. Switch paragraphs without saving your changes?";
const CONFLICT_TEXT =
  "This note changed elsewhere on this device. Your draft is still here.";

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const dismissKeyboard = () => Keyboard.Dismiss.make().pipe(Command.asNoop);

const AfterSave = UiSchema.TaggedEnum({
  Idle: {},
  Flush: {},
  Close: {},
  SwitchTarget: { target: MarginNoteTarget },
});
type AfterSave = typeof AfterSave.Type;

const PendingExit = UiSchema.TaggedEnum({
  None: {},
  Close: {},
  SwitchTarget: { target: MarginNoteTarget },
});
type PendingExit = typeof PendingExit.Type;

/** Explicit local persistence lifecycle for a guest paragraph margin note. */
export const NoteWriteState = UiSchema.TaggedEnum({
  Editing: {},
  SavingOnDevice: {
    attemptId: NonNegativeInt,
    savingText: Schema.Redacted(Schema.String),
    afterSave: AfterSave,
  },
  RefreshingForSave: {
    loadAttemptId: NonNegativeInt,
    afterSave: AfterSave,
  },
  SavedOnDevice: {
    revision: StoreRevision,
    generation: StoryGeneration,
  },
  SaveFailed: {
    reason: MarginNoteFailureReason,
    confirmingDiscard: Schema.Boolean,
    pendingExit: PendingExit,
  },
  Conflict: {
    confirmingDiscard: Schema.Boolean,
    pendingExit: PendingExit,
  },
});
export type NoteWriteState = typeof NoteWriteState.Type;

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
    hasSaved: Schema.Boolean,
  },
});
type EditorPhase = typeof EditorPhase.Type;
type LoadedEditorPhase = Extract<EditorPhase, { readonly _tag: "Loaded" }>;

const Model = Schema.Struct({
  loadAttemptId: NonNegativeInt,
  nextSaveAttemptId: NonNegativeInt,
  appActive: Schema.Boolean,
  phase: EditorPhase,
});

const Message = UiSchema.TaggedEnum({
  TargetChanged: { target: MarginNoteTarget },
  RetryLoad: {},
  DraftChanged: { text: Schema.Redacted(Schema.String) },
  AutosaveDue: { draftRevision: NonNegativeInt },
  InputBlurred: {},
  SaveRequested: {},
  RetrySave: {},
  KeepMyDraft: {},
  UseSavedVersion: {},
  CloseRequested: {},
  KeepEditing: {},
  ConfirmDiscardAndClose: {},
  AppActivated: {},
  AppDeactivated: {},
  ...loadMarginNoteResultFields,
  ...saveMarginNoteResultFields,
});

function sameTarget(a: MarginNoteTarget, b: MarginNoteTarget): boolean {
  return (
    a.storyId.toLowerCase() === b.storyId.toLowerCase() &&
    a.paragraphIndex === b.paragraphIndex
  );
}

function hasUnsavedChanges(phase: LoadedEditorPhase): boolean {
  return (
    Redacted.value(phase.draftText) !== Redacted.value(phase.committedText)
  );
}

function isDirtyDuringSave(phase: LoadedEditorPhase): boolean {
  return (
    phase.writeState._tag === "SavingOnDevice" &&
    Redacted.value(phase.draftText) !==
      Redacted.value(phase.writeState.savingText)
  );
}

function isDismissBlocked(phase: EditorPhase): boolean {
  return EditorPhase.match(phase, {
    Loading: () => false,
    LoadFailed: () => false,
    Loaded: (loaded) =>
      NoteWriteState.match(loaded.writeState, {
        Editing: () => hasUnsavedChanges(loaded),
        SavingOnDevice: () => true,
        RefreshingForSave: () => true,
        SavedOnDevice: () => false,
        SaveFailed: () => true,
        Conflict: () => true,
      }),
  });
}

function pendingExitFrom(afterSave: AfterSave): PendingExit {
  return AfterSave.match(afterSave, {
    Idle: () => PendingExit.None(),
    Flush: () => PendingExit.None(),
    Close: () => PendingExit.Close(),
    SwitchTarget: ({ target }) => PendingExit.SwitchTarget({ target }),
  });
}

function afterSaveFrom(pendingExit: PendingExit): AfterSave {
  return PendingExit.match(pendingExit, {
    None: () => AfterSave.Idle(),
    Close: () => AfterSave.Close(),
    SwitchTarget: ({ target }) => AfterSave.SwitchTarget({ target }),
  });
}

function discardPromptText(pendingExit: PendingExit): string {
  return pendingExit._tag === "SwitchTarget"
    ? DISCARD_SWITCH_PROMPT
    : DISCARD_CLOSE_PROMPT;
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
    RefreshingForSave: () => "Checking latest note on this device…",
    SavedOnDevice: () => "Saved on this device.",
    SaveFailed: ({ reason }) => marginNoteFailureText[reason],
    Conflict: () => CONFLICT_TEXT,
  });
}

const EditorDefinition = Native.component({
  name: "MarginNoteEditor",
  props: MarginNoteTarget,
  model: Model,
  message: Message,
  events: MarginNoteEvents,
  restore: false,
});

type UpdateContext = Parameters<
  Parameters<typeof EditorDefinition.make>[0]["update"] extends infer U
    ? U extends { readonly SaveRequested: infer F }
      ? F
      : never
    : never
>[0];

function transitionPhase(
  $: UpdateContext,
  nextPhase: EditorPhase,
  updates?: {
    readonly loadAttemptId?: number;
    readonly nextSaveAttemptId?: number;
    readonly appActive?: boolean;
  },
) {
  const prevPhase = $.model.phase;
  const prevBlocked = isDismissBlocked(prevPhase);
  const nextBlocked = isDismissBlocked(nextPhase);
  const step = $.evolve({
    phase: nextPhase,
    ...(updates?.loadAttemptId !== undefined
      ? { loadAttemptId: updates.loadAttemptId }
      : {}),
    ...(updates?.nextSaveAttemptId !== undefined
      ? { nextSaveAttemptId: updates.nextSaveAttemptId }
      : {}),
    ...(updates?.appActive !== undefined
      ? { appActive: updates.appActive }
      : {}),
  });
  if (prevBlocked === nextBlocked) return step;
  const guardTarget = nextBlocked ? nextPhase : prevPhase;
  return step.emit(
    MarginNoteEvents.DismissGuardChanged({
      storyId: guardTarget.storyId,
      paragraphIndex: guardTarget.paragraphIndex,
      blocked: nextBlocked,
    }),
  );
}

type EditorStep = ReturnType<typeof transitionPhase>;

function announceIfActive(
  step: EditorStep,
  appActive: boolean,
  announcement: string,
): EditorStep {
  return appActive ? step.run(announce(announcement)) : step;
}

function withWriteState(
  $: UpdateContext,
  phase: LoadedEditorPhase,
  writeState: NoteWriteState,
): EditorStep {
  return transitionPhase($, EditorPhase.Loaded({ ...phase, writeState }));
}

function promptDiscard(
  $: UpdateContext,
  phase: LoadedEditorPhase,
  writeState: NoteWriteState,
  prompt: string,
): EditorStep {
  return announceIfActive(
    withWriteState($, phase, writeState).run(dismissKeyboard()),
    $.model.appActive,
    prompt,
  );
}

function startLoad(
  $: UpdateContext,
  target: MarginNoteTarget,
  reload: boolean,
) {
  const loadAttemptId = $.model.loadAttemptId + 1;
  return transitionPhase(
    $,
    EditorPhase.Loading({
      storyId: target.storyId,
      paragraphIndex: target.paragraphIndex,
    }),
    { loadAttemptId },
  ).run(
    LoadMarginNote.make({
      loadAttemptId,
      storyId: target.storyId,
      paragraphIndex: target.paragraphIndex,
      reload,
    }),
  );
}

function startSave(
  $: UpdateContext,
  phase: LoadedEditorPhase,
  afterSave: AfterSave,
  updates?: { readonly appActive?: boolean },
) {
  const attemptId = $.model.nextSaveAttemptId;
  return transitionPhase(
    $,
    EditorPhase.Loaded({
      ...phase,
      writeState: NoteWriteState.SavingOnDevice({
        attemptId,
        savingText: phase.draftText,
        afterSave,
      }),
    }),
    {
      nextSaveAttemptId: attemptId + 1,
      ...(updates?.appActive !== undefined
        ? { appActive: updates.appActive }
        : {}),
    },
  ).run(
    SaveMarginNote.make({
      attemptId,
      storyId: phase.storyId,
      paragraphIndex: phase.paragraphIndex,
      expectedGeneration: phase.committedGeneration,
      text: phase.draftText,
    }),
  );
}

function startRefreshForSave(
  $: UpdateContext,
  phase: LoadedEditorPhase,
  afterSave: AfterSave,
) {
  const loadAttemptId = $.model.loadAttemptId + 1;
  return transitionPhase(
    $,
    EditorPhase.Loaded({
      ...phase,
      writeState: NoteWriteState.RefreshingForSave({
        loadAttemptId,
        afterSave,
      }),
    }),
    { loadAttemptId },
  ).run(
    LoadMarginNote.make({
      loadAttemptId,
      storyId: phase.storyId,
      paragraphIndex: phase.paragraphIndex,
      reload: true,
    }),
  );
}

function flushIfEditing(
  $: UpdateContext,
  updates?: { readonly appActive?: boolean },
) {
  const keepOrUpdateApp = () =>
    updates?.appActive !== undefined
      ? $.evolve({ appActive: updates.appActive })
      : $;
  if ($.model.phase._tag !== "Loaded") {
    return keepOrUpdateApp();
  }
  const phase = $.model.phase;
  return NoteWriteState.match(phase.writeState, {
    SavingOnDevice: (saving) => {
      if (!isDirtyDuringSave(phase) || saving.afterSave._tag !== "Idle") {
        return keepOrUpdateApp();
      }
      return transitionPhase(
        $,
        EditorPhase.Loaded({
          ...phase,
          writeState: NoteWriteState.SavingOnDevice({
            ...saving,
            afterSave: AfterSave.Flush(),
          }),
        }),
        updates,
      );
    },
    Editing: () =>
      hasUnsavedChanges(phase)
        ? startSave($, phase, AfterSave.Idle(), updates)
        : keepOrUpdateApp(),
    RefreshingForSave: keepOrUpdateApp,
    SavedOnDevice: keepOrUpdateApp,
    SaveFailed: keepOrUpdateApp,
    Conflict: keepOrUpdateApp,
  });
}

function finishCleanTransition(
  $: UpdateContext,
  phase: LoadedEditorPhase,
  afterSave: AfterSave,
  outcome: "clean" | "saved",
) {
  return AfterSave.match(afterSave, {
    SwitchTarget: ({ target }) => startLoad($, target, false),
    Close: () =>
      transitionPhase(
        $,
        EditorPhase.Loaded({
          ...phase,
          writeState: NoteWriteState.Editing(),
        }),
      ).emit(
        MarginNoteEvents.Closed({
          storyId: phase.storyId,
          paragraphIndex: phase.paragraphIndex,
          outcome,
        }),
      ),
    Idle: () =>
      transitionPhase(
        $,
        EditorPhase.Loaded({
          ...phase,
          writeState: NoteWriteState.Editing(),
        }),
      ),
    Flush: () =>
      transitionPhase(
        $,
        EditorPhase.Loaded({
          ...phase,
          writeState: NoteWriteState.Editing(),
        }),
      ),
  });
}

/**
 * Focused Effect UI margin note editor for a single guest story paragraph.
 *
 * Host contract:
 * - Provide `LoadMarginNote.layer` and `SaveMarginNote.layer` backed by a
 *   process- or library-scoped `ReadingLibrary`.
 * - Honour `MarginNoteEvents.DismissGuardChanged`: block interactive sheet or
 *   back-swipe dismissal while `blocked` is `true`, and unmount only after
 *   `MarginNoteEvents.Closed`.
 * - Pass only `{ storyId, paragraphIndex }` props; never pass passage or note
 *   text through route parameters.
 */
export const MarginNoteEditor = EditorDefinition.make({
  init: ($) =>
    $.set({
      loadAttemptId: 1,
      nextSaveAttemptId: 1,
      appActive: true,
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
    sameTarget(props, previous)
      ? undefined
      : Message.TargetChanged({ target: props }),
  update: {
    TargetChanged: ($, { target }) =>
      EditorPhase.match($.model.phase, {
        Loading: () => startLoad($, target, false),
        LoadFailed: () => startLoad($, target, false),
        Loaded: (phase) => {
          if (sameTarget(phase, target)) {
            return NoteWriteState.match(phase.writeState, {
              SavingOnDevice: (saving) =>
                saving.afterSave._tag === "SwitchTarget"
                  ? withWriteState(
                      $,
                      phase,
                      NoteWriteState.SavingOnDevice({
                        ...saving,
                        afterSave: AfterSave.Idle(),
                      }),
                    )
                  : $,
              RefreshingForSave: (refreshing) =>
                refreshing.afterSave._tag === "SwitchTarget"
                  ? withWriteState(
                      $,
                      phase,
                      NoteWriteState.RefreshingForSave({
                        ...refreshing,
                        afterSave: AfterSave.Idle(),
                      }),
                    )
                  : $,
              SaveFailed: (failed) =>
                failed.pendingExit._tag === "SwitchTarget"
                  ? withWriteState(
                      $,
                      phase,
                      NoteWriteState.SaveFailed({
                        ...failed,
                        confirmingDiscard: false,
                        pendingExit: PendingExit.None(),
                      }),
                    )
                  : $,
              Conflict: (conflict) =>
                conflict.pendingExit._tag === "SwitchTarget"
                  ? withWriteState(
                      $,
                      phase,
                      NoteWriteState.Conflict({
                        confirmingDiscard: false,
                        pendingExit: PendingExit.None(),
                      }),
                    )
                  : $,
              Editing: () => $,
              SavedOnDevice: () => $,
            });
          }
          const switchAfter = AfterSave.SwitchTarget({ target });
          const switchExit = PendingExit.SwitchTarget({ target });
          return NoteWriteState.match(phase.writeState, {
            SavedOnDevice: () => startLoad($, target, false),
            Editing: () =>
              hasUnsavedChanges(phase)
                ? startSave($, phase, switchAfter)
                : startLoad($, target, false),
            SavingOnDevice: (saving) =>
              withWriteState(
                $,
                phase,
                NoteWriteState.SavingOnDevice({
                  ...saving,
                  afterSave: switchAfter,
                }),
              ),
            RefreshingForSave: (refreshing) =>
              withWriteState(
                $,
                phase,
                NoteWriteState.RefreshingForSave({
                  ...refreshing,
                  afterSave: switchAfter,
                }),
              ),
            SaveFailed: ({ reason }) =>
              promptDiscard(
                $,
                phase,
                NoteWriteState.SaveFailed({
                  reason,
                  confirmingDiscard: true,
                  pendingExit: switchExit,
                }),
                DISCARD_SWITCH_PROMPT,
              ),
            Conflict: () =>
              promptDiscard(
                $,
                phase,
                NoteWriteState.Conflict({
                  confirmingDiscard: true,
                  pendingExit: switchExit,
                }),
                DISCARD_SWITCH_PROMPT,
              ),
          });
        },
      }),
    RetryLoad: ($) => {
      if ($.model.phase._tag !== "LoadFailed") return $;
      const { storyId, paragraphIndex } = $.model.phase;
      return startLoad($, { storyId, paragraphIndex }, true);
    },
    Loaded: ($, loaded) =>
      EditorPhase.match($.model.phase, {
        Loading: () => {
          if (loaded.loadAttemptId !== $.model.loadAttemptId) return $;
          return transitionPhase(
            $,
            EditorPhase.Loaded({
              storyId: loaded.storyId,
              paragraphIndex: loaded.paragraphIndex,
              passage: loaded.passage,
              committedText: loaded.note,
              committedGeneration: loaded.generation,
              draftText: loaded.note,
              draftRevision: 0,
              writeState: NoteWriteState.Editing(),
              hasSaved: false,
            }),
          );
        },
        LoadFailed: () => $,
        Loaded: (phase) => {
          if (
            phase.writeState._tag !== "RefreshingForSave" ||
            phase.writeState.loadAttemptId !== loaded.loadAttemptId
          ) {
            return $;
          }
          const { afterSave } = phase.writeState;
          const diskText = Redacted.value(loaded.note);
          const priorCommitted = Redacted.value(phase.committedText);
          const currentDraft = Redacted.value(phase.draftText);
          const refreshed = EditorPhase.Loaded({
            ...phase,
            passage: loaded.passage,
            committedText: loaded.note,
            committedGeneration: loaded.generation,
          });

          if (currentDraft === diskText) {
            return finishCleanTransition(
              $,
              refreshed,
              afterSave,
              phase.hasSaved ? "saved" : "clean",
            );
          }

          if (diskText === priorCommitted) {
            return startSave($, refreshed, afterSave);
          }

          return announceIfActive(
            withWriteState(
              $,
              refreshed,
              NoteWriteState.Conflict({
                confirmingDiscard: false,
                pendingExit: pendingExitFrom(afterSave),
              }),
            ),
            $.model.appActive,
            CONFLICT_TEXT,
          );
        },
      }),
    LoadFailed: ($, { loadAttemptId, reason }) =>
      EditorPhase.match($.model.phase, {
        Loading: ({ storyId, paragraphIndex }) => {
          if (loadAttemptId !== $.model.loadAttemptId) return $;
          return announceIfActive(
            transitionPhase(
              $,
              EditorPhase.LoadFailed({ storyId, paragraphIndex, reason }),
            ),
            $.model.appActive,
            marginNoteLoadFailureText[reason],
          );
        },
        LoadFailed: () => $,
        Loaded: (phase) => {
          if (
            phase.writeState._tag !== "RefreshingForSave" ||
            phase.writeState.loadAttemptId !== loadAttemptId
          ) {
            return $;
          }
          const { afterSave } = phase.writeState;
          if (!hasUnsavedChanges(phase)) {
            return finishCleanTransition(
              $,
              phase,
              afterSave,
              phase.hasSaved ? "saved" : "clean",
            );
          }
          return announceIfActive(
            withWriteState(
              $,
              phase,
              NoteWriteState.SaveFailed({
                reason,
                confirmingDiscard: false,
                pendingExit: pendingExitFrom(afterSave),
              }),
            ),
            $.model.appActive,
            marginNoteFailureText[reason],
          );
        },
      }),
    DraftChanged: ($, { text }) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      if (Redacted.value(text) === Redacted.value(phase.draftText)) return $;
      const draftRevision = phase.draftRevision + 1;
      const resetToEditing = () =>
        transitionPhase(
          $,
          EditorPhase.Loaded({
            ...phase,
            draftText: text,
            draftRevision,
            writeState: NoteWriteState.Editing(),
          }),
        );
      return NoteWriteState.match(phase.writeState, {
        SavingOnDevice: (saving) =>
          transitionPhase(
            $,
            EditorPhase.Loaded({
              ...phase,
              draftText: text,
              draftRevision,
              writeState: NoteWriteState.SavingOnDevice({
                ...saving,
                afterSave: AfterSave.Idle(),
              }),
            }),
          ),
        RefreshingForSave: (refreshing) =>
          transitionPhase(
            $,
            EditorPhase.Loaded({
              ...phase,
              draftText: text,
              draftRevision,
              writeState: NoteWriteState.RefreshingForSave({
                ...refreshing,
                afterSave: AfterSave.Idle(),
              }),
            }),
          ),
        Conflict: () =>
          Redacted.value(text) === Redacted.value(phase.committedText)
            ? resetToEditing()
            : transitionPhase(
                $,
                EditorPhase.Loaded({
                  ...phase,
                  draftText: text,
                  draftRevision,
                  writeState: NoteWriteState.Conflict({
                    confirmingDiscard: false,
                    pendingExit: PendingExit.None(),
                  }),
                }),
              ),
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
      return startSave($, phase, AfterSave.Idle());
    },
    InputBlurred: ($) => flushIfEditing($),
    AppActivated: ($) => $.evolve({ appActive: true }),
    AppDeactivated: ($) => flushIfEditing($, { appActive: false }),
    SaveRequested: ($) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      return NoteWriteState.match(phase.writeState, {
        SavingOnDevice: (saving) =>
          isDirtyDuringSave(phase) && saving.afterSave._tag === "Idle"
            ? withWriteState(
                $,
                phase,
                NoteWriteState.SavingOnDevice({
                  ...saving,
                  afterSave: AfterSave.Flush(),
                }),
              )
            : $,
        RefreshingForSave: () => $,
        Editing: () =>
          hasUnsavedChanges(phase) ? startSave($, phase, AfterSave.Idle()) : $,
        SaveFailed: ({ reason, pendingExit }) =>
          reason === "stale_commit" || reason === "corrupt"
            ? startRefreshForSave($, phase, afterSaveFrom(pendingExit))
            : startSave($, phase, afterSaveFrom(pendingExit)),
        Conflict: ({ pendingExit }) =>
          startSave($, phase, afterSaveFrom(pendingExit)),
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
      const { reason, pendingExit } = $.model.phase.writeState;
      const afterSave = afterSaveFrom(pendingExit);
      return reason === "stale_commit" || reason === "corrupt"
        ? startRefreshForSave($, $.model.phase, afterSave)
        : startSave($, $.model.phase, afterSave);
    },
    KeepMyDraft: ($) => {
      if (
        $.model.phase._tag !== "Loaded" ||
        $.model.phase.writeState._tag !== "Conflict"
      ) {
        return $;
      }
      return startSave(
        $,
        $.model.phase,
        afterSaveFrom($.model.phase.writeState.pendingExit),
      );
    },
    UseSavedVersion: ($) => {
      if (
        $.model.phase._tag !== "Loaded" ||
        $.model.phase.writeState._tag !== "Conflict"
      ) {
        return $;
      }
      const { pendingExit } = $.model.phase.writeState;
      const phase = $.model.phase;
      const adopted = EditorPhase.Loaded({
        ...phase,
        draftText: phase.committedText,
        draftRevision: phase.draftRevision + 1,
        writeState: NoteWriteState.Editing(),
      });
      return finishCleanTransition(
        $,
        adopted,
        afterSaveFrom(pendingExit),
        phase.hasSaved ? "saved" : "clean",
      );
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
            SavingOnDevice: (saving) =>
              withWriteState(
                $,
                phase,
                NoteWriteState.SavingOnDevice({
                  ...saving,
                  afterSave: AfterSave.Close(),
                }),
              ).run(dismissKeyboard()),
            RefreshingForSave: (refreshing) =>
              withWriteState(
                $,
                phase,
                NoteWriteState.RefreshingForSave({
                  ...refreshing,
                  afterSave: AfterSave.Close(),
                }),
              ).run(dismissKeyboard()),
            SaveFailed: ({ reason }) =>
              promptDiscard(
                $,
                phase,
                NoteWriteState.SaveFailed({
                  reason,
                  confirmingDiscard: true,
                  pendingExit: PendingExit.Close(),
                }),
                DISCARD_CLOSE_PROMPT,
              ),
            Conflict: () =>
              promptDiscard(
                $,
                phase,
                NoteWriteState.Conflict({
                  confirmingDiscard: true,
                  pendingExit: PendingExit.Close(),
                }),
                DISCARD_CLOSE_PROMPT,
              ),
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
              return startSave($, phase, AfterSave.Close()).run(
                dismissKeyboard(),
              );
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
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      return NoteWriteState.match(phase.writeState, {
        SaveFailed: ({ reason, confirmingDiscard }) =>
          confirmingDiscard
            ? withWriteState(
                $,
                phase,
                NoteWriteState.SaveFailed({
                  reason,
                  confirmingDiscard: false,
                  pendingExit: PendingExit.None(),
                }),
              )
            : $,
        Conflict: ({ confirmingDiscard }) =>
          confirmingDiscard
            ? withWriteState(
                $,
                phase,
                NoteWriteState.Conflict({
                  confirmingDiscard: false,
                  pendingExit: PendingExit.None(),
                }),
              )
            : $,
        Editing: () => $,
        SavingOnDevice: () => $,
        RefreshingForSave: () => $,
        SavedOnDevice: () => $,
      });
    },
    ConfirmDiscardAndClose: ($) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      const discardAndClose = () =>
        transitionPhase(
          $,
          EditorPhase.Loaded({
            ...phase,
            draftText: phase.committedText,
            writeState: NoteWriteState.Editing(),
          }),
        )
          .run(dismissKeyboard())
          .emit(
            MarginNoteEvents.Closed({
              storyId: phase.storyId,
              paragraphIndex: phase.paragraphIndex,
              outcome: "discarded",
            }),
          );
      const discardWithExit = (
        confirmingDiscard: boolean,
        pendingExit: PendingExit,
      ) => {
        if (!confirmingDiscard) return $;
        return PendingExit.match(pendingExit, {
          SwitchTarget: ({ target }) =>
            startLoad($, target, false).run(dismissKeyboard()),
          Close: discardAndClose,
          None: discardAndClose,
        });
      };
      return NoteWriteState.match(phase.writeState, {
        SaveFailed: ({ confirmingDiscard, pendingExit }) =>
          discardWithExit(confirmingDiscard, pendingExit),
        Conflict: ({ confirmingDiscard, pendingExit }) =>
          discardWithExit(confirmingDiscard, pendingExit),
        Editing: () => $,
        SavingOnDevice: () => $,
        RefreshingForSave: () => $,
        SavedOnDevice: () => $,
      });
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
      const { savingText, afterSave } = phase.writeState;
      const savedEvent = MarginNoteEvents.Saved({
        storyId: phase.storyId,
        paragraphIndex: phase.paragraphIndex,
        revision,
        generation,
      });
      const updatedBase = EditorPhase.Loaded({
        ...phase,
        committedText: savingText,
        committedGeneration: generation,
        hasSaved: true,
      });

      if (Redacted.value(phase.draftText) === Redacted.value(savingText)) {
        const savedState = NoteWriteState.SavedOnDevice({
          revision,
          generation,
        });
        const settleSaved = () =>
          announceIfActive(
            withWriteState($, updatedBase, savedState).emit(savedEvent),
            $.model.appActive,
            "Saved on this device.",
          );
        return AfterSave.match(afterSave, {
          SwitchTarget: ({ target }) =>
            startLoad($, target, false).emit(savedEvent),
          Close: () =>
            withWriteState($, updatedBase, savedState)
              .emit(savedEvent)
              .emit(
                MarginNoteEvents.Closed({
                  storyId: phase.storyId,
                  paragraphIndex: phase.paragraphIndex,
                  outcome: "saved",
                }),
              ),
          Idle: settleSaved,
          Flush: settleSaved,
        });
      }

      return AfterSave.match(afterSave, {
        Idle: () =>
          withWriteState($, updatedBase, NoteWriteState.Editing()).emit(
            savedEvent,
          ),
        Flush: () =>
          startSave($, updatedBase, AfterSave.Idle()).emit(savedEvent),
        Close: () =>
          startSave($, updatedBase, AfterSave.Close()).emit(savedEvent),
        SwitchTarget: ({ target }) =>
          startSave($, updatedBase, AfterSave.SwitchTarget({ target })).emit(
            savedEvent,
          ),
      });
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
      const { afterSave } = phase.writeState;
      if (!hasUnsavedChanges(phase)) {
        return finishCleanTransition(
          $,
          phase,
          afterSave,
          phase.hasSaved ? "saved" : "clean",
        );
      }
      return announceIfActive(
        withWriteState(
          $,
          phase,
          NoteWriteState.SaveFailed({
            reason,
            confirmingDiscard: false,
            pendingExit: pendingExitFrom(afterSave),
          }),
        ),
        $.model.appActive,
        marginNoteFailureText[reason],
      );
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
          Match.when("inactive", () => Message.AppDeactivated()),
          Match.when("background", () => Message.AppDeactivated()),
          Match.when("unknown", () => Message.AppDeactivated()),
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
                    h.view.style(BUTTON_ROW_STYLE).children(
                      Button(h, {
                        props: {
                          label: "Retry",
                          accessibilityLabel: "Retry opening margin note",
                        },
                        onActivate: Message.RetryLoad(),
                      }).prop("testID", "margin-note-retry-load"),
                      Button(h, {
                        props: {
                          label: "Close",
                          bezel: "plain",
                          accessibilityLabel: "Close margin note",
                        },
                        onActivate: Message.CloseRequested(),
                      }).prop("testID", "margin-note-close"),
                    ),
                  ),
                Loaded: (phase) => {
                  const isSaving = phase.writeState._tag === "SavingOnDevice";
                  const isRefreshing =
                    phase.writeState._tag === "RefreshingForSave";
                  const isBusy = isSaving || isRefreshing;
                  const isFailed = phase.writeState._tag === "SaveFailed";
                  const isConflict = phase.writeState._tag === "Conflict";
                  const isAlert = isFailed || isConflict;
                  const isDirty = hasUnsavedChanges(phase);
                  const canSaveNow =
                    (phase.writeState._tag === "SavingOnDevice" &&
                      isDirtyDuringSave(phase) &&
                      phase.writeState.afterSave._tag === "Idle") ||
                    (phase.writeState._tag === "Editing" && isDirty);
                  const isClosing =
                    (phase.writeState._tag === "SavingOnDevice" ||
                      phase.writeState._tag === "RefreshingForSave") &&
                    phase.writeState.afterSave._tag === "Close";
                  let saveLabel = "Save";
                  let saveA11yLabel = "Save margin note";
                  if (canSaveNow && isSaving) {
                    saveLabel = "Save changes";
                    saveA11yLabel = "Save changes to margin note";
                  } else if (!canSaveNow && isBusy) {
                    saveLabel = "Saving…";
                    saveA11yLabel = "Saving margin note";
                  }
                  const closeLabel = isClosing ? "Saving…" : "Close";
                  const closeA11yLabel = isClosing
                    ? "Saving margin note before closing"
                    : "Close margin note";
                  const discardPrompt = NoteWriteState.match(phase.writeState, {
                    SaveFailed: ({ confirmingDiscard, pendingExit }) =>
                      confirmingDiscard
                        ? discardPromptText(pendingExit)
                        : undefined,
                    Conflict: ({ confirmingDiscard, pendingExit }) =>
                      confirmingDiscard
                        ? discardPromptText(pendingExit)
                        : undefined,
                    Editing: () => undefined,
                    SavingOnDevice: () => undefined,
                    RefreshingForSave: () => undefined,
                    SavedOnDevice: () => undefined,
                  });
                  const savedVersionText = Redacted.value(phase.committedText);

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
                      .prop("accessibilityState", { busy: isBusy })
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
                      .on("blur", () => Message.InputBlurred()),
                    h.view
                      .style({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                      })
                      .children(
                        isBusy &&
                          ActivityIndicator(h, {
                            props: { animating: true, color: "#252b22" },
                          }).prop("testID", "margin-note-busy"),
                        h.text
                          .prop("testID", "margin-note-status")
                          .prop("role", isAlert ? "alert" : "status")
                          .prop("accessibilityLiveRegion", "polite")
                          .style({
                            color: isAlert ? "#8c2d19" : "#252b22",
                            fontSize: 15,
                            lineHeight: 21,
                            flexShrink: 1,
                          })
                          .children(loadedStatusText(phase)),
                      ),
                    isConflict &&
                      h.view
                        .prop("testID", "margin-note-conflict")
                        .style({
                          gap: 8,
                          padding: 12,
                          borderWidth: 1,
                          borderColor: "#8c2d19",
                          borderRadius: 8,
                        })
                        .children(
                          h.text
                            .style({ color: "#5e6659", fontSize: 13 })
                            .children("Saved on this device"),
                          h.text
                            .prop("testID", "margin-note-conflict-saved")
                            .style({
                              color: "#252b22",
                              fontSize: 15,
                              lineHeight: 21,
                            })
                            .children(
                              savedVersionText.length > 0
                                ? savedVersionText
                                : "The saved note was cleared.",
                            ),
                        ),
                    discardPrompt !== undefined &&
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
                            .children(discardPrompt),
                          h.view.style(BUTTON_ROW_STYLE).children(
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
                    h.view.style(BUTTON_ROW_STYLE).children(
                      isConflict &&
                        Button(h, {
                          props: {
                            label: "Keep my draft",
                            accessibilityLabel:
                              "Save my draft over the saved note",
                          },
                          onActivate: Message.KeepMyDraft(),
                        }).prop("testID", "margin-note-keep-draft"),
                      isConflict &&
                        Button(h, {
                          props: {
                            label: "Use saved version",
                            bezel: "plain",
                            accessibilityLabel: "Use saved version on device",
                          },
                          onActivate: Message.UseSavedVersion(),
                        }).prop("testID", "margin-note-use-saved"),
                      isFailed &&
                        Button(h, {
                          props: {
                            label: "Retry",
                            accessibilityLabel: "Retry saving margin note",
                          },
                          onActivate: Message.RetrySave(),
                        }).prop("testID", "margin-note-retry"),
                      !isFailed &&
                        !isConflict &&
                        Button(h, {
                          props: {
                            label: saveLabel,
                            accessibilityLabel: saveA11yLabel,
                            disabled: !canSaveNow,
                          },
                          onActivate: Message.SaveRequested(),
                        }).prop("testID", "margin-note-save"),
                      Button(h, {
                        props: {
                          label: closeLabel,
                          bezel: "plain",
                          accessibilityLabel: closeA11yLabel,
                          disabled: isClosing,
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
