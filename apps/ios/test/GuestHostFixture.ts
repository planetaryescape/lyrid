import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Effect, Layer } from "effect";
import {
  GuestReadingHostLive,
  SelectGuestStory,
} from "../src/app/GuestReadingHost";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryStoreSnapshot,
  type LibraryPersistenceFailureReason,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import { ReadingLibraryLive } from "../src/library/ReadingLibrary";
import { GuestLibraryCommandsLive } from "../src/reader/GuestLibraryCommand";
import { GuestReaderCommandsLive } from "../src/reader/GuestReaderCommand";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
} from "../src/story/StoryCodec";

export function guestHostLayer(persistence: Layer.Layer<LibraryPersistence>) {
  const library = ReadingLibraryLive.pipe(Layer.provide(persistence));
  return Layer.mergeAll(
    SelectGuestStory.layer.pipe(Layer.provideMerge(GuestReadingHostLive)),
    GuestLibraryCommandsLive,
    GuestReaderCommandsLive,
  ).pipe(Layer.provideMerge(library));
}

export const emptyGuestHostLayer = guestHostLayer(
  Layer.succeed(LibraryPersistence, {
    read: Effect.succeed<LibraryStoreSnapshot>({
      _tag: "sqlite",
      userVersion: 1,
      revision: StoreRevision.make(1),
      rows: [],
    }),
    commit: () => Effect.die("Unexpected empty fixture write"),
  }),
);

export const makeGuestHostFixture = Effect.fnUntraced(function* () {
  const stories = yield* decodeLibrarySnapshot({
    _tag: "legacyJson",
    userVersion: 0,
    payload: new Uint8Array(
      readFileSync(
        resolve(process.cwd(), "test/fixtures/swift-story-library.json"),
      ),
    ),
  });
  const initialRows = yield* Effect.forEach(stories, (story, index) =>
    encodeStoredStoryRow(story, stories.length - index),
  );
  const rows = new Map<string, PersistedStoryRow>(
    initialRows.map((row) => [row.id, row]),
  );
  let revision = StoreRevision.make(1);
  let failure: LibraryPersistenceFailureReason | undefined;
  const persistence = Layer.succeed(LibraryPersistence, {
    read: Effect.sync((): LibraryStoreSnapshot => ({
      _tag: "sqlite",
      userVersion: 1,
      revision,
      rows: [...rows.values()],
    })),
    commit: (request) =>
      Effect.gen(function* () {
        if (failure !== undefined) {
          return yield* new LibraryPersistenceError({ reason: failure });
        }
        if (request.expectedRevision !== revision) {
          return yield* new LibraryPersistenceError({ reason: "stale_commit" });
        }
        for (const row of request.rows) {
          rows.set(row.id, row);
        }
        revision = StoreRevision.make(revision + 1);
        return { revision };
      }),
  });
  return {
    layer: () => guestHostLayer(persistence),
    setFailure: (reason: LibraryPersistenceFailureReason | undefined) => {
      failure = reason;
    },
    revision: () => revision,
  };
});
