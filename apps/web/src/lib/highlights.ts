"use client";
import {
  createTextQuoteIndex,
  getArticleBody,
  getParagraphs,
  type HighlightDoc,
  useHighlights as useQuoteHighlights,
} from "@planetaryescape/reader";
import { useLayoutEffect } from "react";
import { rangeText } from "./text-range";

export {
  findMark,
  type MarkKind,
  type PlacedMark,
} from "@planetaryescape/reader";

export function markOccurrence(range: Range) {
  const paragraph = (
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
  )?.closest<HTMLElement>("[data-para]");
  if (!paragraph?.contains(range.endContainer)) return undefined;
  const quote = rangeText(range);
  if (!quote) return undefined;
  const matches = createTextQuoteIndex(paragraph).findAll(quote);
  const n = matches.findIndex(
    (candidate) =>
      range.compareBoundaryPoints(Range.START_TO_START, candidate) <= 0 &&
      range.compareBoundaryPoints(Range.END_TO_END, candidate) >= 0,
  );
  return n < 0 ? undefined : n;
}

export function placeOccurrence(
  range: Range,
  paragraph: HTMLElement,
  quote: string,
  occurrence: number,
) {
  const match = createTextQuoteIndex(paragraph).find(quote, { occurrence });
  if (!match) return;
  range.setStart(match.startContainer, match.startOffset);
  range.setEnd(match.endContainer, match.endOffset);
}

export function useHighlights<D extends HighlightDoc & { occurrence?: number }>(
  options: Parameters<typeof useQuoteHighlights<D>>[0],
) {
  const marks = useQuoteHighlights(options);
  const { containerRef } = options;
  useLayoutEffect(() => {
    const paragraphs = getParagraphs(getArticleBody(containerRef.current));
    for (const { doc, range } of marks) {
      if (!doc.occurrence || doc.paragraphIndex === undefined) continue;
      const paragraph = paragraphs[doc.paragraphIndex];
      if (paragraph)
        placeOccurrence(range, paragraph, doc.text, doc.occurrence);
    }
  }, [containerRef, marks]);
  return marks;
}
