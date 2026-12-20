import type { PageMark } from "@marginalia/capture/contract";
import { PageText, type Passage, readSelection } from "./selection";

type MarkedPassage = Passage & { id: string; kind: PageMark["kind"] };
const name = `marginalia-${chrome.runtime.id}`;
const ranges = new Map<string, MarkedPassage>();
const layers = new Map<PageMark["kind"], Highlight>();
let sheet: CSSStyleSheet | undefined;
let selection: Passage | undefined;
let address = document.URL;
let revision = 0;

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
    paint({ ...passage, id, kind: "highlight" });
}

function layerName(kind: PageMark["kind"]) {
  return kind === "underline" ? `${name}-underline` : name;
}

function paint(mark: MarkedPassage) {
  if (
    !mark.range.commonAncestorContainer.isConnected ||
    !CSS.highlights ||
    !window.Highlight
  )
    return;
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      ::highlight(${name}) { background-color: #f9e19e; color: #2b2318; }
      ::highlight(${name}-underline) { text-decoration: underline #4560ae 2px; }
      @media (prefers-color-scheme: dark) {
        ::highlight(${name}) { background-color: #654817; color: #fff4dc; }
        ::highlight(${name}-underline) { text-decoration-color: #abc1ff; }
      }
      @media (forced-colors: active) {
        ::highlight(${name}) { background-color: Highlight; color: HighlightText; }
        ::highlight(${name}-underline) { text-decoration-color: LinkText; }
      }
    `);
    document.adoptedStyleSheets.push(sheet);
  }
  let layer = layers.get(mark.kind);
  if (!layer) {
    layer = new Highlight();
    layers.set(mark.kind, layer);
    CSS.highlights.set(layerName(mark.kind), layer);
  }
  const previous = ranges.get(mark.id);
  if (previous) layers.get(previous.kind)?.delete(previous.range);
  layer.add(mark.range);
  ranges.set(mark.id, mark);
  revision++;
}

export function markPassage(
  passage: Passage,
  id: string,
  kind: PageMark["kind"],
) {
  paint({ range: passage.range, quote: passage.quote, id, kind });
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

export async function restoreHighlights(
  marks: readonly PageMark[],
  current: () => boolean,
) {
  const version = revision;
  const index =
    marks.length && document.body ? new PageText(document.body) : null;
  const found = new Map<string, MarkedPassage>();
  for (const mark of marks) {
    if (!index || version !== revision || !current()) return;
    const passage = await index.locate(mark);
    if (passage)
      found.set(mark.id, { ...passage, id: mark.id, kind: mark.kind });
  }
  if (!current() || version !== revision) return;
  for (const id of ranges.keys()) if (!found.has(id)) forgetHighlight(id);
  for (const mark of found.values()) paint(mark);
  return marks.length - found.size;
}

export function forgetHighlight(id: string) {
  const mark = ranges.get(id);
  if (!mark) return;
  layers.get(mark.kind)?.delete(mark.range);
  ranges.delete(id);
  revision++;
  if (!ranges.size) clearHighlights();
}

export function clearHighlights() {
  revision++;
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
  const changed = current.split("#")[0] !== address.split("#")[0];
  address = current;
  return changed;
}
