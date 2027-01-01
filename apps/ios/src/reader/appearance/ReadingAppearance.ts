import { Schema, Struct } from "effect";
import {
  ParagraphTheme,
  ParagraphTypeface,
  type ParagraphViewProps,
} from "../ParagraphView";

export const ReadingSpacing = Schema.Literals([0.16, 0.32, 0.5]);

export const ReadingAppearance = Schema.Struct({
  theme: ParagraphTheme,
  typeface: ParagraphTypeface,
  sizeStep: Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 32 })),
  spacing: ReadingSpacing,
  justified: Schema.Boolean,
  indented: Schema.Boolean,
});
export interface ReadingAppearance extends Schema.Schema.Type<
  typeof ReadingAppearance
> {}

export const DEFAULT_READING_APPEARANCE: ReadingAppearance = {
  theme: "auto",
  typeface: "serif",
  sizeStep: 20,
  spacing: 0.32,
  justified: false,
  indented: false,
};

export function resetReadingAppearance(
  appearance: ReadingAppearance,
): ReadingAppearance {
  return Struct.assign(DEFAULT_READING_APPEARANCE, { theme: appearance.theme });
}

export function stepReadingSize(
  appearance: ReadingAppearance,
  direction: -1 | 1,
): ReadingAppearance {
  return Struct.assign(appearance, {
    sizeStep: Math.min(32, Math.max(16, appearance.sizeStep + direction)),
  });
}

export function readingParagraphStyle(appearance: ReadingAppearance) {
  return {
    theme: appearance.theme,
    typeface: appearance.typeface,
    fontSize: appearance.sizeStep,
    lineSpacing: appearance.spacing,
    justified: appearance.justified,
    indented: appearance.indented,
  } satisfies Pick<
    ParagraphViewProps,
    "theme" | "typeface" | "fontSize" | "lineSpacing" | "justified" | "indented"
  >;
}

const palettes = {
  paper: { page: "#faf8f5", ink: "#201d1b" },
  sepia: { page: "#f3ead8", ink: "#4a3b2a" },
  snow: { page: "#ffffff", ink: "#1a1a1a" },
  dusk: { page: "#34302c", ink: "#f1ece6" },
  night: { page: "#201d1b", ink: "#f3f1ef" },
  ink: { page: "#0e1014", ink: "#dde1e8" },
} as const;

export function readingPalette(
  theme: ParagraphTheme,
  systemScheme: "light" | "dark",
) {
  if (theme === "auto") {
    return palettes[systemScheme === "dark" ? "night" : "paper"];
  }
  return palettes[theme];
}
