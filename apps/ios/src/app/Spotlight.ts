import { Native } from "@effect/ui-native";
import { Effect, Option, Schema } from "effect";

const SpotlightModuleSchema = Schema.Struct({
  start: Schema.declare(
    (value): value is () => Promise<unknown> => typeof value === "function",
  ),
  sync: Schema.declare(
    (value): value is () => Promise<unknown> => typeof value === "function",
  ),
});

const decodeModule = Schema.decodeUnknownOption(SpotlightModuleSchema);

export const startSpotlight = (device: Native.Device) =>
  Effect.gen(function* () {
    if (device.os !== "ios") return;
    const spotlight = decodeModule(device.module("LyridSpotlight"));
    if (Option.isNone(spotlight)) return;
    yield* Effect.tryPromise({
      try: () => spotlight.value.start(),
      catch: () => null,
    }).pipe(Effect.ignore);
  });
