import { Native } from "@effect/ui-native";
import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";

import { nativeButtons } from "../ui/native";
import { screen, text } from "../ui/pieces";
import { theme } from "../ui/theme";
import { type } from "../ui/type";

const Message = UiSchema.TaggedEnum({ Back: {} });

export const BuildScreen = Native.component({
  name: "BuildScreen",
  model: Schema.Null,
  message: Message,
}).make({
  init: () => null,
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
  },
  view: (h) =>
    screen(h).children(
      h.view.style({ paddingHorizontal: 16, paddingTop: 6 }).children(
        h.view.style({ width: 45 }).children(
          nativeButtons(h, {
            id: "back-to-runtime",
            items: [{ id: "back", symbol: "chevron.backward", label: "Back" }],
            onPress: () => Message.Back(),
          }),
        ),
      ),
      h.view
        .style({ paddingHorizontal: 24, gap: 16 })
        .children(
          text(h, "Build information", type.largeTitle).prop("role", "heading"),
          text(h, "Effect UI · Fabric · Hermes"),
          text(
            h,
            "Independent app, sandbox and credentials.",
            type.body,
            theme.soft,
          ),
          text(
            h,
            "The Swift reference app remains available.",
            type.body,
            theme.soft,
          ),
        ),
    ),
});
