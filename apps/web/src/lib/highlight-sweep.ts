import type { MarkColor } from "@/lib/mark-colours";
import { rangeText } from "@/lib/text-range";

/** Matches --motion-sweep: one linear 180 ms pass over the whole passage. */
export const SWEEP_MS = 180;
const UNSAVED_MS = 8_000;

const waiting = new Set<{ range: Range; remove: () => void }>();

/** Drops the bars of every passage whose saved mark is now painted. */
export function settleSweeps(painted: Range[]): void {
  for (const sweep of waiting)
    if (painted.some((range) => samePassage(range, sweep.range)))
      sweep.remove();
}

function samePassage(a: Range, b: Range) {
  return (
    a.compareBoundaryPoints(Range.END_TO_START, b) < 0 &&
    a.compareBoundaryPoints(Range.START_TO_END, b) > 0 &&
    rangeText(a) === rangeText(b)
  );
}

/**
 * Paints the new highlight left to right, line by line in proportion to each
 * line's length. The saved mark itself is a CSS custom highlight, which can't
 * be animated, so this draws throwaway bars in the same colour above it and
 * keeps them until that mark is painted, so the passage never blinks. Returns
 * a way to drop them if saving fails. Reduced motion draws nothing: the saved
 * mark and its tick simply appear.
 */
export function sweepHighlight(
  range: Range,
  color?: MarkColor,
): (() => void) | undefined {
  if (
    typeof window === "undefined" ||
    typeof Element.prototype.animate !== "function" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  const lines = [...range.getClientRects()].filter(
    (r) => r.width > 1 && r.height > 1,
  );
  const total = lines.reduce((sum, r) => sum + r.width, 0);
  if (!total) return;

  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText =
    "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:30";
  document.body.appendChild(layer);
  const origin = layer.getBoundingClientRect();
  const fill = color ? `var(--mark-${color})` : "var(--highlighter)";
  let done = 0;
  const animations = lines.map((r) => {
    const bar = document.createElement("div");
    bar.style.cssText = `position:absolute;left:${r.left - origin.left}px;top:${r.top - origin.top}px;width:${r.width}px;height:${r.height}px;background:${fill};border-radius:2px;transform-origin:0 50%;transform:scaleX(0)`;
    layer.appendChild(bar);
    const animation = bar.animate(
      [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      {
        delay: (SWEEP_MS * done) / total,
        duration: (SWEEP_MS * r.width) / total,
        easing: "linear",
        fill: "both",
      },
    );
    done += r.width;
    return animation;
  });
  const sweep = {
    range: range.cloneRange(),
    remove: () => {
      for (const animation of animations) animation.cancel?.();
      layer.remove();
      waiting.delete(sweep);
    },
  };
  waiting.add(sweep);
  window.setTimeout(sweep.remove, UNSAVED_MS);
  return sweep.remove;
}
