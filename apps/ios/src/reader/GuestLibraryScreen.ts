import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Button,
  Pressable,
  Progress,
  RefreshControl,
  SafeArea,
  Segmented,
} from "@effect/ui-native/kit";
import { Effect, Match, Redacted, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { GuestStorySummary } from "../library/LibraryModels";
import {
  LibraryPersistenceFailureReason,
  StoreRevision,
} from "../library/LibraryPersistence";
import { ReadingLibrary } from "../library/ReadingLibrary";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";
import {
  GUEST_LIBRARY_SHELVES,
  GuestLibraryEvents,
  guestLibraryFailureText,
  guestLibraryLoadResultFields,
  GuestLibraryShelf,
  guestStoryOpenResultFields,
  LoadGuestLibrary,
  OpenGuestStory,
  sameStoryId,
  storyAccessibilityLabel,
  storyProgressValue,
  storySourceLabel,
  visibleGuestStories,
} from "./GuestLibraryCommand";

const STORY_MISSING_TEXT = "This article is no longer on this device.";

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const LoadState = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: {
    revision: StoreRevision,
    stories: Schema.Redacted(Schema.Array(GuestStorySummary)),
    refreshing: Schema.Boolean,
  },
  Failed: {
    reason: LibraryPersistenceFailureReason,
    retrying: Schema.Boolean,
  },
});

const Message = UiSchema.TaggedEnum({
  SelectShelf: { shelf: GuestLibraryShelf },
  Refresh: {},
  SelectStory: { storyId: StoryId },
  SnapshotUpdated: { revision: StoreRevision },
  SnapshotFailed: { reason: LibraryPersistenceFailureReason },
  ...guestLibraryLoadResultFields,
  ...guestStoryOpenResultFields,
});

export const GuestLibraryScreenProps = Schema.Struct({
  lastReadStoryId: Schema.optionalKey(StoryId),
});

const Model = Schema.Struct({
  shelf: GuestLibraryShelf,
  loadState: LoadState,
  activeLoadAttemptId: Schema.NullOr(NonNegativeInt),
  nextLoadAttemptId: NonNegativeInt,
  pendingSyncRevision: Schema.NullOr(StoreRevision),
  pendingFailureCheck: Schema.Boolean,
  openingStoryId: Schema.NullOr(StoryId),
  activeOpenAttemptId: Schema.NullOr(NonNegativeInt),
  nextOpenAttemptId: NonNegativeInt,
  notice: Schema.NullOr(Schema.Literals(["story_missing"])),
});

const isExplicitReloadInFlight = (loadState: typeof LoadState.Type): boolean =>
  LoadState.match(loadState, {
    Loading: () => true,
    Loaded: ({ refreshing }) => refreshing,
    Failed: ({ retrying }) => retrying,
  });

const nextLoadFields = (attemptId: number) => ({
  activeLoadAttemptId: attemptId,
  nextLoadAttemptId: attemptId + 1,
  pendingSyncRevision: null,
  pendingFailureCheck: false,
});

const failClosedFields = (reason: LibraryPersistenceFailureReason) => ({
  loadState: LoadState.Failed({ reason, retrying: false }),
  activeLoadAttemptId: null,
  pendingSyncRevision: null,
  pendingFailureCheck: false,
  openingStoryId: null,
  activeOpenAttemptId: null,
  notice: null,
});

const isCurrentOpen = (
  model: typeof Model.Type,
  attemptId: number,
  storyId: StoryId,
): boolean =>
  model.activeOpenAttemptId === attemptId &&
  model.openingStoryId !== null &&
  sameStoryId(model.openingStoryId, storyId);

const watchReadingLibrary = Subscription.make(
  "guest-library-changes",
  Stream.unwrap(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return library.changes.pipe(
        Stream.map((event) =>
          Match.value(event).pipe(
            Match.tagsExhaustive({
              Loaded: ({ revision }) => Message.SnapshotUpdated({ revision }),
              NoteSaved: ({ revision }) =>
                Message.SnapshotUpdated({ revision }),
              LoadFailed: ({ reason }) => Message.SnapshotFailed({ reason }),
            }),
          ),
        ),
      );
    }),
  ),
);

function renderStoryRow(
  h: Native.H<typeof Message.Type>,
  story: GuestStorySummary,
  options: {
    readonly resume: boolean;
    readonly isOpening: boolean;
    readonly disabled: boolean;
  },
) {
  const title = story.title.trim().length > 0 ? story.title : "Untitled";
  const summary = story.summary.trim();
  const progress = storyProgressValue(story);
  const statusLabel = options.isOpening ? "Opening…" : "Available offline";
  const baseLabel = storyAccessibilityLabel(story, options.resume);
  const accessibilityLabel = options.isOpening
    ? `${baseLabel}, Opening`
    : baseLabel;

  return Pressable(h, {
    element: h.view.forward((node) =>
      node.prop("accessibilityState", {
        busy: options.isOpening,
        disabled: options.disabled,
      }),
    ),
    props: {
      disabled: options.disabled,
      pressedStyle: { opacity: 0.7 },
    },
    onPress: Message.SelectStory({ storyId: story.id }),
  })
    .key(story.id)
    .prop("testID", `guest-library-row-${story.id}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", accessibilityLabel)
    .prop("accessibilityHint", "Opens this article for reading")
    .style({
      paddingVertical: 14,
      gap: 8,
      borderBottomWidth: 1,
      borderColor: "#d8d2c5",
    })
    .children(
      h.view
        .style({
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
        })
        .children(
          h.text
            .prop("numberOfLines", 1)
            .style({
              color: options.resume ? "#252b22" : "#5e6659",
              fontSize: 14,
              flexShrink: 1,
            })
            .children(
              options.resume ? "Continue reading" : storySourceLabel(story),
            ),
          h.view
            .style({
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            })
            .children(
              story.favorite &&
                h.text
                  .style({ color: "#8c2d19", fontSize: 13 })
                  .children("Loved"),
              story.noteCount > 0 &&
                h.text
                  .style({ color: "#5e6659", fontSize: 13 })
                  .children(
                    story.noteCount === 1
                      ? "1 note"
                      : `${story.noteCount} notes`,
                  ),
              h.text
                .style({ color: "#5e6659", fontSize: 13 })
                .children(statusLabel),
            ),
        ),
      h.text
        .style({
          color: "#252b22",
          fontSize: options.resume ? 26 : 21,
          fontWeight: "600",
        })
        .children(title),
      summary.length > 0 &&
        h.text
          .prop("numberOfLines", 2)
          .style({ color: "#5e6659", fontSize: 16, lineHeight: 22 })
          .children(summary),
      progress !== undefined &&
        Progress(h, {
          props: { value: progress, tint: "#252b22" },
        }).prop("testID", `guest-library-progress-${story.id}`),
    );
}

/**
 * M2 guest library listing and open-selection screen backed by `ReadingLibrary`.
 * Emits `GuestLibraryEvents.StorySelected` with only the verified guest `StoryId`.
 */
export const GuestLibraryScreen = Native.component({
  name: "GuestLibraryScreen",
  props: GuestLibraryScreenProps,
  model: Model,
  message: Message,
  events: GuestLibraryEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      shelf: "unread",
      loadState: LoadState.Loading(),
      activeLoadAttemptId: 1,
      nextLoadAttemptId: 2,
      pendingSyncRevision: null,
      pendingFailureCheck: false,
      openingStoryId: null,
      activeOpenAttemptId: null,
      nextOpenAttemptId: 1,
      notice: null,
    }).run(LoadGuestLibrary.make({ attemptId: 1, reload: false })),
  update: {
    SelectShelf: ($, { shelf }) => {
      if ($.model.shelf === shelf) return $;
      return $.evolve({ shelf, notice: null });
    },
    Refresh: ($) => {
      if (isExplicitReloadInFlight($.model.loadState)) return $;
      const attemptId = $.model.nextLoadAttemptId;
      return $.evolve({
        loadState: LoadState.match($.model.loadState, {
          Loading: () => LoadState.Loading(),
          Loaded: ({ revision, stories }) =>
            LoadState.Loaded({ revision, stories, refreshing: true }),
          Failed: ({ reason }) => LoadState.Failed({ reason, retrying: true }),
        }),
        ...nextLoadFields(attemptId),
        openingStoryId: null,
        activeOpenAttemptId: null,
        notice: null,
      })
        .run(Command.interrupt(OpenGuestStory))
        .run(LoadGuestLibrary.make({ attemptId, reload: true }));
    },
    SelectStory: ($, { storyId }) => {
      if (
        $.model.loadState._tag !== "Loaded" ||
        $.model.activeLoadAttemptId !== null
      ) {
        return $;
      }
      const target = Redacted.value($.model.loadState.stories).find((story) =>
        sameStoryId(story.id, storyId),
      );
      if (target === undefined) {
        return $;
      }
      const attemptId = $.model.nextOpenAttemptId;
      return $.evolve({
        openingStoryId: target.id,
        activeOpenAttemptId: attemptId,
        nextOpenAttemptId: attemptId + 1,
        notice: null,
      }).run(OpenGuestStory.make({ attemptId, storyId: target.id }));
    },
    SnapshotUpdated: ($, { revision }) => {
      if ($.model.activeLoadAttemptId !== null) {
        const pending = $.model.pendingSyncRevision;
        if (pending !== null && pending >= revision) {
          return $;
        }
        return $.evolve({ pendingSyncRevision: revision });
      }
      if (
        $.model.loadState._tag === "Loaded" &&
        $.model.loadState.revision === revision
      ) {
        return $;
      }
      const attemptId = $.model.nextLoadAttemptId;
      return $.evolve({
        loadState:
          $.model.loadState._tag === "Failed"
            ? LoadState.Failed({
                reason: $.model.loadState.reason,
                retrying: true,
              })
            : $.model.loadState,
        ...nextLoadFields(attemptId),
      }).run(LoadGuestLibrary.make({ attemptId, reload: false }));
    },
    SnapshotFailed: ($, { reason }) => {
      if ($.model.activeLoadAttemptId !== null) {
        return $.model.pendingFailureCheck
          ? $
          : $.evolve({ pendingFailureCheck: true });
      }
      if (
        $.model.loadState._tag === "Failed" &&
        $.model.loadState.reason === reason &&
        !$.model.loadState.retrying
      ) {
        return $;
      }
      const attemptId = $.model.nextLoadAttemptId;
      return $.evolve(nextLoadFields(attemptId)).run(
        LoadGuestLibrary.make({ attemptId, reload: false }),
      );
    },
    Loaded: ($, { attemptId, revision, stories }) => {
      if ($.model.activeLoadAttemptId !== attemptId) return $;
      if ($.model.pendingFailureCheck) {
        const followUpAttemptId = $.model.nextLoadAttemptId;
        return $.evolve(nextLoadFields(followUpAttemptId)).run(
          LoadGuestLibrary.make({
            attemptId: followUpAttemptId,
            reload: false,
          }),
        );
      }
      const recovered = $.model.loadState._tag === "Failed";
      const openingStoryId = $.model.openingStoryId;
      const openingStillPresent =
        openingStoryId !== null &&
        Redacted.value(stories).some((story) =>
          sameStoryId(story.id, openingStoryId),
        );
      const dropOpening = openingStoryId !== null && !openingStillPresent;
      const needsFollowUp =
        $.model.pendingSyncRevision !== null &&
        $.model.pendingSyncRevision > revision;
      const followUpAttemptId = $.model.nextLoadAttemptId;

      const base = $.evolve({
        loadState: LoadState.Loaded({
          revision,
          stories,
          refreshing: false,
        }),
        activeLoadAttemptId: needsFollowUp ? followUpAttemptId : null,
        nextLoadAttemptId: needsFollowUp
          ? followUpAttemptId + 1
          : $.model.nextLoadAttemptId,
        pendingSyncRevision: null,
        pendingFailureCheck: false,
        openingStoryId: dropOpening ? null : openingStoryId,
        activeOpenAttemptId: dropOpening ? null : $.model.activeOpenAttemptId,
      });
      const afterOpen = dropOpening
        ? base.run(Command.interrupt(OpenGuestStory))
        : base;
      const afterFollowUp = needsFollowUp
        ? afterOpen.run(
            LoadGuestLibrary.make({
              attemptId: followUpAttemptId,
              reload: false,
            }),
          )
        : afterOpen;
      return recovered
        ? afterFollowUp.run(announce("Downloads loaded."))
        : afterFollowUp;
    },
    LoadFailed: ($, { attemptId, reason }) => {
      if ($.model.activeLoadAttemptId !== attemptId) return $;
      if ($.model.pendingSyncRevision !== null) {
        const followUpAttemptId = $.model.nextLoadAttemptId;
        return $.evolve(nextLoadFields(followUpAttemptId)).run(
          LoadGuestLibrary.make({
            attemptId: followUpAttemptId,
            reload: false,
          }),
        );
      }
      return $.evolve(failClosedFields(reason))
        .run(Command.interrupt(OpenGuestStory))
        .run(announce(guestLibraryFailureText[reason]));
    },
    StoryOpened: ($, { attemptId, storyId }) => {
      if (!isCurrentOpen($.model, attemptId, storyId)) return $;
      return $.evolve({
        openingStoryId: null,
        activeOpenAttemptId: null,
        notice: null,
      }).emit(GuestLibraryEvents.StorySelected({ storyId }));
    },
    StoryMissing: ($, { attemptId, storyId }) => {
      if (!isCurrentOpen($.model, attemptId, storyId)) return $;
      const loadAttemptId = $.model.nextLoadAttemptId;
      return $.evolve({
        openingStoryId: null,
        activeOpenAttemptId: null,
        ...nextLoadFields(loadAttemptId),
        notice: "story_missing",
      })
        .run(announce(STORY_MISSING_TEXT))
        .run(
          LoadGuestLibrary.make({ attemptId: loadAttemptId, reload: false }),
        );
    },
    OpenFailed: ($, { attemptId, storyId, reason }) => {
      if (!isCurrentOpen($.model, attemptId, storyId)) return $;
      return $.evolve(failClosedFields(reason))
        .run(Command.interrupt(LoadGuestLibrary))
        .run(announce(guestLibraryFailureText[reason]));
    },
  },
  subscriptions: () => [watchReadingLibrary],
  view: (h, model) =>
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.scroll.style({ flex: 1 }).children(
          model.loadState._tag === "Loaded" &&
            RefreshControl(h)
              .refreshing(model.loadState.refreshing)
              .on("refresh", Message.Refresh())
              .prop("testID", "guest-library-refresh-control"),
          h.view.style({ padding: 28, gap: 20 }).children(
            h.text
              .prop("testID", "guest-library-heading")
              .prop("role", "heading")
              .style({ color: "#252b22", fontSize: 32, fontWeight: "600" })
              .children("Downloads"),
            LoadState.match(model.loadState, {
              Loading: () =>
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    paddingVertical: 16,
                  })
                  .children(
                    ActivityIndicator(h, {
                      props: { animating: true, color: "#252b22" },
                    }).prop("testID", "guest-library-loading-indicator"),
                    h.text
                      .prop("testID", "guest-library-status")
                      .prop("role", "status")
                      .prop("accessibilityLiveRegion", "polite")
                      .style({ color: "#5e6659", fontSize: 16, flexShrink: 1 })
                      .children("Opening your downloads…"),
                  ),
              Failed: ({ reason, retrying }) =>
                h.view.style({ gap: 14, paddingVertical: 12 }).children(
                  h.text
                    .prop("testID", "guest-library-error-title")
                    .prop("role", "heading")
                    .style({
                      color: "#252b22",
                      fontSize: 22,
                      fontWeight: "600",
                    })
                    .children("Your downloads didn’t open"),
                  h.view
                    .style({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                    })
                    .children(
                      retrying &&
                        ActivityIndicator(h, {
                          props: { animating: true, color: "#252b22" },
                        }).prop("testID", "guest-library-retrying-indicator"),
                      h.text
                        .prop("testID", "guest-library-status")
                        .prop("role", "alert")
                        .prop("accessibilityLiveRegion", "polite")
                        .style({
                          color: "#8c2d19",
                          fontSize: 16,
                          lineHeight: 24,
                          flexShrink: 1,
                        })
                        .children(guestLibraryFailureText[reason]),
                    ),
                  Button(h, {
                    props: {
                      label: retrying ? "Trying again…" : "Try again",
                      disabled: retrying,
                    },
                    onActivate: Message.Refresh(),
                  }).prop("testID", "guest-library-retry"),
                ),
              Loaded: ({ stories: redactedStories }) => {
                const allStories = Redacted.value(redactedStories);
                const visibleStories = visibleGuestStories(
                  allStories,
                  model.shelf,
                  h.props.lastReadStoryId,
                );
                const lastReadStoryId = h.props.lastReadStoryId;
                const openingStoryId = model.openingStoryId;
                const isSyncing = model.activeLoadAttemptId !== null;

                return h.view.style({ gap: 16 }).children(
                  model.notice === "story_missing" &&
                    h.text
                      .prop("testID", "guest-library-notice")
                      .prop("role", "alert")
                      .prop("accessibilityLiveRegion", "polite")
                      .style({
                        color: "#8c2d19",
                        fontSize: 15,
                        lineHeight: 22,
                      })
                      .children(STORY_MISSING_TEXT),
                  allStories.length > 0 &&
                    Segmented(h, {
                      props: {
                        segments: GUEST_LIBRARY_SHELVES.map(
                          (entry) => entry.label,
                        ),
                        selected: GUEST_LIBRARY_SHELVES.findIndex(
                          (entry) => entry.id === model.shelf,
                        ),
                        disabled: isSyncing,
                      },
                      onChange: ({ index }) => {
                        const selected = GUEST_LIBRARY_SHELVES[index];
                        return selected === undefined
                          ? undefined
                          : Message.SelectShelf({ shelf: selected.id });
                      },
                    })
                      .prop("testID", "guest-library-shelf")
                      .prop("accessibilityLabel", "Shelf"),
                  allStories.length === 0 &&
                    h.view.style({ gap: 12, paddingVertical: 12 }).children(
                      h.text
                        .prop("testID", "guest-library-empty-title")
                        .prop("role", "heading")
                        .style({
                          color: "#252b22",
                          fontSize: 22,
                          fontWeight: "600",
                        })
                        .children("A place to read"),
                      h.text
                        .prop("testID", "guest-library-empty-description")
                        .style({
                          color: "#5e6659",
                          fontSize: 16,
                          lineHeight: 24,
                        })
                        .children(
                          "Articles saved on this device appear here. You can read on this device without an account.",
                        ),
                      Button(h, {
                        props: {
                          label: isSyncing ? "Refreshing…" : "Refresh",
                          bezel: "plain",
                          disabled: isSyncing,
                        },
                        onActivate: Message.Refresh(),
                      }).prop("testID", "guest-library-refresh"),
                    ),
                  allStories.length > 0 &&
                    visibleStories.length === 0 &&
                    h.view.style({ gap: 10, paddingVertical: 12 }).children(
                      h.text
                        .prop("testID", "guest-library-empty-title")
                        .prop("role", "heading")
                        .style({
                          color: "#252b22",
                          fontSize: 22,
                          fontWeight: "600",
                        })
                        .children("Nothing here yet"),
                      h.text
                        .prop("testID", "guest-library-empty-description")
                        .style({
                          color: "#5e6659",
                          fontSize: 16,
                          lineHeight: 24,
                        })
                        .children("Try another shelf."),
                    ),
                  visibleStories.length > 0 &&
                    h.view
                      .prop("testID", "guest-library-list")
                      .prop("role", "list")
                      .children(
                        ...visibleStories.map((story) => {
                          const isOpening =
                            openingStoryId !== null &&
                            sameStoryId(story.id, openingStoryId);
                          const resume =
                            lastReadStoryId !== undefined &&
                            sameStoryId(story.id, lastReadStoryId) &&
                            !story.finished;
                          return renderStoryRow(h, story, {
                            resume,
                            isOpening,
                            disabled: isOpening || isSyncing,
                          });
                        }),
                      ),
                );
              },
            }),
          ),
        ),
      ),
});
