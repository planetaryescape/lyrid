import { Native } from "@effect/ui-native";
import { Effect, Option, Schema } from "effect";
import { isFunction } from "../../isFunction";

const DEVICE_ONLY_KEY = "answersOnDeviceOnly";
const MARGIN_SUGGESTIONS_KEY = "marginSuggestions";

export const deviceOnlyMessage =
  "On-device answers aren’t available yet. Download a model in Settings or change Answer with to ask online.";

const isSettings = Schema.is(
  Schema.Struct({
    getConstants: Schema.Unknown,
    setValues: Schema.Unknown,
  }),
);

const decodeConstants = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Struct({
      [DEVICE_ONLY_KEY]: Schema.optionalKey(Schema.Unknown),
      [MARGIN_SUGGESTIONS_KEY]: Schema.optionalKey(Schema.Unknown),
    }),
  }),
);

const settingsModule = Effect.map(
  Effect.serviceOption(Native.Device),
  (option) => {
    if (Option.isNone(option)) return undefined;
    const found: unknown = option.value.module("SettingsManager");
    return isSettings(found) ? found : undefined;
  },
);

const isOn = (value: unknown) =>
  value === true || value === 1 || value === "true";

const isOff = (value: unknown) =>
  value === false || value === 0 || value === "false";

export interface AskPreferences {
  readonly deviceOnly: boolean;
  readonly marginSuggestions: boolean;
}

export const loadAskPreferences: Effect.Effect<AskPreferences> = Effect.gen(
  function* () {
    const settings = yield* settingsModule;
    const constants = isFunction(settings?.getConstants)
      ? settings.getConstants()
      : undefined;
    const wrapped = decodeConstants(constants);
    if (Option.isNone(wrapped)) {
      return { deviceOnly: false, marginSuggestions: true };
    }
    const stored = wrapped.value.settings;
    return {
      deviceOnly: isOn(stored[DEVICE_ONLY_KEY]),
      marginSuggestions: !isOff(stored[MARGIN_SUGGESTIONS_KEY]),
    };
  },
);

export const loadDeviceOnly = Effect.map(
  loadAskPreferences,
  (preferences) => preferences.deviceOnly,
);

const save = (values: Readonly<Record<string, boolean>>) =>
  Effect.map(settingsModule, (settings) => {
    if (isFunction(settings?.setValues)) {
      settings.setValues(values);
    }
  });

export const saveDeviceOnly = (enabled: boolean) =>
  save({ [DEVICE_ONLY_KEY]: enabled });

export const saveMarginSuggestions = (enabled: boolean) =>
  save({ [MARGIN_SUGGESTIONS_KEY]: enabled });
