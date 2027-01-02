import { Native } from "@effect/ui-native";
import { Effect } from "effect";
import { Command } from "effect/ui";

export const supportAddress = "lyrid@bhekani.com";
export const supportEmail = `mailto:${supportAddress}`;
export const reportAnswerEmail = `mailto:${supportAddress}?subject=${encodeURIComponent(
  "Report a Lyrid answer",
)}`;
export const reportPrivacy =
  "Choose what to share. No reading text is attached.";

const isClipboard = (
  value: unknown,
): value is { setString: (text: string) => void } =>
  typeof value === "object" &&
  value !== null &&
  "setString" in value &&
  typeof value.setString === "function";

export const CopySupportAddress = Command.make(
  "Settings.copySupportAddress",
  {},
  () =>
    Native.Device.use((device) =>
      Effect.sync(() => {
        const found: unknown = device.module("Clipboard");
        if (isClipboard(found)) found.setString(supportAddress);
      }),
    ),
);
