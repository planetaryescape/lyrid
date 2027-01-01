import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  ActivityIndicator,
  BackHandler,
  Button,
  Modal,
  Pressable,
  SafeArea,
  VirtualList,
} from "@effect/ui-native/kit";
import { Effect, Match, Redacted, Schema, Stream } from "effect";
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
import { MarginNoteEvents, MarginNoteTarget } from "./MarginNoteCommand";
import { MarginNoteEditor } from "./MarginNoteEditor";
import { isValidUtf16Range, ParagraphView, SafeLinkUrl } from "./ParagraphView";

const FONT_SIZE = 18;
const LIST_ITEM_ESTIMATE = 72;
const LIST_INITIAL_COUNT = 16;
const LIST_OVERSCAN = 4;

const GUARD_BACK_NOTICE =
  "Finish or close your margin note before leaving this article.";
const GUARD_SHEET_NOTICE =
  "Finish or close your margin note before closing the editor.";

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

/**
 * Route and component props for `GuestReaderScreen`.
 * Carries only the validated guest `storyId` and navigation affordance; never
 * passage text, note text, titles, authors, or URLs.
 */
export const GuestReaderScreenProps = Schema.Struct({
  storyId: StoryId,
  canGoBack: Schema.optionalKey(Schema.Boolean),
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

const OpenMarginSheet = Schema.Struct({
  target: MarginNoteTarget,
  dismissBlocked: Schema.Boolean,
  mountVersion: NonNegativeInt,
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
type ReaderLoadState = typeof ReaderLoadState.Type;

const Model = Schema.Struct({
  activeStoryId: StoryId,
  pendingStoryId: Schema.NullOr(StoryId),
  storyEpoch: NonNegativeInt,
  loadState: ReaderLoadState,
  activeLoadAttemptId: Schema.NullOr(NonNegativeInt),
  nextLoadAttemptId: NonNegativeInt,
  pendingSyncRevision: Schema.NullOr(NonNegativeInt),
  pendingFailureCheck: Schema.Boolean,
  selection: Schema.NullOr(ActiveSelection),
  margin: Schema.NullOr(OpenMarginSheet),
  nextMarginMountVersion: NonNegativeInt,
  guardNotice: Schema.NullOr(Schema.Literals(["back", "sheet"])),
});
type ReaderModel = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  StoryPropChanged: { storyId: StoryId },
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
  LinkActivated: {
    storyId: StoryId,
    textVersion: NonNegativeInt,
    paragraphIndex: NonNegativeInt,
    url: Schema.Redacted(SafeLinkUrl),
  },
  MarginEditorEvent: { event: MarginNoteEvents },
  SheetCloseRequested: {},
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

function isDismissBlocked(model: ReaderModel): boolean {
  return model.margin?.dismissBlocked === true;
}

function applyModelWithGuard($: ReaderUpdate, next: ReaderModel) {
  const prevBlocked = isDismissBlocked($.model);
  const nextBlocked = isDismissBlocked(next);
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
    pendingStoryId: null,
    storyEpoch: $.model.storyEpoch + 1,
    loadState: ReaderLoadState.Loading(),
    ...nextLoadFields(attemptId),
    selection: null,
    margin: null,
    guardNotice: null,
  };
  return applyModelWithGuard($, nextModel).run(
    LoadGuestDocument.make({
      attemptId,
      storyId: nextStoryId,
      reload: false,
    }),
  );
}

function scheduleBackgroundRefresh(
  $: ReaderUpdate,
  syncRevision?: number,
  options?: { readonly failureCheck?: boolean },
) {
  if ($.model.activeLoadAttemptId !== null) {
    if (options?.failureCheck === true) {
      return $.model.pendingFailureCheck
        ? $
        : $.evolve({ pendingFailureCheck: true });
    }
    if (syncRevision !== undefined) {
      const pending = $.model.pendingSyncRevision;
      if (pending !== null && pending >= syncRevision) {
        return $;
      }
      return $.evolve({ pendingSyncRevision: syncRevision });
    }
    return $;
  }
  return runFollowUpLoad($);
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
      margin: { ...currentMargin, target },
      guardNotice: null,
    });
  }
  const mountVersion = $.model.nextMarginMountVersion;
  return $.evolve({
    margin: {
      target,
      dismissBlocked: false,
      mountVersion,
    },
    nextMarginMountVersion: mountVersion + 1,
    guardNotice: null,
  });
}

function currentLoadedDocument(
  model: ReaderModel,
): GuestStoryDocument | undefined {
  return model.loadState._tag === "Loaded"
    ? Redacted.value(model.loadState.document)
    : undefined;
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

function renderParagraphContent(
  h: Native.H<ReaderMessage>,
  document: GuestStoryDocument,
  index: number,
  marksMap: ReadonlyMap<number, ReadonlyArray<PassageInk>>,
) {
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
      fontSize: FONT_SIZE,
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
          .style({ paddingTop: Math.round(FONT_SIZE * 0.6) })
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
            paddingLeft: Math.min(Math.max(depth, 0), 4) * FONT_SIZE,
          })
          .children(
            h.text
              .prop("testID", `guest-reader-item-marker-${index}`)
              .prop("accessibilityElementsHidden", marker === "•")
              .prop("importantForAccessibility", marker === "•" ? "no" : "auto")
              .style({
                minWidth: FONT_SIZE,
                textAlign: "right",
                color: "#5e6659",
                fontSize: FONT_SIZE,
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
          .style({
            backgroundColor: "#ebe6dc",
            borderRadius: 8,
          })
          .children(h.view.style({ padding: 14 }).children(paragraphElement)),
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
        .prop("testID", `guest-reader-margin-preview-${index}`)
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
) {
  if (row.length === 1) {
    const index = row[0];
    if (index === undefined) return false;
    return h.view
      .style({ paddingBottom: 18, gap: 10 })
      .children(
        renderParagraphContent(h, document, index, marksMap),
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
            .children(renderParagraphContent(h, document, index, marksMap)),
        ),
      ),
    ...row.map((index) => renderMarginIndicator(h, document, index)),
  );
}

function renderSelectionBar(
  h: Native.H<ReaderMessage>,
  document: GuestStoryDocument,
  selection: ActiveSelection | null,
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
        .style({ color: "#5e6659", fontSize: 14, lineHeight: 20 })
        .children(excerpt),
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
              accessibilityLabel: "Open margin note for selected passage",
            },
            onActivate: Message.SelectionOpenMarginPressed(),
          }).prop("testID", "guest-reader-selection-open-margin"),
          Button(h, {
            props: {
              label: "Clear",
              bezel: "plain",
              accessibilityLabel: "Clear selection",
            },
            onActivate: Message.SelectionCleared(),
          }).prop("testID", "guest-reader-selection-clear"),
        ),
    );
}

function renderRecoveryActions(
  h: Native.H<ReaderMessage>,
  retrying: boolean,
  showBack: boolean,
) {
  return h.view
    .style({ flexDirection: "row", flexWrap: "wrap", gap: 12 })
    .children(
      Button(h, {
        props: {
          label: retrying ? "Trying again…" : "Try again",
          disabled: retrying,
        },
        onActivate: Message.RetryLoad(),
      }).prop("testID", "guest-reader-retry"),
      showBack &&
        Button(h, {
          props: {
            label: "Back to downloads",
            bezel: "plain",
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
 * - Pass only `{ storyId, canGoBack? }` in route props; never pass passage
 *   text, note text, titles, or URLs in routes or persisted UI state.
 * - Honour `GuestReaderEvents.DismissGuardChanged`: while `blocked === true`,
 *   disable host interactive back-swipe / dismissal and avoid unmounting the
 *   screen so dirty margin note drafts are never dropped.
 */
export const GuestReaderScreen = ReaderDefinition.make({
  init: ($) =>
    $.set({
      activeStoryId: $.props.storyId,
      pendingStoryId: null,
      storyEpoch: 1,
      loadState: ReaderLoadState.Loading(),
      activeLoadAttemptId: 1,
      nextLoadAttemptId: 2,
      pendingSyncRevision: null,
      pendingFailureCheck: false,
      selection: null,
      margin: null,
      nextMarginMountVersion: 1,
      guardNotice: null,
    }).run(
      LoadGuestDocument.make({
        attemptId: 1,
        storyId: $.props.storyId,
        reload: false,
      }),
    ),
  onPropsChange: (props, previous) =>
    sameStoryId(props.storyId, previous.storyId)
      ? undefined
      : Message.StoryPropChanged({ storyId: props.storyId }),
  update: {
    StoryPropChanged: ($, { storyId }) => {
      if (isDismissBlocked($.model)) {
        return sameStoryId(storyId, $.model.activeStoryId)
          ? $.evolve({ pendingStoryId: null })
          : $.evolve({ pendingStoryId: storyId });
      }
      if (sameStoryId(storyId, $.model.activeStoryId)) {
        return $.model.pendingStoryId === null
          ? $
          : $.evolve({ pendingStoryId: null });
      }
      return startStorySwitch($, storyId);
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
      if (isDismissBlocked($.model)) {
        return $.evolve({ guardNotice: "back" }).run(
          announce(GUARD_BACK_NOTICE),
        );
      }
      const next =
        $.model.margin !== null
          ? $.evolve({ margin: null, guardNotice: null })
          : $;
      return next.emit(
        GuestReaderEvents.BackRequested({ storyId: $.model.activeStoryId }),
      );
    },
    SystemBackPressed: ($) => {
      if (isDismissBlocked($.model)) {
        return $.evolve({ guardNotice: "back" }).run(
          announce(GUARD_BACK_NOTICE),
        );
      }
      if ($.model.margin !== null) {
        const pendingStoryId = $.model.pendingStoryId;
        if (pendingStoryId !== null) {
          return startStorySwitch($, pendingStoryId);
        }
        return $.evolve({ margin: null, guardNotice: null });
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
        return $.model.selection === null ? $ : $.evolve({ selection: null });
      }
      return $.evolve({
        selection: {
          storyId: document.id,
          textVersion,
          paragraphIndex,
          start,
          length,
        },
      });
    },
    SelectionOpenMarginPressed: ($) => {
      const document = currentLoadedDocument($.model);
      const selection = $.model.selection;
      if (
        document === undefined ||
        selection === null ||
        !sameStoryId(selection.storyId, document.id) ||
        selection.textVersion !== document.generation ||
        selection.paragraphIndex >= document.paragraphs.length
      ) {
        return $;
      }
      return openMarginTarget($, document.id, selection.paragraphIndex);
    },
    SelectionCleared: ($) =>
      $.model.selection === null ? $ : $.evolve({ selection: null }),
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
      if ($.model.margin.dismissBlocked) {
        return $.evolve({ guardNotice: "sheet" }).run(
          announce(GUARD_SHEET_NOTICE),
        );
      }
      const pendingStoryId = $.model.pendingStoryId;
      if (pendingStoryId !== null) {
        return startStorySwitch($, pendingStoryId);
      }
      return $.evolve({ margin: null, guardNotice: null });
    },
    MarginEditorEvent: ($, { event }) => {
      const margin = $.model.margin;
      if (margin === null) return $;
      return MarginNoteEvents.match(event, {
        DismissGuardChanged: ({ blocked }) => {
          const nextModel: ReaderModel = {
            ...$.model,
            margin: { ...margin, dismissBlocked: blocked },
            guardNotice: blocked ? $.model.guardNotice : null,
          };
          return applyModelWithGuard($, nextModel);
        },
        TargetSwitchCancelled: ({ storyId, paragraphIndex, rejectedTarget }) =>
          sameTarget(rejectedTarget, margin.target)
            ? $.evolve({
                margin: {
                  ...margin,
                  target: { storyId, paragraphIndex },
                },
              })
            : $,
        Saved: ({ storyId, paragraphIndex, revision, generation }) => {
          const loaded = currentLoadedDocument($.model);
          const needsRefresh =
            sameStoryId(storyId, $.model.activeStoryId) &&
            (loaded === undefined || loaded.generation < generation);
          const step = needsRefresh
            ? scheduleBackgroundRefresh($, generation)
            : $;
          return step.emit(
            GuestReaderEvents.NoteSaved({
              storyId,
              paragraphIndex,
              revision,
              generation,
            }),
          );
        },
        Closed: () => {
          const pendingStoryId = $.model.pendingStoryId;
          if (pendingStoryId !== null) {
            return startStorySwitch($, pendingStoryId);
          }
          const nextModel: ReaderModel = {
            ...$.model,
            margin: null,
            guardNotice: null,
          };
          return applyModelWithGuard($, nextModel);
        },
      });
    },
    LibraryLoaded: ($, { revision }) => {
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
      return recovered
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
      return $.evolve({
        loadState: ReaderLoadState.Missing({ retrying: false }),
        activeLoadAttemptId: null,
        pendingSyncRevision: null,
        pendingFailureCheck: false,
        selection: null,
      }).run(announce(GUEST_READER_MISSING_TEXT));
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
      return $.evolve({
        loadState: ReaderLoadState.Failed({ reason, retrying: false }),
        activeLoadAttemptId: null,
        pendingSyncRevision: null,
        pendingFailureCheck: false,
        selection: null,
      }).run(announce(guestReaderFailureText[reason]));
    },
  },
  subscriptions: () => [
    watchReadingLibrary,
    BackHandler.onPress(() => Message.SystemBackPressed()),
  ],
  view: (h, model) => {
    const showBack = h.props.canGoBack !== false;
    const guardNoticeText = Match.value(model.guardNotice).pipe(
      Match.when("back", () => GUARD_BACK_NOTICE),
      Match.when("sheet", () => GUARD_SHEET_NOTICE),
      Match.when(null, () => undefined),
      Match.exhaustive,
    );

    return SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.view
          .style({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 20,
            paddingVertical: 12,
            borderBottomWidth: 1,
            borderBottomColor: "#d8d2c5",
          })
          .children(
            showBack &&
              Button(h, {
                props: {
                  label: "Downloads",
                  bezel: "plain",
                  accessibilityLabel: "Back to downloads",
                },
                onActivate: Message.HeaderBackPressed(),
              }).prop("testID", "guest-reader-back"),
            h.text
              .prop("testID", "guest-reader-offline-badge")
              .style({ color: "#5e6659", fontSize: 13 })
              .children("On this device"),
          ),
        guardNoticeText !== undefined &&
          h.view
            .prop("testID", "guest-reader-guard-notice")
            .style({
              paddingHorizontal: 20,
              paddingVertical: 10,
              backgroundColor: "#efeae0",
              borderBottomWidth: 1,
              borderBottomColor: "#d8d2c5",
            })
            .children(
              h.text
                .prop("role", "alert")
                .prop("accessibilityLiveRegion", "polite")
                .style({ color: "#8c2d19", fontSize: 14, lineHeight: 20 })
                .children(guardNoticeText),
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
                  props: { animating: true, color: "#252b22" },
                }).prop("testID", "guest-reader-loading-indicator"),
                h.text
                  .prop("testID", "guest-reader-status")
                  .prop("role", "status")
                  .prop("accessibilityLiveRegion", "polite")
                  .style({ color: "#5e6659", fontSize: 16, flexShrink: 1 })
                  .children("Opening article…"),
              ),
          Missing: ({ retrying }) =>
            h.view
              .style({ flex: 1, padding: 28, gap: 16 })
              .children(
                h.text
                  .prop("testID", "guest-reader-error-title")
                  .prop("role", "heading")
                  .style({ color: "#252b22", fontSize: 24, fontWeight: "600" })
                  .children("Article unavailable"),
                h.text
                  .prop("testID", "guest-reader-status")
                  .prop("role", "alert")
                  .prop("accessibilityLiveRegion", "polite")
                  .style({ color: "#8c2d19", fontSize: 16, lineHeight: 24 })
                  .children(GUEST_READER_MISSING_TEXT),
                renderRecoveryActions(h, retrying, showBack),
              ),
          Failed: ({ reason, retrying }) =>
            h.view.style({ flex: 1, padding: 28, gap: 16 }).children(
              h.text
                .prop("testID", "guest-reader-error-title")
                .prop("role", "heading")
                .style({ color: "#252b22", fontSize: 24, fontWeight: "600" })
                .children("This article didn’t open"),
              h.view
                .style({ flexDirection: "row", alignItems: "center", gap: 10 })
                .children(
                  retrying &&
                    ActivityIndicator(h, {
                      props: { animating: true, color: "#252b22" },
                    }).prop("testID", "guest-reader-retrying-indicator"),
                  h.text
                    .prop("testID", "guest-reader-status")
                    .prop("role", "alert")
                    .prop("accessibilityLiveRegion", "polite")
                    .style({
                      color: "#8c2d19",
                      fontSize: 16,
                      lineHeight: 24,
                      flexShrink: 1,
                    })
                    .children(guestReaderFailureText[reason]),
                ),
              renderRecoveryActions(h, retrying, showBack),
            ),
          Loaded: ({ document: redactedDocument }) => {
            const document = Redacted.value(redactedDocument);
            const title =
              document.title.trim().length > 0 ? document.title : "Untitled";
            const summary = document.summary.trim();
            const noteCount = Object.keys(document.notes).length;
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
                    color: "#5e6659",
                    fontSize: 14,
                    fontWeight: "600",
                  })
                  .children(documentSourceLabel(document)),
                h.text
                  .prop("testID", "guest-reader-title")
                  .prop("role", "heading")
                  .style({
                    color: "#252b22",
                    fontSize: 30,
                    fontWeight: "700",
                    lineHeight: 36,
                  })
                  .children(title),
                summary.length > 0 &&
                  h.text
                    .prop("testID", "guest-reader-summary")
                    .style({
                      color: "#5e6659",
                      fontSize: 16,
                      lineHeight: 23,
                    })
                    .children(summary),
                noteCount > 0 &&
                  h.text
                    .prop("testID", "guest-reader-note-count")
                    .style({ color: "#5e6659", fontSize: 13 })
                    .children(
                      noteCount === 1
                        ? "1 margin note"
                        : `${noteCount} margin notes`,
                    ),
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
                            color: "#5e6659",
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
                              .children(renderRow(h, document, row, marksMap));
                          }),
                        ),
                  }),
              renderSelectionBar(h, document, model.selection),
            );
          },
        }),
        model.margin !== null &&
          Modal(h, {
            presentationStyle: "pageSheet",
            animationType: "slide",
            allowSwipeDismissal: !model.margin.dismissBlocked,
            onRequestClose: Message.SheetCloseRequested(),
          })
            .prop("testID", "guest-reader-margin-modal")
            .children(
              MarginNoteEditor(h, {
                key: `margin-editor-${model.margin.mountVersion}`,
                props: model.margin.target,
                onEmit: (event) => Message.MarginEditorEvent({ event }),
              }),
            ),
      );
  },
});
