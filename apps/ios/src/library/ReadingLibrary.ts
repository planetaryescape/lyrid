import {
  Context,
  Effect,
  Layer,
  Match,
  Option,
  PubSub,
  Ref,
  Schema,
  Semaphore,
  Stream,
  Struct,
} from "effect";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
  type Story,
  type StoryCodecError,
  type UnsupportedLibraryRevision,
} from "../story/StoryCodec";
import { StoryId } from "../story/SwiftPrimitives";
import type { LineLook } from "../story/StoryParts";
import { ArticleAccess, BookUnitAccess } from "../sync/NoteAccess";
import { reconcileParagraphNote } from "../sync/ParagraphNoteReconciliation";
import {
  AccountEpoch,
  type AccountParagraphNoteAction,
  type AccountLibrarySnapshot,
  type AccountStoryDocument,
  type AddStoryError,
  applyParagraphNote,
  type GuestLibrarySnapshot,
  type GuestStoryDocument,
  holdingOnlyItsOwnWords,
  type LibraryEvent,
  LibraryInvalidAnchor,
  type LibraryLoadError,
  type LibraryOpenError,
  LibraryStoryExists,
  LibraryStoryNotFound,
  type LocalSave,
  type PrepareAccountParagraphNoteInput,
  type PreparedAccountParagraphNote,
  projectGuestStoryDocument,
  projectGuestStorySummary,
  type SaveNoteError,
  type SaveNoteInput,
  type SaveAccountNoteInput,
  StoryGeneration,
  type UnsentLibraryChanges,
} from "./LibraryModels";
import type { LocalAccountKey } from "./AccountKey";
import {
  hasPendingSync,
  holdsUnsentWords,
  storyShelfKey,
} from "./UnsentChanges";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceInterface,
  StoreRevision,
} from "./LibraryPersistence";
import {
  applyGuestMark,
  type GuestHighlightRejected,
  removeGuestMark,
  setGuestParagraphHighlight,
} from "./GuestHighlightEdit";
import type { HighlightKind } from "../reader/HighlightPalette";

const EVENT_BUFFER_CAPACITY = 64;
const isStoreRevision = Schema.is(StoreRevision);

interface LoadedEntry {
  readonly rowId: StoryId;
  readonly rank: number;
  readonly generation: StoryGeneration;
  readonly story: Story;
  readonly twin: boolean;
}

interface LoadedLibraryState {
  readonly _tag: "Loaded";
  readonly revision: StoreRevision;
  /** The SQLite file is still format revision 0, so the first write must migrate. */
  readonly unmigrated?: boolean;
  /** Insertion-ordered (`rank DESC`) map keyed by lowercase `StoryId`. */
  readonly entries: ReadonlyMap<string, LoadedEntry>;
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
  readonly visibility: Ref.Ref<AccountVisibility>;
}

interface AccountVisibility {
  readonly account: LocalAccountKey | null;
  readonly epoch: AccountEpoch;
}

export interface AccountCopy {
  readonly id: StoryId;
  readonly remoteID: string;
  readonly title: string;
  readonly author?: string;
  readonly unitTitle?: string;
  readonly paragraphs: ReadonlyArray<string>;
  readonly looks: Readonly<Record<string, LineLook>>;
}

export interface StoredAccountCopy extends AccountCopy {
  readonly notes: Readonly<Record<string, string>>;
  readonly noteKeys: Readonly<Record<string, string>>;
}

/** Contract for the local guest and account reading library Effect workflow. */
export interface ReadingLibraryInterface {
  readonly activate: (account: LocalAccountKey | null) => Effect.Effect<void>;
  readonly listAccount: (
    account: LocalAccountKey,
  ) => Effect.Effect<AccountLibrarySnapshot, LibraryLoadError>;
  readonly openAccount: (
    account: LocalAccountKey,
    storyId: StoryId,
  ) => Effect.Effect<AccountStoryDocument, LibraryOpenError>;
  /** Every stored row of one account. An empty title marks a row that only holds unsent words. */
  readonly accountCopies: (
    account: LocalAccountKey,
  ) => Effect.Effect<ReadonlyArray<StoredAccountCopy>, LibraryLoadError>;
  /** Replaces the downloaded text of one article in a single commit. No copies removes the download. */
  readonly keepAccountCopies: (
    account: LocalAccountKey,
    articleId: string,
    copies: ReadonlyArray<AccountCopy>,
  ) => Effect.Effect<void, LibraryLoadError>;
  /** Empties every stored row of one account, twins included. */
  readonly forgetAccount: (
    account: LocalAccountKey,
  ) => Effect.Effect<void, LibraryLoadError>;
  readonly keepAccountDraft: (
    account: LocalAccountKey,
    draft: {
      readonly id: StoryId;
      readonly remoteID: string;
      readonly paragraphIndex: number;
      readonly words: string;
      readonly clientKey: string;
    },
  ) => Effect.Effect<void, LibraryLoadError>;
  readonly saveAccountNote: (
    account: LocalAccountKey,
    input: SaveAccountNoteInput,
  ) => Effect.Effect<LocalSave, SaveNoteError>;
  readonly prepareAccountParagraphNote: (
    account: LocalAccountKey,
    input: PrepareAccountParagraphNoteInput,
  ) => Effect.Effect<PreparedAccountParagraphNote, SaveNoteError>;
  readonly unsentChanges: (
    account: LocalAccountKey,
  ) => Effect.Effect<UnsentLibraryChanges, LibraryLoadError>;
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
  /** Durably inserts a new guest story ranked above every stored row. */
  readonly add: (
    storyId: StoryId,
    content: {
      readonly title: string;
      readonly paragraphs: ReadonlyArray<string>;
    },
  ) => Effect.Effect<void, AddStoryError>;
  /** Durably highlights or clears a guest paragraph or selection without changing its note generation. */
  readonly setHighlight: (input: {
    readonly storyId: StoryId;
    readonly paragraphIndex: number;
    readonly expectedGeneration: StoryGeneration;
    readonly on: boolean;
    readonly kind?: HighlightKind;
    readonly color?: string;
    readonly start?: number;
    readonly length?: number;
  }) => Effect.Effect<void, SaveNoteError | GuestHighlightRejected>;
  /** Bounded stream of privacy-safe library load and note-save events. */
  readonly changes: Stream.Stream<LibraryEvent>;
}

/** Effect service tag for the single-writer local reading library workflow. */
export class ReadingLibrary extends Context.Service<
  ReadingLibrary,
  ReadingLibraryInterface
>()("@lyrid/ios/ReadingLibrary") {}

const corruptError = () => new LibraryPersistenceError({ reason: "corrupt" });

const checkVisibility = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  expected: AccountVisibility,
) {
  if ((yield* Ref.get(rt.visibility)) !== expected) {
    return yield* new LibraryPersistenceError({ reason: "stale_commit" });
  }
});

const accountVisibility = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
) {
  const visibility = yield* Ref.get(rt.visibility);
  if (visibility.account !== account) {
    return yield* new LibraryPersistenceError({ reason: "stale_commit" });
  }
  return visibility;
});

const runActivate = Effect.fn("ReadingLibrary.activate")(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey | null,
) {
  yield* Ref.update(rt.visibility, (current) => ({
    account,
    epoch: AccountEpoch.make(current.epoch + 1),
  }));
});

const runListAccount = Effect.fn("ReadingLibrary.listAccount")(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
) {
  const visibility = yield* accountVisibility(rt, account);
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      yield* checkVisibility(rt, visibility);
      const state = yield* ensureLoadedUnderLock(rt);
      yield* checkVisibility(rt, visibility);
      return {
        revision: state.revision,
        accountEpoch: visibility.epoch,
        stories: Array.from(state.entries.values())
          .filter((entry) => entry.story.accountID === account && !entry.twin)
          .map((entry) =>
            projectGuestStorySummary(entry.story, entry.rank, entry.generation),
          ),
      };
    }),
  );
});

const runOpenAccount = Effect.fn("ReadingLibrary.openAccount")(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
  storyId: StoryId,
) {
  const visibility = yield* accountVisibility(rt, account);
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      yield* checkVisibility(rt, visibility);
      const state = yield* ensureLoadedUnderLock(rt);
      yield* checkVisibility(rt, visibility);
      const entry = state.entries.get(storyId.toLowerCase());
      if (
        entry === undefined ||
        entry.twin ||
        entry.story.accountID !== account
      ) {
        return yield* new LibraryStoryNotFound({ storyId });
      }
      return Struct.assign(
        projectGuestStoryDocument(entry.story, entry.rank, entry.generation),
        { accountEpoch: visibility.epoch },
      );
    }),
  );
});

const runUnsentChanges = Effect.fn("ReadingLibrary.unsentChanges")(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
) {
  const visibility = yield* accountVisibility(rt, account);
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      yield* checkVisibility(rt, visibility);
      const state = yield* ensureLoadedUnderLock(rt);
      yield* checkVisibility(rt, visibility);
      let storyCount = 0;
      let hiddenTwinCount = 0;
      for (const entry of state.entries.values()) {
        if (entry.story.accountID !== account) continue;
        if (!hasPendingSync(entry.story) && !holdsUnsentWords(entry.story))
          continue;
        storyCount += 1;
        if (entry.twin) hiddenTwinCount += 1;
      }
      return {
        revision: state.revision,
        accountEpoch: visibility.epoch,
        storyCount,
        hiddenTwinCount,
      };
    }),
  );
});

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
    stories: Array.from(state.entries.values())
      .filter((entry) => entry.story.accountID === undefined)
      .map((entry) =>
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
  unmigrated: boolean = false,
) {
  const generation = StoryGeneration.make(revision, { disableChecks: true });
  const entries = new Map<string, LoadedEntry>();
  const shelves = new Set<string>();
  for (let index = 0; index < stories.length; index += 1) {
    const story = stories[index];
    if (story === undefined) continue;
    const { rowId, rank } = rowMetaFor(story, index);
    const shelf = Option.getOrUndefined(storyShelfKey(story));
    const twin = shelf !== undefined && shelves.has(shelf);
    if (shelf !== undefined) shelves.add(shelf);
    entries.set(story.id.toLowerCase(), {
      rowId,
      rank,
      generation,
      story,
      twin,
    });
  }
  const nextState: LoadedLibraryState = {
    _tag: "Loaded",
    revision,
    unmigrated,
    entries,
  };
  yield* Ref.set(rt.stateRef, nextState);
  yield* PubSub.publish(rt.events, {
    _tag: "Loaded",
    revision,
    guestCount: Array.from(entries.values()).filter(
      (entry) => entry.story.accountID === undefined,
    ).length,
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
        sqlite: ({ rows, userVersion }) =>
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
                userVersion === 0,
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
  const entry = state.entries.get(storyId.toLowerCase());
  if (entry === undefined || entry.story.accountID !== undefined) {
    return yield* new LibraryStoryNotFound({ storyId });
  }
  return projectGuestStoryDocument(entry.story, entry.rank, entry.generation);
});

const commitNoteStory = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  state: LoadedLibraryState,
  entry: LoadedEntry,
  updatedStory: Story,
  paragraphIndex: number,
  visibility?: AccountVisibility,
) {
  const encodedRow = yield* encodeStoredStoryRow(updatedStory, entry.rank).pipe(
    Effect.mapError(corruptError),
  );
  const upsertRow = {
    id: entry.rowId,
    rank: encodedRow.rank,
    body: encodedRow.body,
  };

  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (visibility !== undefined) yield* checkVisibility(rt, visibility);
      const committed = yield* rt.persistence
        .commit({
          _tag: "upsert",
          expectedRevision: state.revision,
          rows: [upsertRow],
        })
        .pipe(
          Effect.catch((error) =>
            visibility === undefined
              ? Effect.fail(error)
              : failClosed(rt, error),
          ),
        );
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
      const nextEntries = new Map(state.entries);
      nextEntries.set(entry.story.id.toLowerCase(), {
        rowId: entry.rowId,
        rank: entry.rank,
        generation: nextGeneration,
        story: updatedStory,
        twin: false,
      });
      yield* Ref.set(rt.stateRef, {
        _tag: "Loaded",
        revision: nextRevision,
        entries: nextEntries,
      });
      if (visibility !== undefined) yield* checkVisibility(rt, visibility);
      if (visibility === undefined)
        yield* PubSub.publish(rt.events, {
          _tag: "NoteSaved",
          storyId: entry.story.id,
          paragraphIndex,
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
});

const saveNoteUnderVisibility = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  input: SaveNoteInput,
  visibility?: AccountVisibility,
) {
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      if (visibility !== undefined) yield* checkVisibility(rt, visibility);
      const state = yield* ensureLoadedUnderLock(rt);
      if (visibility !== undefined) yield* checkVisibility(rt, visibility);
      const key = input.storyId.toLowerCase();
      const entry = state.entries.get(key);
      if (
        entry === undefined ||
        entry.twin ||
        entry.story.accountID !== visibility?.account
      ) {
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

      return yield* commitNoteStory(
        rt,
        state,
        entry,
        updatedStory,
        input.paragraphIndex,
        visibility,
      );
    }),
  );
});

const runSaveNote = Effect.fn("ReadingLibrary.saveNote")(function* (
  rt: LibraryRuntime,
  input: SaveNoteInput,
) {
  return yield* saveNoteUnderVisibility(rt, input);
});

const runSaveAccountNote = Effect.fn("ReadingLibrary.saveAccountNote")(
  function* (
    rt: LibraryRuntime,
    account: LocalAccountKey,
    input: SaveAccountNoteInput,
  ) {
    const visibility = yield* accountVisibility(rt, account);
    if (input.expectedAccountEpoch !== visibility.epoch) {
      return yield* new LibraryPersistenceError({ reason: "stale_commit" });
    }
    return yield* saveNoteUnderVisibility(rt, input, visibility);
  },
);

const runSetHighlight = Effect.fn("ReadingLibrary.setHighlight")(function* (
  rt: LibraryRuntime,
  input: Parameters<ReadingLibraryInterface["setHighlight"]>[0],
) {
  yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      const state = yield* ensureLoadedUnderLock(rt);
      const key = input.storyId.toLowerCase();
      const entry = state.entries.get(key);
      if (entry === undefined || entry.twin) {
        return yield* new LibraryStoryNotFound({ storyId: input.storyId });
      }
      if (entry.generation !== input.expectedGeneration) {
        return yield* new LibraryPersistenceError({ reason: "stale_commit" });
      }
      const selectionEdit =
        input.kind !== undefined &&
        input.start !== undefined &&
        input.length !== undefined;
      let story: typeof entry.story;
      if (selectionEdit) {
        const markResult = input.on
          ? applyGuestMark(entry.story, {
              paragraphIndex: input.paragraphIndex,
              start: input.start,
              length: input.length,
              kind: input.kind,
              color: input.color ?? "",
            })
          : removeGuestMark(entry.story, {
              paragraphIndex: input.paragraphIndex,
              start: input.start,
              length: input.length,
              kind: input.kind,
            });
        story = yield* Effect.fromResult(markResult);
      } else {
        story = yield* Effect.fromResult(
          setGuestParagraphHighlight(entry.story, {
            start: input.paragraphIndex,
            end: input.paragraphIndex,
            on: input.on,
          }),
        );
      }
      if (story === entry.story) return;
      const row = yield* encodeStoredStoryRow(story, entry.rank).pipe(
        Effect.mapError(corruptError),
      );
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const { revision } = yield* rt.persistence.commit({
            _tag: "upsert",
            expectedRevision: state.revision,
            rows: [{ id: entry.rowId, rank: row.rank, body: row.body }],
          });
          if (!isStoreRevision(revision) || revision <= state.revision) {
            return yield* failClosed(rt, corruptError());
          }
          const entries = new Map(state.entries);
          entries.set(key, { ...entry, story });
          yield* Ref.set(rt.stateRef, { _tag: "Loaded", revision, entries });
          yield* PubSub.publish(rt.events, {
            _tag: "Loaded",
            revision,
            guestCount: projectSnapshot({ ...state, entries }).stories.length,
          });
        }),
      );
    }),
  );
});

const accountNoteTarget = Effect.fnUntraced(function* (
  state: LoadedLibraryState,
  account: LocalAccountKey,
  input: PrepareAccountParagraphNoteInput,
) {
  const entry = state.entries.get(input.storyId.toLowerCase());
  if (entry === undefined || entry.twin || entry.story.accountID !== account) {
    return yield* new LibraryStoryNotFound({ storyId: input.storyId });
  }
  const sync = entry.story.sync;
  const unit = "unitIndex" in input.scope ? input.scope.unitIndex : undefined;
  const unitKey = "unitIndex" in input.scope ? input.scope.unitKey : undefined;
  if (
    entry.generation !== input.expectedGeneration ||
    sync === undefined ||
    sync.article !== input.scope.articleId ||
    sync.unit !== unit ||
    sync.unitKey !== unitKey
  ) {
    return yield* new LibraryPersistenceError({ reason: "stale_commit" });
  }
  const quote = entry.story.paragraphs[input.paragraphIndex];
  if (!Number.isSafeInteger(input.paragraphIndex) || quote === undefined) {
    return yield* new LibraryInvalidAnchor({
      storyId: entry.story.id,
      paragraphIndex: Number.isFinite(input.paragraphIndex)
        ? input.paragraphIndex
        : -1,
    });
  }
  return { entry, story: Struct.assign(entry.story, { sync }), quote };
});

const runPrepareAccountParagraphNote = Effect.fn(
  "ReadingLibrary.prepareAccountParagraphNote",
)(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
  input: PrepareAccountParagraphNoteInput,
): Effect.fn.Return<PreparedAccountParagraphNote, SaveNoteError> {
  const visibility = yield* accountVisibility(rt, account);
  if (input.expectedAccountEpoch !== visibility.epoch) {
    return yield* new LibraryPersistenceError({ reason: "stale_commit" });
  }
  const scope = yield* (
    "unitIndex" in input.scope
      ? Schema.decodeEffect(BookUnitAccess)(input.scope)
      : Schema.decodeEffect(ArticleAccess)(input.scope)
  ).pipe(
    Effect.mapError(
      () => new LibraryPersistenceError({ reason: "stale_commit" }),
    ),
  );
  const scopedInput = { ...input, scope };
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      yield* checkVisibility(rt, visibility);
      const state = yield* ensureLoadedUnderLock(rt);
      yield* checkVisibility(rt, visibility);
      const target = yield* accountNoteTarget(state, account, scopedInput);
      const unit = "unitIndex" in scope ? scope.unitIndex : undefined;
      if (
        input.rows.some(
          (row) => row.articleId !== scope.articleId || row.unitIndex !== unit,
        )
      ) {
        return yield* new LibraryPersistenceError({ reason: "stale_commit" });
      }
      const rows = input.rows.map((row) =>
        Struct.omit(row, ["articleId", "unitIndex"]),
      );
      const decision = reconcileParagraphNote(
        target.story,
        input.paragraphIndex,
        rows,
        input.nextKey,
      );
      const updatedStory = holdingOnlyItsOwnWords(decision.story);
      const saved = yield* commitNoteStory(
        rt,
        state,
        target.entry,
        updatedStory,
        input.paragraphIndex,
        visibility,
      );
      const current = yield* ensureLoadedUnderLock(rt);
      const committed = yield* accountNoteTarget(current, account, {
        ...scopedInput,
        expectedGeneration: saved.generation,
      });
      yield* checkVisibility(rt, visibility);
      const action = Match.value(decision).pipe(
        Match.tagsExhaustive({
          Create: (value): AccountParagraphNoteAction => ({
            ...Struct.omit(value, ["story", "rows", "paragraph"]),
            earlier: [...value.earlier],
            selectedText: committed.quote,
          }),
          Update: (value): AccountParagraphNoteAction =>
            Struct.omit(value, ["story", "rows", "paragraph"]),
          Remove: (value): AccountParagraphNoteAction =>
            Struct.omit(value, ["story", "rows", "paragraph"]),
          Settled: (): AccountParagraphNoteAction => ({ _tag: "Settled" }),
          Pending: (): AccountParagraphNoteAction => ({ _tag: "Pending" }),
          Uncertain: (): AccountParagraphNoteAction => ({ _tag: "Uncertain" }),
          Unplaced: (): AccountParagraphNoteAction => ({ _tag: "Unplaced" }),
        }),
      );
      return {
        ...saved,
        storyId: committed.entry.story.id,
        paragraphIndex: input.paragraphIndex,
        accountEpoch: visibility.epoch,
        scope,
        action,
      };
    }),
  );
});

const runAdd = Effect.fn("ReadingLibrary.add")(function* (
  rt: LibraryRuntime,
  storyId: StoryId,
  content: Parameters<ReadingLibraryInterface["add"]>[1],
) {
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(rt.stateRef);
      const state =
        current._tag === "Loaded" ? current : yield* loadUnderLock(rt);
      const key = storyId.toLowerCase();
      if (state.entries.has(key)) {
        return yield* new LibraryStoryExists({ storyId });
      }
      const story: Story = {
        id: storyId,
        title: content.title,
        paragraphs: content.paragraphs,
        position: 0,
        audioPosition: 0,
        finished: false,
        favorite: false,
        marks: new Set(),
        notes: {},
        summary: "",
      };
      const rank =
        Math.max(0, ...Array.from(state.entries.values(), (e) => e.rank)) + 1;
      const row = yield* encodeStoredStoryRow(story, rank).pipe(
        Effect.mapError(corruptError),
      );
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const { revision } = yield* rt.persistence
            .commit({
              _tag: state.unmigrated ? "migrate" : "upsert",
              expectedRevision: state.revision,
              rows: [row],
            })
            .pipe(
              // The write may have landed, so the next operation must re-read.
              Effect.tapError(() => Ref.set(rt.stateRef, { _tag: "Unloaded" })),
            );
          const generation = StoryGeneration.make(revision, {
            disableChecks: true,
          });
          const entries = new Map<string, LoadedEntry>([
            [key, { rowId: row.id, rank, generation, story, twin: false }],
            ...state.entries,
          ]);
          yield* Ref.set(rt.stateRef, { _tag: "Loaded", revision, entries });
          yield* PubSub.publish(rt.events, {
            _tag: "Loaded",
            revision,
            guestCount: Array.from(entries.values()).filter(
              (entry) => entry.story.accountID === undefined,
            ).length,
          });
        }),
      );
    }),
  );
});

const emptyStory = (
  account: LocalAccountKey,
  id: StoryId,
  remoteID: string,
): Story => ({
  id,
  remoteID,
  accountID: account,
  title: "",
  paragraphs: [],
  position: 0,
  audioPosition: 0,
  finished: false,
  favorite: false,
  marks: new Set(),
  notes: {},
  summary: "",
});

const accountEntries = (state: LoadedLibraryState, account: LocalAccountKey) =>
  Array.from(state.entries.values()).filter(
    (entry) => entry.story.accountID === account && !entry.twin,
  );

const runAccountCopies = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
) {
  const visibility = yield* accountVisibility(rt, account);
  return yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(rt.stateRef);
      const state =
        current._tag === "Loaded" ? current : yield* loadUnderLock(rt);
      yield* checkVisibility(rt, visibility);
      return accountEntries(state, account).flatMap(
        ({ story }): ReadonlyArray<StoredAccountCopy> =>
          story.remoteID === undefined
            ? []
            : [
                {
                  id: story.id,
                  remoteID: story.remoteID,
                  title: story.title,
                  ...(story.author !== undefined
                    ? { author: story.author }
                    : {}),
                  ...(story.bookPart !== undefined
                    ? { unitTitle: story.bookPart }
                    : {}),
                  paragraphs: story.paragraphs,
                  looks: story.looks ?? {},
                  notes: story.notes,
                  noteKeys: story.noteKeys ?? {},
                },
              ],
      );
    }),
  );
});

const reviseAccount = Effect.fnUntraced(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
  revise: (stored: ReadonlyArray<Story>) => ReadonlyArray<Story>,
) {
  const visibility = yield* accountVisibility(rt, account);
  yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(rt.stateRef);
      const state =
        current._tag === "Loaded" ? current : yield* loadUnderLock(rt);
      yield* checkVisibility(rt, visibility);
      const changed = revise(
        accountEntries(state, account).map((entry) => entry.story),
      );
      if (changed.length === 0) return;
      let top = Math.max(
        0,
        ...Array.from(state.entries.values(), (entry) => entry.rank),
      );
      const writes = yield* Effect.forEach(changed, (story) =>
        Effect.gen(function* () {
          const key = story.id.toLowerCase();
          const stored = state.entries.get(key);
          if (stored !== undefined && stored.story.accountID !== account) {
            return yield* corruptError();
          }
          const rank = stored?.rank ?? ++top;
          const encoded = yield* encodeStoredStoryRow(story, rank).pipe(
            Effect.mapError(corruptError),
          );
          return {
            key,
            story,
            rank,
            row: { ...encoded, id: stored?.rowId ?? encoded.id },
          };
        }),
      );
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const { revision } = yield* rt.persistence
            .commit({
              _tag: state.unmigrated ? "migrate" : "upsert",
              expectedRevision: state.revision,
              rows: writes.map((write) => write.row),
            })
            .pipe(
              Effect.tapError(() => Ref.set(rt.stateRef, { _tag: "Unloaded" })),
            );
          const generation = StoryGeneration.make(revision, {
            disableChecks: true,
          });
          const entries = new Map(state.entries);
          for (const { key, story, rank, row } of writes) {
            entries.set(key, {
              rowId: row.id,
              rank,
              generation,
              story,
              twin: false,
            });
          }
          yield* Ref.set(rt.stateRef, { _tag: "Loaded", revision, entries });
        }),
      );
    }),
  );
});

const runForgetAccount = Effect.fn("ReadingLibrary.forgetAccount")(function* (
  rt: LibraryRuntime,
  account: LocalAccountKey,
) {
  yield* rt.writeLock.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(rt.stateRef);
      const state =
        current._tag === "Loaded" ? current : yield* loadUnderLock(rt);
      const writes = yield* Effect.forEach(
        Array.from(state.entries).filter(
          ([, entry]) => entry.story.accountID === account,
        ),
        ([key, entry]) => {
          const story: Story = Struct.omit(
            emptyStory(account, entry.story.id, ""),
            ["remoteID"],
          );
          return encodeStoredStoryRow(story, entry.rank).pipe(
            Effect.mapError(corruptError),
            Effect.map((row) => ({
              key,
              entry: { ...entry, story },
              row: { ...row, id: entry.rowId },
            })),
          );
        },
      );
      if (writes.length === 0) return;
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const { revision } = yield* rt.persistence
            .commit({
              _tag: state.unmigrated ? "migrate" : "upsert",
              expectedRevision: state.revision,
              rows: writes.map((write) => write.row),
            })
            .pipe(
              Effect.tapError(() => Ref.set(rt.stateRef, { _tag: "Unloaded" })),
            );
          const generation = StoryGeneration.make(revision, {
            disableChecks: true,
          });
          const entries = new Map(state.entries);
          for (const { key, entry } of writes) {
            entries.set(key, { ...entry, generation });
          }
          yield* Ref.set(rt.stateRef, { _tag: "Loaded", revision, entries });
        }),
      );
    }),
  );
});

const belongsTo = (articleId: string, remoteID: string | undefined) =>
  remoteID === articleId || remoteID?.startsWith(`${articleId}?unit=`) === true;

function replaceCopies(
  account: LocalAccountKey,
  articleId: string,
  copies: ReadonlyArray<AccountCopy>,
) {
  return (stored: ReadonlyArray<Story>): ReadonlyArray<Story> => {
    const kept = copies.map((copy) => {
      const prior =
        stored.find((story) => story.remoteID === copy.remoteID) ??
        emptyStory(account, copy.id, copy.remoteID);
      return Struct.assign(prior, {
        title: copy.title,
        paragraphs: copy.paragraphs,
        looks: copy.looks,
        ...(copy.author !== undefined ? { author: copy.author } : {}),
        ...(copy.unitTitle !== undefined ? { bookPart: copy.unitTitle } : {}),
      });
    });
    const dropped = stored
      .filter(
        (story) =>
          belongsTo(articleId, story.remoteID) &&
          story.title !== "" &&
          !copies.some((copy) => copy.remoteID === story.remoteID),
      )
      .map((story) => ({
        ...Struct.omit(story, ["looks", "author", "bookPart"]),
        title: "",
        paragraphs: [],
      }));
    return [...kept, ...dropped];
  };
}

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
    const visibility = yield* Ref.make<AccountVisibility>({
      account: null,
      epoch: AccountEpoch.make(0),
    });
    yield* Effect.addFinalizer(() => PubSub.shutdown(events));

    const rt: LibraryRuntime = {
      persistence,
      stateRef,
      writeLock,
      events,
      visibility,
    };

    return ReadingLibrary.of({
      activate: (account) => runActivate(rt, account),
      listAccount: (account) => runListAccount(rt, account),
      openAccount: (account, storyId) => runOpenAccount(rt, account, storyId),
      accountCopies: (account) => runAccountCopies(rt, account),
      keepAccountCopies: (account, articleId, copies) =>
        reviseAccount(rt, account, replaceCopies(account, articleId, copies)),
      forgetAccount: (account) => runForgetAccount(rt, account),
      keepAccountDraft: (account, draft) =>
        reviseAccount(rt, account, (stored) => {
          const prior =
            stored.find((story) => story.remoteID === draft.remoteID) ??
            emptyStory(account, draft.id, draft.remoteID);
          const next = applyParagraphNote(
            prior,
            draft.paragraphIndex,
            draft.words,
          );
          const at = String(draft.paragraphIndex);
          return next === prior &&
            (prior.noteKeys?.[at] ?? "") === draft.clientKey
            ? []
            : [
                Struct.assign(next, {
                  noteKeys: { ...prior.noteKeys, [at]: draft.clientKey },
                }),
              ];
        }),
      saveAccountNote: (account, input) =>
        runSaveAccountNote(rt, account, input),
      prepareAccountParagraphNote: (account, input) =>
        runPrepareAccountParagraphNote(rt, account, input),
      unsentChanges: (account) => runUnsentChanges(rt, account),
      list: runList(rt),
      reload: runReload(rt),
      open: (storyId) => runOpen(rt, storyId),
      saveNote: (input) => runSaveNote(rt, input),
      add: (storyId, content) => runAdd(rt, storyId, content),
      setHighlight: (input) => runSetHighlight(rt, input),
      changes: Stream.fromPubSub(events),
    });
  }),
);
