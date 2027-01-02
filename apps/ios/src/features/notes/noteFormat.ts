export interface Edit {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export const formatTools = [
  { label: "Bold", symbol: "bold", mark: "**", line: false },
  { label: "Italic", symbol: "italic", mark: "*", line: false },
  { label: "Strikethrough", symbol: "strikethrough", mark: "~~", line: false },
  { label: "Heading", symbol: "textformat.size", mark: "# ", line: true },
  { label: "List", symbol: "list.bullet", mark: "- ", line: true },
  { label: "Numbered list", symbol: "list.number", mark: "1. ", line: true },
  { label: "Quote", symbol: "text.quote", mark: "> ", line: true },
];

export function wrapSelection(edit: Edit, mark: string): Edit {
  const words = edit.text.slice(edit.start, edit.end) || "words";
  const start = edit.start + mark.length;
  return {
    text:
      edit.text.slice(0, edit.start) +
      mark +
      words +
      mark +
      edit.text.slice(edit.end),
    start,
    end: start + words.length,
  };
}

export function beginLine(edit: Edit, mark: string): Edit {
  const line = edit.text.slice(0, edit.start).lastIndexOf("\n") + 1;
  const caret = edit.start + mark.length;
  return {
    text: edit.text.slice(0, line) + mark + edit.text.slice(line),
    start: caret,
    end: caret,
  };
}
