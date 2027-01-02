import type { Native } from "@effect/ui-native";
import { theme } from "../../ui/theme";
import { serif } from "../../ui/type";

export interface AnswerBlock {
  readonly id: number;
  readonly text: string;
  readonly items: ReadonlyArray<string>;
  readonly marks: ReadonlyArray<string>;
}

type InlinePart =
  | { readonly kind: "plain"; readonly text: string }
  | { readonly kind: "bold"; readonly text: string }
  | { readonly kind: "italic"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string }
  | { readonly kind: "passage"; readonly text: string };

export function parseAnswerBlocks(input: string): ReadonlyArray<AnswerBlock> {
  const blocks: Array<{
    id: number;
    text: string;
    items: Array<string>;
    marks: Array<string>;
  }> = [];
  let currentBlock:
    | {
        id: number;
        text: string;
        items: Array<string>;
        marks: Array<string>;
      }
    | undefined;
  const open = () => {
    if (currentBlock === undefined) {
      currentBlock = { id: blocks.length, text: "", items: [], marks: [] };
      blocks.push(currentBlock);
    }
    return currentBlock;
  };
  const normalized = input.trim().replace(/\r\n/g, "\n");
  for (const line of normalized.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") {
      currentBlock = undefined;
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.+)$/.exec(line);
    const headingText = heading?.[1];
    if (headingText !== undefined) {
      const words = headingText.replace(/(\*\*|\s+#+\s*$)/g, "").trim();
      blocks.push({
        id: blocks.length,
        text: `**${words}**`,
        items: [],
        marks: [],
      });
      currentBlock = undefined;
      continue;
    }
    const list = /^\s*(?:[-*•]|(\d{1,2})[.)])\s+(.+)$/.exec(line);
    const listText = list?.[2];
    if (list !== null && listText !== undefined) {
      const current = open();
      current.items.push(listText);
      current.marks.push(list[1] !== undefined ? `${list[1]}.` : "•");
      continue;
    }
    const current = open();
    const lastIndex = current.items.length - 1;
    const lastItem = lastIndex >= 0 ? current.items[lastIndex] : undefined;
    if (lastItem !== undefined) {
      current.items[lastIndex] = `${lastItem} ${trimmed}`;
    } else {
      current.text += (current.text === "" ? "" : " ") + line;
    }
  }
  return blocks;
}

const inlinePattern =
  /\[([^\]\n]+)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`|(¶\s?\d+(?:\s*[–-]\s*\d+)?)/g;

function parseInline(input: string): ReadonlyArray<InlinePart> {
  const whole = input.replace(/\[([^\]\n]+)\]\([^)\n]*$/, "$1");
  const parts: Array<InlinePart> = [];
  let cursor = 0;
  inlinePattern.lastIndex = 0;
  let match = inlinePattern.exec(whole);
  while (match !== null) {
    if (match.index > cursor) {
      parts.push({ kind: "plain", text: whole.slice(cursor, match.index) });
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      parts.push({ kind: "link", text: match[1], href: match[2] });
    } else if (match[3] !== undefined) {
      parts.push({ kind: "bold", text: match[3] });
    } else if (match[4] !== undefined) {
      parts.push({ kind: "italic", text: match[4] });
    } else if (match[5] !== undefined) {
      parts.push({ kind: "code", text: match[5] });
    } else if (match[6] !== undefined) {
      parts.push({ kind: "passage", text: match[6].replace(/\s+/g, "") });
    }
    cursor = match.index + match[0].length;
    match = inlinePattern.exec(whole);
  }
  if (cursor < whole.length) {
    parts.push({ kind: "plain", text: whole.slice(cursor) });
  }
  return parts;
}

export function plainAnswer(input: string): string {
  const singleLine = input.trim().replace(/\s*\n\s*/g, " ");
  return parseInline(singleLine)
    .map((part) => part.text)
    .join("");
}

function renderInline<M>(
  h: Native.H<M>,
  input: string,
  color: Native.Color,
  keyPrefix: string,
) {
  const baseStyle: Native.TextStyle = {
    fontFamily: serif,
    fontSize: 17,
    lineHeight: 27,
    color,
  };
  const parts = parseInline(input);
  return h.text.style(baseStyle).children(
    ...parts.map((part, index) => {
      const key = `${keyPrefix}-${index}`;
      switch (part.kind) {
        case "plain":
          return part.text;
        case "bold":
          return h.text
            .key(key)
            .style({ ...baseStyle, fontWeight: "600" })
            .children(part.text);
        case "italic":
          return h.text
            .key(key)
            .style({ ...baseStyle, fontStyle: "italic" })
            .children(part.text);
        case "code":
          return h.text
            .key(key)
            .style({
              fontSize: 15,
              lineHeight: 27,
              color: theme.soft,
            })
            .children(part.text);
        case "link":
        case "passage":
          return h.text
            .key(key)
            .style({
              ...baseStyle,
              color: theme.pencil,
              textDecorationLine: "underline",
            })
            .children(part.text);
      }
    }),
  );
}

export function answerView<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly text: string;
    readonly lead?: boolean;
  },
) {
  const lead = options.lead !== false;
  const blocks = parseAnswerBlocks(options.text);
  return h.view.style({ gap: 12 }).children(
    ...blocks.map((block) => {
      const blockColor = lead && block.id > 0 ? theme.soft : theme.ink;
      return h.view
        .key(`${options.id}-b-${block.id}`)
        .style({ gap: 8 })
        .children(
          block.text !== "" &&
            renderInline(
              h,
              block.text,
              blockColor,
              `${options.id}-b-${block.id}-t`,
            ),
          ...block.items.map((item, itemIndex) =>
            h.view
              .key(`${options.id}-b-${block.id}-i-${itemIndex}`)
              .style({
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 10,
              })
              .children(
                h.text
                  .style({
                    fontFamily: serif,
                    fontSize: 17,
                    lineHeight: 27,
                    color: theme.muted,
                  })
                  .children(block.marks[itemIndex] ?? "•"),
                h.view
                  .style({ flex: 1 })
                  .children(
                    renderInline(
                      h,
                      item,
                      theme.ink,
                      `${options.id}-b-${block.id}-i-${itemIndex}`,
                    ),
                  ),
              ),
          ),
        );
    }),
  );
}
