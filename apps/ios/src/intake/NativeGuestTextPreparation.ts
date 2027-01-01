import { Native } from "@effect/ui-native";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  GuestTextPreparation,
  GuestTextPreparationError,
  PreparedGuestText,
} from "./GuestTextPreparation";

interface NativeGuestTextModule {
  readonly prepareText: (title: string, text: string) => Promise<unknown>;
}

function isNativeGuestTextModule(
  value: unknown,
): value is NativeGuestTextModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "prepareText" in value &&
    typeof value.prepareText === "function"
  );
}

const decodeReply = Schema.decodeUnknownOption(
  Schema.NullOr(PreparedGuestText),
);

export const NativeGuestTextPreparationLive = Layer.effect(
  GuestTextPreparation,
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const native: unknown =
      device.os === "ios"
        ? device.module("LyridGuestTextPreparation")
        : undefined;
    return GuestTextPreparation.of({
      prepare: Effect.fn("GuestTextPreparation.prepare")(function* (draft) {
        if (!isNativeGuestTextModule(native)) {
          return yield* new GuestTextPreparationError({
            reason: "unavailable",
          });
        }
        const { title, text } = Redacted.value(draft);
        const raw = yield* Effect.tryPromise({
          try: () => native.prepareText(title, text),
          catch: () => new GuestTextPreparationError({ reason: "failed" }),
        });
        const reply = decodeReply(raw, { onExcessProperty: "error" });
        if (Option.isNone(reply)) {
          return yield* new GuestTextPreparationError({
            reason: "invalid_response",
          });
        }
        if (reply.value === null) {
          return yield* new GuestTextPreparationError({ reason: "empty" });
        }
        return Redacted.make(reply.value);
      }),
    });
  }),
);
