import { Schema } from "effect";

export const HighlightKind = Schema.Literals(["highlight", "underline"]);
export type HighlightKind = typeof HighlightKind.Type;

export const HighlighterColors = ["yellow", "green", "blue", "pink"] as const;
export const PenColors = ["cobalt", "vermilion", "forest", "graphite"] as const;

export const highlightPalette = (kind: HighlightKind): ReadonlyArray<string> =>
  kind === "highlight" ? HighlighterColors : PenColors;

export const isHighlightColor = (kind: HighlightKind, color: string) =>
  highlightPalette(kind).includes(color);

export const highlightColorLabel = (color: string) => {
  const first = color.charAt(0).toUpperCase();
  return `${first}${color.slice(1)}`;
};
