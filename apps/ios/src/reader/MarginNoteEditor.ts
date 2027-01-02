import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Button,
  Keyboard,
} from "@effect/ui-native/kit";
import { Effect, Match, Redacted, Schema, Stream } from "effect";
import { Command, type Component, Subscription, UiSchema } from "effect/ui";
import { StoryGeneration } from "../library/LibraryModels";
import { StoreRevision } from "../library/LibraryPersistence";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import {
  highlightResultFields,
  LoadMarginNote,
  loadMarginNoteResultFields,
  MARGIN_NOTE_AUTOSAVE_DELAY,
  MarginNoteEditorProps,
  MarginNoteEvents,
  MarginNoteFailureReason,
  marginNoteFailureText,
  marginNoteLoadFailureText,
  MarginNoteTarget,
  SaveMarginNote,
  saveMarginNoteResultFields,
  SetParagraphHighlight,
} from "./MarginNoteCommand";
import { SheetSafeArea } from "../ui/safeArea";

const PAPER_INK = "#252b22";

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

const ExitIntent = UiSchema.TaggedEnum({
  Close: {},
  SwitchTarget: { target: MarginNoteTarget },
});
type ExitIntent = typeof ExitIntent.Type;

const AfterSave = UiSchema.TaggedEnum({
  Idle: {},
  Flush: {},
  Exit: { intent: ExitIntent },
});
type AfterSave = typeof AfterSave.Type;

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
    pendingExit: Schema.NullOr(ExitIntent),
  },
  Conflict: {
    confirmingDiscard: Schema.Boolean,
    pendingExit: Schema.NullOr(ExitIntent),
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
    highlighted: Schema.Boolean,
    highlightWrite: Schema.Literals(["idle", "saving", "failed"]),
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
type EditorModel = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  TargetChanged: { target: MarginNoteTarget },
  RetryLoad: {},
  DraftChanged: { text: Schema.Redacted(Schema.String) },
  AutosaveDue: { draftRevision: NonNegativeInt },
  InputBlurred: {},
  SaveRequested: {},
  UseSavedVersion: {},
  CloseRequested: {},
  HighlightToggled: {},
  ...highlightResultFields,
  KeepEditing: {},
  ConfirmDiscardAndClose: {},
  AppActivated: {},
  AppDeactivated: {},
  ...loadMarginNoteResultFields,
  ...saveMarginNoteResultFields,
});
type EditorMessage = typeof Message.Type;

const EditorDefinition = Native.component({
  name: "MarginNoteEditor",
  props: MarginNoteEditorProps,
  model: Model,
  message: Message,
  events: MarginNoteEvents,
  restore: false,
});

type EditorUpdate = Component.Update<
  EditorModel,
  EditorMessage,
  MarginNoteEvents,
  MarginNoteEditorProps
>;

function targetOf(target: MarginNoteTarget): MarginNoteTarget {
  return {
    storyId: target.storyId,
    paragraphIndex: target.paragraphIndex,
  };
}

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

function pendingExitOf(afterSave: AfterSave): ExitIntent | null {
  return afterSave._tag === "Exit" ? afterSave.intent : null;
}

function afterSaveFor(pendingExit: ExitIntent | null): AfterSave {
  return pendingExit === null
    ? AfterSave.Idle()
    : AfterSave.Exit({ intent: pendingExit });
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

type EditorStep<R = never> = Component.Step<
  EditorModel,
  EditorMessage,
  MarginNoteEvents,
  R
>;

function transitionPhase(
  $: EditorUpdate,
  nextPhase: EditorPhase,
  updates?: {
    readonly loadAttemptId?: number;
    readonly nextSaveAttemptId?: number;
    readonly appActive?: boolean;
  },
): EditorStep {
  const prevPhase = $.model.phase;
  const prevBlocked = isDismissBlocked(prevPhase);
  const nextBlocked = isDismissBlocked(nextPhase);
  const step = $.evolve({ ...updates, phase: nextPhase });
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

function announceIfActive<R>(
  step: EditorStep<R>,
  appActive: boolean,
  announcement: string,
): EditorStep<R> {
  return appActive ? step.run(announce(announcement)) : step;
}

function withWriteState(
  $: EditorUpdate,
  phase: LoadedEditorPhase,
  writeState: NoteWriteState,
  updates?: { readonly appActive?: boolean },
): EditorStep {
  return transitionPhase(
    $,
    EditorPhase.Loaded({ ...phase, writeState }),
    updates,
  );
}

function rejectTargetSwitch<R>(
  step: EditorStep<R>,
  phase: LoadedEditorPhase,
  rejectedTarget: MarginNoteTarget,
): EditorStep<R> {
  return step.emit(
    MarginNoteEvents.TargetSwitchCancelled({
      storyId: phase.storyId,
      paragraphIndex: phase.paragraphIndex,
      rejectedTarget: targetOf(rejectedTarget),
    }),
  );
}

function cancelPendingExit<R>(
  step: EditorStep<R>,
  phase: LoadedEditorPhase,
  pendingExit: ExitIntent | null,
  reconcileProps?: MarginNoteTarget,
): EditorStep<R> {
  if (pendingExit === null) return step;
  return ExitIntent.match(pendingExit, {
    SwitchTarget: ({ target }) => rejectTargetSwitch(step, phase, target),
    Close: () => {
      const cancelled = step.emit(
        MarginNoteEvents.CloseCancelled({
          storyId: phase.storyId,
          paragraphIndex: phase.paragraphIndex,
        }),
      );
      return reconcileProps !== undefined && !sameTarget(phase, reconcileProps)
        ? rejectTargetSwitch(cancelled, phase, reconcileProps)
        : cancelled;
    },
  });
}

function startLoad($: EditorUpdate, target: MarginNoteTarget, reload: boolean) {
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
  $: EditorUpdate,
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
    { ...updates, nextSaveAttemptId: attemptId + 1 },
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
  $: EditorUpdate,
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

function flushIfEditing($: EditorUpdate, deactivate = false) {
  const appUpdate = deactivate ? { appActive: false } : undefined;
  const keepState = () => (deactivate ? $.evolve({ appActive: false }) : $);
  if ($.model.phase._tag !== "Loaded") return keepState();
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
            appUpdate,
          )
        : keepState(),
    Editing: () =>
      hasUnsavedChanges(phase)
        ? startSave($, phase, AfterSave.Idle(), appUpdate)
        : keepState(),
    RefreshingForSave: keepState,
    SavedOnDevice: keepState,
    SaveFailed: keepState,
    Conflict: keepState,
  });
}

function completeCleanExit(
  $: EditorUpdate,
  phase: LoadedEditorPhase,
  afterSave: AfterSave,
  outcome: "clean" | "saved",
) {
  const settleEditing = () =>
    withWriteState($, phase, NoteWriteState.Editing());
  return AfterSave.match(afterSave, {
    Exit: ({ intent }) =>
      ExitIntent.match(intent, {
        SwitchTarget: ({ target }) => startLoad($, target, false),
        Close: () =>
          settleEditing().emit(
            MarginNoteEvents.Closed({
              storyId: phase.storyId,
              paragraphIndex: phase.paragraphIndex,
              outcome,
            }),
          ),
      }),
    Idle: settleEditing,
    Flush: settleEditing,
  });
}

function requestExit(
  $: EditorUpdate,
  phase: LoadedEditorPhase,
  intent: ExitIntent,
) {
  const exitAfter = AfterSave.Exit({ intent });
  const isClose = intent._tag === "Close";
  const prompt = isClose ? DISCARD_CLOSE_PROMPT : DISCARD_SWITCH_PROMPT;
  const finishNow = (outcome: "clean" | "saved") =>
    ExitIntent.match(intent, {
      SwitchTarget: ({ target }) => startLoad($, target, false),
      Close: () =>
        $.run(dismissKeyboard()).emit(
          MarginNoteEvents.Closed({
            storyId: phase.storyId,
            paragraphIndex: phase.paragraphIndex,
            outcome,
          }),
        ),
    });
  const maybeDismiss = <R>(step: EditorStep<R>) =>
    isClose ? step.run(dismissKeyboard()) : step;
  const cancelSupersededKind = <R>(
    step: EditorStep<R>,
    previousExit: ExitIntent | null,
  ) => {
    if (!isClose) {
      return previousExit?._tag === "Close"
        ? cancelPendingExit(step, phase, previousExit)
        : step;
    }
    if (!sameTarget(phase, $.props)) {
      return rejectTargetSwitch(step, phase, $.props);
    }
    return previousExit?._tag === "SwitchTarget"
      ? cancelPendingExit(step, phase, previousExit)
      : step;
  };
  const promptExit = (
    nextState: NoteWriteState,
    previousExit: ExitIntent | null,
  ) =>
    cancelSupersededKind(
      announceIfActive(
        withWriteState($, phase, nextState).run(dismissKeyboard()),
        $.model.appActive,
        prompt,
      ),
      previousExit,
    );

  return NoteWriteState.match(phase.writeState, {
    SavedOnDevice: () => finishNow("saved"),
    Editing: () =>
      hasUnsavedChanges(phase)
        ? cancelSupersededKind(
            maybeDismiss(startSave($, phase, exitAfter)),
            null,
          )
        : finishNow(phase.hasSaved ? "saved" : "clean"),
    SavingOnDevice: (saving) =>
      cancelSupersededKind(
        maybeDismiss(
          withWriteState(
            $,
            phase,
            NoteWriteState.SavingOnDevice({ ...saving, afterSave: exitAfter }),
          ),
        ),
        pendingExitOf(saving.afterSave),
      ),
    RefreshingForSave: (refreshing) =>
      cancelSupersededKind(
        maybeDismiss(
          withWriteState(
            $,
            phase,
            NoteWriteState.RefreshingForSave({
              ...refreshing,
              afterSave: exitAfter,
            }),
          ),
        ),
        pendingExitOf(refreshing.afterSave),
      ),
    SaveFailed: ({ reason, pendingExit }) =>
      promptExit(
        NoteWriteState.SaveFailed({
          reason,
          confirmingDiscard: true,
          pendingExit: intent,
        }),
        pendingExit,
      ),
    Conflict: ({ pendingExit }) =>
      promptExit(
        NoteWriteState.Conflict({
          confirmingDiscard: true,
          pendingExit: intent,
        }),
        pendingExit,
      ),
  });
}

const renderLoadedView = EditorDefinition.fragment(
  (h, phase: LoadedEditorPhase) => {
    const isSaving = phase.writeState._tag === "SavingOnDevice";
    const isBusy = isSaving || phase.writeState._tag === "RefreshingForSave";
    const isFailed = phase.writeState._tag === "SaveFailed";
    const isConflict = phase.writeState._tag === "Conflict";
    const isAlert = isFailed || isConflict;
    const canSaveNow =
      (phase.writeState._tag === "SavingOnDevice" &&
        isDirtyDuringSave(phase) &&
        phase.writeState.afterSave._tag === "Idle") ||
      (phase.writeState._tag === "Editing" && hasUnsavedChanges(phase));
    const isClosing =
      (phase.writeState._tag === "SavingOnDevice" ||
        phase.writeState._tag === "RefreshingForSave") &&
      phase.writeState.afterSave._tag === "Exit" &&
      phase.writeState.afterSave.intent._tag === "Close";

    let saveLabel = "Save";
    let saveA11yLabel = "Save margin note";
    if (canSaveNow && isSaving) {
      saveLabel = "Save changes";
      saveA11yLabel = "Save changes to margin note";
    } else if (!canSaveNow && isBusy) {
      saveLabel = "Saving…";
      saveA11yLabel = "Saving margin note";
    }

    const discardPromptFor = (
      confirmingDiscard: boolean,
      pendingExit: ExitIntent | null,
    ) => {
      if (!confirmingDiscard) return undefined;
      return pendingExit?._tag === "SwitchTarget"
        ? DISCARD_SWITCH_PROMPT
        : DISCARD_CLOSE_PROMPT;
    };
    const discardPrompt = NoteWriteState.match(phase.writeState, {
      SaveFailed: ({ confirmingDiscard, pendingExit }) =>
        discardPromptFor(confirmingDiscard, pendingExit),
      Conflict: ({ confirmingDiscard, pendingExit }) =>
        discardPromptFor(confirmingDiscard, pendingExit),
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
        .style({ color: "#5e6659", fontSize: 15, lineHeight: 22 })
        .children(Redacted.value(phase.passage)),
      h.view.style(BUTTON_ROW_STYLE).children(
        Button(h, {
          props: {
            label: phase.highlighted
              ? "Remove highlight"
              : "Highlight paragraph",
            tint: PAPER_INK,
            disabled: isBusy || phase.highlightWrite === "saving",
          },
          onActivate: Message.HighlightToggled(),
        })
          .prop("testID", "margin-note-highlight")
          .style({ minWidth: 176 }),
      ),
      h.view
        .style({ minHeight: 21, justifyContent: "center" })
        .children(
          phase.highlightWrite === "failed" &&
            h.text
              .prop("testID", "margin-note-highlight-failed")
              .prop("role", "alert")
              .style({ color: "#8c2d19", fontSize: 15, lineHeight: 21 })
              .children("Couldn't save the highlight. Try again."),
        ),
      h.text.style({ color: "#252b22", fontSize: 14 }).children("Your note"),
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
        .prop("placeholderTextColor", "#5e6659")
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
        .style({ flexDirection: "row", alignItems: "center", gap: 10 })
        .children(
          h.view.style({ width: 20, alignItems: "center" }).children(
            isBusy &&
              ActivityIndicator(h, {
                props: { animating: true, color: "#252b22" },
              }).prop("testID", "margin-note-busy"),
          ),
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
              .style({ color: "#252b22", fontSize: 15, lineHeight: 21 })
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
              .style({ color: "#8c2d19", fontSize: 15, lineHeight: 21 })
              .children(discardPrompt),
            h.view.style(BUTTON_ROW_STYLE).children(
              Button(h, {
                props: {
                  label: "Keep writing",
                  bezel: "plain",
                  tint: PAPER_INK,
                },
                onActivate: Message.KeepEditing(),
              })
                .prop("testID", "margin-note-keep-editing")
                .style({ minWidth: 120 }),
              Button(h, {
                props: { label: "Leave without saving", tint: "#8c2d19" },
                onActivate: Message.ConfirmDiscardAndClose(),
              })
                .prop("testID", "margin-note-discard-close")
                .style({ minWidth: 168 }),
            ),
          ),
      h.view.style(BUTTON_ROW_STYLE).children(
        isConflict &&
          Button(h, {
            props: {
              label: "Keep my draft",
              tint: PAPER_INK,
              accessibilityLabel: "Save my draft over the saved note",
            },
            onActivate: Message.SaveRequested(),
          })
            .prop("testID", "margin-note-keep-draft")
            .style({ minWidth: 128 }),
        isConflict &&
          Button(h, {
            props: {
              label: "Use saved version",
              bezel: "plain",
              tint: PAPER_INK,
              accessibilityLabel: "Use saved version on device",
            },
            onActivate: Message.UseSavedVersion(),
          })
            .prop("testID", "margin-note-use-saved")
            .style({ minWidth: 150 }),
        isFailed &&
          Button(h, {
            props: {
              label: "Retry",
              tint: PAPER_INK,
              accessibilityLabel: "Retry saving margin note",
            },
            onActivate: Message.SaveRequested(),
          })
            .prop("testID", "margin-note-retry")
            .style({ minWidth: 128 }),
        !isFailed &&
          !isConflict &&
          Button(h, {
            props: {
              label: saveLabel,
              tint: PAPER_INK,
              accessibilityLabel: saveA11yLabel,
              disabled: !canSaveNow,
            },
            onActivate: Message.SaveRequested(),
          })
            .prop("testID", "margin-note-save")
            .style({ minWidth: 128 }),
        Button(h, {
          props: {
            label: isClosing ? "Saving…" : "Close",
            bezel: "plain",
            tint: PAPER_INK,
            accessibilityLabel: isClosing
              ? "Saving margin note before closing"
              : "Close margin note",
            disabled: isClosing,
          },
          onActivate: Message.CloseRequested(),
        })
          .prop("testID", "margin-note-close")
          .style({ minWidth: 84 }),
      ),
    );
  },
);

/**
 * Focused Effect UI margin note editor for a single guest story paragraph.
 *
 * Host contract:
 * - Provide `LoadMarginNote.layer` and `SaveMarginNote.layer` backed by a
 *   process- or library-scoped `ReadingLibrary`.
 * - Honour `MarginNoteEvents.DismissGuardChanged`: block interactive sheet or
 *   back-swipe dismissal while `blocked` is `true`, and unmount only after
 *   `MarginNoteEvents.Closed`.
 * - On host back, deep-link, or modal dismiss attempts, increment the optional
 *   `closeRequestId` prop to a positive integer instead of unmounting early.
 *   Clear any pending host navigation on `CloseCancelled` so a cancelled exit
 *   is never replayed on a later close.
 * - Prefer gating target prop changes while `blocked` is `true` (or remounting
 *   after `Closed`). If target props change while blocked and the user chooses
 *   to keep editing the current paragraph (or closes instead), handle
 *   `TargetSwitchCancelled` to restore the host's active target when
 *   `rejectedTarget` matches the current target.
 * - Pass only `{ storyId, paragraphIndex, closeRequestId? }` props; never pass
 *   passage or note text through route parameters.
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
  onPropsChange: (props, previous) => {
    if (
      props.closeRequestId !== undefined &&
      props.closeRequestId > 0 &&
      props.closeRequestId !== previous.closeRequestId
    ) {
      return Message.CloseRequested();
    }
    return sameTarget(props, previous)
      ? undefined
      : Message.TargetChanged({ target: targetOf(props) });
  },
  update: {
    TargetChanged: ($, { target }) =>
      EditorPhase.match($.model.phase, {
        Loading: () => startLoad($, target, false),
        LoadFailed: () => startLoad($, target, false),
        Loaded: (phase) => {
          if (sameTarget(phase, target)) {
            return NoteWriteState.match(phase.writeState, {
              SavingOnDevice: (saving) =>
                pendingExitOf(saving.afterSave)?._tag === "SwitchTarget"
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
                pendingExitOf(refreshing.afterSave)?._tag === "SwitchTarget"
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
                failed.pendingExit?._tag === "SwitchTarget"
                  ? withWriteState(
                      $,
                      phase,
                      NoteWriteState.SaveFailed({
                        ...failed,
                        confirmingDiscard: false,
                        pendingExit: null,
                      }),
                    )
                  : $,
              Conflict: (conflict) =>
                conflict.pendingExit?._tag === "SwitchTarget"
                  ? withWriteState(
                      $,
                      phase,
                      NoteWriteState.Conflict({
                        confirmingDiscard: false,
                        pendingExit: null,
                      }),
                    )
                  : $,
              Editing: () => $,
              SavedOnDevice: () => $,
            });
          }
          return requestExit($, phase, ExitIntent.SwitchTarget({ target }));
        },
      }),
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
        Loaded: (phase) => requestExit($, phase, ExitIntent.Close()),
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
              highlighted: loaded.highlighted,
              highlightWrite: "idle",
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
            highlighted: loaded.highlighted,
          });
          if (currentDraft === diskText) {
            return completeCleanExit(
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
                pendingExit: pendingExitOf(afterSave),
              }),
            ),
            $.model.appActive,
            CONFLICT_TEXT,
          );
        },
      }),
    LoadFailed: ($, { loadAttemptId, reason }) =>
      EditorPhase.match($.model.phase, {
        Loading: ({ storyId, paragraphIndex }) =>
          loadAttemptId === $.model.loadAttemptId
            ? announceIfActive(
                transitionPhase(
                  $,
                  EditorPhase.LoadFailed({ storyId, paragraphIndex, reason }),
                ),
                $.model.appActive,
                marginNoteLoadFailureText[reason],
              )
            : $,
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
            return completeCleanExit(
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
                pendingExit: pendingExitOf(afterSave),
              }),
            ),
            $.model.appActive,
            marginNoteFailureText[reason],
          );
        },
      }),
    HighlightToggled: ($) => {
      const phase = $.model.phase;
      if (phase._tag !== "Loaded" || phase.highlightWrite === "saving") {
        return $;
      }
      return $.evolve({
        phase: EditorPhase.Loaded({ ...phase, highlightWrite: "saving" }),
      }).run(
        SetParagraphHighlight.make({
          storyId: phase.storyId,
          paragraphIndex: phase.paragraphIndex,
          expectedGeneration: phase.committedGeneration,
          on: !phase.highlighted,
        }),
      );
    },
    HighlightSaved: ($, { storyId, paragraphIndex, highlighted }) => {
      const phase = $.model.phase;
      return phase._tag === "Loaded" &&
        sameTarget(phase, { storyId, paragraphIndex })
        ? $.evolve({
            phase: EditorPhase.Loaded({
              ...phase,
              highlighted,
              highlightWrite: "idle",
            }),
          })
        : $;
    },
    HighlightFailed: ($, { storyId, paragraphIndex }) => {
      const phase = $.model.phase;
      return phase._tag === "Loaded" &&
        sameTarget(phase, { storyId, paragraphIndex })
        ? $.evolve({
            phase: EditorPhase.Loaded({ ...phase, highlightWrite: "failed" }),
          }).run(announce("Couldn't save the highlight. Try again."))
        : $;
    },
    DraftChanged: ($, { text }) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      if (Redacted.value(text) === Redacted.value(phase.draftText)) return $;
      const draftRevision = phase.draftRevision + 1;
      const withDraft = (writeState: NoteWriteState) =>
        transitionPhase(
          $,
          EditorPhase.Loaded({
            ...phase,
            draftText: text,
            draftRevision,
            writeState,
          }),
        );
      const keepSwitchOnly = (
        afterSave: AfterSave,
        build: (nextAfterSave: AfterSave) => NoteWriteState,
      ) => {
        const pending = pendingExitOf(afterSave);
        const step = withDraft(
          build(
            pending?._tag === "SwitchTarget" ? afterSave : AfterSave.Idle(),
          ),
        );
        return pending?._tag === "Close"
          ? cancelPendingExit(step, phase, pending, $.props)
          : step;
      };

      return NoteWriteState.match(phase.writeState, {
        SavingOnDevice: (saving) =>
          keepSwitchOnly(saving.afterSave, (afterSave) =>
            NoteWriteState.SavingOnDevice({ ...saving, afterSave }),
          ),
        RefreshingForSave: (refreshing) =>
          keepSwitchOnly(refreshing.afterSave, (afterSave) =>
            NoteWriteState.RefreshingForSave({ ...refreshing, afterSave }),
          ),
        SaveFailed: ({ pendingExit }) =>
          cancelPendingExit(
            withDraft(NoteWriteState.Editing()),
            phase,
            pendingExit,
            $.props,
          ),
        Conflict: ({ pendingExit }) =>
          cancelPendingExit(
            withDraft(
              Redacted.value(text) === Redacted.value(phase.committedText)
                ? NoteWriteState.Editing()
                : NoteWriteState.Conflict({
                    confirmingDiscard: false,
                    pendingExit: null,
                  }),
            ),
            phase,
            pendingExit,
            $.props,
          ),
        Editing: () => withDraft(NoteWriteState.Editing()),
        SavedOnDevice: () => withDraft(NoteWriteState.Editing()),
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
    AppDeactivated: ($) => flushIfEditing($, true),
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
            ? startRefreshForSave($, phase, afterSaveFor(pendingExit))
            : startSave($, phase, afterSaveFor(pendingExit)),
        Conflict: ({ pendingExit }) =>
          startSave($, phase, afterSaveFor(pendingExit)),
        SavedOnDevice: () => $,
      });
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
      return completeCleanExit(
        $,
        adopted,
        afterSaveFor(pendingExit),
        phase.hasSaved ? "saved" : "clean",
      );
    },
    KeepEditing: ($) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      const clearDiscard = (
        confirmingDiscard: boolean,
        nextState: NoteWriteState,
        pendingExit: ExitIntent | null,
      ) =>
        confirmingDiscard
          ? cancelPendingExit(
              withWriteState($, phase, nextState),
              phase,
              pendingExit,
              $.props,
            )
          : $;
      return NoteWriteState.match(phase.writeState, {
        SaveFailed: ({ reason, confirmingDiscard, pendingExit }) =>
          clearDiscard(
            confirmingDiscard,
            NoteWriteState.SaveFailed({
              reason,
              confirmingDiscard: false,
              pendingExit: null,
            }),
            pendingExit,
          ),
        Conflict: ({ confirmingDiscard, pendingExit }) =>
          clearDiscard(
            confirmingDiscard,
            NoteWriteState.Conflict({
              confirmingDiscard: false,
              pendingExit: null,
            }),
            pendingExit,
          ),
        Editing: () => $,
        SavingOnDevice: () => $,
        RefreshingForSave: () => $,
        SavedOnDevice: () => $,
      });
    },
    ConfirmDiscardAndClose: ($) => {
      if ($.model.phase._tag !== "Loaded") return $;
      const phase = $.model.phase;
      const discard = (
        confirmingDiscard: boolean,
        pendingExit: ExitIntent | null,
      ) => {
        if (!confirmingDiscard) return $;
        if (pendingExit?._tag === "SwitchTarget") {
          return startLoad($, pendingExit.target, false).run(dismissKeyboard());
        }
        return transitionPhase(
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
      };
      return NoteWriteState.match(phase.writeState, {
        SaveFailed: ({ confirmingDiscard, pendingExit }) =>
          discard(confirmingDiscard, pendingExit),
        Conflict: ({ confirmingDiscard, pendingExit }) =>
          discard(confirmingDiscard, pendingExit),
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
          Exit: ({ intent }) =>
            ExitIntent.match(intent, {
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
            }),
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
        Exit: ({ intent }) =>
          startSave($, updatedBase, AfterSave.Exit({ intent })).emit(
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
        return completeCleanExit(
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
            pendingExit: pendingExitOf(afterSave),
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
    SheetSafeArea(h)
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
                          tint: PAPER_INK,
                          accessibilityLabel: "Retry opening margin note",
                        },
                        onActivate: Message.RetryLoad(),
                      }).prop("testID", "margin-note-retry-load"),
                      Button(h, {
                        props: {
                          label: "Close",
                          bezel: "plain",
                          tint: PAPER_INK,
                          accessibilityLabel: "Close margin note",
                        },
                        onActivate: Message.CloseRequested(),
                      }).prop("testID", "margin-note-close"),
                    ),
                  ),
                Loaded: (phase) => renderLoadedView(h, phase),
              }),
            ),
          ),
      ),
});
