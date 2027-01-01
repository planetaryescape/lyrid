import { Native } from "@effect/ui-native";
import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { button, caption, heading, page, scrollBody } from "../kit";

const Message = UiSchema.TaggedEnum({ Back: {} });

export const AskScreen = Native.component({
  name: "AskScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Null,
  message: Message,
  restore: false,
}).make({
  init: () => null,
  update: { Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)) },
  view: (h) =>
    page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Ask your library"),
        caption(h, "Not built yet."),
      ),
    ),
});
