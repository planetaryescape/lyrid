import type { MarkColor } from "@lyrid/capture/reading";
export const highlighters = [
  "yellow",
  "green",
  "blue",
  "pink",
  "purple",
] as const;
export const pens = ["vermilion", "cobalt", "forest", "graphite"] as const;
export const ink: Record<MarkColor, [string, string]> = {
  yellow: ["#fae4a2", "#654817"],
  green: ["#c4e8b8", "#27542e"],
  blue: ["#bbddfb", "#224c73"],
  pink: ["#facadb", "#73354c"],
  purple: ["#ded0fc", "#543c77"],
  vermilion: ["#b44930", "#ec917c"],
  cobalt: ["#365bb0", "#abc1ff"],
  forest: ["#446d43", "#a4cd95"],
  graphite: ["#544e49", "#cdc6bd"],
};
export function pen(color: MarkColor) {
  return pens.some((value) => value === color);
}
