import {
  Context,
  Effect,
  Layer,
  Match,
  PubSub,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
  type Story,
  type StoryCodecError,
  type UnsupportedLibraryRevision,
} from "../story/StoryCodec";
import { StoryId } from "../story/SwiftPrimitives";
import {
  applyParagraphNote,
  type GuestLibrarySnapshot,
  type GuestStoryDocument,
  holdingOnlyItsOwnWords,
  type LibraryEvent,
  LibraryInvalidAnchor,
  type LibraryLoadError,
  type LibraryOpenError,
  LibraryStoryNotFound,
  type LocalSave,
  projectGuestStoryDocument,
  projectGuestStorySummary,
  type SaveNoteError,
  type SaveNoteInput,
  StoryGeneration,
} from "./LibraryModels";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceInterface,
  StoreRevision,
} from "./LibraryPersistence";

const EVENT_BUFFER_CAPACITY = 64;
const isStoreRevision = Schema.is(StoreRevision);

interface LoadedGuestEntry {
  readonly rowId: StoryId;
  readonly rank: number;
  readonly generation: StoryGeneration;
  readonly story: Story;
}

interface LoadedLibraryState {
  readonly _tag: "Loaded";
  readonly revision: StoreRevision;
  /** Insertion-ordered (`rank DESC`) map keyed by lowercase `StoryId`. */
  readonly guestEntries: ReadonlyMap<string, LoadedGuestEntry>;
}

type LibraryInternalState =
  | { readonly _tag: "Unloaded" }
  | { readonly _tag: "Failed"; readonly error: LibraryPersistenceError }
  | LoadedLibraryState;

interface LibraryRuntime {
  readonly persistence: LibraryPersistenceInterface;
  readonly stateRef: Ref.Ref<LibraryInternalState>;
  readonly writeLock: Semaphore.Semaphore;
  readonly events: PubSub.PubSub<LibraryEvent>;
}

/** Contract for the guest local reading library Effect workflow. */
export interface ReadingLibraryInterface {
  /** Loads the library on first access and returns the guest-only summary list in `rank DESC` order. */
  readonly list: Effect.Effect<GuestLibrarySnapshot, LibraryLoadError>;
  /** Re-reads persistence under the write lock, refreshing state or recovering from prior failures. */
  readonly reload: Effect.Effect<GuestLibrarySnapshot, LibraryLoadError>;
  /** Opens a single guest story document by ID; hidden account stories fail with `LibraryStoryNotFound`. */
  readonly open: (
    storyId: StoryId,
  ) => Effect.Effect<GuestStoryDocument, LibraryOpenError>;
  /** Durably commits a guest paragraph note update and returns `SavedOnDevice` only after commit. */
  readonly saveNote: (
    input: SaveNoteInput,
  ) => Effect.Effect<LocalSave, SaveNoteError>;
  /** Bounded stream of privacy-safe library load and note-save events. */
  readonly changes: Stream.Stream<LibraryEvent>;
}

/** Effect service tag for the single-writer local guest reading library workflow. */
export class ReadingLibrary extends Context.Service<
  ReadingLibrary,
  ReadingLibraryInterface
>()("@lyrid/ios/ReadingLibrary") {}

const corruptError = () => new LibraryPersistenceError({ reason: "corrupt" });

function mapCodecError(
  error: StoryCodecError | UnsupportedLibraryRevision,
): LibraryPersistenceError {
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      StoryCodecError: () => new LibraryPersistenceError({ reason: "corrupt" }),
      UnsupportedLibraryRevision: () =>
        new LibraryPersistenceError({ reason: "unsupported_revision" }),
    }),
  );
}

function projectSnapshot(state: LoadedLibraryState): GuestLibrarySnapshot {
  return {
    revision: state.revision,
    stories: Array.from(state.guestEntries.values(), (entry) =>
      projectGuestStorySummary(entry.story, entry.rank, entry.generation),
    ),
  };
}

const failClosed = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  error: LibraryPersistenceError,
) {
  yield* Ref.set(rt.stateRef, { _tag: "Failed", error });
  yield* PubSub.publish(rt.events, {
    _tag: "LoadFailed",
    reason: error.reason,
  });
  return yield* error;
});

const commitLoadedState = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  revision: StoreRevision,
  stories: ReadonlyArray<Story>,
  rowMetaFor: (
    story: Story,
    index: number,
  ) => { readonly rowId: StoryId; readonly rank: number },
) {
  const generation = StoryGeneration.make(revision, { disableChecks: true });
  const guestEntries = new Map<string, LoadedGuestEntry>();
  for (let index = 0; index < stories.length; index += 1) {
    const story = stories[index];
    if (story === undefined || story.accountID !== undefined) continue;
    const { rowId, rank } = rowMetaFor(story, index);
    guestEntries.set(story.id.toLowerCase(), {
      rowId,
      rank,
      generation,
      story,
    });
  }
  const nextState: LoadedLibraryState = {
    _tag: "Loaded",
    revision,
    guestEntries,
  };
  yield* Ref.set(rt.stateRef, nextState);
  yield* PubSub.publish(rt.events, {
    _tag: "Loaded",
    revision,
    guestCount: guestEntries.size,
  });
  return nextState;
});

const loadUnderLock = Effect.fn("ReadingLibrary.load")(function* (
  rt: LibraryRuntime,
) {
  return yield* Effect.gen(function* () {
    const snapshot = yield* rt.persistence.read;
    if (!isStoreRevision(snapshot.revision)) {
      return yield* corruptError();
    }
    const baseRevision = snapshot.revision;
    const decodedStories = yield* decodeLibrarySnapshot(snapshot).pipe(
      Effect.mapError(mapCodecError),
    );

    return yield* Match.value(snapshot).pipe(
      Match.tagsExhaustive({
        legacyJson: () =>
          Effect.gen(function* () {
            const seen = new Set<string>();
            const sanitized: Array<Story> = [];
            for (const story of decodedStories) {
              const key = story.id.toLowerCase();
              if (seen.has(key)) {
                return yield* corruptError();
              }
              seen.add(key);
              sanitized.push(holdingOnlyItsOwnWords(story));
            }
            const encodedRows = yield* Effect.forEach(
              sanitized,
              (story, index) =>
                encodeStoredStoryRow(story, sanitized.length - index).pipe(
                  Effect.mapError(corruptError),
                ),
            );
            return yield* Effect.uninterruptible(
              Effect.gen(function* () {
                const committed = yield* rt.persistence.commit({
                  _tag: "migrate",
                  expectedRevision: baseRevision,
                  rows: encodedRows,
                });
                if (
                  !isStoreRevision(committed.revision) ||
                  committed.revision <= baseRevision
                ) {
                  return yield* corruptError();
                }
                return yield* commitLoadedState(
                  rt,
                  committed.revision,
                  sanitized,
                  (story, index) => ({
                    rowId: encodedRows[index]?.id ?? story.id,
                    rank: sanitized.length - index,
                  }),
                );
              }),
            );
          }),
        sqlite: ({ rows }) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const rowMetaByKey = new Map<
                string,
                { readonly rowId: StoryId; readonly rank: number }
              >();
              for (const row of rows) {
                rowMetaByKey.set(row.id.toLowerCase(), {
                  rowId: StoryId.make(row.id, { disableChecks: true }),
                  rank: row.rank,
                });
              }
              return yield* commitLoadedState(
                rt,
                baseRevision,
                decodedStories,
                (story, index) =>
                  rowMetaByKey.get(story.id.toLowerCase()) ?? {
                    rowId: story.id,
                    rank: decodedStories.length - index,
                  },
              );
            }),
          ),
      }),
    );
  }).pipe(Effect.catch((error) => failClosed(rt, error)));
});

const ensureLoadedUnderLock = Effect.fnUntraced(function* (rt: LibraryRuntime) {
  const current = yield* Ref.get(rt.stateRef);
  return yield* Match.value(current).pipe(
    Match.tagsExhaustive({
      Loaded: (state) => Effect.succeed(state),
      Failed: ({ error }) => Effect.fail(error),
      Unloaded: () => loadUnderLock(rt),
    }),
  );
});

const ensureLoaded = Effect.fnUntraced(function* (rt: LibraryRuntime) {
  const current = yield* Ref.get(rt.stateRef);
  if (current._tag === "Loaded") return current;
  if (current._tag === "Failed") return yield* current.error;
  return yield* rt.writeLock.withPermits(1)(ensureLoadedUnderLock(rt));
});

const runList = Effect.fn("ReadingLibrary.list")(function* (
  rt: LibraryRuntime,
) {
  const state = yield* ensureLoaded(rt);
  return projectSnapshot(state);
});

const runReload = Effect.fn("ReadingLibrary.reload")(function* (
  rt: LibraryRuntime,
) {
  const state = yield* rt.writeLock.withPermits(1)(loadUnderLock(rt));
  return projectSnapshot(state);
});

const runOpen = Effect.fn("ReadingLibrary.open")(function* (
  rt: LibraryRuntime,
  storyId: StoryId,
) {
  const state = yield* ensureLoaded(rt);
  const entry = state.guestEntries.get(storyId.toLowerCase());
  if (entry === undefined) {
    return yield* new LibraryStoryNotFound({ storyId });
  }
  return projectGuestStoryDocument(entry.story, entry.rank, entry.generation);
});

const runSaveNote = Effect.fn("ReadingLibrary.saveNote")(function* (
  rt: LibraryRuntime,
  input: SaveNoteInput,
) {
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      const state = yield* ensureLoadedUnderLock(rt);
      const key = input.storyId.toLowerCase();
      const entry = state.guestEntries.get(key);
      if (entry === undefined) {
        return yield* new LibraryStoryNotFound({ storyId: input.storyId });
      }
      if (entry.generation !== input.expectedGeneration) {
        return yield* new LibraryPersistenceError({ reason: "stale_commit" });
      }
      if (
        !Number.isSafeInteger(input.paragraphIndex) ||
        input.paragraphIndex < 0 ||
        input.paragraphIndex >= entry.story.paragraphs.length
      ) {
        return yield* new LibraryInvalidAnchor({
          storyId: entry.story.id,
          paragraphIndex: Number.isFinite(input.paragraphIndex)
            ? input.paragraphIndex
            : -1,
        });
      }

      const updatedStory = holdingOnlyItsOwnWords(
        applyParagraphNote(entry.story, input.paragraphIndex, input.text),
      );
      if (updatedStory === entry.story) {
        return {
          _tag: "SavedOnDevice",
          revision: state.revision,
          generation: entry.generation,
        } satisfies LocalSave;
      }

      const encodedRow = yield* encodeStoredStoryRow(
        updatedStory,
        entry.rank,
      ).pipe(Effect.mapError(corruptError));
      const upsertRow = {
        id: entry.rowId,
        rank: encodedRow.rank,
        body: encodedRow.body,
      };

      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const committed = yield* rt.persistence.commit({
            _tag: "upsert",
            expectedRevision: state.revision,
            rows: [upsertRow],
          });
          if (
            !isStoreRevision(committed.revision) ||
            committed.revision <= state.revision
          ) {
            return yield* failClosed(rt, corruptError());
          }
          const nextRevision = committed.revision;
          const nextGeneration = StoryGeneration.make(nextRevision, {
            disableChecks: true,
          });
          const nextGuestEntries = new Map(state.guestEntries);
          nextGuestEntries.set(key, {
            rowId: entry.rowId,
            rank: entry.rank,
            generation: nextGeneration,
            story: updatedStory,
          });
          yield* Ref.set(rt.stateRef, {
            _tag: "Loaded",
            revision: nextRevision,
            guestEntries: nextGuestEntries,
          });
          yield* PubSub.publish(rt.events, {
            _tag: "NoteSaved",
            storyId: entry.story.id,
            paragraphIndex: input.paragraphIndex,
            revision: nextRevision,
            generation: nextGeneration,
          });
          return {
            _tag: "SavedOnDevice",
            revision: nextRevision,
            generation: nextGeneration,
          } satisfies LocalSave;
        }),
      );
    }),
  );
});

/** Live `ReadingLibrary` Layer composed over an injected `LibraryPersistence` boundary. */
export const ReadingLibraryLive: Layer.Layer<
  ReadingLibrary,
  never,
  LibraryPersistence
> = Layer.effect(
  ReadingLibrary,
  Effect.gen(function* () {
    const persistence = yield* LibraryPersistence;
    const stateRef = yield* Ref.make<LibraryInternalState>({
      _tag: "Unloaded",
    });
    const writeLock = yield* Semaphore.make(1);
    const events = yield* PubSub.sliding<LibraryEvent>(EVENT_BUFFER_CAPACITY);
    yield* Effect.addFinalizer(() => PubSub.shutdown(events));

    const rt: LibraryRuntime = { persistence, stateRef, writeLock, events };

    return ReadingLibrary.of({
      list: runList(rt),
      reload: runReload(rt),
      open: (storyId) => runOpen(rt, storyId),
      saveNote: (input) => runSaveNote(rt, input),
      changes: Stream.fromPubSub(events),
    });
  }),
);
