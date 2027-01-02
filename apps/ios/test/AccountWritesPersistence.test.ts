import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema, Struct } from "effect";
import { TestClock } from "effect/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { Downloads } from "../src/downloads/Downloads";
import {
  enqueueOperations,
  flushAccountWrites,
  queuedOperations,
  queuedMarkId,
  queuedNoteId,
  resolveQueuedMark,
  resolveQueuedNote,
  type QueuedOperation,
} from "../src/sync/AccountWriteQueue";

interface Harness {
  account: string | null;
  origin: string;
  online: boolean;
  readonly sent: Array<{
    readonly path: string;
    readonly args: Readonly<Record<string, unknown>>;
  }>;
}

const unused = () => Effect.die("Unexpected account call");
const offlineError = () =>
  new AccountApiError({ reason: "offline", message: "No signal" });

function makeApi(harness: Harness): typeof AccountApi.Service {
  return {
    start: Effect.succeed("signed_in"),
    account: Effect.sync(() => harness.account),
    signOut: Effect.void,
    origin: Effect.sync(() => harness.origin),
    query: (_path, _args, result) =>
      Schema.decodeEffect(result)(null).pipe(Effect.orDie),
    mutation: (path, args, result) => {
      if (!harness.online) return Effect.fail(offlineError());
      harness.sent.push({ path, args });
      const value =
        path === "highlights:create"
          ? "h1"
          : path === "userNotes:create"
            ? "n1"
            : null;
      return Schema.decodeEffect(result)(value).pipe(Effect.orDie);
    },
    action: unused,
  };
}

interface Drafts {
  readonly calls: Array<{
    readonly articleId: string;
    readonly unitIndex: number | null;
    readonly paragraphIndex: number;
  }>;
}

function platform(
  api: typeof AccountApi.Service,
  stored: Record<string, unknown>,
  drafts: Drafts,
) {
  const settings = {
    getConstants: () => ({ settings: { ...stored } }),
    setValues: (values: Record<string, unknown>) =>
      Object.assign(stored, values),
  };
  return Layer.mergeAll(
    Layer.effect(
      Native.Device,
      Effect.map(Native.Device, (base): Native.Device =>
        Struct.assign(base, {
          module: (name: string): unknown =>
            name === "SettingsManager" ? settings : base.module(name),
        }),
      ),
    ).pipe(Layer.provideMerge(TestDevice.layer("ios"))),
    Layer.succeed(AccountApi, api),
    Layer.mock(Downloads, {
      owner: Effect.die("No downloads owner"),
      drafts: () =>
        Effect.succeed({
          "0:0": { words: "Remember this", clientKey: "note-key" },
        }),
      keepDraft: (place) =>
        Effect.sync(() => {
          drafts.calls.push({
            articleId: place.articleId,
            unitIndex: place.unitIndex,
            paragraphIndex: place.paragraphIndex,
          });
        }),
    }),
  );
}

const noteOperation = (): QueuedOperation => ({
  _tag: "NoteCreate",
  id: "note:note-key",
  scope: { articleId: "article", unitIndex: null },
  localId: queuedNoteId("note-key"),
  input: {
    articleId: "article",
    selectedText: "excerpt",
    content: "<p>Remember this</p>",
    contentPlain: "Remember this",
    clientKey: "note-key",
  },
  paragraphIndex: 0,
});

const markOperation = (): QueuedOperation => ({
  _tag: "MarkCreate",
  id: "mark:mark-key",
  scope: { articleId: "article", unitIndex: null },
  localId: queuedMarkId("mark-key"),
  clientKey: "mark-key",
  kind: "highlight",
  color: "green",
  passage: { text: "excerpt", paragraphIndex: 0 },
});

it.effect(
  "restores queued writes and keys after relaunch and clears their drafts",
  () => {
    const stored: Record<string, unknown> = {};
    const drafts: Drafts = { calls: [] };
    const first: Harness = {
      account: "reader",
      origin: "https://one.example.test",
      online: false,
      sent: [],
    };
    const api1 = makeApi(first);
    const second: Harness = {
      account: "reader",
      origin: "https://one.example.test",
      online: true,
      sent: [],
    };
    const api2 = makeApi(second);
    const third: Harness = {
      account: "reader",
      origin: "https://one.example.test",
      online: true,
      sent: [],
    };
    const api3 = makeApi(third);
    const key = "accountWrites-https://one.example.test|reader";

    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        expect(
          yield* enqueueOperations(api1, [markOperation(), noteOperation()]),
        ).toBe(true);
        expect(stored[key]).toEqual(expect.any(String));
      }).pipe(Effect.provide(platform(api1, stored, drafts)), Effect.scoped);

      yield* Effect.gen(function* () {
        expect(yield* flushAccountWrites(api2)).toBe(false);
        expect(second.sent.map((call) => call.path)).toEqual([
          "highlights:create",
          "userNotes:create",
        ]);
        expect(second.sent[0]?.args.clientKey).toBe("mark-key");
        expect(second.sent[1]?.args.clientKey).toBe("note-key");
        expect(
          yield* resolveQueuedMark(api2, queuedMarkId("mark-key")),
        ).toBe("h1");
        expect(
          yield* resolveQueuedNote(api2, queuedNoteId("note-key")),
        ).toBe("n1");
        expect(yield* queuedOperations(api2)).toEqual([]);
        expect(drafts.calls).toEqual([
          { articleId: "article", unitIndex: null, paragraphIndex: 0 },
        ]);
        const saved = stored[key];
        expect(
          JSON.parse(typeof saved === "string" ? saved : "{}"),
        ).toEqual({
          version: 1,
          account: "https://one.example.test|reader",
          operations: [],
          markIds: { "queued-mark:mark-key": "h1" },
          noteIds: { "queued-note:note-key": "n1" },
        });
      }).pipe(Effect.provide(platform(api2, stored, drafts)), Effect.scoped);

      yield* Effect.gen(function* () {
        expect(yield* flushAccountWrites(api3)).toBe(false);
        expect(third.sent).toEqual([]);
        expect(
          yield* resolveQueuedMark(api3, queuedMarkId("mark-key")),
        ).toBe("h1");
        expect(
          yield* resolveQueuedNote(api3, queuedNoteId("note-key")),
        ).toBe("n1");
      }).pipe(Effect.provide(platform(api3, stored, drafts)), Effect.scoped);
    });
  },
);

it.effect("keeps restored writes scoped to their server and reader", () => {
  const stored: Record<string, unknown> = {};
  const drafts: Drafts = { calls: [] };
  const first: Harness = {
    account: "reader",
    origin: "https://one.example.test",
    online: false,
    sent: [],
  };
  const api1 = makeApi(first);
  const other: Harness = {
    account: "other",
    origin: "https://one.example.test",
    online: true,
    sent: [],
  };
  const api2 = makeApi(other);

  return Effect.gen(function* () {
    yield* enqueueOperations(api1, [
      {
        _tag: "Save",
        id: "save:article",
        articleId: "article",
        saved: true,
      },
    ]).pipe(Effect.provide(platform(api1, stored, drafts)), Effect.scoped);

    yield* Effect.gen(function* () {
      expect(yield* flushAccountWrites(api2)).toBe(false);
      expect(yield* queuedOperations(api2)).toEqual([]);
      expect(other.sent).toEqual([]);

      other.account = "reader";
      other.origin = "https://two.example.test";
      expect(yield* flushAccountWrites(api2)).toBe(false);
      expect(other.sent).toEqual([]);

      other.origin = "https://one.example.test";
      expect(yield* flushAccountWrites(api2)).toBe(false);
      expect(other.sent.map((call) => call.path)).toEqual([
        "savedArticles:save",
      ]);
      expect(yield* queuedOperations(api2)).toEqual([]);
    }).pipe(Effect.provide(platform(api2, stored, drafts)), Effect.scoped);
  });
});

it.effect("clears persisted writes that do not match their account", () => {
  const stored: Record<string, unknown> = {
    "accountWrites-https://one.example.test|reader": JSON.stringify({
      version: 1,
      account: "https://one.example.test|other",
      operations: [
        {
          _tag: "Save",
          id: "save:article",
          articleId: "article",
          saved: true,
        },
      ],
      markIds: {},
      noteIds: {},
    }),
    "accountWrites-https://one.example.test|reader2": "not json",
  };
  const drafts: Drafts = { calls: [] };
  const harness: Harness = {
    account: "reader",
    origin: "https://one.example.test",
    online: true,
    sent: [],
  };
  const api = makeApi(harness);

  return Effect.gen(function* () {
    expect(yield* flushAccountWrites(api)).toBe(false);
    expect(harness.sent).toEqual([]);
    expect(
      stored["accountWrites-https://one.example.test|reader"],
    ).toBeNull();
    expect(
      stored["accountWrites-https://one.example.test|reader2"],
    ).toBeNull();
  }).pipe(Effect.provide(platform(api, stored, drafts)), Effect.scoped);
});

it.effect(
  "does not send while signed out or backgrounded and resumes in front",
  () => {
    const stored: Record<string, unknown> = {};
    const drafts: Drafts = { calls: [] };
    const first: Harness = {
      account: "reader",
      origin: "https://one.example.test",
      online: false,
      sent: [],
    };
    const api1 = makeApi(first);
    const harness: Harness = {
      account: null,
      origin: "https://one.example.test",
      online: false,
      sent: [],
    };
    const api2 = makeApi(harness);

    return Effect.gen(function* () {
      yield* enqueueOperations(api1, [
        {
          _tag: "Save",
          id: "save:article",
          articleId: "article",
          saved: true,
        },
      ]).pipe(Effect.provide(platform(api1, stored, drafts)), Effect.scoped);

      yield* Effect.gen(function* () {
        const device = yield* TestDevice.TestDevice;
        expect(yield* flushAccountWrites(api2)).toBe(false);
        expect(harness.sent).toEqual([]);
        harness.account = "reader";
        device.setAppState("background");
        expect(yield* queuedOperations(api2)).toHaveLength(1);
        harness.online = true;
        yield* TestClock.adjust("1 second");
        expect(harness.sent).toEqual([]);
        device.setAppState("active");
        yield* TestClock.adjust("2 seconds");
        expect(harness.sent.map((call) => call.path)).toEqual([
          "savedArticles:save",
        ]);
      }).pipe(Effect.provide(platform(api2, stored, drafts)), Effect.scoped);
    });
  },
);
