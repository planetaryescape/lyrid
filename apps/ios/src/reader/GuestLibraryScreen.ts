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
import { StoryId } from "../story/SwiftPrimitives";
import {
  GUEST_LIBRARY_SHELVES,
  GuestLibraryEvents,
  guestLibraryFailureText,
  guestLibraryLoadResultFields,
  GuestLibraryShelf,
  guestStoryOpenResultFields,
  LoadGuestLibrary,
  OpenGuestStory,
  storyAccessibilityLabel,
  storyProgressValue,
  storySourceLabel,
  visibleGuestStories,
} from "./GuestLibraryCommand";

const STORY_MISSING_TEXT = "This article is no longer on this device.";

const announce = (announcement: string) =>
  AccessibilityInfo.Announce.make({ announcement }).pipe(Command.asNoop);

const LibraryChange = UiSchema.TaggedEnum({
  SnapshotUpdated: { revision: StoreRevision },
  SnapshotFailed: { reason: LibraryPersistenceFailureReason },
});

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
  LibraryChanged: { change: LibraryChange },
  ...guestLibraryLoadResultFields,
  ...guestStoryOpenResultFields,
});

export const GuestLibraryScreenProps = Schema.Struct({
  lastReadStoryId: Schema.optionalKey(StoryId),
});

const Model = Schema.Struct({
  shelf: GuestLibraryShelf,
  loadState: LoadState,
  openingStoryId: Schema.NullOr(StoryId),
  notice: Schema.NullOr(Schema.Literals(["story_missing"])),
});

const isLoadInFlight = (loadState: typeof LoadState.Type): boolean =>
  LoadState.match(loadState, {
    Loading: () => true,
    Loaded: ({ refreshing }) => refreshing,
    Failed: ({ retrying }) => retrying,
  });

const watchReadingLibrary = Subscription.make(
  "guest-library-changes",
  Stream.unwrap(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return library.changes.pipe(
        Stream.map((event) =>
          Match.value(event).pipe(
            Match.tagsExhaustive({
              Loaded: ({ revision }) =>
                Message.LibraryChanged({
                  change: LibraryChange.SnapshotUpdated({ revision }),
                }),
              NoteSaved: ({ revision }) =>
                Message.LibraryChanged({
                  change: LibraryChange.SnapshotUpdated({ revision }),
                }),
              LoadFailed: ({ reason }) =>
                Message.LibraryChanged({
                  change: LibraryChange.SnapshotFailed({ reason }),
                }),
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
      openingStoryId: null,
      notice: null,
    }).run(LoadGuestLibrary.make({ reload: false })),
  update: {
    SelectShelf: ($, { shelf }) => {
      if ($.model.shelf === shelf) return $;
      return $.evolve({ shelf, notice: null });
    },
    Refresh: ($) => {
      if (isLoadInFlight($.model.loadState)) return $;
      return $.evolve({
        loadState: LoadState.match($.model.loadState, {
          Loading: () => LoadState.Loading(),
          Loaded: ({ revision, stories }) =>
            LoadState.Loaded({ revision, stories, refreshing: true }),
          Failed: ({ reason }) => LoadState.Failed({ reason, retrying: true }),
        }),
        openingStoryId: null,
        notice: null,
      })
        .run(Command.interrupt(OpenGuestStory))
        .run(LoadGuestLibrary.make({ reload: true }));
    },
    SelectStory: ($, { storyId }) => {
      if ($.model.loadState._tag !== "Loaded" || $.model.loadState.refreshing) {
        return $;
      }
      const key = storyId.toLowerCase();
      const target = Redacted.value($.model.loadState.stories).find(
        (story) => story.id.toLowerCase() === key,
      );
      if (target === undefined) {
        return $;
      }
      return $.evolve({
        openingStoryId: target.id,
        notice: null,
      }).run(OpenGuestStory.make({ storyId: target.id }));
    },
    LibraryChanged: ($, { change }) =>
      LibraryChange.match(change, {
        SnapshotUpdated: ({ revision }) => {
          if (isLoadInFlight($.model.loadState)) return $;
          if (
            $.model.loadState._tag === "Loaded" &&
            $.model.loadState.revision === revision
          ) {
            return $;
          }
          return $.run(LoadGuestLibrary.make({ reload: false }));
        },
        SnapshotFailed: ({ reason }) => {
          if (isLoadInFlight($.model.loadState)) return $;
          if (
            $.model.loadState._tag === "Failed" &&
            $.model.loadState.reason === reason
          ) {
            return $;
          }
          return $.evolve({
            loadState: LoadState.Failed({ reason, retrying: false }),
            openingStoryId: null,
            notice: null,
          })
            .run(Command.interrupt(OpenGuestStory))
            .run(announce(guestLibraryFailureText[reason]));
        },
      }),
    Loaded: ($, { revision, stories }) => {
      const recovered = $.model.loadState._tag === "Failed";
      const next = $.evolve({
        loadState: LoadState.Loaded({
          revision,
          stories,
          refreshing: false,
        }),
      });
      return recovered ? next.run(announce("Downloads loaded.")) : next;
    },
    LoadFailed: ($, { reason }) =>
      $.evolve({
        loadState: LoadState.Failed({ reason, retrying: false }),
        openingStoryId: null,
        notice: null,
      })
        .run(Command.interrupt(OpenGuestStory))
        .run(announce(guestLibraryFailureText[reason])),
    StoryOpened: ($, { storyId }) => {
      if (
        $.model.openingStoryId === null ||
        $.model.openingStoryId.toLowerCase() !== storyId.toLowerCase()
      ) {
        return $;
      }
      return $.evolve({ openingStoryId: null, notice: null }).emit(
        GuestLibraryEvents.StorySelected({ storyId }),
      );
    },
    StoryMissing: ($, { storyId }) => {
      if (
        $.model.openingStoryId === null ||
        $.model.openingStoryId.toLowerCase() !== storyId.toLowerCase()
      ) {
        return $;
      }
      return $.evolve({
        openingStoryId: null,
        notice: "story_missing",
      })
        .run(announce(STORY_MISSING_TEXT))
        .run(LoadGuestLibrary.make({ reload: false }));
    },
    OpenFailed: ($, { reason }) =>
      $.evolve({
        loadState: LoadState.Failed({ reason, retrying: false }),
        openingStoryId: null,
        notice: null,
      }).run(announce(guestLibraryFailureText[reason])),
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
              Loaded: ({ stories: redactedStories, refreshing }) => {
                const allStories = Redacted.value(redactedStories);
                const visibleStories = visibleGuestStories(
                  allStories,
                  model.shelf,
                  h.props.lastReadStoryId,
                );
                const lastReadKey = h.props.lastReadStoryId?.toLowerCase();
                const openingKey = model.openingStoryId?.toLowerCase();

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
                        disabled: refreshing,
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
                          label: refreshing ? "Refreshing…" : "Refresh",
                          bezel: "plain",
                          disabled: refreshing,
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
                            openingKey !== undefined &&
                            story.id.toLowerCase() === openingKey;
                          const resume =
                            model.shelf === "unread" &&
                            lastReadKey !== undefined &&
                            story.id.toLowerCase() === lastReadKey &&
                            !story.finished;
                          return renderStoryRow(h, story, {
                            resume,
                            isOpening,
                            disabled: isOpening || refreshing,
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
