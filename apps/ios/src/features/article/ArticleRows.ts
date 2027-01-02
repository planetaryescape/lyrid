import { Native } from "@effect/ui-native";
import { Image, PlatformColor, Pressable } from "@effect/ui-native/kit";
import { Schema } from "effect";
import {
  type ReadingAppearance,
  readingParagraphStyle,
} from "../../reader/appearance/ReadingAppearance";
import { isValidUtf16Range, ParagraphView } from "../../reader/ParagraphView";
import type { PassageInk } from "../../story/StoryParts";
import { StoryId, SwiftUuid } from "../../story/SwiftPrimitives";
import { text } from "../../ui/pieces";
import { currentTheme, theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import type { ArticleNote, Mark, Remark } from "./ArticleData";
import type { ArticleBlock, TextBlock } from "./ArticleContent";
import { Message } from "./ArticleMessage";
import {
  markOffset,
  marksOn,
  notesOn,
  remarkLabel,
  remarksOn,
} from "./ArticlePlace";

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

function inks(
  block: TextBlock,
  marks: ReadonlyArray<Mark>,
  held: {
    readonly paragraphIndex: number;
    readonly start: number;
    readonly length: number;
  } | null,
): ReadonlyArray<PassageInk> {
  const drawn = marksOn(block, marks).map((mark) => ({
    id: decodeUuid(uuidFrom(mark._id)),
    paragraph: block.index,
    text: mark.text,
    offset: markOffset(block.text, mark.text, mark.occurrence ?? 0),
    kind: mark.kind ?? "highlight",
    color: mark.color ?? (mark.kind === "underline" ? "cobalt" : "yellow"),
    imported: false,
  }));
  if (
    held === null ||
    held.paragraphIndex !== block.index ||
    !isValidUtf16Range(block.text, held.start, held.length)
  ) {
    return drawn;
  }
  return [
    ...drawn,
    {
      id: decodeUuid(uuidFrom("held-anchor")),
      paragraph: block.index,
      text: block.text.slice(held.start, held.start + held.length),
      offset: held.start,
      kind: "underline",
      color: "graphite",
      imported: false,
    },
  ];
}

const tints = {
  pushback: { light: "#a5492f", dark: "#e39a82" },
  support: { light: "#4f7350", dark: "#9cc29c" },
  question: { light: "#735a99", dark: "#bba4dd" },
  connection: { light: "#4a6683", dark: "#9db8d4" },
  other: { light: "#5e5751", dark: "#bdb3aa" },
};

function tintPair(remark: Remark, place: string) {
  if (remark.type === "question") return tints.question;
  if (place === "pushback") return tints.pushback;
  if (place === "support") return tints.support;
  return remark.type === "context" || remark.type === "cross_reference"
    ? tints.connection
    : tints.other;
}

function tint(remark: Remark): Native.Color {
  const { place } = remarkLabel(remark);
  const pair = tintPair(remark, place);
  const name = currentTheme();
  if (name === "auto") return PlatformColor.dynamic(pair);
  return name === "dusk" || name === "night" || name === "ink"
    ? pair.dark
    : pair.light;
}

export function remarkNote(
  h: Native.H<Message>,
  remark: Remark,
  options: { readonly lines?: number } = {},
) {
  const { label, place } = remarkLabel(remark);
  const color = tint(remark);
  return h.view
    .style({
      paddingLeft: 14,
      borderLeftWidth: 2,
      borderLeftColor: color,
      gap: 4,
    })
    .children(
      h.view
        .style({ flexDirection: "row", alignItems: "center", gap: 6 })
        .children(
          h.view.style({
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: color,
          }),
          text(h, label, { ...type.caption, fontWeight: "600" }, theme.soft),
          text(h, place, type.caption, theme.muted),
        ),
      text(
        h,
        remark.content,
        { ...type.footnote, fontFamily: serif },
        theme.pencil,
      ).prop("numberOfLines", options.lines ?? 4),
    );
}

export function ownNote(h: Native.H<Message>, note: ArticleNote) {
  return h.view
    .style({ paddingLeft: 12, borderLeftWidth: 2, borderColor: theme.pencil })
    .children(
      text(h, note.contentPlain, { fontSize: 16, lineHeight: 21 }).prop(
        "accessibilityLabel",
        `Your note: ${note.contentPlain}`,
      ),
    );
}

function besideNotes(
  h: Native.H<Message>,
  block: TextBlock,
  notes: ReadonlyArray<ArticleNote>,
  remarks: ReadonlyArray<Remark>,
) {
  const open = (id: string, label: string) =>
    Pressable(h, {
      props: { pressedStyle: { opacity: 0.55 } },
      onPress: Message.Opened({ index: block.index }),
    })
      .key(id)
      .prop("testID", `beside-${id}`)
      .prop("accessible", true)
      .prop("role", "button")
      .prop("accessibilityLabel", label)
      .style({ marginTop: 10 });
  return [
    ...notesOn(block, notes).map((note) =>
      open(note._id, `Your note: ${note.contentPlain}`).children(
        ownNote(h, note),
      ),
    ),
    ...remarksOn(block, remarks).map((remark) =>
      open(
        remark._id,
        `${remarkLabel(remark).label}: ${remark.content}`,
      ).children(remarkNote(h, remark)),
    ),
  ];
}

export function blockRow(
  h: Native.H<Message>,
  options: {
    readonly articleId: string;
    readonly unitIndex: number | null;
    readonly block: ArticleBlock;
    readonly marks: ReadonlyArray<Mark>;
    readonly notes: ReadonlyArray<ArticleNote>;
    readonly remarks: ReadonlyArray<Remark>;
    readonly appearance: ReadingAppearance;
    readonly selectionClear: number;
    readonly held: {
      readonly paragraphIndex: number;
      readonly start: number;
      readonly length: number;
    } | null;
    readonly line: number;
    readonly opening: boolean;
    readonly arrived: boolean;
  },
) {
  const { block, appearance } = options;
  if (block.kind === "image") {
    return Image(h, { source: { uri: block.url }, resizeMode: "contain" })
      .prop("accessible", block.alt !== "")
      .prop("accessibilityLabel", block.alt)
      .style({ width: "100%", aspectRatio: 1.5, marginVertical: 11 });
  }
  const style = readingParagraphStyle(appearance);
  const paragraph = ParagraphView(h, {
    props: {
      storyId: decodeStoryId(uuidFrom(options.articleId)),
      textVersion: options.unitIndex ?? 0,
      paragraphIndex: block.index,
      text: block.text,
      look: block.look,
      marks: inks(block, options.marks, options.held),
      ...style,
      ...(options.selectionClear > 0
        ? { clearSelection: options.selectionClear }
        : {}),
      ...(options.opening
        ? {
            dropCap: appearance.dropCap,
            dropLines: appearance.dropLines,
          }
        : {}),
      accessibilityHint: "Add a note, highlight or ask about this passage",
    },
    onOpenMargin: () => Message.Opened({ index: block.index }),
    onSelectionChanged: ({ start, length }) =>
      Message.SelectionChanged({
        paragraphIndex: block.index,
        start,
        length,
      }),
    onLinkActivated: ({ url }) => Message.Link({ url }),
  }).prop("testID", `article-paragraph-${block.index}`);
  const look = block.look.block;
  const framed = () => {
    if (look._tag === "quote") {
      return h.view
        .style({
          paddingLeft: 16,
          borderLeftWidth: 2,
          borderLeftColor: theme.rule,
        })
        .children(paragraph);
    }
    return look._tag === "item"
      ? h.view
          .style({
            flexDirection: "row",
            gap: 10,
            paddingLeft: Math.min(look.depth, 4) * style.fontSize,
          })
          .children(
            text(h, look.marker, { fontSize: style.fontSize }),
            h.view.style({ flex: 1 }).children(paragraph),
          )
      : paragraph;
  };
  const body = framed();
  const gap = appearance.indented ? 4 : 11;
  return h.view
    .prop("testID", options.arrived ? "arrival" : undefined)
    .style({
      backgroundColor: options.arrived ? theme.lit : "transparent",
      borderRadius: 8,
      paddingVertical: look._tag === "item" ? 4 : gap,
      ...(look._tag === "heading" ? { paddingTop: style.fontSize } : {}),
      opacity: appearance.focus && block.index !== options.line ? 0.35 : 1,
    })
    .children(
      appearance.numbers &&
        text(h, `¶ ${block.index + 1}`, type.caption, theme.muted),
      body,
      ...(appearance.margins
        ? besideNotes(h, block, options.notes, options.remarks)
        : []),
    );
}
