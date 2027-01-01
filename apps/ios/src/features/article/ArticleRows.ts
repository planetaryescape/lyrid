import type { Native } from "@effect/ui-native";
import { Image } from "@effect/ui-native/kit";
import { Schema } from "effect";
import {
  type ReadingAppearance,
  readingParagraphStyle,
} from "../../reader/appearance/ReadingAppearance";
import { ParagraphView } from "../../reader/ParagraphView";
import type { PassageInk } from "../../story/StoryParts";
import { StoryId, SwiftUuid } from "../../story/SwiftPrimitives";
import type { ArticleNote, Mark } from "./ArticleData";
import type { ArticleBlock, TextBlock } from "./ArticleContent";
import { Message } from "./ArticleMessage";

const decodeStoryId = Schema.decodeSync(StoryId);
const decodeUuid = Schema.decodeSync(SwiftUuid);

function uuidFrom(value: string) {
  const hex = Array.from(value, (letter) =>
    letter.charCodeAt(0).toString(16).padStart(2, "0"),
  )
    .join("")
    .slice(-32)
    .padStart(32, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function marksOn(block: TextBlock, marks: ReadonlyArray<Mark>) {
  return marks.filter(
    (mark) =>
      block.text.includes(mark.text) &&
      (mark.paragraphIndex === undefined ||
        mark.paragraphIndex === block.index ||
        mark.text === block.text),
  );
}

export function notesOn(
  block: TextBlock,
  notes: ReadonlyArray<ArticleNote>,
): ReadonlyArray<ArticleNote> {
  return notes.filter(
    (note) =>
      note.selectedText !== "" && block.text.includes(note.selectedText),
  );
}

function inks(
  block: TextBlock,
  marks: ReadonlyArray<Mark>,
): ReadonlyArray<PassageInk> {
  return marksOn(block, marks).map((mark) => ({
    id: decodeUuid(uuidFrom(mark._id)),
    paragraph: block.index,
    text: mark.text,
    offset: block.text.indexOf(mark.text),
    kind: "highlight",
    color: mark.color ?? "yellow",
    imported: false,
  }));
}

export function blockRow(
  h: Native.H<Message>,
  options: {
    readonly articleId: string;
    readonly unitIndex: number | null;
    readonly block: ArticleBlock;
    readonly marks: ReadonlyArray<Mark>;
    readonly notes: ReadonlyArray<ArticleNote>;
    readonly appearance: ReadingAppearance;
    readonly ink: string;
  },
) {
  const { block, appearance, ink } = options;
  if (block.kind === "image") {
    return Image(h, { source: { uri: block.url }, resizeMode: "contain" })
      .prop("accessible", block.alt !== "")
      .prop("accessibilityLabel", block.alt)
      .style({ width: "100%", aspectRatio: 1.5, marginVertical: 8 });
  }
  const style = readingParagraphStyle(appearance);
  const paragraph = ParagraphView(h, {
    props: {
      storyId: decodeStoryId(uuidFrom(options.articleId)),
      textVersion: options.unitIndex ?? 0,
      paragraphIndex: block.index,
      text: block.text,
      look: block.look,
      marks: inks(block, options.marks),
      wash: notesOn(block, options.notes).length > 0,
      ...style,
      accessibilityHint: "Double-tap to highlight or write a note",
    },
    onOpenMargin: () => Message.Opened({ index: block.index }),
    onLinkActivated: ({ url }) => Message.Link({ url }),
  });
  const look = block.look.block;
  if (look._tag === "quote") {
    return h.view
      .style({
        paddingLeft: 16,
        borderLeftWidth: 2,
        borderLeftColor: ink,
        marginVertical: 6,
      })
      .children(paragraph);
  }
  if (look._tag === "item") {
    return h.view
      .style({
        flexDirection: "row",
        gap: 10,
        paddingLeft: Math.min(look.depth, 4) * style.fontSize,
        paddingVertical: 4,
      })
      .children(
        h.text
          .style({ color: ink, fontSize: style.fontSize })
          .children(look.marker),
        h.view.style({ flex: 1 }).children(paragraph),
      );
  }
  return h.view
    .style({
      paddingVertical: 8,
      ...(look._tag === "heading" ? { paddingTop: style.fontSize } : {}),
    })
    .children(paragraph);
}
