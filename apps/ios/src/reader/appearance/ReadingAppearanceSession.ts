import { Native } from "@effect/ui-native";
import {
  Context,
  Effect,
  Option,
  Schema,
  Struct,
  SubscriptionRef,
} from "effect";
import { currentTheme } from "../../ui/theme";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
} from "./ReadingAppearance";
import { isFunction } from "../../isFunction";

/** The reader's appearance, shared by the reader and Settings. */
export const ReadingAppearanceSession = Context.Reference<
  SubscriptionRef.SubscriptionRef<ReadingAppearance>
>("@lyrid/ios/ReadingAppearanceSession", {
  defaultValue: () =>
    Effect.runSync(
      SubscriptionRef.make(
        Struct.assign(DEFAULT_READING_APPEARANCE, { theme: currentTheme() }),
      ),
    ),
});

const KEY = "lyridReadingType";

const isSettings = Schema.is(
  Schema.Struct({
    getConstants: Schema.Unknown,
    setValues: Schema.Unknown,
  }),
);
const decodeConstants = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Struct({ [KEY]: Schema.optionalKey(Schema.String) }),
  }),
);
const decodeStored = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReadingAppearance),
);

const settingsModule = Native.Device.useSync((device) => {
  const found: unknown = device.module("SettingsManager");
  return isSettings(found) ? found : undefined;
});

const saved = new WeakMap<object, true>();

export const loadAppearance = Effect.gen(function* () {
  const ref = yield* ReadingAppearanceSession;
  if (!saved.has(ref)) {
    const native = yield* settingsModule;
    const constants = decodeConstants(
      isFunction(native?.getConstants) ? native.getConstants() : undefined,
    );
    const stored = Option.flatMap(constants, ({ settings }) =>
      decodeStored(settings[KEY]),
    );
    if (Option.isSome(stored))
      yield* SubscriptionRef.set(
        ref,
        Struct.assign(stored.value, { theme: currentTheme() }),
      );
  }
  return Struct.assign(yield* SubscriptionRef.get(ref), {
    theme: currentTheme(),
  });
});

export const saveAppearance = Effect.fnUntraced(function* (
  appearance: ReadingAppearance,
) {
  const ref = yield* ReadingAppearanceSession;
  saved.set(ref, true);
  yield* SubscriptionRef.set(ref, appearance);
  const native = yield* settingsModule;
  if (isFunction(native?.setValues))
    native.setValues({ [KEY]: JSON.stringify(appearance) });
});
