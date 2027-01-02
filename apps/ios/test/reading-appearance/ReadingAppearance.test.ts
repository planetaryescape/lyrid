import { expect, it } from "@effect/vitest";
import { Result, Schema, Struct } from "effect";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
  readingPalette,
  readingParagraphStyle,
  resetReadingAppearance,
  stepReadingSize,
} from "../../src/reader/appearance/ReadingAppearance";
import { ParagraphTheme } from "../../src/reader/ParagraphView";

it("starts at the Desk text defaults with a 20 point native base", () => {
  expect(Schema.is(ReadingAppearance)(DEFAULT_READING_APPEARANCE)).toBe(true);
  expect(readingParagraphStyle(DEFAULT_READING_APPEARANCE)).toEqual({
    theme: "auto",
    typeface: "serif",
    fontSize: 20,
    lineSpacing: 0.32,
    justified: false,
    indented: false,
  });
});

it("steps through every exact size and stops at both bounds without changing other settings", () => {
  const original: ReadingAppearance = Struct.assign(
    DEFAULT_READING_APPEARANCE,
    {
      theme: "ink",
      typeface: "sans",
      sizeStep: 20,
      spacing: 0.5,
      justified: true,
      indented: true,
    } satisfies Partial<ReadingAppearance>,
  );
  let appearance = original;
  for (let count = 0; count < 30; count += 1) {
    appearance = stepReadingSize(appearance, -1);
  }
  expect(appearance).toEqual(Struct.assign(original, { sizeStep: 16 }));
  for (let step = 16; step <= 32; step += 1) {
    expect(appearance).toEqual(Struct.assign(original, { sizeStep: step }));
    expect(readingParagraphStyle(appearance).fontSize).toBe(step);
    expect(Schema.is(ReadingAppearance)(appearance)).toBe(true);
    appearance = stepReadingSize(appearance, 1);
  }
  expect(appearance.sizeStep).toBe(32);
  expect(original.sizeStep).toBe(20);
});

it("rejects unsupported controls, fractional steps and nonfinite size values", () => {
  const decode = Schema.decodeUnknownResult(ReadingAppearance);
  for (const invalid of [
    { sizeStep: 15 },
    { sizeStep: 33 },
    { sizeStep: 20.5 },
    { sizeStep: Number.NaN },
    { sizeStep: Number.POSITIVE_INFINITY },
    { spacing: 0.4 },
    { typeface: "literata" },
    { theme: "unknown" },
    { indented: "true" },
    { justified: 1 },
  ]) {
    expect(
      Result.isFailure(
        decode(Struct.assign(DEFAULT_READING_APPEARANCE, invalid)),
      ),
    ).toBe(true);
  }
});

it("resets all text settings while retaining every supported theme", () => {
  for (const theme of ParagraphTheme.literals) {
    const changed: ReadingAppearance = Struct.assign(
      DEFAULT_READING_APPEARANCE,
      {
        theme,
        typeface: "sans",
        sizeStep: 32,
        spacing: 0.5,
        indented: true,
        justified: true,
      } satisfies Partial<ReadingAppearance>,
    );
    const reset = resetReadingAppearance(changed);
    expect(reset).toEqual(
      Struct.assign(DEFAULT_READING_APPEARANCE, {
        theme,
      } satisfies Partial<ReadingAppearance>),
    );
    expect(resetReadingAppearance(reset)).toEqual(reset);
    expect(changed.sizeStep).toBe(32);
  }
});

it("follows system light and dark only for Auto", () => {
  expect(readingPalette("auto", "light")).toEqual(
    readingPalette("paper", "dark"),
  );
  expect(readingPalette("auto", "dark")).toEqual(
    readingPalette("night", "light"),
  );
  for (const theme of ParagraphTheme.literals) {
    if (theme === "auto") continue;
    expect(readingPalette(theme, "light")).toEqual(
      readingPalette(theme, "dark"),
    );
  }
  expect(readingPalette("ink", "light")).toEqual({
    page: "#0e1014",
    ink: "#dde1e8",
  });
});
