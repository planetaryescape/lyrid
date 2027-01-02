import { Native } from "@effect/ui-native";
import { Message } from "./ArticleMessage";
import { panel } from "./ArticlePanel";
import { text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";

export const readerKeysRef = Native.ref("reader-keys");

export type ReaderShortcut =
  | "nextParagraph"
  | "previousParagraph"
  | "openParagraph"
  | "explain"
  | "simplify"
  | "define"
  | "ask"
  | "highlight"
  | "underline"
  | "notes"
  | "love"
  | "rate"
  | "style"
  | "map"
  | "back"
  | "listen"
  | "shortcuts"
  | "escape";

export function readerShortcut(key: string): ReaderShortcut | undefined {
  if (key === "Enter" || key === "\n" || key === "\r") return "openParagraph";
  if (key === "Escape") return "escape";
  if (key === "Backspace" || key === "Delete") return "back";
  const letter = key.length === 1 ? key.toLowerCase() : key;
  switch (letter) {
    case "j":
      return "nextParagraph";
    case "k":
      return "previousParagraph";
    case "o":
      return "openParagraph";
    case "e":
      return "explain";
    case "s":
      return "simplify";
    case "d":
      return "define";
    case "a":
      return "ask";
    case "h":
      return "highlight";
    case "p":
      return "underline";
    case "n":
      return "notes";
    case "v":
      return "love";
    case "r":
      return "rate";
    case ",":
      return "style";
    case "/":
      return "map";
    case "l":
      return "listen";
    case "?":
      return "shortcuts";
    default:
      return undefined;
  }
}

export const readerShortcutHelp: ReadonlyArray<{
  readonly keys: string;
  readonly words: string;
}> = [
  { keys: "J  K", words: "Next and previous paragraph" },
  { keys: "Return", words: "Open the paragraph" },
  { keys: "E", words: "Explain the paragraph" },
  { keys: "S", words: "Simplify it" },
  { keys: "D", words: "Define its words" },
  { keys: "A", words: "Ask about it" },
  { keys: "H", words: "Highlight it" },
  { keys: "P", words: "Underline it" },
  { keys: "N", words: "Open your notes" },
  { keys: "V", words: "Love the article" },
  { keys: "R", words: "Rate it" },
  { keys: ",", words: "Reading style" },
  { keys: "/", words: "Map and search" },
  { keys: "Delete", words: "Back to where you were" },
  { keys: "L", words: "Listen" },
  { keys: "?", words: "Keyboard shortcuts" },
];

export function readerKeyCapture<Msg>(
  h: Native.H<Msg>,
  options: {
    readonly onKey: (key: string) => Msg;
    readonly onBlur: () => Msg;
  },
) {
  return h.input
    .key("reader-keys")
    .ref(readerKeysRef)
    .prop("testID", "article-keys")
    .prop("value", "")
    .prop("editable", true)
    .prop("autoFocus", true)
    .prop("caretHidden", true)
    .prop("autoCorrect", false)
    .prop("autoCapitalize", "none")
    .prop("spellCheck", false)
    .prop("showSoftInputOnFocus", false)
    .prop("contextMenuHidden", true)
    .prop("accessible", false)
    .prop("accessibilityElementsHidden", true)
    .prop("importantForAccessibility", "no-hide-descendants")
    .style({
      position: "absolute",
      width: 1,
      height: 1,
      opacity: 0,
      bottom: 0,
      left: 0,
    })
    .on("keyPress", ({ key }) => options.onKey(key))
    .on("blur", () => options.onBlur());
}

export function readerShortcutsPanel(h: Native.H<Message>) {
  return panel(h, {
    title: "Keyboard shortcuts",
    close: "Close",
    onClose: Message.Show({ panel: "none" }),
    children: [
      h.scroll
        .style({ flex: 1 })
        .prop("contentContainerStyle", {
          paddingHorizontal: 24,
          paddingBottom: 32,
          gap: 14,
        })
        .children(
          ...readerShortcutHelp.map((row) =>
            h.view
              .key(`shortcut-${row.keys}`)
              .style({
                flexDirection: "row",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 16,
              })
              .children(
                text(h, row.words, type.body, theme.ink),
                text(
                  h,
                  row.keys,
                  { ...type.subheadline, fontFamily: "ui-monospace" },
                  theme.muted,
                ),
              ),
          ),
          text(
            h,
            "Shortcuts pause while you type and when a sheet is open.",
            type.footnote,
            theme.muted,
          ),
        ),
    ],
  });
}
