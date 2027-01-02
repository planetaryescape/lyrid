import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { Context, Effect, Layer, Redacted } from "effect";
import { Base64 } from "effect/encoding";
import {
  type GuestReadingHost,
  GuestReadingHostLive,
  SelectGuestStory,
} from "../src/app/GuestReadingHost";
import { SaveGuestText } from "../src/intake/AddTextCommand";
import { GuestTextPreparation } from "../src/intake/GuestTextPreparation";
import {
  LibraryPersistence,
  type LibraryPersistenceFailureReason,
  type LibraryStoreSnapshot,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  NATIVE_LIBRARY_STORE_MODULE_NAME,
  NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
  NativeLibraryStoreLive,
} from "../src/library/NativeLibraryStore";
import { ReadingLibraryLive } from "../src/library/ReadingLibrary";
import { GuestLibraryCommandsLive } from "../src/reader/GuestLibraryCommand";
import { GuestReaderCommandsLive } from "../src/reader/GuestReaderCommand";
import {
  decodeLibrarySnapshot,
  encodeStoredStoryRow,
} from "../src/story/StoryCodec";

const plainTextPreparation = Layer.succeed(GuestTextPreparation, {
  prepare: (draft) => {
    const { title, text } = Redacted.value(draft);
    return Effect.succeed(Redacted.make({ title, paragraphs: [text] }));
  },
});

export function guestHostLayer<R = never>(
  persistence: Layer.Layer<LibraryPersistence, never, R>,
  hostLayer: Layer.Layer<GuestReadingHost> = GuestReadingHostLive,
) {
  const library = ReadingLibraryLive.pipe(Layer.provide(persistence));
  return Layer.mergeAll(
    SelectGuestStory.layer.pipe(Layer.provideMerge(hostLayer)),
    GuestLibraryCommandsLive,
    GuestReaderCommandsLive,
    SaveGuestText.layer.pipe(Layer.provide(plainTextPreparation)),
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

interface WireRow {
  readonly id: string;
  readonly rank: number;
  readonly bodyBase64: string;
}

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
  const rows = new Map<string, WireRow>(
    initialRows.map((row) => [
      row.id,
      {
        id: row.id,
        rank: row.rank,
        bodyBase64: Base64.encode(row.body),
      },
    ]),
  );
  let revision = StoreRevision.make(1);
  let failure: LibraryPersistenceFailureReason | undefined;

  const nativeLibraryStore = {
    async readLibrary() {
      if (failure !== undefined) {
        return {
          version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
          kind: "error",
          code: failure,
        };
      }
      return {
        version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
        kind: "sqlite",
        userVersion: 1,
        revision,
        rows: [...rows.values()],
      };
    },
    async commitLibrary(request: {
      readonly expectedRevision: number;
      readonly rows: ReadonlyArray<WireRow>;
    }) {
      if (failure !== undefined) {
        return {
          version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
          kind: "error",
          code: failure,
        };
      }
      if (request.expectedRevision !== revision) {
        return {
          version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
          kind: "error",
          code: "stale_commit",
        };
      }
      for (const row of request.rows) {
        rows.set(row.id, row);
      }
      revision = StoreRevision.make(revision + 1);
      return {
        version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
        kind: "committed",
        revision,
      };
    },
  };

  const deviceLayer = (initialURL?: string) => {
    const baseDevice = Layer.tap(TestDevice.layer("ios"), (context) =>
      Effect.sync(() => {
        if (initialURL !== undefined) {
          Context.get(context, TestDevice.TestDevice).setInitialURL(initialURL);
        }
      }),
    );
    return Layer.effect(
      Native.Device,
      Effect.map(Native.Device, (base): Native.Device => ({
        os: base.os,
        on: base.on,
        blur: base.blur,
        color: base.color,
        module: (name): unknown =>
          name === NATIVE_LIBRARY_STORE_MODULE_NAME
            ? nativeLibraryStore
            : base.module(name),
      })),
    ).pipe(Layer.provideMerge(baseDevice));
  };

  return {
    deviceLayer,
    layer: (hostLayer?: Layer.Layer<GuestReadingHost>) =>
      guestHostLayer(NativeLibraryStoreLive, hostLayer),
    setFailure: (reason: LibraryPersistenceFailureReason | undefined) => {
      failure = reason;
    },
    revision: () => revision,
  };
});
