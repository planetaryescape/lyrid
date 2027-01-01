import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import {
  NativeSelectedServerStoreLive,
  SelectedServerStorageError,
  SelectedServerStore,
} from "../src/discovery/NativeSelectedServerStore";

const origin = "https://read.example.org:8443";
const ack = { version: 1, kind: "ok" };

const storeLayer = (bridge: unknown, os = "ios") =>
  NativeSelectedServerStoreLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === "LyridSelectedServerStore" ? bridge : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

const replyModule = (reply: unknown) => ({
  readSelectedServer: async () => reply,
  writeSelectedServer: async () => reply,
  clearSelectedServer: async () => reply,
});

const allFailures = Effect.gen(function* () {
  const store = yield* SelectedServerStore;
  return [
    yield* Effect.flip(store.read),
    yield* Effect.flip(store.write(origin)),
    yield* Effect.flip(store.clear),
  ];
});

describe("NativeSelectedServerStore", () => {
  it.effect("reads fresh state, overwrites and clears without caching", () => {
    let persisted: string | undefined;
    const writes: Array<string> = [];
    const bridge = {
      readSelectedServer: async () =>
        persisted === undefined
          ? { version: 1, kind: "none" }
          : { version: 1, kind: "selected", serverOrigin: persisted },
      writeSelectedServer: async (value: string) => {
        writes.push(value);
        persisted = value;
        return ack;
      },
      clearSelectedServer: async () => {
        persisted = undefined;
        return ack;
      },
    };
    return Effect.gen(function* () {
      const store = yield* SelectedServerStore;
      expect(yield* store.read).toEqual(Option.none());
      yield* store.write(origin);
      expect(yield* store.read).toEqual(Option.some(origin));
      yield* store.write("https://[::1]:9443");
      expect(yield* store.read).toEqual(Option.some("https://[::1]:9443"));
      persisted = "https://other.example.org";
      expect(yield* store.read).toEqual(Option.some(persisted));
      yield* store.clear;
      yield* store.clear;
      expect(yield* store.read).toEqual(Option.none());
      expect(writes).toEqual([origin, "https://[::1]:9443"]);
    }).pipe(Effect.provide(storeLayer(bridge)));
  });

  it.effect("rejects unsafe origins before native dispatch", () => {
    const writes: Array<string> = [];
    return Effect.gen(function* () {
      const store = yield* SelectedServerStore;
      for (const input of [
        "https://user:synthetic-secret@read.example.org",
        "https://read.example.org?token=synthetic-secret",
        "https://read.example.org#synthetic-secret",
        "http://localhost:3107",
      ]) {
        const error = yield* Effect.flip(store.write(input));
        expect(error).toEqual(
          new SelectedServerStorageError({ reason: "invalidOrigin" }),
        );
        expect(JSON.stringify(error)).not.toContain(input);
        expect(JSON.stringify(error)).not.toContain("synthetic-secret");
      }
      expect(writes).toEqual([]);
    }).pipe(
      Effect.provide(
        storeLayer({
          ...replyModule(ack),
          writeSelectedServer: async (input: string) => {
            writes.push(input);
            return ack;
          },
        }),
      ),
    );
  });

  for (const reason of [
    "locked",
    "corrupt",
    "invalidOrigin",
    "unavailable",
  ] as const) {
    it.effect(`preserves native ${reason} failures on every operation`, () =>
      Effect.gen(function* () {
        expect(yield* allFailures).toEqual(
          Array.from(
            { length: 3 },
            () => new SelectedServerStorageError({ reason }),
          ),
        );
      }).pipe(
        Effect.provide(
          storeLayer(replyModule({ version: 1, kind: "error", code: reason })),
        ),
      ),
    );
  }

  it.effect("rejects malformed envelopes without exposing raw details", () =>
    Effect.gen(function* () {
      for (const reply of [
        null,
        {},
        { version: 2, kind: "none" },
        { version: 1, kind: "unknown" },
        { version: 1, kind: "error", code: "unknown" },
        {
          version: 1,
          kind: "error",
          code: "locked",
          detail: "synthetic-secret",
        },
      ]) {
        const errors = yield* allFailures.pipe(
          Effect.provide(storeLayer(replyModule(reply))),
        );
        for (const error of errors) {
          expect(error).toEqual(
            new SelectedServerStorageError({ reason: "corrupt" }),
          );
          expect(JSON.stringify(error)).not.toContain("synthetic-secret");
        }
      }
      for (const reply of [
        ack,
        { version: 1, kind: "none", serverOrigin: origin },
        { version: 1, kind: "selected" },
        { version: 1, kind: "selected", serverOrigin: origin, extra: true },
        {
          version: 1,
          kind: "selected",
          serverOrigin: "https://user:synthetic-secret@read.example.org",
        },
      ]) {
        const error = yield* Effect.gen(function* () {
          const store = yield* SelectedServerStore;
          return yield* Effect.flip(store.read);
        }).pipe(Effect.provide(storeLayer(replyModule(reply))));
        expect(error).toEqual(
          new SelectedServerStorageError({ reason: "corrupt" }),
        );
        expect(JSON.stringify(error)).not.toContain("synthetic-secret");
      }
      for (const reply of [
        { version: 1, kind: "none" },
        { version: 1, kind: "selected", serverOrigin: origin },
        { version: 2, kind: "ok" },
        { ...ack, extra: "synthetic-secret" },
      ]) {
        const errors = yield* Effect.gen(function* () {
          const store = yield* SelectedServerStore;
          return [
            yield* Effect.flip(store.write(origin)),
            yield* Effect.flip(store.clear),
          ];
        }).pipe(Effect.provide(storeLayer(replyModule(reply))));
        for (const error of errors) {
          expect(error).toEqual(
            new SelectedServerStorageError({ reason: "corrupt" }),
          );
          expect(JSON.stringify(error)).not.toContain("synthetic-secret");
        }
      }
    }),
  );

  it.effect("sanitizes synchronous throws and promise rejections", () =>
    Effect.gen(function* () {
      for (const fail of [
        () => {
          throw new Error("synthetic-secret /var/mobile/private");
        },
        () => Promise.reject({ token: "synthetic-secret" }),
      ]) {
        const errors = yield* allFailures.pipe(
          Effect.provide(
            storeLayer({
              readSelectedServer: fail,
              writeSelectedServer: fail,
              clearSelectedServer: fail,
            }),
          ),
        );
        for (const error of errors) {
          expect(error).toEqual(
            new SelectedServerStorageError({ reason: "unavailable" }),
          );
          expect(JSON.stringify(error)).not.toContain("synthetic-secret");
          expect(JSON.stringify(error)).not.toContain("/var/mobile");
        }
      }
    }),
  );

  it.effect("fails closed for absent or malformed bridges and non-iOS", () =>
    Effect.gen(function* () {
      for (const bridge of [
        undefined,
        null,
        {},
        { ...replyModule(ack), clearSelectedServer: "not callable" },
      ]) {
        expect(
          yield* allFailures.pipe(Effect.provide(storeLayer(bridge))),
        ).toEqual(
          Array.from(
            { length: 3 },
            () => new SelectedServerStorageError({ reason: "unavailable" }),
          ),
        );
      }
      expect(
        yield* allFailures.pipe(
          Effect.provide(storeLayer(replyModule(ack), "android")),
        ),
      ).toEqual(
        Array.from(
          { length: 3 },
          () => new SelectedServerStorageError({ reason: "unavailable" }),
        ),
      );
    }),
  );
});
