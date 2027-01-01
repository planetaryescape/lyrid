import type { Native } from "@effect/ui-native";
import { Modal } from "@effect/ui-native/kit";
import {
  alert,
  body,
  button,
  caption,
  inputStyle,
  page,
  scrollBody,
  section,
} from "../kit";
import type { ArticleNote, Mark } from "./ArticleData";
import type { TextBlock } from "./ArticleContent";
import { Message } from "./ArticleMessage";
import { marksOn, notesOn } from "./ArticleRows";

export function paragraphSheet(
  h: Native.H<Message>,
  options: {
    readonly block: TextBlock;
    readonly marks: ReadonlyArray<Mark>;
    readonly notes: ReadonlyArray<ArticleNote>;
    readonly draft: string;
    readonly busy: boolean;
    readonly problem: string | null;
  },
) {
  const { block, busy } = options;
  const marked = marksOn(block, options.marks).length > 0;
  return Modal(h, {
    presentationStyle: "pageSheet",
    animationType: "slide",
    onRequestClose: Message.Closed(),
  }).children(
    page(h).children(
      scrollBody(h).children(
        button(h, "Done", Message.Closed()),
        h.text
          .prop("numberOfLines", 6)
          .style({ color: inputStyle.color, fontSize: 17, lineHeight: 25 })
          .children(block.text),
        marked
          ? button(h, "Clear highlight", Message.Clear(), { disabled: busy })
          : button(h, "Highlight", Message.Highlight(), {
              primary: true,
              disabled: busy,
            }),
        section(h, "Notes"),
        ...notesOn(block, options.notes).map((note) =>
          body(h, note.contentPlain),
        ),
        h.input
          .key("note")
          .prop("value", options.draft)
          .prop("placeholder", "Write a note")
          .prop("multiline", true)
          .prop("accessibilityLabel", "Your note")
          .on("input", ({ value }) => Message.Typed({ words: value }))
          .style({ ...inputStyle, minHeight: 120 }),
        options.problem !== null && alert(h, options.problem),
        busy && caption(h, "Saving…"),
        button(h, "Save note", Message.SaveNote(), {
          primary: true,
          disabled: busy || options.draft.trim() === "",
        }),
      ),
    ),
  );
}
