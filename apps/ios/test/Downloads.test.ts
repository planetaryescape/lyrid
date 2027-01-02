import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import {
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  Stream,
  Struct,
} from "effect";
import { TestClock } from "effect/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { type AuthState, OfflineReaderSnapshot } from "../src/auth/AuthModels";
import { DeviceOwnerAuthentication } from "../src/auth/AuthSession";
import { OfflineReaderStore } from "../src/auth/NativeOfflineReaderStore";
import { SelectedServerStore } from "../src/discovery/NativeSelectedServerStore";
import { PersistedServerOrigin } from "../src/discovery/PersistedServerOrigin";
import { ServerOrigin } from "../src/discovery/ServerOrigin";
import { Downloads, DownloadsLive } from "../src/downloads/Downloads";
import {
  type LibraryStoreSnapshot,
  LibraryPersistence,
  LibraryPersistenceError,
  type PersistedStoryRow,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import { StoryId } from "../src/story/SwiftPrimitives";

const FIRST_SERVER = "https://one.example.test";
const SECOND_SERVER = "https://two.example.test";

function makeDevice() {
  const rows = new Map<string, PersistedStoryRow>();
  let revision = 0;
  let migrated = false;
  const device = {
    origin: FIRST_SERVER,
    reader: "reader-a" as string | null,
    approve: true,
    failFetch: false,
    failCommit: false,
    afterFetch: () => {},
  };

  const persistence = Layer.succeed(LibraryPersistence, {
    read: Effect.sync((): LibraryStoreSnapshot => ({
      _tag: "sqlite",
      userVersion: migrated ? 1 : 0,
      revision: StoreRevision.make(revision),
      rows: [...rows.values()],
    })),
    commit: (request) =>
      Effect.suspend(() => {
        if (device.failCommit)
          return Effect.fail(
            new LibraryPersistenceError({ reason: "disk_full" }),
          );
        for (const row of request.rows) rows.set(row.id, row);
        migrated = true;
        revision += 1;
        return Effect.succeed({ revision: StoreRevision.make(revision) });
      }),
  });

  const api = Layer.succeed(AccountApi, {
    start: Effect.succeed("offline" as const),
    account: Effect.succeed(null),
    signOut: Effect.die("Unexpected sign out"),
    origin: Effect.die("Unexpected origin request"),
    query: (_path, _args, result) =>
      Effect.suspend(() => {
        if (device.failFetch)
          return Effect.fail(
            new AccountApiError({ reason: "offline", message: "No network." }),
          );
        device.afterFetch();
        const reply: unknown = {
          article: { title: "Ferry", contentHtml: "<p>Across the water.</p>" },
          isBook: false,
          unitIndex: null,
          unitTitle: null,
        };
        return Schema.decodeUnknownEffect(result)(reply).pipe(Effect.orDie);
      }),
    mutation: () => Effect.die("Unexpected mutation"),
    action: () => Effect.die("Unexpected action"),
  });

  const readers = Layer.succeed(OfflineReaderStore, {
    readOfflineReader: (sessionHandle) =>
      Effect.suspend(() => {
        if (device.reader === null) return Effect.succeedNone;
        const saved: unknown = {
          serverOrigin: device.origin,
          sessionHandle,
          readerId: device.reader,
          isOwner: false,
          lastVerifiedAtMs: 1,
        };
        return Schema.decodeUnknownEffect(OfflineReaderSnapshot)(saved).pipe(
          Effect.orDie,
          Effect.asSome,
        );
      }),
    writeOfflineReader: () => Effect.die("Unexpected reader write"),
    clearOfflineReader: () =>
      Effect.sync(() => {
        device.reader = null;
      }),
  });

  const host = Layer.effect(
    AccountSessionHost,
    Effect.sync(() =>
      AccountSessionHost.of({
        currentBinding: Effect.sync(() =>
          Option.some({
            id: 1,
            serverOrigin: Redacted.make(ServerOrigin.make(device.origin)),
            isDefaultServer: false,
          }),
        ),
        changes: Stream.empty,
        selectServer: () => Effect.die("Unexpected server selection"),
        sessionFor: () =>
          Effect.succeed({
            currentState: Effect.sync(() =>
              signedInState(device.origin, device.reader),
            ),
            currentScope: Effect.die("Unexpected scope"),
            changes: Stream.empty,
            restore: Effect.die("Unexpected restore"),
            unlockOffline: Effect.die("Unexpected unlock"),
            signIn: () => Effect.die("Unexpected sign in"),
            cancelTwoFactor: () => Effect.die("Unexpected cancel"),
            acquireToken: () => Effect.die("Unexpected token"),
            invalidateToken: () => Effect.die("Unexpected invalidation"),
            signOut: Effect.die("Unexpected sign out"),
            switchServer: () => Effect.die("Unexpected switch"),
          }),
      }),
    ),
  );

  const stored: Record<string, unknown> = {};
  const native = Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device =>
      Struct.assign(base, {
        module: (name: string): unknown =>
          name === "SettingsManager"
            ? {
                getConstants: () => ({ settings: { ...stored } }),
                setValues: (values: Record<string, unknown>) =>
                  Object.assign(stored, values),
              }
            : base.module(name),
      }),
    ),
  ).pipe(Layer.provide(TestDevice.layer("ios")));

  let signedIn = true;
  const signedInState = (origin: string, reader: string | null) =>
    stateFor(origin, reader, signedIn);

  const layer = DownloadsLive.pipe(
    Layer.provideMerge(ReadingLibraryLive.pipe(Layer.provide(persistence))),
    Layer.provide([
      native,
      api,
      host,
      readers,
      Layer.succeed(SelectedServerStore, {
        read: Effect.sync(() =>
          Option.some(PersistedServerOrigin.make(device.origin)),
        ),
        write: () => Effect.void,
        clear: Effect.void,
      }),
      Layer.succeed(DeviceOwnerAuthentication, {
        evaluatePolicy: () => Effect.sync(() => device.approve),
      }),
    ]),
  );

  return {
    device,
    layer,
    rows,
    goOffline: () => {
      signedIn = false;
    },
  };
}

const decodeState = Schema.decodeUnknownSync(
  Schema.declare((value: unknown): value is AuthState => value !== null),
);

function stateFor(origin: string, reader: string | null, signedIn: boolean) {
  const server = { serverOrigin: origin };
  return decodeState(
    signedIn && reader !== null
      ? {
          _tag: "Authenticated",
          server,
          scope: { readerId: reader, epoch: 1 },
        }
      : { _tag: "SignedOut", server, epoch: 1, reason: "initial" },
  );
}

const titles = Effect.gen(function* () {
  const shelf = yield* (yield* Downloads).shelf;
  return shelf._tag === "Ready"
    ? shelf.items.map((item) => item.title)
    : shelf._tag;
});

describe("Downloads", () => {
  it.effect("forgets one account and keeps the others and the guest", () => {
    const { device, layer, rows } = makeDevice();
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      const library = yield* ReadingLibrary;
      yield* library.add(StoryId.make("11111111-1111-4111-8111-111111111111"), {
        title: "Guest piece",
        paragraphs: ["Mine."],
      });
      const place = { articleId: "ferry", unitIndex: null, paragraphIndex: 0 };
      yield* downloads.keep("ferry");
      yield* downloads.keepDraft(place, "words from a");
      const first = Option.getOrThrow(yield* downloads.owner);
      device.reader = "reader-b";
      yield* downloads.keep("ferry");
      yield* downloads.keepDraft(place, "words from b");

      yield* downloads.forget(first);

      expect(yield* titles).toEqual(["Ferry"]);
      expect(yield* downloads.drafts("ferry")).toEqual({
        "0:0": { words: "words from b", clientKey: "" },
      });
      device.reader = "reader-a";
      expect(yield* titles).toEqual([]);
      expect(yield* downloads.drafts("ferry")).toEqual({});
      const stored = [...rows.values()]
        .map((row) => new TextDecoder().decode(row.body))
        .join();
      expect(stored).not.toContain("words from a");
      const guest = yield* library.reload;
      expect(guest.stories.map((story) => story.title)).toEqual([
        "Guest piece",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a draft's key, and drops both for a deleted article", () => {
    const { layer } = makeDevice();
    const place = { articleId: "ferry", unitIndex: null, paragraphIndex: 0 };
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      yield* downloads.keep("ferry");
      yield* downloads.keepDraft(place, "Remember this", "key-1");
      expect(yield* downloads.drafts("ferry")).toEqual({
        "0:0": { words: "Remember this", clientKey: "key-1" },
      });
      yield* downloads.remove("ferry", true);
      expect(yield* downloads.drafts("ferry")).toEqual({});
      expect(yield* titles).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("lists unsent notes that have no downloaded copy", () => {
    const { device, layer } = makeDevice();
    const place = { articleId: "ferry", unitIndex: null, paragraphIndex: 0 };
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      const waiting = Effect.map(downloads.listing, (found) =>
        found._tag === "Ready"
          ? found.items.filter((item) => item.unsent).map((i) => i.articleId)
          : found._tag,
      );
      yield* downloads.keepDraft(place, "words from a");
      expect(yield* titles).toEqual([]);
      expect(yield* waiting).toEqual(["ferry"]);
      device.reader = "reader-b";
      expect(yield* waiting).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "finishes an interrupted account cleanup at the next launch",
    () => {
      const { device, layer } = makeDevice();
      const place = { articleId: "ferry", unitIndex: null, paragraphIndex: 0 };
      return Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const downloads = yield* Downloads;
          yield* downloads.keep("ferry");
          yield* downloads.keepDraft(place, "words from a");
          yield* downloads.markDeleted(
            Option.getOrThrow(yield* downloads.owner),
          );
          device.reader = "reader-b";
          yield* downloads.keep("ferry");
        }).pipe(Effect.provide(layer));

        yield* Effect.gen(function* () {
          yield* TestClock.adjust(0);
          expect(yield* titles).toEqual(["Ferry"]);
          expect(device.reader).toBe("reader-b");
          device.reader = "reader-a";
          expect(yield* titles).toEqual([]);
          expect(yield* (yield* Downloads).drafts("ferry")).toEqual({});
        }).pipe(Effect.provide(layer));
      });
    },
  );

  it.effect("shows a download only to its reader on its server", () => {
    const { device, layer } = makeDevice();
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      yield* downloads.keep("ferry");
      expect(yield* titles).toEqual(["Ferry"]);
      expect((yield* (yield* ReadingLibrary).list).stories).toEqual([]);

      device.reader = "reader-b";
      expect(yield* titles).toEqual([]);
      expect((yield* downloads.read("ferry", null))._tag).toBe("None");

      device.reader = "reader-a";
      device.origin = SECOND_SERVER;
      expect(yield* titles).toEqual([]);
      expect((yield* downloads.read("ferry", null))._tag).toBe("None");

      device.reader = null;
      expect(yield* titles).toBe("NoAccount");

      device.reader = "reader-a";
      device.origin = FIRST_SERVER;
      expect(yield* titles).toEqual(["Ferry"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks for the device owner before opening offline", () => {
    const { device, layer, goOffline } = makeDevice();
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      yield* downloads.keep("ferry");
      goOffline();
      expect(yield* titles).toBe("Locked");
      expect((yield* downloads.read("ferry", null))._tag).toBe("Locked");

      device.approve = false;
      yield* Effect.flip(downloads.unlock);
      expect(yield* titles).toBe("Locked");

      device.approve = true;
      yield* downloads.unlock;
      const found = yield* downloads.read("ferry", null);
      expect(found._tag === "Copy" && found.copy.paragraphs).toEqual([
        "Across the water.",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps nothing when a download fails, then allows a retry", () => {
    const { device, layer, rows } = makeDevice();
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      device.failFetch = true;
      expect((yield* Effect.flip(downloads.keep("ferry"))).message).toBe(
        "No network.",
      );
      device.failFetch = false;
      device.failCommit = true;
      yield* Effect.flip(downloads.keep("ferry"));
      expect(rows.size).toBe(0);

      device.failCommit = false;
      expect(yield* titles).toEqual([]);
      yield* downloads.keep("ferry");
      expect(yield* titles).toEqual(["Ferry"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stores nothing when the account changes mid download", () => {
    const { device, layer, rows } = makeDevice();
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      device.afterFetch = () => {
        device.reader = "reader-b";
      };
      yield* Effect.flip(downloads.keep("ferry"));
      expect(rows.size).toBe(0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps unsent words when the download is removed", () => {
    const { device, layer } = makeDevice();
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      const place = {
        articleId: "ferry",
        unitIndex: null,
        paragraphIndex: 0,
      };
      yield* downloads.keep("ferry");
      yield* downloads.keepDraft(place, "Remember this");
      yield* downloads.remove("ferry");
      expect(yield* titles).toEqual([]);
      expect(yield* downloads.drafts("ferry")).toEqual({
        "0:0": { words: "Remember this", clientKey: "" },
      });

      device.reader = "reader-b";
      expect(yield* downloads.drafts("ferry")).toEqual({});
    }).pipe(Effect.provide(layer));
  });
});
