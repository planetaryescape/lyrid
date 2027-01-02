import { Native } from "@effect/ui-native";
import { Effect, Schema } from "effect";
import { isFunction } from "../../isFunction";

const KEY = "lyridNotesList";

const isSettings = Schema.is(
  Schema.Struct({
    getConstants: Schema.Unknown,
    setValues: Schema.Unknown,
  }),
);
const isStored = Schema.is(
  Schema.Struct({ settings: Schema.Struct({ [KEY]: Schema.Literal("list") }) }),
);

const settingsModule = Native.Device.useSync((device) => {
  const found: unknown = device.module("SettingsManager");
  return isSettings(found) ? found : undefined;
});

export const loadListChoice = Effect.map(settingsModule, (settings) =>
  isStored(
    isFunction(settings?.getConstants) ? settings.getConstants() : undefined,
  ),
);

export const saveListChoice = (list: boolean) =>
  Effect.map(settingsModule, (settings) => {
    if (isFunction(settings?.setValues)) {
      settings.setValues({ [KEY]: list ? "list" : "map" });
    }
  });
