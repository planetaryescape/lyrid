import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { GuestLibraryRoute } from "../src/app/GuestLibraryRoute";
import { AppRoute } from "../src/app/Routes";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryStoreSnapshot,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import { encodeStoredStoryRow } from "../src/story/StoryCodec";
import { StoryId } from "../src/story/SwiftPrimitives";
import { guestHostLayer } from "./GuestHostFixture";

const HIDDEN_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const NEW_ID = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
const CONTENT = { title: "Ferry", paragraphs: ["The ferry left."] };

function makeStore(userVersion: number, rows: PersistedStoryRow[] = []) {
  const stored = new Map(rows.map((row) => [row.id, row]));
  let revision = userVersion === 0 ? 0 : 3;
  let version = userVersion;
  let loseReply = false;
  const commits: Array<string> = [];
  const layer = Layer.succeed(LibraryPersistence, {
    read: Effect.sync((): LibraryStoreSnapshot => ({
      _tag: "sqlite",
      userVersion: version,
      revision: StoreRevision.make(revision),
      rows: [...stored.values()],
    })),
    commit: (request) =>
      Effect.suspend(() => {
        commits.push(request._tag);
        for (const row of request.rows) stored.set(row.id, row);
        version = 1;
        revision += 1;
        if (loseReply) {
          loseReply = false;
          return Effect.fail(
            new LibraryPersistenceError({ reason: "unavailable" }),
          );
        }
        return Effect.succeed({ revision: StoreRevision.make(revision) });
      }),
  });
  return {
    layer,
    commits,
    stored,
    loseNextReply: () => {
      loseReply = true;
    },
  };
}

it.effect(
  "migrates an empty store, then ranks the newest article first",
  () => {
    const store = makeStore(0);
    return Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      yield* library.add(HIDDEN_ID, CONTENT);
      yield* library.add(NEW_ID, { ...CONTENT, title: "Second" });
      const { stories } = yield* library.list;
      expect(stories.map((story) => [story.title, story.rank])).toEqual([
        ["Second", 2],
        ["Ferry", 1],
      ]);
      expect(store.commits).toEqual(["migrate", "upsert"]);
    }).pipe(
      Effect.provide(ReadingLibraryLive.pipe(Layer.provide(store.layer))),
    );
  },
);

it.effect("never overwrites a hidden account row", () =>
  Effect.gen(function* () {
    const row = yield* encodeStoredStoryRow(
      {
        id: HIDDEN_ID,
        title: "Account article",
        paragraphs: ["Private."],
        accountID: "someone",
        position: 0,
        audioPosition: 0,
        finished: false,
        favorite: false,
        marks: new Set(),
        notes: {},
        summary: "",
      },
      7,
    );
    const store = makeStore(1, [row]);
    const error = yield* Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      return yield* Effect.flip(library.add(HIDDEN_ID, CONTENT));
    }).pipe(
      Effect.provide(ReadingLibraryLive.pipe(Layer.provide(store.layer))),
    );
    expect(error._tag).toBe("Library.StoryExists");
    expect(store.commits).toEqual([]);
  }),
);

it.effect("keeps the draft after an unclear save and retries once only", () => {
  const store = makeStore(1);
  store.loseNextReply();
  return Effect.scoped(
    Effect.gen(function* () {
      const play = yield* Play.make(GuestLibraryRoute, {
        canGoBack: false,
        active: true,
      });
      yield* play.fire(
        Locator.testId("guest-library-add-text"),
        "activate",
        {},
      );
      yield* play.fire(Locator.testId("add-text-title"), "input", {
        value: "Ferry",
      });
      yield* play.fire(Locator.testId("add-text-body"), "input", {
        value: "The ferry left.",
      });
      yield* play.fire(Locator.testId("add-text-save"), "activate", {});
      yield* play
        .expect(Locator.testId("add-text-problem"))
        .toHaveText(/Your text is still here/);
      expect(play.root.get(Locator.testId("add-text-body")).props?.value).toBe(
        "The ferry left.",
      );
      yield* play.fire(Locator.testId("add-text-save"), "activate", {});
      yield* play.expect(Locator.testId("add-text-problem")).toHaveCount(0);
      yield* play
        .expect(Locator.testId("guest-library-list"))
        .toHaveText(/Ferry/);
      expect(store.stored.size).toBe(1);
      expect(store.commits).toHaveLength(1);
    }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        guestHostLayer(store.layer),
        NativeRouter.layer({ routes: AppRoute, prefixes: [] }).pipe(
          Layer.provideMerge(TestDevice.layer("ios")),
        ),
        TestHost.layer(),
      ),
    ),
  );
});
