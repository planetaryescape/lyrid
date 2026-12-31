import type { PageMark } from "@lyrid/capture/contract";
import type { MarkColor } from "@lyrid/capture/reading";
import { address as pageAddress } from "./address";
import { highlighters, ink, pens } from "./reading/ink";
import type { Theme } from "./reading/page-theme";
import { type Passage, readSelection } from "./selection";

type MarkedPassage = Passage & {
  id: string;
  kind: PageMark["kind"];
  color: MarkColor;
};
const name = `marginalia-${chrome.runtime.id}`;
const ranges = new Map<string, MarkedPassage>();
const layers = new Map<string, Highlight>();
let sheet: CSSStyleSheet | undefined;
let selection: Passage | undefined;
let address = document.URL;

export function rememberSelection() {
  const current = readSelection();
  selection = current.kind === "ok" ? current : undefined;
}

export function takeSelection() {
  const current = selection;
  selection = undefined;
  return current;
}

export function showHighlight(id: string, quote: string) {
  const passage = takeSelection();
  if (passage && passage.quote.text === quote)
    markPassage(passage, id, "highlight");
}

let theme: Theme = "light";
function layerName(color: string) {
  return color === "yellow" ? name : `${name}-${color}`;
}

export function paintTheme(next: Theme) {
  theme = next;
  if (!sheet) return;
  const index = theme === "dark" ? 1 : 0;
  const rule = (color: string, style: string) =>
    `::highlight(${layerName(color)}){${style}}`;
  sheet.replaceSync(
    [
      ...highlighters.map((color) =>
        rule(
          color,
          "background-color:" +
            ink[color][index] +
            ";color:" +
            (index ? "#fffaf3" : "#241b12"),
        ),
      ),
      ...pens.map((color) =>
        rule(color, `text-decoration:underline ${ink[color][index]} 2px`),
      ),
      rule(
        "pencil",
        "text-decoration:underline " +
          (index ? "#bdb3aa88" : "#5e575166") +
          " 1px",
      ),
      rule(
        "emphasis",
        `text-decoration:underline ${index ? "#ecdac4" : "#675340"} 2px`,
      ),
      rule("live", `background-color:${index ? "#abc1ff40" : "#365bb026"}`),
      "@media (forced-colors: active){" +
        highlighters
          .map((color) =>
            rule(color, "background-color:Highlight;color:HighlightText"),
          )
          .join("") +
        pens
          .map((color) => rule(color, "text-decoration-color:LinkText"))
          .join("") +
        "}",
    ].join("\n"),
  );
}

function layer(color: string) {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    paintTheme(theme);
    document.adoptedStyleSheets.push(sheet);
  }
  let value = layers.get(color);
  if (!value) {
    value = new Highlight();
    layers.set(color, value);
    CSS.highlights.set(layerName(color), value);
  }
  return value;
}

export function decorate(
  color: "pencil" | "emphasis" | "live",
  ranges: Range[],
) {
  if (!CSS.highlights || !window.Highlight) return;
  const value = layer(color);
  value.clear();
  for (const range of ranges) value.add(range);
}

function paint(mark: MarkedPassage) {
  if (
    !mark.range.commonAncestorContainer.isConnected ||
    !CSS.highlights ||
    !window.Highlight
  )
    return;
  const previous = ranges.get(mark.id);
  if (previous) layers.get(previous.color)?.delete(previous.range);
  layer(mark.color).add(mark.range);
  ranges.set(mark.id, mark);
}
export function markPassage(
  passage: Passage,
  id: string,
  kind: PageMark["kind"],
  color: MarkColor = kind === "highlight" ? "yellow" : "cobalt",
) {
  paint({ range: passage.range, quote: passage.quote, id, kind, color });
}

export function markById(id: string) {
  return ranges.get(id);
}

export function markFor(range: Range) {
  for (const mark of ranges.values()) {
    if (
      range.compareBoundaryPoints(Range.START_TO_START, mark.range) === 0 &&
      range.compareBoundaryPoints(Range.END_TO_END, mark.range) === 0
    )
      return mark;
  }
}

export function markAt(x: number, y: number) {
  const caret = document.caretRangeFromPoint(x, y);
  if (!caret) return;
  for (const mark of ranges.values()) {
    if (
      mark.range.isPointInRange(caret.startContainer, caret.startOffset) &&
      Array.from(mark.range.getClientRects()).some(
        (rect) =>
          x >= rect.left &&
          x <= rect.right &&
          y >= rect.top &&
          y <= rect.bottom,
      )
    )
      return mark;
  }
}

export function replaceMarks(
  marks: readonly PageMark[],
  passages: readonly (Passage | null)[],
) {
  for (const id of ranges.keys())
    if (!id.startsWith("pending:")) forgetHighlight(id);
  marks.forEach((mark, i) => {
    const passage = passages[i];
    if (passage) markPassage(passage, mark.id, mark.kind, mark.color);
  });
}
export function forgetHighlight(id: string) {
  const mark = ranges.get(id);
  if (!mark) return;
  layers.get(mark.color)?.delete(mark.range);
  ranges.delete(id);
}

export function clearHighlights() {
  selection = undefined;
  ranges.clear();
  for (const [kind, layer] of layers) {
    if (CSS.highlights.get(layerName(kind)) === layer)
      CSS.highlights.delete(layerName(kind));
  }
  layers.clear();
  if (sheet)
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (item) => item !== sheet,
    );
  sheet = undefined;
}

export function pageChanged() {
  const current = document.URL;
  const changed = pageAddress(current) !== pageAddress(address);
  address = current;
  return changed;
}
