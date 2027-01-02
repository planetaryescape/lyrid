import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { startSpotlight } from "../src/app/Spotlight";

function device(module: (base: Native.Device, name: string) => unknown) {
  const baseDevice = TestDevice.layer("ios");
  return Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device => ({
      os: base.os,
      on: base.on,
      blur: base.blur,
      color: base.color,
      module: (name): unknown =>
        name === "LyridSpotlight" ? module(base, name) : base.module(name),
    })),
  ).pipe(Layer.provideMerge(baseDevice));
}

describe("Spotlight", () => {
  it.effect("starts native indexing when the bridge is present", () => {
    let starts = 0;
    return Effect.gen(function* () {
      const native = yield* Native.Device;
      yield* startSpotlight(native);
      expect(starts).toBe(1);
    }).pipe(
      Effect.provide(
        device(() => ({
          start: async () => {
            starts += 1;
            return { version: 1, kind: "started" };
          },
          sync: async () => ({ version: 1, kind: "indexed", count: 0 }),
        })),
      ),
    );
  });

  it.effect("ignores a missing or failing bridge", () =>
    Effect.gen(function* () {
      const native = yield* Native.Device;
      yield* startSpotlight(native);
      yield* startSpotlight(native);
    }).pipe(
      Effect.provide(
        device(() => ({
          start: async () => {
            throw new Error("unavailable");
          },
          sync: async () => ({ version: 1, kind: "indexed", count: 0 }),
        })),
      ),
    ),
  );
});
