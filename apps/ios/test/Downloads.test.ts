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
import {
  Downloads,
  DownloadsLive,
  type DownloadStatus,
} from "../src/downloads/Downloads";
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

interface Piece {
  lines?: ReadonlyArray<string>;
  units?: Readonly<Record<string, ReadonlyArray<string>>>;
  licensed?: boolean;
}

type QueryArgs = Readonly<Record<string, unknown>>;

const argNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function makeDevice(options: { readonly automatic?: boolean } = {}) {
  const rows = new Map<string, PersistedStoryRow>();
  let revision = 0;
  let migrated = false;
  const stored: Record<string, unknown> =
    options.automatic === true ? {} : { offlineDownloads: false };
  const device = {
    origin: FIRST_SERVER,
    reader: "reader-a" as string | null,
    approve: true,
    failFetch: false,
    failCommit: false,
    afterFetch: () => {},
    pieces: new Map<string, Piece>(),
    manifest: [] as Array<Record<string, unknown>>,
    calls: [] as Array<{ readonly path: string; readonly args: QueryArgs }>,
    failQuery: null as
      | ((path: string, args: QueryArgs) => AccountApiError | null)
      | null,
    pageSize: 25,
    stored,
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

  const bootstrap = (args: QueryArgs): unknown => {
    const articleId =
      typeof args.articleId === "string" ? args.articleId : null;
    if (articleId === null) return null;
    if (device.pieces.size === 0)
      return {
        article: { title: "Ferry", contentHtml: "<p>Across the water.</p>" },
        isBook: false,
        unitIndex: null,
        unitTitle: null,
      };
    const piece = device.pieces.get(articleId);
    if (piece === undefined) return null;
    const bible = piece.licensed ? { displayVersionId: 111 } : undefined;
    if (piece.units !== undefined) {
      const unit = argNumber(args.unitIndex);
      if (unit === null)
        return {
          article: { _id: articleId, title: `Title ${articleId}`, content: "" },
          isBook: true,
          unitIndex: null,
          unitTitle: null,
        };
      const lines = piece.units[String(unit)];
      if (lines === undefined) return null;
      return {
        article: {
          _id: articleId,
          title: `Title ${articleId}`,
          content: lines.join("\n\n"),
          ...(bible === undefined ? {} : { bible }),
        },
        isBook: true,
        unitIndex: unit,
        unitTitle: `Part ${unit}`,
      };
    }
    return {
      article: {
        _id: articleId,
        title: `Title ${articleId}`,
        content: (piece.lines ?? ["One", "Two", "Three"]).join("\n\n"),
        ...(bible === undefined ? {} : { bible }),
      },
      isBook: false,
      unitIndex: null,
      unitTitle: null,
    };
  };

  const answer = (path: string, args: QueryArgs): unknown => {
    if (path === "offlineSync:manifest") {
      const raw = args.paginationOpts;
      const cursor =
        typeof raw === "object" &&
        raw !== null &&
        "cursor" in raw &&
        typeof raw.cursor === "string"
          ? raw.cursor
          : null;
      const requested =
        typeof raw === "object" &&
        raw !== null &&
        "numItems" in raw &&
        argNumber(raw.numItems) !== null
          ? Math.min(device.pageSize, argNumber(raw.numItems) ?? device.pageSize)
          : device.pageSize;
      const start = cursor === null ? 0 : Number(cursor);
      const end = Math.min(device.manifest.length, start + requested);
      return {
        page: device.manifest.slice(start, end),
        isDone: end === device.manifest.length,
        continueCursor: String(end),
      };
    }
    if (path === "offlineSync:articleBundle") {
      const articleId =
        typeof args.articleId === "string" ? args.articleId : null;
      const piece =
        articleId === null ? undefined : device.pieces.get(articleId);
      if (piece?.units === undefined) return null;
      const entries = Object.entries(piece.units);
      return {
        article: { bookUnitCount: entries.length },
        unitRevisions: entries.map(([unitIndex, lines]) => ({
          unitIndex: Number(unitIndex),
          revision: lines.length,
        })),
      };
    }
    if (path === "readerBootstrap:get") return bootstrap(args);
    return null;
  };

  const api = Layer.succeed(AccountApi, {
    start: Effect.succeed("offline" as const),
    account: Effect.succeed(null),
    signOut: Effect.die("Unexpected sign out"),
    origin: Effect.die("Unexpected origin request"),
    query: (path, args, result) =>
      Effect.suspend(() => {
        device.calls.push({ path, args: { ...args } });
        if (device.failFetch)
          return Effect.fail(
            new AccountApiError({ reason: "offline", message: "No network." }),
          );
        const failure = device.failQuery?.(path, args) ?? null;
        if (failure !== null) return Effect.fail(failure);
        device.afterFetch();
        const reply = answer(path, args);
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


const articleEntry = (
  id: string,
  version: string,
  extra: Readonly<Record<string, unknown>> = {},
) => ({
  _id: id,
  isBook: false,
  contentVersion: version,
  ...extra,
});

const bookEntry = (
  id: string,
  version: string,
  unitCount: number,
  extra: Readonly<Record<string, unknown>> = {},
) => ({
  _id: id,
  isBook: true,
  bookUnitCount: unitCount,
  contentVersion: version,
  ...extra,
});

const waitForStatus = (
  downloads: typeof Downloads.Service,
  ready: (status: DownloadStatus) => boolean,
) =>
  Effect.gen(function* () {
    for (let index = 0; index < 400; index += 1) {
      yield* Effect.yieldNow;
      const status = yield* downloads.status;
      if (ready(status)) return status;
    }
    return yield* downloads.status;
  });

const downloadedIds = (downloads: typeof Downloads.Service) =>
  Effect.map(downloads.listing, (listing) =>
    listing._tag === "Ready"
      ? listing.items
          .filter((item) => item.parts.length > 0)
          .map((item) => item.articleId)
          .sort()
      : [],
  );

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

  it.effect(
    "keeps unread items automatically in order and refreshes changed copies",
    () => {
      const { device, layer } = makeDevice({ automatic: true });
      device.pageSize = 2;
      device.pieces.set("a1", { lines: ["One", "Two"] });
      device.pieces.set("a2", { lines: ["Alpha"] });
      device.pieces.set("b", { units: { "0": ["B0"], "1": ["B1"] } });
      device.manifest = [
        articleEntry("a1", "av1", {
          resume: { percent: 50, paragraphIndex: 1 },
        }),
        articleEntry("a2", "av1"),
        bookEntry("b", "bv1", 2, { bookProgress: { unit: 0, scroll: 10 } }),
      ];
      return Effect.gen(function* () {
        const downloads = yield* Downloads;
        const status = yield* waitForStatus(
          downloads,
          (value) =>
            !value.syncing &&
            value.kept === 3 &&
            value.total === 3,
        );
        expect(status.enabled).toBe(true);
        expect(status.books).toBe(1);
        expect(status.summary).toBe(
          "3 unread items are on this device, including 1 book.",
        );
        expect(status.problem).toBeNull();
        expect(
          device.calls.filter((call) => call.path === "offlineSync:manifest")
            .length,
        ).toBe(2);
        const listing = yield* downloads.listing;
        if (listing._tag !== "Ready") return;
        expect(
          new Set(listing.items.map((item) => item.title)),
        ).toEqual(new Set(["Title a1", "Title a2", "Title b"]));
        const book = listing.items.find((item) => item.articleId === "b");
        expect(book?.parts.map((part) => part.unitIndex)).toEqual([0, 1]);

        device.calls.length = 0;
        device.pieces.set("a1", { lines: ["New", "start", "here"] });
        device.pieces.set("b", { units: { "0": ["B0"], "1": ["B1", "extra"] } });
        device.manifest = [
          articleEntry("a1", "av2", {
            resume: { percent: 50, paragraphIndex: 1 },
          }),
          articleEntry("a2", "av1"),
          bookEntry("b", "bv2", 2, { bookProgress: { unit: 0, scroll: 10 } }),
        ];
        yield* downloads.sync(true);
        const fetched = device.calls
          .filter((call) => call.path === "readerBootstrap:get")
          .map(
            (call) =>
              `${String(call.args.articleId)}:${call.args.unitIndex === undefined ? "" : String(call.args.unitIndex)}`,
          );
        expect(fetched.sort()).toEqual(["a1:", "b:1"]);
        const a1 = yield* downloads.read("a1", null);
        expect(a1._tag === "Copy" && a1.copy.paragraphs).toEqual([
          "New",
          "start",
          "here",
        ]);
        const b1 = yield* downloads.read("b", 1);
        expect(b1._tag === "Copy" && b1.copy.paragraphs).toEqual([
          "B1",
          "extra",
        ]);

        device.calls.length = 0;
        yield* downloads.sync(false);
        expect(device.calls).toEqual([]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "keeps manual copies and unsent words when automatic retention is turned off",
    () => {
      const { device, layer } = makeDevice({ automatic: false });
      device.pieces.set("own", { lines: ["Mine"] });
      device.pieces.set("a1", { lines: ["Auto one"] });
      device.pieces.set("a2", { lines: ["Auto two"] });
      device.manifest = [
        articleEntry("a1", "av1"),
        articleEntry("a2", "av1"),
      ];
      return Effect.gen(function* () {
        const downloads = yield* Downloads;
        yield* downloads.keep("own");
        yield* downloads.turn(true);
        expect(yield* downloadedIds(downloads)).toEqual(["a1", "a2", "own"]);
        yield* downloads.keepDraft(
          { articleId: "a1", unitIndex: null, paragraphIndex: 0 },
          "Mine",
        );
        yield* downloads.turn(false);
        expect(device.stored.offlineDownloads).toBe(false);
        expect(yield* downloadedIds(downloads)).toEqual(["a1", "own"]);
        expect(yield* downloads.drafts("a1")).toEqual({
          "0:0": { words: "Mine", clientKey: "" },
        });
        const off = yield* downloads.status;
        expect(off.enabled).toBe(false);
        expect(off.summary).toBe(
          "Downloads are off. New articles and books aren’t kept here.",
        );

        yield* downloads.turn(true);
        expect(yield* downloadedIds(downloads)).toEqual(["a1", "a2", "own"]);
        expect(yield* downloads.drafts("a1")).toEqual({
          "0:0": { words: "Mine", clientKey: "" },
        });
        const on = yield* downloads.status;
        expect(on.enabled).toBe(true);
        expect(on.kept).toBe(2);
        expect(on.total).toBe(2);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "reports status and retries after a connection failure",
    () => {
      const { device, layer } = makeDevice({ automatic: true });
      device.pieces.set("a1", { lines: ["One"] });
      device.manifest = [articleEntry("a1", "av1")];
      let failures = 1;
      device.failQuery = (path) =>
        path === "offlineSync:manifest" && failures-- > 0
          ? new AccountApiError({ reason: "offline", message: "No network." })
          : null;
      return Effect.gen(function* () {
        const downloads = yield* Downloads;
        const failing = yield* waitForStatus(
          downloads,
          (value) => !value.syncing && value.problem !== null,
        );
        expect(failing.problem).toBe(
          "Your library didn’t finish downloading. Lyrid tries again soon.",
        );
        expect(failing.online).toBe(false);
        expect(failing.activity).toBe("Waiting for a connection.");
        expect(failing.kept).toBe(0);
        const before = device.calls.filter(
          (call) => call.path === "offlineSync:manifest",
        ).length;
        yield* TestClock.adjust("30 seconds");
        const settled = yield* waitForStatus(
          downloads,
          (value) =>
            !value.syncing &&
            device.calls.filter(
              (call) => call.path === "offlineSync:manifest",
            ).length > before,
        );
        expect(settled.problem).toBeNull();
        expect(settled.kept).toBe(1);
        expect(settled.summary).toBe("1 unread item is on this device.");
        expect(settled.syncedAt).not.toBeNull();
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "keeps automatic records and copies isolated per account",
    () => {
      const { device, layer } = makeDevice({ automatic: true });
      device.pieces.set("a1", { lines: ["Reader A"] });
      device.manifest = [articleEntry("a1", "av1")];
      return Effect.gen(function* () {
        const downloads = yield* Downloads;
        yield* waitForStatus(
          downloads,
          (value) => !value.syncing && value.kept === 1,
        );
        const aKey = Option.getOrThrow(yield* downloads.owner);
        device.reader = "reader-b";
        device.pieces.set("a1", { lines: ["Reader B"] });
        expect(yield* downloadedIds(downloads)).toEqual([]);
        expect((yield* downloads.status).kept).toBe(0);

        yield* downloads.sync(true);
        const bKey = Option.getOrThrow(yield* downloads.owner);
        expect(bKey).not.toBe(aKey);
        const bCopy = yield* downloads.read("a1", null);
        expect(bCopy._tag === "Copy" && bCopy.copy.paragraphs).toEqual([
          "Reader B",
        ]);
        expect(device.stored[`offlineLibrary-${aKey}`]).toEqual(
          expect.any(String),
        );
        expect(device.stored[`offlineLibrary-${bKey}`]).toEqual(
          expect.any(String),
        );

        device.reader = "reader-a";
        const aCopy = yield* downloads.read("a1", null);
        expect(aCopy._tag === "Copy" && aCopy.copy.paragraphs).toEqual([
          "Reader A",
        ]);
        expect((yield* downloads.status).summary).toBe(
          "1 unread item is on this device.",
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("clear removes downloaded text but keeps unsent words", () => {
    const { device, layer } = makeDevice({ automatic: true });
    device.pieces.set("a1", { lines: ["One"] });
    device.pieces.set("a2", { lines: ["Two"] });
    device.manifest = [articleEntry("a1", "av1"), articleEntry("a2", "av1")];
    return Effect.gen(function* () {
      const downloads = yield* Downloads;
      yield* waitForStatus(
        downloads,
        (value) => !value.syncing && value.kept === 2,
      );
      yield* downloads.keepDraft(
        { articleId: "a1", unitIndex: null, paragraphIndex: 0 },
        "Mine",
      );
      yield* downloads.clear;
      expect(yield* downloadedIds(downloads)).toEqual(["a1"]);
      expect(yield* downloads.drafts("a1")).toEqual({
        "0:0": { words: "Mine", clientKey: "" },
      });
      expect((yield* downloads.status).kept).toBe(0);

      yield* downloads.sync(true);
      expect(yield* downloadedIds(downloads)).toEqual(["a1", "a2"]);
      expect(yield* downloads.drafts("a1")).toEqual({
        "0:0": { words: "Mine", clientKey: "" },
      });
    }).pipe(Effect.provide(layer));
  });
});