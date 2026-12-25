"use client";
import { useEffect } from "react";
import { settleSweeps } from "@/lib/highlight-sweep";
import type { MarkKind } from "@/lib/highlights";
import {
  ALL_MARK_COLORS,
  type HighlighterColor,
  type MarkColor,
  markColor,
  type PenColor,
} from "@/lib/mark-colours";

interface PaintedMark {
  doc: { kind: MarkKind; color?: MarkColor | null };
  range: Range;
}

/**
 * Paints each placed mark under its own colour's custom highlight
 * (`mark-yellow`, `mark-cobalt`, ...). The reader package registers every mark
 * under one name per tool, which can only take one colour, so globals.css
 * leaves those unpainted and this does the painting.
 */
export function useMarkPaint(
  marks: PaintedMark[],
  settings: { highlighter: HighlighterColor; pen: PenColor },
) {
  const { highlighter, pen } = settings;
  useEffect(() => {
    if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
    const byColor = Map.groupBy(marks, (mark) =>
      markColor(mark.doc, { highlighter, pen }),
    );
    for (const [color, grouped] of byColor)
      CSS.highlights.set(
        `mark-${color}`,
        new Highlight(...grouped.map((mark) => mark.range)),
      );
    settleSweeps(marks.map((mark) => mark.range));
    return () => {
      for (const color of ALL_MARK_COLORS)
        CSS.highlights.delete(`mark-${color}`);
    };
  }, [marks, highlighter, pen]);
}
