import { Native } from "@effect/ui-native";
import { Button, SafeArea } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";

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
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.view.style({ padding: 28, gap: 24 }).children(
          h.text
            .prop("accessibilityRole", "header")
            .style({ color: "#252b22", fontSize: 32 })
            .children("Build information"),
          h.text.children("Effect UI · Fabric · Hermes"),
          h.text.children("Independent app, sandbox and credentials."),
          h.text.children("The Swift reference app remains available."),
          Button(h, {
            props: { label: "Back", symbol: "chevron.left" },
            onActivate: Message.Back(),
          }).prop("testID", "back-to-runtime"),
        ),
      ),
});
