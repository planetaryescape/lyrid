import { Native } from "@effect/ui-native";
import { Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import type { SelectedServerStorageError } from "../discovery/NativeSelectedServerStore";
import { RetrySavedServer, SavedServerState } from "./SavedServerHost";
import { textButton } from "../ui/pieces";
import { theme } from "../ui/theme";
import { type } from "../ui/type";

const failureText: Readonly<
  Record<SelectedServerStorageError["reason"], string>
> = {
  locked: "The saved server is locked. Unlock your device, then retry.",
  corrupt:
    "The saved server record is damaged. It has not been replaced. Retry reading it or enter an address to check.",
  invalidOrigin:
    "The saved server address is invalid. It has not been replaced. Retry reading it or enter an address to check.",
  unavailable:
    "Saved server storage is unavailable. Retry reading it or enter an address to check.",
};

const Message = UiSchema.TaggedEnum({ Retry: {} });

export const SavedServerNotice = Native.component({
  name: "SavedServerNotice",
  props: Schema.Struct({ state: SavedServerState }),
  model: Schema.Null,
  message: Message,
}).make({
  init: () => null,
  update: {
    Retry: ($) =>
      $.props.state._tag === "ReadFailed"
        ? $.run(RetrySavedServer.make().pipe(Command.asNoop))
        : $,
  },
  view: (h) => {
    const { state } = h.props;
    return h.view.style({ gap: 4, paddingHorizontal: 16 }).children(
      h.text
        .prop("testID", "saved-server-status")
        .prop("role", state._tag === "ReadFailed" ? "alert" : "status")
        .prop("accessibilityLiveRegion", "polite")
        .style({ ...type.footnote, color: theme.muted })
        .children(
          SavedServerState.match(state, {
            Loading: () =>
              "Reading the saved server. You can keep using the app offline.",
            Missing: () => "No server chosen yet.",
            Saved: ({ origin }) =>
              `Saved server: ${Redacted.value(origin)}. Check it before signing in.`,
            ReadFailed: ({ reason }) => failureText[reason],
          }),
        ),
      state._tag === "ReadFailed" &&
        textButton(h, {
          label: "Retry saved server",
          onPress: Message.Retry(),
        }).prop("testID", "retry-saved-server"),
    );
  },
});
