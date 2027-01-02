import { Native } from "@effect/ui-native";
import { Effect, Option, Schema } from "effect";
import { isFunction } from "../../isFunction";

const KEY = "lyridMeasuringSince";

const isSettings = Schema.is(
  Schema.Struct({
    getConstants: Schema.Unknown,
    setValues: Schema.Unknown,
  }),
);

const Stored = Schema.Record(Schema.String, Schema.Finite);
const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(Stored));
const decodeConstants = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Struct({ [KEY]: Schema.optionalKey(Schema.String) }),
  }),
);

const settingsModule = Native.Device.useSync((device) => {
  const found: unknown = device.module("SettingsManager");
  return isSettings(found) ? found : undefined;
});

const readTimestamps = Effect.gen(function* () {
  const settings = yield* settingsModule;
  const constants = isFunction(settings?.getConstants)
    ? settings.getConstants()
    : undefined;
  const wrapped = decodeConstants(constants);
  if (Option.isNone(wrapped)) return {};
  const raw = wrapped.value.settings[KEY];
  if (raw === undefined) return {};
  return Option.getOrElse(decodeStored(raw), () => ({}));
});

export const loadMeasuring = (account: string | null) =>
  account === null
    ? Effect.succeed(false)
    : Effect.map(readTimestamps, (stored) => Object.hasOwn(stored, account));

export const saveMeasuring = (account: string, enabled: boolean) =>
  Effect.gen(function* () {
    const settings = yield* settingsModule;
    const stored = yield* readTimestamps;
    const next = enabled
      ? { ...stored, [account]: Date.now() }
      : Object.fromEntries(
          Object.entries(stored).filter(([key]) => key !== account),
        );
    if (isFunction(settings?.setValues)) {
      settings.setValues({ [KEY]: JSON.stringify(next) });
    }
  });
