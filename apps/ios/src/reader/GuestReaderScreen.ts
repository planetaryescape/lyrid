import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Appearance,
  BackHandler,
  Button,
  Modal,
  Pressable,
  VirtualList,
} from "@effect/ui-native/kit";
import {
  Effect,
  Match,
  Redacted,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, type Component, Subscription, UiSchema } from "effect/ui";
import { GuestStoryDocument, StoryGeneration } from "../library/LibraryModels";
import {
  LibraryPersistenceFailureReason,
  StoreRevision,
} from "../library/LibraryPersistence";
import { ReadingLibrary } from "../library/ReadingLibrary";
import type { PassageInk } from "../story/StoryParts";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import { sameStoryId } from "./GuestLibraryCommand";
import {
  documentSourceLabel,
  GUEST_READER_MISSING_TEXT,
  GuestReaderEvents,
  guestReaderFailureText,
  guestReaderLoadResultFields,
  groupParagraphRows,
  LoadGuestDocument,
  marksByParagraph,
} from "./GuestReaderCommand";
import {
  highlightResultFields,
  MarginNoteEvents,
  MarginNoteTarget,
  SetParagraphHighlight,
} from "./MarginNoteCommand";
import { MarginNoteEditor } from "./MarginNoteEditor";
import {
  highlightColorLabel,
  HighlightKind,
  highlightPalette,
} from "./HighlightPalette";
import { guestMarksInRange } from "../library/GuestHighlightEdit";
import { isValidUtf16Range, ParagraphView, SafeLinkUrl } from "./ParagraphView";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
  readingPalette,
  readingParagraphStyle,
} from "./appearance/ReadingAppearance";
import { ReadingAppearancePanel } from "./appearance/ReadingAppearancePanel";
import { ReadingAppearanceSession } from "./appearance/ReadingAppearanceSession";
import { SafeArea, SheetSafeArea } from "../ui/safeArea";
import { palettes as themePalettes } from "../ui/theme";

function themePaletteFor(
  theme: ReadingAppearance["theme"],
  scheme: "light" | "dark",
) {
  if (theme !== "auto") return themePalettes[theme];
  return themePalettes[scheme === "dark" ? "night" : "paper"];
}

const PAPER_INK = "#252b22";
const CODE_MIN_WIDTH = 280;
const CODE_MAX_WIDTH = 4096;
const LIST_ITEM_ESTIMATE = 72;
const LIST_INITIAL_COUNT = 16;
const LIST_OVERSCAN = 4;

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const KeepReadingAppearance = Command.make(
  "Reader.keepAppearance",
  { args: { appearance: ReadingAppearance } },
  ({ appearance }) =>
    ReadingAppearanceSession.pipe(
      Effect.flatMap((ref) => SubscriptionRef.set(ref, appearance)),
    ),
);

const watchReadingAppearance = Subscription.make(
  "guest-reader-appearance",
  Stream.unwrap(
    Effect.map(ReadingAppearanceSession, (ref) =>
      SubscriptionRef.changes(ref).pipe(
        Stream.map((appearance) => Message.AppearanceObserved({ appearance })),
      ),
    ),
  ),
);

/**
 * Route and component props for `GuestReaderScreen`.
 * Carries only the validated guest `storyId`, back affordance, and optional
 * host-initiated `closeRequestId`; never passage text, note text, titles,
 * authors, or URLs.
 */
export const GuestReaderScreenProps = Schema.Struct({
  storyId: StoryId,
  canGoBack: Schema.optionalKey(Schema.Boolean),
  active: Schema.optionalKey(Schema.Boolean),
  closeRequestId: Schema.optionalKey(NonNegativeInt),
});
export interface GuestReaderScreenProps extends Schema.Schema.Type<
  typeof GuestReaderScreenProps
> {}

const ActiveSelection = Schema.Struct({
  storyId: StoryId,
  textVersion: NonNegativeInt,
  paragraphIndex: NonNegativeInt,
  start: NonNegativeInt,
  length: NonNegativeInt,
});
type ActiveSelection = typeof ActiveSelection.Type;

const PendingReaderExit = UiSchema.TaggedEnum({
  CloseSheet: {},
  Back: {},
  HostClose: {},
  SwitchStory: { storyId: StoryId },
});
type PendingReaderExit = typeof PendingReaderExit.Type;

const OpenMarginSheet = Schema.Struct({
  target: MarginNoteTarget,
  activeTarget: MarginNoteTarget,
  editorDirty: Schema.Boolean,
  closeRequestId: NonNegativeInt,
  mountVersion: NonNegativeInt,
  pendingExit: Schema.NullOr(PendingReaderExit),
  lastEditorSavedGeneration: Schema.NullOr(StoryGeneration),
});
type OpenMarginSheet = typeof OpenMarginSheet.Type;

const ReaderLoadState = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: {
    document: Schema.Redacted(GuestStoryDocument),
    refreshing: Schema.Boolean,
  },
  Missing: {
    retrying: Schema.Boolean,
  },
  Failed: {
    reason: LibraryPersistenceFailureReason,
    retrying: Schema.Boolean,
  },
});

const Model = Schema.Struct({
  activeStoryId: StoryId,
  storyEpoch: NonNegativeInt,
  loadState: ReaderLoadState,
  activeLoadAttemptId: Schema.NullOr(NonNegativeInt),
  nextLoadAttemptId: NonNegativeInt,
  pendingSyncRevision: Schema.NullOr(NonNegativeInt),
  pendingFailureCheck: Schema.Boolean,
  selection: Schema.NullOr(ActiveSelection),
  selectionBusy: Schema.Boolean,
  selectionProblem: Schema.NullOr(Schema.String),
  selectionClear: NonNegativeInt,
  margin: Schema.NullOr(OpenMarginSheet),
  nextMarginMountVersion: NonNegativeInt,
  appearance: ReadingAppearance,
  systemScheme: Schema.Literals(["light", "dark"]),
  showingAppearance: Schema.Boolean,
});
type ReaderModel = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  PropsChanged: {
    storyIdChanged: Schema.Boolean,
    storyId: StoryId,
    closeRequested: Schema.Boolean,
    becameActive: Schema.Boolean,
  },
  RetryLoad: {},
  HeaderBackPressed: {},
  SystemBackPressed: {},
  ParagraphOpenMargin: {
    storyId: StoryId,
    textVersion: NonNegativeInt,
    paragraphIndex: NonNegativeInt,
  },
  MarginIndicatorPressed: {
    storyId: StoryId,
    paragraphIndex: NonNegativeInt,
  },
  SelectionChanged: {
    storyId: StoryId,
    textVersion: NonNegativeInt,
    paragraphIndex: NonNegativeInt,
    start: NonNegativeInt,
    length: NonNegativeInt,
  },
  SelectionOpenMarginPressed: {},
  SelectionCleared: {},
  SelectionMarked: { kind: HighlightKind, color: Schema.String },
  SelectionRemoved: { kind: HighlightKind },
  ...highlightResultFields,
  LinkActivated: {
    storyId: StoryId,
    textVersion: NonNegativeInt,
    paragraphIndex: NonNegativeInt,
    url: Schema.Redacted(SafeLinkUrl),
  },
  MarginEditorEvent: { event: MarginNoteEvents },
  SheetCloseRequested: {},
  AppearanceOpened: {},
  AppearanceClosed: {},
  AppearancePicked: { appearance: ReadingAppearance },
  AppearanceObserved: { appearance: ReadingAppearance },
  SystemSchemeChanged: { scheme: Schema.Literals(["light", "dark"]) },
  LibraryLoaded: { revision: StoreRevision },
  LibraryNoteSaved: {
    storyId: StoryId,
    generation: StoryGeneration,
  },
  LibraryFailed: { reason: LibraryPersistenceFailureReason },
  ...guestReaderLoadResultFields,
});
type ReaderMessage = typeof Message.Type;

const ReaderDefinition = Native.component({
  name: "GuestReaderScreen",
  props: GuestReaderScreenProps,
  model: Model,
  message: Message,
  events: GuestReaderEvents,
  restore: false,
});

type ReaderUpdate = Component.Update<
  ReaderModel,
  ReaderMessage,
  GuestReaderEvents,
  GuestReaderScreenProps
>;

function sameTarget(a: MarginNoteTarget, b: MarginNoteTarget): boolean {
  return (
    sameStoryId(a.storyId, b.storyId) && a.paragraphIndex === b.paragraphIndex
  );
}

function matchesOpenMargin(
  margin: OpenMarginSheet,
  target: MarginNoteTarget,
): boolean {
  return (
    sameTarget(target, margin.activeTarget) || sameTarget(target, margin.target)
  );
}

function applyModelWithGuard($: ReaderUpdate, next: ReaderModel) {
  const prevBlocked = $.model.margin !== null;
  const nextBlocked = next.margin !== null;
  const step = $.set(next);
  if (prevBlocked === nextBlocked) {
    return step;
  }
  const guardStoryId = nextBlocked ? next.activeStoryId : $.model.activeStoryId;
  return step.emit(
    GuestReaderEvents.DismissGuardChanged({
      storyId: guardStoryId,
      blocked: nextBlocked,
    }),
  );
}

function nextLoadFields(attemptId: number) {
  return {
    activeLoadAttemptId: attemptId,
    nextLoadAttemptId: attemptId + 1,
    pendingSyncRevision: null,
    pendingFailureCheck: false,
  };
}

function runFollowUpLoad(
  $: ReaderUpdate,
  storyId: StoryId = $.model.activeStoryId,
) {
  const attemptId = $.model.nextLoadAttemptId;
  return $.evolve(nextLoadFields(attemptId)).run(
    LoadGuestDocument.make({ attemptId, storyId, reload: false }),
  );
}

function startStorySwitch($: ReaderUpdate, nextStoryId: StoryId) {
  const attemptId = $.model.nextLoadAttemptId;
  const nextModel: ReaderModel = {
    ...$.model,
    activeStoryId: nextStoryId,
    storyEpoch: $.model.storyEpoch + 1,
    loadState: ReaderLoadState.Loading(),
    ...nextLoadFields(attemptId),
    selection: null,
    selectionBusy: false,
    selectionProblem: null,
    margin: null,
  };
  return applyModelWithGuard($, nextModel).run(
    LoadGuestDocument.make({
      attemptId,
      storyId: nextStoryId,
      reload: false,
    }),
  );
}

function requestMarginClose(
  $: ReaderUpdate,
  margin: OpenMarginSheet,
  pendingExit: PendingReaderExit,
) {
  const nextPending =
    pendingExit._tag === "CloseSheet" && margin.pendingExit !== null
      ? margin.pendingExit
      : pendingExit;
  return $.evolve({
    margin: {
      ...margin,
      closeRequestId: margin.closeRequestId + 1,
      pendingExit: nextPending,
    },
  });
}

function scheduleBackgroundRefresh(
  $: ReaderUpdate,
  syncRevision?: number,
  options?: {
    readonly failureCheck?: boolean;
    readonly margin?: OpenMarginSheet;
  },
) {
  const marginPatch =
    options?.margin !== undefined ? { margin: options.margin } : undefined;
  if ($.model.activeLoadAttemptId !== null) {
    if (options?.failureCheck === true) {
      return $.model.pendingFailureCheck && marginPatch === undefined
        ? $
        : $.evolve({ ...marginPatch, pendingFailureCheck: true });
    }
    if (syncRevision !== undefined) {
      const pending = $.model.pendingSyncRevision;
      if (pending !== null && pending >= syncRevision) {
        return marginPatch === undefined ? $ : $.evolve(marginPatch);
      }
      return $.evolve({ ...marginPatch, pendingSyncRevision: syncRevision });
    }
    return marginPatch === undefined ? $ : $.evolve(marginPatch);
  }
  const attemptId = $.model.nextLoadAttemptId;
  return $.evolve({ ...marginPatch, ...nextLoadFields(attemptId) }).run(
    LoadGuestDocument.make({
      attemptId,
      storyId: $.model.activeStoryId,
      reload: false,
    }),
  );
}

function openMarginTarget(
  $: ReaderUpdate,
  storyId: StoryId,
  paragraphIndex: number,
) {
  const target: MarginNoteTarget = { storyId, paragraphIndex };
  const currentMargin = $.model.margin;
  if (currentMargin !== null) {
    if (sameTarget(currentMargin.target, target)) {
      return $;
    }
    return $.evolve({
      margin: {
        ...currentMargin,
        target,
      },
    });
  }
  const mountVersion = $.model.nextMarginMountVersion;
  return applyModelWithGuard($, {
    ...$.model,
    margin: {
      target,
      activeTarget: target,
      editorDirty: false,
      closeRequestId: 0,
      mountVersion,
      pendingExit: null,
      lastEditorSavedGeneration: null,
    },
    nextMarginMountVersion: mountVersion + 1,
  });
}

function currentLoadedDocument(
  model: ReaderModel,
): GuestStoryDocument | undefined {
  return model.loadState._tag === "Loaded"
    ? Redacted.value(model.loadState.document)
    : undefined;
}

function currentSelection(model: ReaderModel):
  | {
      readonly document: GuestStoryDocument;
      readonly selection: ActiveSelection;
    }
  | undefined {
  const document = currentLoadedDocument(model);
  const selection = model.selection;
  if (
    document === undefined ||
    selection === null ||
    !sameStoryId(selection.storyId, document.id) ||
    selection.textVersion !== document.generation ||
    selection.paragraphIndex >= document.paragraphs.length
  ) {
    return undefined;
  }
  return { document, selection };
}

const watchReadingLibrary = Subscription.make(
  "guest-reader-library-changes",
  Stream.unwrap(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return library.changes.pipe(
        Stream.map((event) =>
          Match.value(event).pipe(
            Match.tagsExhaustive({
              Loaded: ({ revision }) => Message.LibraryLoaded({ revision }),
              NoteSaved: ({ storyId, generation }) =>
                Message.LibraryNoteSaved({ storyId, generation }),
              LoadFailed: ({ reason }) => Message.LibraryFailed({ reason }),
            }),
          ),
        ),
      );
    }),
  ),
);

function codeParagraphWidth(text: string, fontSize: number): number {
  let maxColumns = 0;
  for (const line of text.split(/\r?\n/)) {
    let columns = 0;
    for (const char of line) {
      const codePoint = char.codePointAt(0) ?? 0;
      if (codePoint === 9) {
        columns += 4;
      } else if (codePoint >= 0x1100) {
        columns += 2;
      } else {
        columns += 1;
      }
    }
    if (columns > maxColumns) {
      maxColumns = columns;
    }
  }
  const codeFontSize = fontSize * 0.86;
  const estimated = Math.ceil(
    maxColumns * codeFontSize * 0.72 + codeFontSize * 2,
  );
  return Math.min(CODE_MAX_WIDTH, Math.max(CODE_MIN_WIDTH, estimated));
}

function renderParagraphContent(
  h: Native.H<ReaderMessage>,
  document: GuestStoryDocument,
  index: number,
  marksMap: ReadonlyMap<number, ReadonlyArray<PassageInk>>,
  appearance: ReadingAppearance,
  ink: string,
  clearSelection: number,
) {
  const style = readingParagraphStyle(appearance);
  const { fontSize } = style;
  const text = document.paragraphs[index];
  if (text === undefined) return false;
  const look = document.looks?.[String(index)];
  const marks = marksMap.get(index);
  const paragraphElement = ParagraphView(h, {
    props: {
      storyId: document.id,
      textVersion: document.generation,
      paragraphIndex: index,
      text,
      look,
      marks,
      wash: document.marks.has(index),
      ...style,
      ...(clearSelection > 0 ? { clearSelection } : {}),
      accessibilityHint: "Double-tap to open margin note",
    },
    onOpenMargin: (event) =>
      Message.ParagraphOpenMargin({
        storyId: event.storyId,
        textVersion: event.textVersion,
        paragraphIndex: event.paragraphIndex,
      }),
    onSelectionChanged: (event) =>
      Message.SelectionChanged({
        storyId: event.storyId,
        textVersion: event.textVersion,
        paragraphIndex: event.paragraphIndex,
        start: event.start,
        length: event.length,
      }),
    onLinkActivated: (event) =>
      Message.LinkActivated({
        storyId: event.storyId,
        textVersion: event.textVersion,
        paragraphIndex: event.paragraphIndex,
        url: Redacted.make(event.url),
      }),
  }).prop("testID", `guest-reader-paragraph-${index}`);

  const block = look?.block;
  if (block === undefined) {
    return paragraphElement;
  }

  return Match.value(block).pipe(
    Match.tagsExhaustive({
      body: () => paragraphElement,
      heading: () =>
        h.view
          .prop("testID", `guest-reader-block-heading-${index}`)
          .prop("role", "heading")
          .style({ paddingTop: Math.round(fontSize * 0.6) })
          .children(paragraphElement),
      quote: () =>
        h.view
          .prop("testID", `guest-reader-block-quote-${index}`)
          .style({
            paddingLeft: 16,
            borderLeftWidth: 2,
            borderLeftColor: "#d8d2c5",
          })
          .children(paragraphElement),
      item: ({ marker, depth }) =>
        h.view
          .prop("testID", `guest-reader-block-item-${index}`)
          .style({
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 10,
            paddingLeft: Math.min(Math.max(depth, 0), 4) * fontSize,
          })
          .children(
            h.text
              .prop("testID", `guest-reader-item-marker-${index}`)
              .prop("accessibilityElementsHidden", marker === "•")
              .prop("importantForAccessibility", marker === "•" ? "no" : "auto")
              .style({
                minWidth: fontSize,
                textAlign: "right",
                color: ink,
                fontSize,
                fontVariant: ["tabular-nums"],
              })
              .children(marker),
            h.view.style({ flex: 1 }).children(paragraphElement),
          ),
      code: () =>
        h.scroll
          .horizontal()
          .prop("testID", `guest-reader-block-code-${index}`)
          .prop("showsHorizontalScrollIndicator", false)
          .contentContainerStyle({ flexGrow: 1 })
          .style({
            borderWidth: 1,
            borderColor: "#d8d2c5",
            borderRadius: 8,
          })
          .children(
            h.view.style({ padding: 14 }).children(
              paragraphElement.style({
                width: codeParagraphWidth(text, fontSize),
              }),
            ),
          ),
      caption: () =>
        h.view
          .prop("testID", `guest-reader-block-caption-${index}`)
          .children(paragraphElement),
      cell: () => paragraphElement,
    }),
  );
}

function renderMarginIndicator(
  h: Native.H<ReaderMessage>,
  document: GuestStoryDocument,
  index: number,
) {
  const noteText = document.notes[String(index)];
  if (noteText === undefined || noteText.length === 0) {
    return false;
  }
  return Pressable(h, {
    props: { pressedStyle: { opacity: 0.7 } },
    onPress: Message.MarginIndicatorPressed({
      storyId: document.id,
      paragraphIndex: index,
    }),
  })
    .prop("testID", `guest-reader-margin-indicator-${index}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", `Margin note for paragraph ${index + 1}`)
    .prop("accessibilityHint", "Opens margin note editor")
    .style({
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderLeftWidth: 2,
      borderLeftColor: "#5e6659",
      backgroundColor: "#efeae0",
      borderRadius: 6,
      gap: 4,
    })
    .children(
      h.text
        .style({ color: "#5e6659", fontSize: 12, fontWeight: "600" })
        .children("In the margin"),
      h.text
        .prop("numberOfLines", 3)
        .style({ color: "#252b22", fontSize: 15, lineHeight: 21 })
        .children(noteText),
    );
}

function renderRow(
  h: Native.H<ReaderMessage>,
  document: GuestStoryDocument,
  row: ReadonlyArray<number>,
  marksMap: ReadonlyMap<number, ReadonlyArray<PassageInk>>,
  appearance: ReadingAppearance,
  ink: string,
  clearSelection: number,
) {
  if (row.length === 1) {
    const index = row[0];
    if (index === undefined) return false;
    return h.view
      .style({ paddingBottom: 18, gap: 10 })
      .children(
        renderParagraphContent(
          h,
          document,
          index,
          marksMap,
          appearance,
          ink,
          clearSelection,
        ),
        renderMarginIndicator(h, document, index),
      );
  }

  const isHeaderRow = row.every((index) => {
    const block = document.looks?.[String(index)]?.block;
    return block?._tag === "cell" && block.header;
  });
  const firstIndex = row[0] ?? 0;

  return h.view.style({ paddingBottom: 18, gap: 10 }).children(
    h.view
      .prop("testID", `guest-reader-table-row-${firstIndex}`)
      .style({
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        paddingBottom: 10,
        borderBottomWidth: isHeaderRow ? 2 : 1,
        borderBottomColor: "#d8d2c5",
      })
      .children(
        ...row.map((index) =>
          h.view
            .key(`cell-${index}`)
            .style({ flex: 1 })
            .children(
              renderParagraphContent(
                h,
                document,
                index,
                marksMap,
                appearance,
                ink,
                clearSelection,
              ),
            ),
        ),
      ),
    ...row.map((index) => renderMarginIndicator(h, document, index)),
  );
}

function renderSelectionBar(
  h: Native.H<ReaderMessage>,
  document: GuestStoryDocument,
  selection: ActiveSelection | null,
  busy: boolean,
  problem: string | null,
) {
  if (
    selection === null ||
    !sameStoryId(selection.storyId, document.id) ||
    selection.textVersion !== document.generation
  ) {
    return false;
  }
  const paragraph = document.paragraphs[selection.paragraphIndex];
  if (paragraph === undefined) {
    return false;
  }
  const excerpt = paragraph.slice(
    selection.start,
    selection.start + selection.length,
  );
  const kindRow = (kind: HighlightKind, title: string) => {
    const marked =
      guestMarksInRange(
        document.ink,
        selection.paragraphIndex,
        selection.start,
        selection.length,
        kind,
      ).length > 0;
    return h.view
      .style({
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
      })
      .children(
        h.text
          .style({ color: "#5e6659", fontSize: 13, fontWeight: "600" })
          .children(title),
        ...highlightPalette(kind).map((color) =>
          Button(h, {
            props: {
              label: highlightColorLabel(color),
              bezel: "plain",
              tint: PAPER_INK,
              disabled: busy,
              accessibilityLabel: `${title} ${color}`,
            },
            onActivate: Message.SelectionMarked({ kind, color }),
          }).prop("testID", `guest-reader-selection-${kind}-${color}`),
        ),
        marked &&
          Button(h, {
            props: {
              label: `Remove ${kind}`,
              bezel: "plain",
              tint: PAPER_INK,
              disabled: busy,
              accessibilityLabel: `Remove ${kind}`,
            },
            onActivate: Message.SelectionRemoved({ kind }),
          }).prop("testID", `guest-reader-selection-remove-${kind}`),
      );
  };
  return h.view
    .prop("testID", "guest-reader-selection-bar")
    .style({
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderTopWidth: 1,
      borderTopColor: "#d8d2c5",
      backgroundColor: "#efeae0",
      gap: 10,
    })
    .children(
      h.text
        .prop("testID", "guest-reader-selection-excerpt")
        .prop("numberOfLines", 2)
        .style({
          color: "#5e6659",
          fontSize: 14,
          lineHeight: 20,
          minHeight: 40,
        })
        .children(excerpt),
      kindRow("highlight", "Highlight"),
      kindRow("underline", "Underline"),
      h.view
        .style({
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
        })
        .children(
          Button(h, {
            props: {
              label: "Margin note",
              tint: PAPER_INK,
              accessibilityLabel: "Open margin note for selected passage",
            },
            onActivate: Message.SelectionOpenMarginPressed(),
          }).prop("testID", "guest-reader-selection-open-margin"),
          Button(h, {
            props: {
              label: "Clear",
              bezel: "plain",
              tint: PAPER_INK,
              accessibilityLabel: "Clear selection",
            },
            onActivate: Message.SelectionCleared(),
          }).prop("testID", "guest-reader-selection-clear"),
        ),
      problem !== null &&
        h.text
          .prop("testID", "guest-reader-selection-problem")
          .prop("role", "alert")
          .style({ color: "#8c2d19", fontSize: 14 })
          .children(problem),
    );
}

function marginNoteCountLabel(count: number) {
  if (count === 0) return "";
  return count === 1 ? "1 margin note" : `${count} margin notes`;
}

function renderRecoveryActions(
  h: Native.H<ReaderMessage>,
  retrying: boolean,
  showBack: boolean,
  tint: string,
) {
  return h.view
    .style({ flexDirection: "row", flexWrap: "wrap", gap: 12 })
    .children(
      Button(h, {
        props: {
          label: retrying ? "Trying again…" : "Try again",
          tint,
          disabled: retrying,
        },
        onActivate: Message.RetryLoad(),
      })
        .prop("testID", "guest-reader-retry")
        .style({ minWidth: 150 }),
      showBack &&
        Button(h, {
          props: {
            label: "Back to downloads",
            bezel: "plain",
            tint,
          },
          onActivate: Message.HeaderBackPressed(),
        }).prop("testID", "guest-reader-error-back"),
    );
}

/**
 * M2 guest article reader screen backed by `ReadingLibrary`, native
 * `ParagraphView`, `VirtualList`, and `MarginNoteEditor`.
 *
 * Host contract:
 * - Provide `GuestReaderCommandsLive` (or `LoadGuestDocument.layer`,
 *   `LoadMarginNote.layer`, and `SaveMarginNote.layer`), one process- or
 *   library-scoped `ReadingLibrary`, and `AppState.layerVisibility`.
 * - Pass only `{ storyId, canGoBack?, closeRequestId? }` in route props; never
 *   pass passage text, note text, titles, or URLs in routes or persisted UI state.
 * - Honour `GuestReaderEvents.DismissGuardChanged`: `blocked` is `true` while
 *   the margin note sheet is open and returns to `false` only after
 *   `MarginNoteEditor` emits `Closed`. While blocked, subscribe `Router.blocked`,
 *   increment `closeRequestId` to ask the reader to flush and close, clear any
 *   pending navigation on `GuestReaderEvents.CloseCancelled`, and replay
 *   navigation only after `DismissGuardChanged({ blocked: false })`.
 */
export const GuestReaderScreen = ReaderDefinition.make({
  init: ($) =>
    $.set({
      activeStoryId: $.props.storyId,
      storyEpoch: 1,
      loadState: ReaderLoadState.Loading(),
      activeLoadAttemptId: 1,
      nextLoadAttemptId: 2,
      pendingSyncRevision: null,
      pendingFailureCheck: false,
      selection: null,
      selectionBusy: false,
      selectionProblem: null,
      selectionClear: 0,
      margin: null,
      nextMarginMountVersion: 1,
      appearance: DEFAULT_READING_APPEARANCE,
      systemScheme: "light",
      showingAppearance: false,
    }).run(
      LoadGuestDocument.make({
        attemptId: 1,
        storyId: $.props.storyId,
        reload: false,
      }),
    ),
  onPropsChange: (props, previous) => {
    const storyIdChanged = !sameStoryId(props.storyId, previous.storyId);
    const closeRequested =
      props.closeRequestId !== undefined &&
      props.closeRequestId > 0 &&
      props.closeRequestId !== previous.closeRequestId;
    const becameActive = props.active !== false && previous.active === false;
    if (!storyIdChanged && !closeRequested && !becameActive) return undefined;
    return Message.PropsChanged({
      storyIdChanged,
      storyId: props.storyId,
      closeRequested,
      becameActive,
    });
  },
  update: {
    PropsChanged: (
      $,
      { storyIdChanged, storyId, closeRequested, becameActive },
    ) => {
      const margin = $.model.margin;
      const switchingStory =
        storyIdChanged && !sameStoryId(storyId, $.model.activeStoryId);
      if (margin === null) {
        if (switchingStory) return startStorySwitch($, storyId);
        return becameActive ? scheduleBackgroundRefresh($) : $;
      }
      if (switchingStory) {
        return requestMarginClose(
          $,
          margin,
          PendingReaderExit.SwitchStory({ storyId }),
        );
      }
      if (closeRequested) {
        return requestMarginClose($, margin, PendingReaderExit.HostClose());
      }
      if (storyIdChanged && margin.pendingExit?._tag === "SwitchStory") {
        const clearedMargin = { ...margin, pendingExit: null };
        return becameActive
          ? scheduleBackgroundRefresh($, undefined, { margin: clearedMargin })
          : $.evolve({ margin: clearedMargin });
      }
      return becameActive ? scheduleBackgroundRefresh($) : $;
    },
    RetryLoad: ($) => {
      const busy = ReaderLoadState.match($.model.loadState, {
        Loading: () => true,
        Loaded: ({ refreshing }) => refreshing,
        Missing: ({ retrying }) => retrying,
        Failed: ({ retrying }) => retrying,
      });
      if (busy) return $;
      const attemptId = $.model.nextLoadAttemptId;
      return $.evolve({
        loadState: ReaderLoadState.match($.model.loadState, {
          Loading: () => ReaderLoadState.Loading(),
          Loaded: ({ document }) =>
            ReaderLoadState.Loaded({ document, refreshing: true }),
          Missing: () => ReaderLoadState.Missing({ retrying: true }),
          Failed: ({ reason }) =>
            ReaderLoadState.Failed({ reason, retrying: true }),
        }),
        ...nextLoadFields(attemptId),
      }).run(
        LoadGuestDocument.make({
          attemptId,
          storyId: $.model.activeStoryId,
          reload: true,
        }),
      );
    },
    HeaderBackPressed: ($) => {
      if ($.props.active === false) return $;
      if ($.model.margin !== null) {
        return requestMarginClose($, $.model.margin, PendingReaderExit.Back());
      }
      return $.emit(
        GuestReaderEvents.BackRequested({ storyId: $.model.activeStoryId }),
      );
    },
    SystemBackPressed: ($) => {
      if ($.props.active === false) return $;
      if ($.model.margin !== null) {
        return requestMarginClose(
          $,
          $.model.margin,
          PendingReaderExit.CloseSheet(),
        );
      }
      return $.emit(
        GuestReaderEvents.BackRequested({ storyId: $.model.activeStoryId }),
      );
    },
    ParagraphOpenMargin: ($, { storyId, textVersion, paragraphIndex }) => {
      const document = currentLoadedDocument($.model);
      if (
        document === undefined ||
        !sameStoryId(document.id, storyId) ||
        document.generation !== textVersion ||
        paragraphIndex >= document.paragraphs.length
      ) {
        return $;
      }
      return openMarginTarget($, document.id, paragraphIndex);
    },
    MarginIndicatorPressed: ($, { storyId, paragraphIndex }) => {
      const document = currentLoadedDocument($.model);
      if (
        document === undefined ||
        !sameStoryId(document.id, storyId) ||
        paragraphIndex >= document.paragraphs.length
      ) {
        return $;
      }
      return openMarginTarget($, document.id, paragraphIndex);
    },
    SelectionChanged: (
      $,
      { storyId, textVersion, paragraphIndex, start, length },
    ) => {
      if ($.model.selectionBusy) return $;
      const document = currentLoadedDocument($.model);
      if (
        document === undefined ||
        !sameStoryId(document.id, storyId) ||
        document.generation !== textVersion
      ) {
        return $;
      }
      const paragraph = document.paragraphs[paragraphIndex];
      if (
        paragraph === undefined ||
        !isValidUtf16Range(paragraph, start, length)
      ) {
        return $;
      }
      if (length === 0) {
        return $.model.selection === null && $.model.selectionProblem === null
          ? $
          : $.evolve({ selection: null, selectionProblem: null });
      }
      return $.evolve({
        selection: {
          storyId: document.id,
          textVersion,
          paragraphIndex,
          start,
          length,
        },
        selectionProblem: null,
      });
    },
    SelectionOpenMarginPressed: ($) => {
      const target = currentSelection($.model);
      if (target === undefined) return $;
      const { document, selection } = target;
      return openMarginTarget($, document.id, selection.paragraphIndex).evolve({
        selection: null,
        selectionProblem: null,
        selectionClear: $.model.selectionClear + 1,
      });
    },
    SelectionCleared: ($) =>
      $.model.selection === null && $.model.selectionProblem === null
        ? $
        : $.evolve({
            selection: null,
            selectionProblem: null,
            selectionClear: $.model.selectionClear + 1,
          }),
    SelectionMarked: ($, { kind, color }) => {
      if ($.model.selectionBusy) return $;
      const target = currentSelection($.model);
      if (target === undefined) return $;
      const { document, selection } = target;
      return $.evolve({ selectionBusy: true, selectionProblem: null }).run(
        SetParagraphHighlight.make({
          storyId: document.id,
          paragraphIndex: selection.paragraphIndex,
          expectedGeneration: document.generation,
          on: true,
          kind,
          color,
          start: selection.start,
          length: selection.length,
        }),
      );
    },
    SelectionRemoved: ($, { kind }) => {
      if ($.model.selectionBusy) return $;
      const target = currentSelection($.model);
      if (target === undefined) return $;
      const { document, selection } = target;
      return $.evolve({ selectionBusy: true, selectionProblem: null }).run(
        SetParagraphHighlight.make({
          storyId: document.id,
          paragraphIndex: selection.paragraphIndex,
          expectedGeneration: document.generation,
          on: false,
          kind,
          start: selection.start,
          length: selection.length,
        }),
      );
    },
    HighlightSaved: ($) =>
      $.evolve({
        selection: null,
        selectionBusy: false,
        selectionProblem: null,
        selectionClear: $.model.selectionClear + 1,
      }),
    HighlightFailed: ($) =>
      $.evolve({
        selectionBusy: false,
        selectionProblem: "Couldn't save the highlight. Try again.",
      }).run(announce("Couldn't save the highlight. Try again.")),
    LinkActivated: ($, { storyId, textVersion, paragraphIndex, url }) => {
      const document = currentLoadedDocument($.model);
      if (
        document === undefined ||
        !sameStoryId(document.id, storyId) ||
        document.generation !== textVersion ||
        paragraphIndex >= document.paragraphs.length
      ) {
        return $;
      }
      return $.emit(
        GuestReaderEvents.LinkActivated({
          storyId: document.id,
          paragraphIndex,
          url,
        }),
      );
    },
    SheetCloseRequested: ($) => {
      if ($.model.margin === null) return $;
      return requestMarginClose(
        $,
        $.model.margin,
        PendingReaderExit.CloseSheet(),
      );
    },
    AppearanceOpened: ($) => $.evolve({ showingAppearance: true }),
    AppearanceClosed: ($) => $.evolve({ showingAppearance: false }),
    AppearanceObserved: ($, { appearance }) => $.evolve({ appearance }),
    AppearancePicked: ($, { appearance }) =>
      $.evolve({ appearance }).run(
        KeepReadingAppearance.make({ appearance }).pipe(Command.asNoop),
      ),
    SystemSchemeChanged: ($, { scheme }) => $.evolve({ systemScheme: scheme }),
    MarginEditorEvent: ($, { event }) => {
      const margin = $.model.margin;
      if (margin === null) return $;
      return MarginNoteEvents.match(event, {
        DismissGuardChanged: ({ storyId, paragraphIndex, blocked }) => {
          const eventTarget: MarginNoteTarget = { storyId, paragraphIndex };
          if (!matchesOpenMargin(margin, eventTarget)) return $;
          const switchedToTarget =
            sameTarget(eventTarget, margin.target) || !blocked;
          return $.evolve({
            margin: {
              ...margin,
              editorDirty: blocked,
              activeTarget: switchedToTarget
                ? margin.target
                : margin.activeTarget,
            },
          });
        },
        TargetSwitchCancelled: ({ storyId, paragraphIndex, rejectedTarget }) =>
          sameTarget(rejectedTarget, margin.target)
            ? $.evolve({
                margin: {
                  ...margin,
                  target: { storyId, paragraphIndex },
                  activeTarget: { storyId, paragraphIndex },
                },
              })
            : $,
        CloseCancelled: ({ storyId, paragraphIndex }) => {
          if (!matchesOpenMargin(margin, { storyId, paragraphIndex })) {
            return $;
          }
          return $.evolve({
            margin: { ...margin, pendingExit: null },
          }).emit(
            GuestReaderEvents.CloseCancelled({
              storyId: $.model.activeStoryId,
            }),
          );
        },
        Saved: ({ storyId, paragraphIndex, revision, generation }) => {
          if (!matchesOpenMargin(margin, { storyId, paragraphIndex })) {
            return $;
          }
          const isCurrentStory = sameStoryId(storyId, $.model.activeStoryId);
          const loaded = currentLoadedDocument($.model);
          const updatedMargin: OpenMarginSheet = isCurrentStory
            ? { ...margin, lastEditorSavedGeneration: generation }
            : margin;
          const needsRefresh =
            isCurrentStory &&
            (loaded === undefined || loaded.generation < generation);
          const step = needsRefresh
            ? scheduleBackgroundRefresh($, generation, {
                margin: updatedMargin,
              })
            : $.evolve({ margin: updatedMargin });
          return step.emit(
            GuestReaderEvents.NoteSaved({
              storyId,
              paragraphIndex,
              revision,
              generation,
            }),
          );
        },
        Closed: ({ storyId, paragraphIndex }) => {
          if (!sameTarget({ storyId, paragraphIndex }, margin.target)) {
            return $;
          }
          const pendingExit = margin.pendingExit;
          if (pendingExit?._tag === "SwitchStory") {
            return startStorySwitch($, pendingExit.storyId);
          }
          const closedStep = applyModelWithGuard($, {
            ...$.model,
            margin: null,
          });
          if (pendingExit?._tag === "Back") {
            return closedStep.emit(
              GuestReaderEvents.BackRequested({
                storyId: $.model.activeStoryId,
              }),
            );
          }
          return closedStep;
        },
      });
    },
    LibraryLoaded: ($, { revision }) => {
      if ($.props.active === false) return $;
      const loaded = currentLoadedDocument($.model);
      if (
        $.model.activeLoadAttemptId === null &&
        loaded !== undefined &&
        loaded.generation >= revision
      ) {
        return $;
      }
      return scheduleBackgroundRefresh($, revision);
    },
    LibraryNoteSaved: ($, { storyId, generation }) => {
      if ($.props.active === false) return $;
      if (!sameStoryId(storyId, $.model.activeStoryId)) return $;
      const loaded = currentLoadedDocument($.model);
      if (
        $.model.activeLoadAttemptId === null &&
        loaded !== undefined &&
        loaded.generation >= generation
      ) {
        return $;
      }
      return scheduleBackgroundRefresh($, generation);
    },
    LibraryFailed: ($, { reason }) => {
      if ($.props.active === false) return $;
      if (
        $.model.loadState._tag === "Failed" &&
        $.model.loadState.reason === reason &&
        !$.model.loadState.retrying &&
        $.model.activeLoadAttemptId === null
      ) {
        return $;
      }
      return scheduleBackgroundRefresh($, undefined, { failureCheck: true });
    },
    DocumentLoaded: ($, { attemptId, storyId, document }) => {
      if (
        $.model.activeLoadAttemptId !== attemptId ||
        !sameStoryId($.model.activeStoryId, storyId)
      ) {
        return $;
      }
      if ($.model.pendingFailureCheck) {
        return runFollowUpLoad($);
      }
      const nextDoc = Redacted.value(document);
      const prevDoc = currentLoadedDocument($.model);
      const generationChanged =
        prevDoc === undefined || prevDoc.generation !== nextDoc.generation;
      const recovered =
        $.model.loadState._tag === "Failed" ||
        $.model.loadState._tag === "Missing";
      const needsFollowUp =
        $.model.pendingSyncRevision !== null &&
        $.model.pendingSyncRevision > nextDoc.generation;
      const followUpAttemptId = $.model.nextLoadAttemptId;

      const currentMargin = $.model.margin;
      const shouldRemountCleanEditor =
        generationChanged &&
        currentMargin !== null &&
        !currentMargin.editorDirty &&
        currentMargin.pendingExit === null &&
        sameTarget(currentMargin.activeTarget, currentMargin.target) &&
        sameStoryId(currentMargin.target.storyId, nextDoc.id) &&
        (currentMargin.lastEditorSavedGeneration === null ||
          nextDoc.generation > currentMargin.lastEditorSavedGeneration);
      const remountTarget: MarginNoteTarget | undefined =
        shouldRemountCleanEditor
          ? {
              storyId: nextDoc.id,
              paragraphIndex: currentMargin.target.paragraphIndex,
            }
          : undefined;
      const nextMargin: OpenMarginSheet | null =
        remountTarget !== undefined && currentMargin !== null
          ? {
              ...currentMargin,
              target: remountTarget,
              activeTarget: remountTarget,
              closeRequestId: 0,
              mountVersion: $.model.nextMarginMountVersion,
              lastEditorSavedGeneration: null,
            }
          : currentMargin;

      const base = $.evolve({
        activeStoryId: nextDoc.id,
        loadState: ReaderLoadState.Loaded({
          document,
          refreshing: false,
        }),
        activeLoadAttemptId: needsFollowUp ? followUpAttemptId : null,
        nextLoadAttemptId: needsFollowUp
          ? followUpAttemptId + 1
          : $.model.nextLoadAttemptId,
        pendingSyncRevision: null,
        pendingFailureCheck: false,
        selection: generationChanged ? null : $.model.selection,
        margin: nextMargin,
        nextMarginMountVersion: shouldRemountCleanEditor
          ? $.model.nextMarginMountVersion + 1
          : $.model.nextMarginMountVersion,
      });
      const afterFollowUp = needsFollowUp
        ? base.run(
            LoadGuestDocument.make({
              attemptId: followUpAttemptId,
              storyId: nextDoc.id,
              reload: false,
            }),
          )
        : base;
      return recovered && $.props.active !== false
        ? afterFollowUp.run(announce("Article loaded."))
        : afterFollowUp;
    },
    DocumentMissing: ($, { attemptId, storyId }) => {
      if (
        $.model.activeLoadAttemptId !== attemptId ||
        !sameStoryId($.model.activeStoryId, storyId)
      ) {
        return $;
      }
      const step = $.evolve({
        loadState: ReaderLoadState.Missing({ retrying: false }),
        activeLoadAttemptId: null,
        pendingSyncRevision: null,
        pendingFailureCheck: false,
        selection: null,
      });
      return $.props.active !== false
        ? step.run(announce(GUEST_READER_MISSING_TEXT))
        : step;
    },
    DocumentLoadFailed: ($, { attemptId, storyId, reason }) => {
      if (
        $.model.activeLoadAttemptId !== attemptId ||
        !sameStoryId($.model.activeStoryId, storyId)
      ) {
        return $;
      }
      if ($.model.pendingSyncRevision !== null) {
        return runFollowUpLoad($);
      }
      const step = $.evolve({
        loadState: ReaderLoadState.Failed({ reason, retrying: false }),
        activeLoadAttemptId: null,
        pendingSyncRevision: null,
        pendingFailureCheck: false,
        selection: null,
      });
      return $.props.active !== false
        ? step.run(announce(guestReaderFailureText[reason]))
        : step;
    },
  },
  subscriptions: ({ props }) => {
    const isActive = props.active !== false;
    return [
      isActive && watchReadingAppearance,
      isActive &&
        Appearance.onChange((scheme) =>
          Message.SystemSchemeChanged({ scheme }),
        ),
      isActive && watchReadingLibrary,
      isActive && BackHandler.onPress(() => Message.SystemBackPressed()),
    ];
  },
  view: (h, model) => {
    const showBack = h.props.canGoBack !== false;
    const loaded = model.loadState._tag === "Loaded";
    const palette = readingPalette(model.appearance.theme, model.systemScheme);
    const dark =
      model.appearance.theme === "dusk" ||
      model.appearance.theme === "night" ||
      model.appearance.theme === "ink" ||
      (model.appearance.theme === "auto" && model.systemScheme === "dark");
    const page = loaded || dark ? palette.page : "#f6f3ec";
    const ink = loaded || dark ? palette.ink : PAPER_INK;
    const uiPalette = themePaletteFor(
      model.appearance.theme,
      model.systemScheme,
    );
    const soft = dark ? uiPalette.muted : "#5e6659";
    const danger = dark ? uiPalette.loud : "#8c2d19";
    const rule = dark ? uiPalette.rule : "#d8d2c5";

    return SafeArea(h)
      .style({ flex: 1, backgroundColor: page })
      .children(
        h.view
          .style({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 20,
            paddingVertical: 12,
            borderBottomWidth: 1,
            borderBottomColor: rule,
          })
          .children(
            h.view.style({ minWidth: 44 }).children(
              showBack &&
                Button(h, {
                  props: {
                    label: "Downloads",
                    bezel: "plain",
                    tint: ink,
                    accessibilityLabel: "Back to downloads",
                  },
                  onActivate: Message.HeaderBackPressed(),
                }).prop("testID", "guest-reader-back"),
            ),
            h.text
              .prop("testID", "guest-reader-offline-badge")
              .style({ color: ink, fontSize: 13 })
              .children("On this device"),
            h.view.style({ minWidth: 44, alignItems: "flex-end" }).children(
              loaded &&
                Button(h, {
                  props: {
                    label: "Aa",
                    bezel: "plain",
                    tint: ink,
                    accessibilityLabel: "Reading style",
                  },
                  onActivate: Message.AppearanceOpened(),
                }).prop("testID", "guest-reader-appearance"),
            ),
          ),
        ReaderLoadState.match(model.loadState, {
          Loading: () =>
            h.view
              .style({
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                padding: 28,
              })
              .children(
                ActivityIndicator(h, {
                  props: { animating: true, color: ink },
                }).prop("testID", "guest-reader-loading-indicator"),
                h.text
                  .prop("testID", "guest-reader-status")
                  .prop("role", "status")
                  .prop("accessibilityLiveRegion", "polite")
                  .style({ color: soft, fontSize: 16, flexShrink: 1 })
                  .children("Opening article…"),
              ),
          Missing: ({ retrying }) =>
            h.view
              .style({ flex: 1, padding: 28, gap: 16 })
              .children(
                h.text
                  .prop("testID", "guest-reader-error-title")
                  .prop("role", "heading")
                  .style({ color: ink, fontSize: 24, fontWeight: "600" })
                  .children("Article unavailable"),
                h.text
                  .prop("testID", "guest-reader-status")
                  .prop("role", "alert")
                  .prop("accessibilityLiveRegion", "polite")
                  .style({ color: danger, fontSize: 16, lineHeight: 24 })
                  .children(GUEST_READER_MISSING_TEXT),
                renderRecoveryActions(h, retrying, showBack, ink),
              ),
          Failed: ({ reason, retrying }) =>
            h.view.style({ flex: 1, padding: 28, gap: 16 }).children(
              h.text
                .prop("testID", "guest-reader-error-title")
                .prop("role", "heading")
                .style({ color: ink, fontSize: 24, fontWeight: "600" })
                .children("This article didn’t open"),
              h.view
                .style({ flexDirection: "row", alignItems: "center", gap: 10 })
                .children(
                  h.view.style({ width: 20, alignItems: "center" }).children(
                    retrying &&
                      ActivityIndicator(h, {
                        props: { animating: true, color: ink },
                      }).prop("testID", "guest-reader-retrying-indicator"),
                  ),
                  h.text
                    .prop("testID", "guest-reader-status")
                    .prop("role", "alert")
                    .prop("accessibilityLiveRegion", "polite")
                    .style({
                      color: danger,
                      fontSize: 16,
                      lineHeight: 24,
                      flexShrink: 1,
                    })
                    .children(guestReaderFailureText[reason]),
                ),
              renderRecoveryActions(h, retrying, showBack, ink),
            ),
          Loaded: ({ document: redactedDocument }) => {
            const document = Redacted.value(redactedDocument);
            const title =
              document.title.trim().length > 0 ? document.title : "Untitled";
            const summary = document.summary.trim();
            const noteCount = Object.values(document.notes).filter(
              (note) => note.length > 0,
            ).length;
            const rows = groupParagraphRows(
              document.looks,
              document.paragraphs.length,
            );
            const marksMap = marksByParagraph(document.ink);
            const rowKeys = rows.map((row) => `${model.storyEpoch}:${row[0]}`);

            const header = h.view
              .key(`reader-header-${model.storyEpoch}`)
              .prop("testID", "guest-reader-header")
              .style({
                paddingHorizontal: 24,
                paddingTop: 20,
                paddingBottom: 16,
                gap: 10,
                borderBottomWidth: 1,
                borderBottomColor: "#d8d2c5",
                marginBottom: 16,
              })
              .children(
                h.text
                  .prop("testID", "guest-reader-source")
                  .style({
                    color: ink,
                    fontSize: 14,
                    fontWeight: "600",
                  })
                  .children(documentSourceLabel(document)),
                h.text
                  .prop("testID", "guest-reader-title")
                  .prop("role", "heading")
                  .style({
                    color: ink,
                    fontSize: 30,
                    fontWeight: "700",
                    lineHeight: 36,
                  })
                  .children(title),
                summary.length > 0 &&
                  h.text
                    .prop("testID", "guest-reader-summary")
                    .style({
                      color: ink,
                      fontSize: 16,
                      lineHeight: 23,
                    })
                    .children(summary),
                h.text
                  .prop("testID", "guest-reader-note-count")
                  .style({ color: ink, fontSize: 13, lineHeight: 18 })
                  .children(marginNoteCountLabel(noteCount)),
              );

            return h.view.style({ flex: 1 }).children(
              rows.length === 0
                ? h.scroll.style({ flex: 1 }).children(
                    header,
                    h.view
                      .style({ paddingHorizontal: 24, paddingVertical: 16 })
                      .children(
                        h.text
                          .prop("testID", "guest-reader-empty-body")
                          .style({
                            color: ink,
                            fontSize: 16,
                            lineHeight: 24,
                          })
                          .children(
                            "This article has no readable paragraphs on this device.",
                          ),
                      ),
                  )
                : VirtualList(h, {
                    key: "guest-reader-list",
                    props: {
                      keys: rowKeys,
                      itemSize: LIST_ITEM_ESTIMATE,
                      initialCount: LIST_INITIAL_COUNT,
                      overscan: LIST_OVERSCAN,
                    },
                    view: (list) =>
                      list
                        .list(
                          h.scroll
                            .prop("testID", "guest-reader-scroll")
                            .prop("keyboardDismissMode", "interactive")
                            .style({ flex: 1 }),
                        )
                        .children(
                          header,
                          ...list.items.map((rowIndex) => {
                            const row = rows[rowIndex];
                            const rowKey = rowKeys[rowIndex];
                            if (row === undefined || rowKey === undefined) {
                              return false;
                            }
                            return list
                              .item({
                                element: h.view
                                  .key(rowKey)
                                  .style({ paddingHorizontal: 24 }),
                                index: rowIndex,
                              })
                              .children(
                                renderRow(
                                  h,
                                  document,
                                  row,
                                  marksMap,
                                  model.appearance,
                                  ink,
                                  model.selectionClear,
                                ),
                              );
                          }),
                        ),
                  }),
              renderSelectionBar(
                h,
                document,
                model.selection,
                model.selectionBusy,
                model.selectionProblem,
              ),
            );
          },
        }),
        model.margin !== null &&
          Modal(h, {
            presentationStyle: "pageSheet",
            animationType: "slide",
            allowSwipeDismissal: false,
            onRequestClose: Message.SheetCloseRequested(),
          })
            .prop("testID", "guest-reader-margin-modal")
            .children(
              MarginNoteEditor(h, {
                key: `margin-editor-${model.margin.mountVersion}`,
                props:
                  model.margin.closeRequestId > 0
                    ? {
                        ...model.margin.target,
                        closeRequestId: model.margin.closeRequestId,
                      }
                    : model.margin.target,
                onEmit: (event) => Message.MarginEditorEvent({ event }),
              }),
            ),
        model.showingAppearance &&
          Modal(h, {
            presentationStyle: "pageSheet",
            animationType: "slide",
            allowSwipeDismissal: false,
            onRequestClose: Message.AppearanceClosed(),
          })
            .prop("testID", "guest-reader-appearance-modal")
            .children(
              SheetSafeArea(h)
                .style({ flex: 1, backgroundColor: page })
                .children(
                  Button(h, {
                    props: { label: "Done", bezel: "plain", tint: ink },
                    onActivate: Message.AppearanceClosed(),
                  }).prop("testID", "guest-reader-appearance-done"),
                  ReadingAppearancePanel(h, {
                    key: "reading-appearance",
                    props: { appearance: model.appearance },
                    onEmit: ({ appearance }) =>
                      Message.AppearancePicked({ appearance }),
                  }),
                ),
            ),
      );
  },
});
