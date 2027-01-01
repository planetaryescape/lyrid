import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Native, NativeRouter } from "@effect/ui-native";
import { AccessibilityInfo } from "@effect/ui-native/kit";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Layer,
  Match,
  Metric,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { Command, Route, Router, RouterStack, UiSchema } from "effect/ui";
import { Locator, Play, Scene, TestHost } from "effect/ui/testing";
import {
  type LibraryCommitRequest,
  LibraryPersistence,
  LibraryPersistenceError,
  type LibraryPersistenceFailureReason,
  type LibraryStoreSnapshot,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import {
  GuestLibraryCommandsLive,
  GuestLibraryEvents,
  GuestLibraryLoadResult,
  GuestStoryOpenResult,
  LoadGuestLibrary,
  OpenGuestStory,
} from "../src/reader/GuestLibraryCommand";
import { GuestLibraryScreen } from "../src/reader/GuestLibraryScreen";
import { decodeStory, encodeStoredStoryRow } from "../src/story/StoryCodec";
import { StoryId } from "../src/story/SwiftPrimitives";
import { localTelemetry } from "../src/telemetry/Telemetry";

const SWIFT_FIXTURE_PATH = resolve(
  process.cwd(),
  "test/fixtures/swift-story-library.json",
);
const FIXTURE_WIRE = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
)(JSON.parse(readFileSync(SWIFT_FIXTURE_PATH, "utf8")));

const MINIMAL_GUEST_ID = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
const FERRY_GUEST_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_STORY_ID = StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD");
const ACCOUNT_TWIN_ID = StoryId.make("C2345678-9ABC-4DEF-8012-3456789ABCDE");
const FINISHED_GUEST_ID = StoryId.make("D3456789-ABCD-4EF0-8123-456789ABCDEF");

interface ReadGate {
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

interface SyntheticLibraryStore {
  readonly persistenceLayer: Layer.Layer<LibraryPersistence>;
  readonly setRows: (rows: ReadonlyArray<PersistedStoryRow>) => void;
  readonly setUserVersion: (version: number) => void;
  readonly setReadFailure: (
    reason: LibraryPersistenceFailureReason | undefined,
  ) => void;
  readonly setNextReadGate: (gate: ReadGate | undefined) => void;
}

function makeSyntheticStore(
  initialRows: ReadonlyArray<PersistedStoryRow>,
  initialVersion = 1,
): SyntheticLibraryStore {
  let version = initialVersion;
  let revision = StoreRevision.make(3);
  let readFailure: LibraryPersistenceFailureReason | undefined = undefined;
  let nextReadGate: ReadGate | undefined = undefined;
  const rows = new Map<string, PersistedStoryRow>(
    initialRows.map((row) => [
      row.id,
      { id: row.id, rank: row.rank, body: new Uint8Array(row.body) },
    ]),
  );

  const readStore = Effect.fnUntraced(function* () {
    const gate = nextReadGate;
    nextReadGate = undefined;
    if (gate !== undefined) {
      yield* Deferred.succeed(gate.entered, undefined);
      yield* Deferred.await(gate.release);
    }
    if (readFailure !== undefined) {
      return yield* new LibraryPersistenceError({ reason: readFailure });
    }
    return {
      _tag: "sqlite" as const,
      userVersion: version,
      revision,
      rows: Array.from(rows.values(), (row) => ({
        id: row.id,
        rank: row.rank,
        body: new Uint8Array(row.body),
      })),
    } satisfies LibraryStoreSnapshot;
  });

  const commitStore = Effect.fnUntraced(function* (
    request: LibraryCommitRequest,
  ) {
    if (request.expectedRevision !== revision) {
      return yield* new LibraryPersistenceError({ reason: "stale_commit" });
    }
    for (const row of request.rows) {
      rows.set(row.id, {
        id: row.id,
        rank: row.rank,
        body: new Uint8Array(row.body),
      });
    }
    revision = StoreRevision.make(revision + 1, { disableChecks: true });
    return { revision };
  });

  const persistenceLayer = Layer.succeed(LibraryPersistence, {
    read: readStore(),
    commit: commitStore,
  });

  return {
    persistenceLayer,
    setRows: (nextRows) => {
      rows.clear();
      for (const row of nextRows) {
        rows.set(row.id, {
          id: row.id,
          rank: row.rank,
          body: new Uint8Array(row.body),
        });
      }
      revision = StoreRevision.make(revision + 1, { disableChecks: true });
    },
    setUserVersion: (nextVersion) => {
      version = nextVersion;
    },
    setReadFailure: (reason) => {
      readFailure = reason;
    },
    setNextReadGate: (gate) => {
      nextReadGate = gate;
    },
  };
}

const seedFixtureRows = Effect.gen(function* () {
  const [minimalWire, ferryWire, accountWire] = FIXTURE_WIRE;
  const minimal = yield* decodeStory(JSON.stringify(minimalWire));
  const ferry = yield* decodeStory(JSON.stringify(ferryWire));
  const account = yield* decodeStory(JSON.stringify(accountWire));
  const twin = yield* decodeStory(
    JSON.stringify({ ...accountWire, id: ACCOUNT_TWIN_ID }),
  );
  return yield* Effect.all([
    encodeStoredStoryRow(minimal, 10),
    encodeStoredStoryRow(twin, 25),
    encodeStoredStoryRow(account, 35),
    encodeStoredStoryRow(ferry, 40),
  ]);
});

const makeScreenLayer = (store: SyntheticLibraryStore) => {
  const libraryLayer = ReadingLibraryLive.pipe(
    Layer.provide(store.persistenceLayer),
  );
  return Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    libraryLayer,
    GuestLibraryCommandsLive.pipe(Layer.provide(libraryLayer)),
  );
};

const rowTestIds = (list: TestHost.TestNode) =>
  list.children?.map((child) =>
    typeof child === "string" ? undefined : child.props?.testID,
  );

describe("GuestLibraryScreen", () => {
  it.effect(
    "shows explicit loading state, renders guest-only rows in rank DESC order with accessibility metadata, and keeps text out of logs",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const store = makeSyntheticStore(rows);
        const gate: ReadGate = {
          entered: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };
        store.setNextReadGate(gate);

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(GuestLibraryScreen, {});

          yield* Deferred.await(gate.entered);
          yield* play
            .expect(Locator.testId("guest-library-status"))
            .toHaveText("Opening your downloads…");
          expect(
            play.root.get(Locator.testId("guest-library-loading-indicator"))
              .props?.animating,
          ).toBe(true);
          expect(
            play.root.query(Locator.testId("guest-library-empty-title")),
          ).toBeUndefined();

          yield* Deferred.succeed(gate.release, undefined);
          yield* TestHost.settle;

          const list = play.root.get(Locator.testId("guest-library-list"));
          expect(list.props?.role).toBe("list");
          expect(rowTestIds(list)).toEqual([
            `guest-library-row-${FERRY_GUEST_ID}`,
            `guest-library-row-${MINIMAL_GUEST_ID}`,
          ]);

          // Account copy and twin are never rendered.
          expect(
            play.root.query(
              Locator.testId(`guest-library-row-${ACCOUNT_STORY_ID}`),
            ),
          ).toBeUndefined();
          expect(
            play.root.query(
              Locator.testId(`guest-library-row-${ACCOUNT_TWIN_ID}`),
            ),
          ).toBeUndefined();
          expect(play.root.text()).not.toContain(
            "Hidden Account Twin Candidate",
          );

          const ferryRow = play.root.get(
            Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`),
          );
          expect(ferryRow.props?.accessible).toBe(true);
          expect(ferryRow.props?.role).toBe("button");
          expect(ferryRow.props?.accessibilityLabel).toBe(
            "The Ferry at Dawn, Synthetic Fixture Author, Loved, 1 note, Available offline",
          );
          expect(ferryRow.props?.accessibilityHint).toBe(
            "Opens this article for reading",
          );
          expect(
            play.root.get(
              Locator.testId(`guest-library-progress-${FERRY_GUEST_ID}`),
            ).props?.progress,
          ).toBeCloseTo(2 / 7);
          expect(
            play.root.query(
              Locator.testId(`guest-library-progress-${MINIMAL_GUEST_ID}`),
            ),
          ).toBeUndefined();

          // Redaction: titles, authors, URLs, and summaries must never appear in UI or device logs.
          const serializedLogs = JSON.stringify({
            log: play.root.log(),
            device: device.log(),
          });
          expect(serializedLogs).not.toContain("The Ferry at Dawn");
          expect(serializedLogs).not.toContain("Synthetic Fixture Author");
          expect(serializedLogs).not.toContain("Quiet crossing.");
          expect(serializedLogs).not.toContain("example.com/archive");
          expect(serializedLogs).not.toContain("Minimal Guest");
          expect(serializedLogs).not.toContain("Hidden Account Twin Candidate");
        }).pipe(Effect.provide(makeScreenLayer(store)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "filters shelves, promotes lastRead on Up next, and handles empty shelves separately from empty libraries",
    () =>
      Effect.gen(function* () {
        const [minimalWire, ferryWire] = FIXTURE_WIRE;
        const minimal = yield* decodeStory(JSON.stringify(minimalWire));
        const ferry = yield* decodeStory(JSON.stringify(ferryWire));
        const finished = yield* decodeStory(
          JSON.stringify({
            ...minimalWire,
            id: FINISHED_GUEST_ID,
            title: "Finished Monograph",
            finished: true,
            favorite: false,
            paragraphs: ["Closing paragraph."],
          }),
        );
        const rows = yield* Effect.all([
          encodeStoredStoryRow(minimal, 10),
          encodeStoredStoryRow(finished, 25),
          encodeStoredStoryRow(ferry, 40),
        ]);
        const store = makeSyntheticStore(rows);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestLibraryScreen, {
            lastReadStoryId: StoryId.make(MINIMAL_GUEST_ID.toLowerCase()),
          });

          // Up next excludes finished stories and promotes lastRead to top.
          yield* play.expect(Locator.testId("guest-library-list")).toExist();
          expect(
            rowTestIds(play.root.get(Locator.testId("guest-library-list"))),
          ).toEqual([
            `guest-library-row-${MINIMAL_GUEST_ID}`,
            `guest-library-row-${FERRY_GUEST_ID}`,
          ]);
          expect(
            play.root.get(
              Locator.testId(`guest-library-row-${MINIMAL_GUEST_ID}`),
            ).props?.accessibilityLabel,
          ).toContain("Continue reading");

          // Loved shelf shows only favorites in rank DESC.
          yield* play.fire(Locator.testId("guest-library-shelf"), "change", {
            index: 1,
          });
          expect(
            rowTestIds(play.root.get(Locator.testId("guest-library-list"))),
          ).toEqual([`guest-library-row-${FERRY_GUEST_ID}`]);

          // Finished shelf shows only finished stories.
          yield* play.fire(Locator.testId("guest-library-shelf"), "change", {
            index: 2,
          });
          expect(
            rowTestIds(play.root.get(Locator.testId("guest-library-list"))),
          ).toEqual([`guest-library-row-${FINISHED_GUEST_ID}`]);

          // Remove finished story and refresh -> Finished shelf shows empty-shelf copy while library still has stories.
          store.setRows(
            yield* Effect.all([
              encodeStoredStoryRow(minimal, 10),
              encodeStoredStoryRow(ferry, 40),
            ]),
          );
          yield* play.fire(
            Locator.testId("guest-library-refresh-control"),
            "refresh",
            {},
          );
          yield* play
            .expect(Locator.testId("guest-library-empty-title"))
            .toHaveText("Nothing here yet");
          yield* play
            .expect(Locator.testId("guest-library-empty-description"))
            .toHaveText("Try another shelf.");
          expect(
            play.root.query(Locator.testId("guest-library-shelf")),
          ).toBeDefined();
        }).pipe(Effect.provide(makeScreenLayer(store)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows empty library state when only hidden account stories exist and loads guest stories after refresh",
    () =>
      Effect.gen(function* () {
        const [, ferryWire, accountWire] = FIXTURE_WIRE;
        const account = yield* decodeStory(JSON.stringify(accountWire));
        const ferry = yield* decodeStory(JSON.stringify(ferryWire));
        const accountRow = yield* encodeStoredStoryRow(account, 20);
        const ferryRow = yield* encodeStoredStoryRow(ferry, 30);
        const store = makeSyntheticStore([accountRow]);

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestLibraryScreen, {});

          yield* play
            .expect(Locator.testId("guest-library-empty-title"))
            .toHaveText("A place to read");
          expect(
            play.root.query(Locator.testId("guest-library-shelf")),
          ).toBeUndefined();
          expect(play.root.text()).not.toContain(
            "Hidden Account Twin Candidate",
          );

          store.setRows([accountRow, ferryRow]);
          yield* play.fire(
            Locator.testId("guest-library-refresh"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
            .toExist();
        }).pipe(Effect.provide(makeScreenLayer(store)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "renders explicit corruption and unsupported-revision states without showing empty copy, and recovers on Try again",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const secret = "private-corrupt-text-9914";
        const corruptRows: ReadonlyArray<PersistedStoryRow> = [
          {
            id: MINIMAL_GUEST_ID,
            rank: 1,
            body: new TextEncoder().encode(`{"title":"${secret}"`),
          },
        ];
        const store = makeSyntheticStore(corruptRows);

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(GuestLibraryScreen, {});

          yield* play
            .expect(Locator.testId("guest-library-error-title"))
            .toHaveText("Your downloads didn’t open");
          yield* play
            .expect(Locator.testId("guest-library-status"))
            .toHaveText(/couldn’t be read/);
          expect(
            play.root.get(Locator.testId("guest-library-status")).props?.role,
          ).toBe("alert");
          expect(
            play.root.query(Locator.testId("guest-library-empty-title")),
          ).toBeUndefined();
          expect(play.root.text()).not.toContain(secret);
          expect(JSON.stringify(play.root.log())).not.toContain(secret);
          expect(JSON.stringify(device.log())).not.toContain(secret);

          // Unsupported newer SQLite revision reports the App Store update guidance.
          store.setRows(rows);
          store.setUserVersion(2);
          yield* play.fire(
            Locator.testId("guest-library-retry"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("guest-library-status"))
            .toHaveText(/newer version of Lyrid/);

          // Once storage is readable again, Try again recovers cleanly and announces recovery.
          store.setUserVersion(1);
          yield* play.fire(
            Locator.testId("guest-library-retry"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
            .toExist();
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Announce" &&
                  entry.announcement === "Downloads loaded.",
              ),
          ).toBe(true);
        }).pipe(Effect.provide(makeScreenLayer(store)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "hands off only the verified guest story ID to a parent route, switches cleanly across concurrent selections, and fences account IDs",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const store = makeSyntheticStore(rows);

        const DemoRoute = Route.union({
          Library: Route.make("/"),
          Reader: Route.make("/reader/:storyId", {
            params: { storyId: StoryId },
          }),
        });

        const HostMessage = UiSchema.TaggedEnum({
          Navigated: { navigation: RouterStack.Navigation(DemoRoute) },
          Selected: { storyId: StoryId },
        });

        const LibraryHost = Native.component({
          name: "LibraryHost",
          props: Schema.Struct({ stack: RouterStack.Stack(DemoRoute) }),
          model: Schema.Struct({
            stack: RouterStack.Stack(DemoRoute),
            openedIds: Schema.Array(StoryId),
          }),
          message: HostMessage,
        }).make({
          init: ($) => ({ stack: $.props.stack, openedIds: [] }),
          update: {
            Navigated: ($, { navigation }) =>
              $.evolve({
                stack: RouterStack.follow(DemoRoute, $.model.stack, navigation),
              }),
            Selected: ($, { storyId }) =>
              $.evolve({
                openedIds: (prev) => [...prev, storyId],
              }).run(
                Router.push(
                  DemoRoute,
                  DemoRoute.Reader({ params: { storyId }, search: {} }),
                ).pipe(Command.asNoop),
              ),
          },
          subscriptions: ({ model }) => [
            RouterStack.subscription(DemoRoute, model.stack, (navigation) =>
              HostMessage.Navigated({ navigation }),
            ),
          ],
          view: (h, model) => {
            const current = model.stack[model.stack.length - 1];
            if (current === undefined) return h.view;
            return DemoRoute.match(current.route, {
              Library: () =>
                GuestLibraryScreen(h, {
                  key: "guest-library",
                  props: {},
                  onEmit: GuestLibraryEvents.match({
                    StorySelected: ({ storyId }) =>
                      HostMessage.Selected({ storyId }),
                  }),
                }),
              Reader: ({ params }) =>
                h.text
                  .prop("testID", "opened-story-id")
                  .children(params.storyId),
            });
          },
        });

        yield* Effect.gen(function* () {
          const stackProps = yield* RouterStack.props(DemoRoute);
          const play = yield* Play.make(LibraryHost, stackProps);

          yield* play
            .expect(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
            .toExist();
          yield* play.fire(
            Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`),
            "press",
            { x: 0, y: 0 },
          );
          yield* play
            .expect(Locator.testId("opened-story-id"))
            .toHaveText(FERRY_GUEST_ID);
          expect(play.root.model()?.openedIds).toEqual([FERRY_GUEST_ID]);

          const current = play.root.model()?.stack.at(-1)?.route;
          expect(current).toEqual(
            DemoRoute.Reader({
              params: { storyId: FERRY_GUEST_ID },
              search: {},
            }),
          );
          if (current !== undefined) {
            expect(DemoRoute.print(current)).toBe(`/reader/${FERRY_GUEST_ID}`);
          }

          const serialized = JSON.stringify(play.root.log());
          expect(serialized).not.toContain("The Ferry at Dawn");
          expect(serialized).not.toContain("Synthetic Fixture Author");
          expect(serialized).not.toContain("Quiet crossing.");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              makeScreenLayer(store),
              NativeRouter.layer({
                routes: DemoRoute,
                prefixes: ["lyrid-effect://"],
              }),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "switches selection cleanly when tapping a second row while opening, ignores hidden account IDs, and handles missing stories",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const store = makeSyntheticStore(rows);
        const libraryLayer = ReadingLibraryLive.pipe(
          Layer.provide(store.persistenceLayer),
        );
        const firstGate = yield* Deferred.make<void>();
        const firstCancelled = yield* Deferred.make<void>();
        const openMode = yield* Ref.make<"gate_first" | "missing">(
          "gate_first",
        );

        yield* Effect.gen(function* () {
          const device = yield* TestDevice.TestDevice;
          const play = yield* Play.make(GuestLibraryScreen, {});

          yield* play
            .expect(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
            .toExist();

          // Direct dispatch of a hidden account ID never runs OpenGuestStory or emits.
          play.root.send({
            _tag: "SelectStory",
            storyId: ACCOUNT_STORY_ID,
          });
          yield* TestHost.settle;
          expect(play.root.emitted).toEqual([]);

          // Start opening Ferry (suspended), then tap Minimal Guest -> switches cleanly to Minimal Guest.
          yield* play.fire(
            Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`),
            "press",
            { x: 0, y: 0 },
          );
          const openingRow = play.root.get(
            Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`),
          );
          expect(openingRow.props?.accessibilityState).toEqual({
            disabled: true,
          });
          expect(openingRow.props?.accessibilityLabel).toContain("Opening");

          yield* play.fire(
            Locator.testId(`guest-library-row-${MINIMAL_GUEST_ID}`),
            "press",
            { x: 0, y: 0 },
          );
          yield* Deferred.await(firstCancelled);
          yield* Deferred.succeed(firstGate, undefined);
          yield* TestHost.settle;
          expect(play.root.emitted).toEqual([
            GuestLibraryEvents.StorySelected({ storyId: MINIMAL_GUEST_ID }),
          ]);

          // Missing story announces notice and refreshes without emitting StorySelected.
          yield* Ref.set(openMode, "missing");
          yield* play.fire(
            Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`),
            "press",
            { x: 0, y: 0 },
          );
          yield* play
            .expect(Locator.testId("guest-library-notice"))
            .toHaveText("This article is no longer on this device.");
          expect(play.root.emitted).toEqual([
            GuestLibraryEvents.StorySelected({ storyId: MINIMAL_GUEST_ID }),
          ]);
          expect(
            device
              .log()
              .some(
                (entry) =>
                  entry._tag === "Announce" &&
                  entry.announcement ===
                    "This article is no longer on this device.",
              ),
          ).toBe(true);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              TestDevice.layer("ios"),
              libraryLayer,
              LoadGuestLibrary.layer.pipe(Layer.provide(libraryLayer)),
              OpenGuestStory.toLayer(({ storyId }) =>
                Ref.get(openMode).pipe(
                  Effect.flatMap(
                    (mode): Effect.Effect<typeof GuestStoryOpenResult.Type> =>
                      Match.value(mode).pipe(
                        Match.when("missing", () =>
                          Effect.succeed(
                            GuestStoryOpenResult.StoryMissing({ storyId }),
                          ),
                        ),
                        Match.when("gate_first", () =>
                          storyId === FERRY_GUEST_ID
                            ? Deferred.await(firstGate).pipe(
                                Effect.as(
                                  GuestStoryOpenResult.StoryOpened({ storyId }),
                                ),
                                Effect.onInterrupt(() =>
                                  Deferred.succeed(firstCancelled, undefined),
                                ),
                              )
                            : Effect.succeed(
                                GuestStoryOpenResult.StoryOpened({ storyId }),
                              ),
                        ),
                        Match.exhaustive,
                      ),
                  ),
                ),
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "updates note counts on ReadingLibrary.changes and fails closed on external reload failures",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const store = makeSyntheticStore(rows);

        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          const play = yield* Play.make(GuestLibraryScreen, {});

          yield* play
            .expect(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
            .toExist();
          expect(
            play.root.get(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
              .props?.accessibilityLabel,
          ).toContain("1 note");

          // Saving a margin note publishes NoteSaved, refreshing the row metadata live.
          const opened = yield* library.open(FERRY_GUEST_ID);
          yield* library.saveNote({
            storyId: FERRY_GUEST_ID,
            paragraphIndex: 0,
            expectedGeneration: opened.generation,
            text: "New synthetic margin note",
          });
          yield* TestHost.settle;
          expect(
            play.root.get(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
              .props?.accessibilityLabel,
          ).toContain("2 notes");

          // External reload failure pushes LoadFailed and replaces the list with recovery UI.
          store.setReadFailure("unavailable");
          yield* Effect.flip(library.reload);
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("guest-library-error-title"))
            .toHaveText("Your downloads didn’t open");
        }).pipe(Effect.provide(makeScreenLayer(store)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "verifies pure Scene transitions for initial load, retry gating, and failure interrupting open",
    () =>
      Effect.gen(function* () {
        const scene = yield* Scene.make(GuestLibraryScreen, {});
        scene
          .expect(Locator.testId("guest-library-status"))
          .toHaveText("Opening your downloads…")
          .expectExact(LoadGuestLibrary.make({ reload: false }))
          .resolve(
            LoadGuestLibrary,
            GuestLibraryLoadResult.LoadFailed({ reason: "corrupt" }),
          )
          .expect(Locator.testId("guest-library-error-title"))
          .toHaveText("Your downloads didn’t open")
          .resolve(AccessibilityInfo.Announce, undefined)
          .fire(Locator.testId("guest-library-retry"), "activate", {})
          .expectExact(LoadGuestLibrary.make({ reload: true }))
          .expect(Locator.testId("guest-library-retrying-indicator"))
          .toExist()
          .resolve(
            LoadGuestLibrary,
            GuestLibraryLoadResult.Loaded({
              revision: StoreRevision.make(5),
              stories: Redacted.make([]),
            }),
          )
          .resolve(AccessibilityInfo.Announce, undefined)
          .expect(Locator.testId("guest-library-empty-title"))
          .toHaveText("A place to read");
      }).pipe(Effect.scoped),
  );

  it.live(
    "captures sanitized OTLP payloads without story text across success and corrupt-reload paths",
    () =>
      Effect.gen(function* () {
        const rows = yield* seedFixtureRows;
        const secret = "private-telemetry-corrupt-sentinel-4410";
        const store = makeSyntheticStore(rows);
        const deliveries: Array<{
          readonly url: string;
          readonly body: string;
        }> = [];
        const client = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.body._tag !== "Uint8Array") {
              throw new Error("Expected serialized OTLP payload");
            }
            deliveries.push({
              url: request.url,
              body: new TextDecoder().decode(request.body.body),
            });
            return HttpClientResponse.fromWeb(request, new Response("{}"));
          }),
        );

        yield* Effect.gen(function* () {
          const play = yield* Play.make(GuestLibraryScreen, {});
          yield* play
            .expect(Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`))
            .toExist();
          yield* play.fire(
            Locator.testId(`guest-library-row-${FERRY_GUEST_ID}`),
            "press",
            { x: 0, y: 0 },
          );
          expect(play.root.emitted).toEqual([
            GuestLibraryEvents.StorySelected({ storyId: FERRY_GUEST_ID }),
          ]);

          // Also exercise the corrupt reload failure path through the OTLP sanitizer.
          store.setRows([
            {
              id: MINIMAL_GUEST_ID,
              rank: 1,
              body: new TextEncoder().encode(`{"title":"${secret}"`),
            },
          ]);
          yield* play.fire(
            Locator.testId("guest-library-refresh-control"),
            "refresh",
            {},
          );
          yield* play
            .expect(Locator.testId("guest-library-error-title"))
            .toHaveText("Your downloads didn’t open");

          const flusher = yield* OtlpExporter.Flusher;
          yield* flusher.flush;
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              makeScreenLayer(store),
              localTelemetry.pipe(
                Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
              ),
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        );

        expect(
          deliveries.some((entry) => entry.url.endsWith("/v1/traces")),
        ).toBe(true);
        const joined = deliveries.map((entry) => entry.body).join("\n");
        expect(joined).not.toContain("The Ferry at Dawn");
        expect(joined).not.toContain("Synthetic Fixture Author");
        expect(joined).not.toContain("Quiet crossing.");
        expect(joined).not.toContain("example.com/archive");
        expect(joined).not.toContain("Hidden Account Twin Candidate");
        expect(joined).not.toContain(secret);
      }).pipe(Effect.scoped),
  );
});
